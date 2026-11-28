import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backupWeather, restoreWeather } from '../scripts/weather-backup.js';
import { importDepthFile } from '../src/live-depth-file.js';
import { importModeledDepthGrid } from '../src/live-depth.js';
import { openForecastStore } from '../src/store.js';
import { importWeatherCollection } from '../src/weather.js';

const at = '2026-11-27T08:00:00Z';
const row = { siteCode: '00-220-0002', obsrTime: '2026-11-27 17:00', fludLevel: '0.0' };
const page = { response: { header: { resultCode: '00' }, body: {
  totalCount: 1, numOfRows: 100, pageNo: 1, items: { item: row },
} } };
const grid = {
  kind: 'modeled_depth_grid', data_mode: 'live', source: 'test model', source_record_id: 'sample',
  event_id: 'test', revision: '1', issued_at: at, run_id: 'sample-run', model_version: 'v1',
  depth_unit: 'm', vertical_reference: 'ground', temporal_statistic: 'instantaneous', crs: 'EPSG:4326',
  site: { site_id: 'test-site', point: { lat: 35.1, lon: 129.1 } },
  grid: { west: 129, south: 35, cell_width: 0.2, cell_height: 0.2,
    row_order: 'south_to_north', column_order: 'west_to_east' },
  slices: [{ valid_at: at, rows: [[0.2]] }],
};

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'forecast-source-recovery-'));
  const database = join(root, 'source.sqlite');
  const store = openForecastStore(database);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(root.startsWith(join(tmpdir(), 'forecast-source-recovery-')));
    rmSync(root, { recursive: true, force: true });
  });
  const archiveDirectory = join(root, 'original');
  const roadPath = join(root, 'road.json');
  const depthPath = join(root, 'model.json');
  writeFileSync(roadPath, JSON.stringify(page, null, 2));
  writeFileSync(depthPath, '\uFEFF' + JSON.stringify(grid, null, 2) + '\r\n');
  return { root, database, store, archiveDirectory, depthPath,
    road: (directory = archiveDirectory) => store.importRoadObservations({
      inputPath: roadPath, archiveDirectory: directory, collectedAt: at }),
    depth: () => importDepthFile(store, { inputPath: depthPath, archiveDirectory }),
    backup: join(root, 'backup'), restore: join(root, 'restore') };
}

test('road captures with the same hash and timestamp keep their separate provenance through moving and backing up again', async t => {
  const c = setup(t);
  const first = c.road();
  const other = join(c.root, 'second archive');
  c.road(other);
  const report = await backupWeather({ database: c.database, output: c.backup });
  assert.equal(report.source_coverage.road_capture_count, 2);
  assert.equal(report.source_coverage.road_file_count, 1);
  assert.equal(report.receipt_count, 0);
  renameSync(c.archiveDirectory, join(c.root, 'offline'));
  renameSync(other, join(c.root, 'offline2'));
  const moved = join(c.root, 'moved-backup');
  renameSync(c.backup, moved);
  await restoreWeather({ from: moved, output: c.restore });
  await backupWeather({ database: join(c.restore, 'forecast.sqlite'), output: c.backup });
  const final = join(c.root, 'second-restore');
  await restoreWeather({ from: c.backup, output: final });
  const store = openForecastStore(join(final, 'forecast.sqlite'), { readOnly: true });
  try {
    const evidence = store.readRoadObservations(row.siteCode, row.obsrTime).revisions[0].evidence;
    assert.equal(evidence.length, 2);
    for (const record of evidence) {
      assert.equal(record.source, join(final, 'collections', first.input_artifacts[0].sha256 + '.json'));
      assert.deepEqual(readFileSync(record.source), readFileSync(join(c.root, 'road.json')));
    }
  } finally { store.close(); }
});

