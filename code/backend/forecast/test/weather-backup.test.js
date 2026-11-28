import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { collectKmaWeather } from '../../api/kma-weather.js';
import { backupWeather, restoreWeather } from '../scripts/weather-backup.js';
import { openForecastStore } from '../src/store.js';
import { importWeatherCollection } from '../src/weather.js';
import { auditWeatherImport } from '../src/weather-audit.js';

async function setup(t) {
  const parent = mkdtempSync(join(tmpdir(), 'forecast-backup-test-'));
  const database = join(parent, 'source.sqlite');
  const store = openForecastStore(database);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(parent)), resolve(tmpdir()));
    assert.ok(parent.startsWith(join(tmpdir(), 'forecast-backup-test-')));
    rmSync(parent, { recursive: true, force: true });
  });
  const archiveDirectory = join(parent, 'original-collections');
  const receiptPath = join(parent, 'original.receipt.json');
  const inputPath = join(parent, 'collection.json');
  const collection = await collectKmaWeather({ operation: 'getUltraSrtNcst', serviceKey: 'test-only',
    site: { area_id: 'backup-test', point: { lat: 35.16094, lon: 129.1672 }, grid: { nx: 99, ny: 75 } },
    now: new Date('2026-11-27T07:50:00Z'), fetchImpl: async () => Response.json({ response: {
      header: { resultCode: '00' }, body: { pageNo: 1, numOfRows: 1000, totalCount: 1,
        items: { item: [{ baseDate: '20261127', baseTime: '1600', nx: 99, ny: 75, category: 'RN1', obsrValue: '0' }] } },
    } }),
  });
  writeFileSync(inputPath, JSON.stringify(collection));
  const receipt = importWeatherCollection(store, { archiveDirectory, inputPath });
  // The historical path is intentionally unreachable even during backup.
  receipt.input_artifacts[0].source = join(parent, 'unmounted', 'unavailable.json');
  writeFileSync(receiptPath, '\ufeff' + JSON.stringify(receipt));
  assert.ok(statSync(database + '-wal').size > 0);
  return { parent, database, archiveDirectory, receiptPath,
    backup: join(parent, 'backup'), restore: join(parent, 'restore') };
}

test('recovers committed WAL rows at a new path without the original archive or rewriting historical receipt bytes', async t => {
  const c = await setup(t);
  const original = readFileSync(c.receiptPath);
  const backup = await backupWeather({ ...c, receipts: [c.receiptPath], output: c.backup });
  assert.equal(backup.quick_check, 'ok');
  assert.equal(backup.foreign_key_violations, 0);
  renameSync(c.archiveDirectory, join(c.parent, 'offline-archive'));
  renameSync(c.receiptPath, join(c.parent, 'offline-receipt'));
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.equal(restored.db_sha256, backup.db_sha256);
  assert.equal(restored.unique_input_count, 1);
  assert.equal(restored.collections[0].zero_count, 1);
  const manifest = JSON.parse(readFileSync(join(c.restore, 'manifest.json')));
  const receiptPath = join(c.restore, 'receipts', manifest.receipts[0].receipt_sha256 + '.json');
  assert.deepEqual(readFileSync(receiptPath), original);
  const db = openForecastStore(join(c.restore, 'forecast.sqlite'), { readOnly: true });
  try {
    const audit = auditWeatherImport(db, { receiptPath });
    assert.equal(audit.input_artifacts[0].source, join(c.restore, 'collections', manifest.receipts[0].source_sha256 + '.json'));
  } finally { db.close(); }
  await assert.rejects(restoreWeather({ from: c.backup, output: c.restore }), { code: 'EEXIST' });
});

test('refuses corrupted source bytes and manifest paths outside the bundle; failed output has no manifest', async t => {
  const c = await setup(t);
  await backupWeather({ ...c, receipts: [c.receiptPath], output: c.backup });
  const manifestPath = join(c.backup, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  writeFileSync(join(c.backup, 'collections', manifest.receipts[0].source_sha256 + '.json'), '{}');
  await assert.rejects(restoreWeather({ from: c.backup, output: c.restore }), /SHA-256 mismatch/);
  assert.equal(existsSync(join(c.restore, 'manifest.json')), false);
  manifest.receipts[0].receipt_sha256 = '../original.receipt';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const outside = join(c.parent, 'invalid-manifest-output');
  await assert.rejects(restoreWeather({ from: c.backup, output: outside }), /Invalid SHA-256/);
  assert.equal(existsSync(outside), false);
});

test('selecting the same receipt bytes at multiple paths counts them once, and repeated manifest entries are invalid', async t => {
  const c = await setup(t);
  const duplicatePath = join(c.parent, 'receipt-copy.json');
  writeFileSync(duplicatePath, readFileSync(c.receiptPath));
  const backup = await backupWeather({ ...c, receipts: [c.receiptPath, duplicatePath, c.receiptPath], output: c.backup });
  assert.equal(backup.receipt_count, 1);
  assert.equal(backup.record_count, 1);
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.equal(restored.receipt_count, 1);
  assert.equal(restored.unique_input_count, 1);
  const manifestPath = join(c.backup, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath));
  assert.equal(manifest.receipts.length, 1);
  const duplicate = { ...manifest.receipts[0] };
  manifest.receipts.push(duplicate);
  const badOutput = join(c.parent, 'duplicate-manifest-output');
  for (const sourceHash of [duplicate.source_sha256, '0'.repeat(64)]) {
    duplicate.source_sha256 = sourceHash;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    await assert.rejects(restoreWeather({ from: c.backup, output: badOutput }), /Duplicate receipt/);
    assert.equal(existsSync(badOutput), false);
  }
});

