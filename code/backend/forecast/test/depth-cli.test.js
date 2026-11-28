import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openForecastStore } from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const common = {
  data_mode: 'live', event_id: 'test-event', source: 'test agency', revision: 'test-revision',
  crs: 'EPSG:4326', depth_unit: 'm', vertical_reference: 'ground', temporal_statistic: 'instantaneous',
  site: { site_id: 'test-site', point: { lat: 35.1, lon: 129.1 } },
};
const instant = '2026-11-27T10:00:00Z';
const model = {
  ...common, kind: 'modeled_depth_grid', source_record_id: 'test-model', model_version: 'test/1',
  run_id: 'test-run', issued_at: instant, grid: { west: 129, south: 35, cell_width: 0.2, cell_height: 0.2,
    row_order: 'south_to_north', column_order: 'west_to_east' },
  slices: [{ valid_at: instant, rows: [[0.5]] }],
};
const observations = {
  ...common, kind: 'observed_point_depth', source_record_id: 'test-sensor', records: [{ observed_at: instant, depth_m: 0.25 }],
};

function workspace(t) {
  const directory = mkdtempSync(join(tmpdir(), 'forecast-depth-cli-'));
  t.after(() => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'forecast-depth-cli-')));
    rmSync(directory, { recursive: true, force: true });
  });
  const db = join(directory, 'verification.sqlite');
  const input = join(directory, 'model.json');
  const readings = join(directory, 'observed.json');
  const archive = join(directory, 'archive');
  writeFileSync(input, JSON.stringify(model, null, 2) + '\n');
  writeFileSync(readings, JSON.stringify(observations));
  return { db, input, readings, archive,
    importArgs: ['import-depth', '--db', db, '--input', input, '--archive-dir', archive],
    checkArgs: ['check-depth', '--db', db, '--run-id', model.run_id, '--site-id', common.site.site_id, '--input', readings],
  };
}

function execute(args, expectedCode = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, expectedCode, result.stderr);
  if (expectedCode === 0) return JSON.parse(result.stdout);
  assert.equal(result.stdout, '');
  const error = result.stderr.split(/\r?\n/).find(line => line.startsWith('{'));
  assert.ok(error, result.stderr);
  return JSON.parse(error).error.code;
}

test('import and read-only validation use the same disk run and preserve the original bytes', (t) => {
  const files = workspace(t);
  assert.equal(execute(files.checkArgs, 1), 'SERVICE_UNAVAILABLE');
  assert.equal(existsSync(files.db), false);
  const result = execute(files.importArgs);
  const bytes = readFileSync(files.input);
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(result.run_id, model.run_id);
  assert.equal(result.frame_count, 1);
  assert.deepEqual(result.file_artifact, { source: join(files.archive, hash + '.json'), sha256: hash });
  assert.deepEqual(readFileSync(result.file_artifact.source), bytes);
  assert.deepEqual(execute(files.importArgs), result);
  const query = ['query-depth-files', '--db', files.db, '--run-id', model.run_id];
  assert.deepEqual(execute(query).file_artifacts, [{ input_id: result.input_id, ...result.file_artifact }]);
  writeFileSync(files.input, JSON.stringify(model));
  const reformatted = execute(files.importArgs);
  assert.notEqual(reformatted.file_artifact.sha256, hash);
  assert.deepEqual(execute(query).file_artifacts.map(row => row.sha256), [hash, reformatted.file_artifact.sha256].sort());
  const report = execute(files.checkArgs);
  assert.equal(report.run_id, model.run_id);
  assert.equal(report.counts.point_pairs, 1);
  assert.equal(report.counts.positive_point_pairs, 1);
  assert.equal(report.mae_m, 0.25);
  assert.equal(report.rmse_m, 0.25);
});

test('a failed archive write can resume after commit; a corrupted existing archive is preserved', (t) => {
  const files = workspace(t);
  const blocked = [...files.importArgs.slice(0, -1), files.input];
  assert.equal(execute(blocked, 1), 'SERVICE_UNAVAILABLE');
  assert.equal(execute(files.checkArgs).counts.point_pairs, 1);
  const query = ['query-depth-files', '--db', files.db, '--run-id', model.run_id];
  const pending = execute(query).file_artifacts;
  assert.equal(pending.length, 1);
  assert.equal(existsSync(pending[0].source), false);
  const repaired = execute(files.importArgs);
  assert.equal(repaired.frame_count, 1);
  assert.equal(pending[0].sha256, repaired.file_artifact.sha256);
  assert.equal(execute(blocked, 1), 'SERVICE_UNAVAILABLE');
  assert.equal(execute(query).file_artifacts[0].source, repaired.file_artifact.source);
  writeFileSync(repaired.file_artifact.source, 'changed archive');
  assert.equal(execute(files.importArgs, 1), 'CONFLICT');
  assert.equal(readFileSync(repaired.file_artifact.source, 'utf8'), 'changed archive');
});