test('depth file alone restores the original bytes, normalized run, and verified source inventory', async t => {
  const c = setup(t);
  const depth = c.depth();
  const backed = await backupWeather({ database: c.database, output: c.backup });
  assert.equal(backed.source_coverage.depth_file_count, 1);
  assert.equal(backed.source_coverage.depth_file_link_count, 1);
  renameSync(c.archiveDirectory, join(c.root, 'offline'));
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.equal(restored.db_sha256, backed.db_sha256);
  assert.deepEqual(readFileSync(join(c.restore, 'collections', depth.file_artifact.sha256 + '.json')), readFileSync(c.depthPath));
  const restoredStore = openForecastStore(join(c.restore, 'forecast.sqlite'), { readOnly: true });
  try {
    const [artifact] = restoredStore.readDepthFiles(depth.run_id).file_artifacts;
    assert.equal(artifact.source, join(c.restore, 'collections', depth.file_artifact.sha256 + '.json'));
    assert.deepEqual(readFileSync(artifact.source), readFileSync(c.depthPath));
  } finally { restoredStore.close(); }
  const manifestPath = join(c.backup, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  manifest.sources = [];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(restoreWeather({ from: c.backup, output: join(c.root, 'dropped') }), /manifest/);
});

test('mixed bundles verify selected weather receipts, every road capture and depth bytes after original archive removal', async t => {
  const c = setup(t);
  c.road();
  const depth = c.depth();
  const inputPath = join(c.root, 'no-weather.json');
  const receiptPath = join(c.root, 'weather.receipt.json');
  writeFileSync(inputPath, JSON.stringify({ status: 'no_data', operation: 'getUltraSrtNcst',
    requested_cycle: { base_date: '20261127', base_time: '1600' },
    records: [], issued_at: null, cycles_back: null, age_minutes: null }));
  importWeatherCollection(c.store, { inputPath, archiveDirectory: c.archiveDirectory, receiptPath });
  const options = { database: c.database, receipts: [receiptPath], archiveDirectory: c.archiveDirectory };
  const backed = await backupWeather({ ...options, output: c.backup });
  assert.equal(backed.receipt_count, 1);
  assert.deepEqual(backed.source_coverage, { bundle_version: 2, weather_scope: 'selected_receipts',
    weather_db_inputs_without_receipt: 0, road_capture_count: 1, road_file_count: 1,
    depth_file_link_count: 1, depth_file_count: 1, unlinked_depth_runs: [] });
  renameSync(c.archiveDirectory, join(c.root, 'offline'));
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.deepEqual(restored.source_coverage, backed.source_coverage);
  const bytes = join(c.backup, 'collections', depth.file_artifact.sha256 + '.json');
  writeFileSync(bytes, 'changed source');
  await assert.rejects(restoreWeather({ from: c.backup, output: join(c.root, 'corrupt') }), /SHA-256 mismatch/);
  assert.equal(existsSync(join(c.root, 'corrupt', 'manifest.json')), false);
});

test('missing registered road bytes, altered DB rows, or an older model with no original evidence block a successful backup', async t => {
  const c = setup(t);
  c.road();
  renameSync(c.archiveDirectory, join(c.root, 'offline'));
  await assert.rejects(backupWeather({ database: c.database, output: c.backup }), /Missing original source/);
  renameSync(join(c.root, 'offline'), c.archiveDirectory);
  const db = new DatabaseSync(c.database);
  try { db.exec("UPDATE road_observations SET payload_json='{}'"); } finally { db.close(); }
  await assert.rejects(backupWeather({ database: c.database, output: join(c.root, 'diverged') }), /Road capture row differs/);
  c.store.ingestModeledDepthGrid(grid);
  await assert.rejects(backupWeather({ database: c.database, output: join(c.root, 'legacy') }), /Missing original depth evidence.*link-depth-file/);
  for (const folder of [c.backup, join(c.root, 'diverged'), join(c.root, 'legacy')]) {
    assert.equal(existsSync(join(folder, 'manifest.json')), false);
  }
});

test('object-only modeled grid can be restored with its named provenance gap only on explicit request', async t => {
  const c = setup(t);
  const model = importModeledDepthGrid(c.store, grid);
  const missing = [{ run_id: model.run_id, input_id: model.input_id }];
  await assert.rejects(backupWeather({ database: c.database, output: join(c.root, 'default') }), /Missing original depth evidence/);
  const partial = await backupWeather({ database: c.database, allowUnlinkedDepth: true, output: c.backup });
  assert.equal(partial.status, 'partial');
  assert.deepEqual(JSON.parse(JSON.stringify(partial.source_coverage.unlinked_depth_runs)), missing);
  assert.equal(partial.source_coverage.depth_file_count, 0);
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.equal(restored.status, 'partial');
  const db = openForecastStore(join(c.restore, 'forecast.sqlite'), { readOnly: true });
  try {
    assert.deepEqual(db.readInput(model.input_id), c.store.readInput(model.input_id));
    assert.equal(db.inspectRun(model.run_id).state, 'published');
    assert.deepEqual(db.readDepthFiles(model.run_id).file_artifacts, []);
  } finally { db.close(); }
  c.road();
  await backupWeather({ database: c.database, allowUnlinkedDepth: true, output: join(c.root, 'mixed-partial') });
});

test('opt-in for unlinked model records never excuses a missing registered file', async t => {
  const c = setup(t);
  c.depth();
  renameSync(c.archiveDirectory, join(c.root, 'offline'));
  await assert.rejects(backupWeather({ database: c.database, allowUnlinkedDepth: true, output: c.backup }), /Missing original source/);
  assert.equal(existsSync(join(c.backup, 'manifest.json')), false);
});

test('a failed archive of equivalent model bytes leaves the earlier evidence recoverable', async t => {
  const c = setup(t);
  const original = c.depth();
  const evidence = c.store.readDepthFiles(grid.run_id);
  const bytes = readFileSync(c.depthPath);
  writeFileSync(c.depthPath, JSON.stringify(grid));
  assert.throws(() => importDepthFile(c.store, { inputPath: c.depthPath, archiveDirectory: c.depthPath }),
    { code: 'SERVICE_UNAVAILABLE' });
  assert.deepEqual(c.store.readDepthFiles(grid.run_id), evidence);
  assert.deepEqual(readFileSync(original.file_artifact.source), bytes);
  const backup = await backupWeather({ database: c.database, output: c.backup });
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.equal(backup.source_coverage.depth_file_count, 1);
  assert.equal(restored.status, 'verified');
  assert.deepEqual(readFileSync(join(c.restore, 'collections', original.file_artifact.sha256 + '.json')), bytes);
  const second = c.depth();
  assert.notEqual(second.file_artifact.sha256, original.file_artifact.sha256);
  assert.deepEqual(c.store.readDepthFiles(grid.run_id).file_artifacts.map(file => file.sha256),
    [original.file_artifact.sha256, second.file_artifact.sha256].sort());
});

test('historical links and backups reject published frames that cannot be reproduced from the grid', async t => {
  const later = '2026-11-27T09:00:00Z';
  const extra = '2026-11-27T10:00:00Z';
  const corruptions = {
    'depth': `UPDATE frames SET frame_json=json_set(frame_json,'$.depth_m',0.7) WHERE valid_at='${at}'`,
    'polygon': `UPDATE frames SET frame_json=json_set(frame_json,'$.extent.features[0].geometry.coordinates[0][1][0]',128)
      WHERE valid_at='${at}'`,
    'unavailable reason': `UPDATE frames SET frame_json=json_set(frame_json,'$.reason','another reason') WHERE valid_at='${later}'`,
    'payload time': `UPDATE frames SET frame_json=json_set(frame_json,'$.valid_at','${extra}') WHERE valid_at='${later}'`,
    'missing frame': `DELETE FROM frames WHERE valid_at='${later}'`,
    'extra frame': `INSERT INTO expected_frames SELECT run_id,location_id,data_mode,'${extra}' FROM expected_frames WHERE valid_at='${at}';
      INSERT INTO frames SELECT run_id,location_id,'${extra}',json_set(frame_json,'$.valid_at','${extra}') FROM frames WHERE valid_at='${at}'`,
    'extra declared time': `INSERT INTO expected_frames SELECT run_id,location_id,data_mode,'${extra}' FROM expected_frames WHERE valid_at='${at}'`,
    'different site at same time': `INSERT INTO locations SELECT 'other',data_mode,json_set(definition_json,'$.location_id','other') FROM locations;
      INSERT INTO expected_frames SELECT run_id,'other',data_mode,valid_at FROM expected_frames WHERE valid_at='${at}';
      UPDATE frames SET location_id='other' WHERE valid_at='${at}';
      DELETE FROM expected_frames WHERE location_id='test-site' AND valid_at='${at}'`,
    'different point': "UPDATE locations SET definition_json=json_set(definition_json,'$.point.lon',129.15)",
  };
  for (const [label, sql] of Object.entries(corruptions)) {
    await t.test(label, async t => {
      const c = setup(t);
      writeFileSync(c.depthPath, JSON.stringify({ ...grid, slices: [...grid.slices, { valid_at: later, rows: [[null]] }] }));
      const original = c.depth();
      const receiptPath = join(c.root, 'old.receipt.json');
      writeFileSync(receiptPath, JSON.stringify(original));
      const db = new DatabaseSync(c.database);
      try {
        db.exec(sql);
        // Recreate the state of an older run that still needs its first file link.
        db.exec('ALTER TABLE modeled_depth_files RENAME TO original_links');
        const archiveDirectory = join(c.root, 'historical');
        assert.throws(() => importDepthFile(c.store, { inputPath: c.depthPath, receiptPath, archiveDirectory }),
          { code: 'CONFLICT' });
        assert.equal(existsSync(archiveDirectory), false);
        assert.deepEqual(c.store.readDepthFiles(grid.run_id).file_artifacts, []);
        db.exec('ALTER TABLE original_links RENAME TO modeled_depth_files');
      } finally { db.close(); }
      await assert.rejects(backupWeather({ database: c.database, output: c.backup }), { code: 'CONFLICT' });
      assert.equal(existsSync(join(c.backup, 'manifest.json')), false);
    });
  }
});

test('restoring a checksummed snapshot with changed published depth fails frame verification', async t => {
  const c = setup(t);
  c.depth();
  await backupWeather({ database: c.database, output: c.backup });
  const snapshot = join(c.backup, 'forecast.sqlite');
  const db = new DatabaseSync(snapshot);
  try { db.exec("UPDATE frames SET frame_json=json_set(frame_json,'$.depth_m',0.7)"); }
  finally { db.close(); }
  const manifestPath = join(c.backup, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  manifest.db_sha256 = createHash('sha256').update(readFileSync(snapshot)).digest('hex');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(restoreWeather({ from: c.backup, output: c.restore }), { code: 'CONFLICT' });
  assert.equal(existsSync(join(c.restore, 'manifest.json')), false);
});