test('a zero-record receipt still verifies required DB tables, columns and foreign keys on backup and restore', async t => {
  const c = await setup(t);
  const receiptPath = join(c.parent, 'no-data.receipt.json');
  const inputPath = join(c.parent, 'no-data.json');
  writeFileSync(inputPath, JSON.stringify({ status: 'no_data', operation: 'getUltraSrtNcst',
    requested_cycle: { base_date: '20261127', base_time: '1600' },
    records: [], issued_at: null, cycles_back: null, age_minutes: null }));
  const store = openForecastStore(c.database);
  try { importWeatherCollection(store, { inputPath, archiveDirectory: c.archiveDirectory, receiptPath }); }
  finally { store.close(); }
  const backup = await backupWeather({ ...c, receipts: [receiptPath], output: c.backup });
  assert.equal(backup.unique_input_count, 0);
  const schema = readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8');
  const variants = [
    'PRAGMA user_version=1;',
    schema.replaceAll('payload_json', 'other_payload'),
    schema.replace('input_id INTEGER NOT NULL REFERENCES normalized_inputs(id)', 'input_id INTEGER NOT NULL'),
  ];
  for (const [index, ddl] of variants.entries()) {
    const database = join(c.parent, `wrong-${index}.sqlite`);
    const output = join(c.parent, `wrong-backup-${index}`);
    const wrong = new DatabaseSync(database);
    try {
      wrong.exec(ddl);
      assert.equal(wrong.prepare('PRAGMA user_version').get().user_version, 1);
      assert.equal(wrong.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.equal(wrong.prepare('PRAGMA foreign_key_check').get(), undefined);
    } finally { wrong.close(); }
    await assert.rejects(backupWeather({ ...c, database, receipts: [receiptPath], output }), /Forecast schema mismatch/);
    assert.equal(existsSync(join(output, 'manifest.json')), false);
    const manifestPath = join(c.backup, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath));
    manifest.db_sha256 = createHash('sha256').update(readFileSync(database)).digest('hex');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    copyFileSync(database, join(c.backup, 'forecast.sqlite'));
    const restored = join(c.parent, `wrong-restore-${index}`);
    await assert.rejects(restoreWeather({ from: c.backup, output: restored }), /Forecast schema mismatch/);
    assert.equal(existsSync(join(restored, 'manifest.json')), false);
  }
});

test('restores a version 1 weather bundle with its original DB bytes and reports its historical source scope', async t => {
  const c = await setup(t);
  await backupWeather({ ...c, receipts: [c.receiptPath], output: c.backup });
  const legacyDb = join(c.parent, 'v1.sqlite');
  const db = new DatabaseSync(c.database, { readOnly: true });
  try { db.prepare('VACUUM INTO ?').run(legacyDb); } finally { db.close(); }
  copyFileSync(legacyDb, join(c.backup, 'forecast.sqlite'));
  const path = join(c.backup, 'manifest.json');
  const { receipts } = JSON.parse(readFileSync(path));
  const manifest = { version: 1, receipts, db_sha256: createHash('sha256').update(readFileSync(legacyDb)).digest('hex') };
  writeFileSync(path, JSON.stringify(manifest));
  renameSync(c.archiveDirectory, join(c.parent, 'offline-v1'));
  const restored = await restoreWeather({ from: c.backup, output: c.restore });
  assert.equal(restored.db_sha256, manifest.db_sha256);
  assert.equal(restored.unique_input_count, 1);
  assert.equal(restored.source_coverage.bundle_version, 1);
  assert.equal(restored.source_coverage.road_capture_count, null);
  assert.equal(restored.source_coverage.depth_file_count, null);
});