test('links historical bytes only to the original published input, run and target', (t) => {
  const files = workspace(t);
  const receiptPath = join(dirname(files.input), 'old.receipt.json');
  const link = ['link-depth-file', '--db', files.db, '--input', files.input, '--archive-dir', files.archive, '--receipt', receiptPath];
  const query = ['query-depth-files', '--db', files.db, '--run-id', model.run_id];
  assert.equal(execute(link, 1), 'SERVICE_UNAVAILABLE');
  assert.equal(existsSync(files.db), false);
  const store = openForecastStore(files.db);
  let original;
  try { original = store.ingestModeledDepthGrid(model); }
  finally { store.close(); }
  const bytes = readFileSync(files.input);
  const digest = data => createHash('sha256').update(data).digest('hex');
  const receipt = { ...original, file_artifact: { source: join(dirname(files.archive), 'previous-archive', digest(bytes) + '.json'), sha256: digest(bytes) } };
  const writeReceipt = value => writeFileSync(receiptPath, JSON.stringify(value));
  writeReceipt(receipt);
  assert.equal(execute(files.importArgs, 1), 'CONFLICT');
  assert.deepEqual(execute(query).file_artifacts, []);
  const variants = [
    [JSON.stringify(model), receipt], // Equivalent JSON cannot substitute for the old bytes.
    [bytes, { ...receipt, input_id: original.input_id + 1 }],
    [bytes, { ...receipt, frame_count: original.frame_count + 1 }],
  ];
  for (const content of [
    { ...model, run_id: 'unknown-run' },
    { ...model, site: { ...model.site, point: { lat: 35.11, lon: 129.1 } } },
    { ...model, site: { ...model.site, site_id: 'different-site' } },
    { ...model, slices: [{ valid_at: instant, rows: [[0.1]] }] },
  ]) {
    const data = JSON.stringify(content);
    variants.push([data, { ...receipt, run_id: content.run_id, file_artifact: { ...receipt.file_artifact, sha256: digest(data) } }]);
  }
  for (const [data, candidate] of variants) {
    writeFileSync(files.input, data);
    writeReceipt(candidate);
    assert.equal(execute(link, 1), 'CONFLICT');
    assert.equal(existsSync(files.archive), false);
    assert.deepEqual(execute(query).file_artifacts, []);
  }
  writeFileSync(files.input, bytes);
  writeReceipt(receipt);
  const linked = execute(link);
  assert.deepEqual(execute(link), linked);
  assert.equal(linked.file_artifact.sha256, receipt.file_artifact.sha256);
  assert.deepEqual(readFileSync(linked.file_artifact.source), bytes);
  assert.deepEqual(execute(query).file_artifacts, [{ input_id: original.input_id, ...linked.file_artifact }]);
  const checked = openForecastStore(files.db, { readOnly: true });
  try { assert.equal(checked.inspectRun('unknown-run'), null); }
  finally { checked.close(); }
});

test('check-depth accepts a surveyed event maximum through the same read-only CLI', (t) => {
  const files = workspace(t);
  const end = '2026-11-27T11:00:00Z';
  writeFileSync(files.input, JSON.stringify({ ...model, slices: [...model.slices, { valid_at: end, rows: [[0.75]] }] }));
  writeFileSync(files.readings, JSON.stringify({
    ...common, kind: 'surveyed_peak_depth', temporal_statistic: 'event_maximum', source_record_id: 'test-survey',
    window_start: instant, window_end: end, peak_depth_m: 1,
  }));
  execute(files.importArgs);
  const result = execute(files.checkArgs);
  assert.equal(result.sampled_peak_at, end);
  assert.equal(result.sampled_peak_minus_survey_m, -0.25);
  assert.equal(result.counts.window_frames, 2);
  assert.equal('mae_m' in result, false);
});

test('a malformed bundle or unknown field never enters the raw archive', (t) => {
  const files = workspace(t);
  for (const content of [Buffer.from([0xff]), Buffer.from('{'), Buffer.from(JSON.stringify({ ...model, extra: 'unexpected' }))]) {
    writeFileSync(files.input, content);
    assert.equal(execute(files.importArgs, 1), 'INVALID_INPUT');
    assert.equal(existsSync(files.archive), false);
    assert.equal(execute(files.checkArgs, 1), 'INVALID_INPUT');
  }
});
