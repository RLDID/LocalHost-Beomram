import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { openForecastStore } from '../src/store.js';
import { importWeatherCollection } from '../src/weather.js';
import { auditWeatherImport } from '../src/weather-audit.js';
import { ForecastStorageError } from '../src/errors.js';
import { collectKmaWeather } from '../../api/kma-weather.js';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-weather-audit-'));
  const dbPath = join(directory, 'inputs.sqlite');
  const store = openForecastStore(dbPath);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'beomram-weather-audit-')));
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, dbPath, store, inputPath: join(directory, 'weather.json'),
    archiveDirectory: join(directory, 'archive'), receiptPath: join(directory, 'receipt.json') };
}

async function collection(operation = 'getUltraSrtFcst') {
  return collectKmaWeather({ operation, serviceKey: 'test-only-not-a-credential',
    site: { area_id: 'audit-site', point: { lat: 35.16094, lon: 129.1672 }, grid: { nx: 99, ny: 75 } },
    now: new Date('2026-11-27T07:50:00Z'),
    fetchImpl: async (input) => {
      const url = new URL(input);
      const observed = operation === 'getUltraSrtNcst';
      const items = (observed ? ['0'] : ['0', '1mm 미만', '2.5']).map((raw, index) => ({
        baseDate: '20261127', baseTime: observed ? '1600' : operation === 'getVilageFcst' ? '1400' : '1630',
        nx: 99, ny: 75, category: operation === 'getVilageFcst' ? 'PCP' : 'RN1',
        ...(observed ? { obsrValue: raw } : { fcstDate: '20261127', fcstTime: `${17 + index}00`, fcstValue: raw }),
      }));
      return Response.json({ response: { header: { resultCode: '00' }, body: {
        pageNo: Number(url.searchParams.get('pageNo')), numOfRows: Number(url.searchParams.get('numOfRows')),
        totalCount: items.length, items: { item: items },
      } } });
    },
  });
}

function saveReceipt(context, receipt, bom = false) {
  writeFileSync(context.receiptPath, `${bom ? '\ufeff' : ''}${JSON.stringify(receipt)}`);
}

function importCollection(context, value, bom = false) {
  writeFileSync(context.inputPath, `${bom ? '\ufeff' : ''}${JSON.stringify(value)}`);
  const receipt = importWeatherCollection(context.store, {
    inputPath: context.inputPath, archiveDirectory: context.archiveDirectory,
  });
  saveReceipt(context, receipt, bom);
  return receipt;
}

function replaceArtifact(context, receipt, bytes) {
  // A different hash permits testing collection validation independently from
  // the deliberate byte-tampering test below.
  writeFileSync(receipt.input_artifacts[0].source, bytes);
  receipt.input_artifacts[0].sha256 = createHash('sha256').update(bytes).digest('hex');
  saveReceipt(context, receipt);
}

test('audits an actual collector import through a read-only DB and preserves zero, missing and positive rainfall', async (t) => {
  const context = setup(t);
  const value = await collection();
  const receipt = importCollection(context, value, true);
  const sourceBefore = readFileSync(receipt.input_artifacts[0].source);
  const receiptBefore = readFileSync(context.receiptPath);
  const reader = openForecastStore(context.dbPath, { readOnly: true });
  let result;
  try { result = auditWeatherImport(reader, context); }
  finally { reader.close(); }
  assert.deepEqual(result, {
    status: 'verified', collection_status: 'ok', operation: value.operation,
    requested_cycle: value.requested_cycle, issued_at: '2026-11-27T07:30:00Z',
    collected_at: '2026-11-27T07:50:00Z', valid_from: '2026-11-27T08:00:00Z', valid_to: '2026-11-27T10:00:00Z',
    site: { area_id: 'audit-site', point: { lat: 35.16094, lon: 129.1672 }, grid: { nx: 99, ny: 75 } },
    record_count: 3, zero_count: 1, positive_count: 1, missing_count: 1,
    input_ids: receipt.input_ids, input_artifacts: receipt.input_artifacts, retained_collection_time_count: 0,
  });
  assert.deepEqual(readFileSync(receipt.input_artifacts[0].source), sourceBefore);
  assert.deepEqual(readFileSync(context.receiptPath), receiptBefore);
  assert.equal(context.store.readInput(4), null);
});

test('accepts observation and village forecasts without treating all operations as one release', async (t) => {
  const context = setup(t);
  for (const operation of ['getUltraSrtNcst', 'getVilageFcst']) {
    const value = await collection(operation);
    importCollection(context, value);
    const result = auditWeatherImport(context.store, context);
    assert.equal(result.operation, operation);
    assert.equal(result.record_count, value.records.length);
    assert.equal(result.issued_at, value.issued_at);
  }
});

test('accepts normalized UTC precision and preserves a different returned release than the requested cycle', async (t) => {
  const context = setup(t);
  const value = await collection();
  value.requested_cycle.base_time = '1700';
  value.issued_at = value.issued_at.replace('Z', '.000Z');
  for (const entry of value.records) {
    entry.record.issued_at = entry.record.issued_at.replace('Z', '.000Z');
    entry.record.valid_at = entry.record.valid_at.replace('Z', '.000Z');
    entry.record.collected_at = entry.record.collected_at.replace('Z', '.000Z');
    const url = new URL(entry.provenance.requery_url);
    url.searchParams.set('base_time', '1700');
    entry.provenance.requery_url = url.href;
  }
  importCollection(context, value);
  const result = auditWeatherImport(context.store, context);
  assert.equal(result.requested_cycle.base_time, '1700');
  assert.equal(result.issued_at, '2026-11-27T07:30:00Z');
  assert.equal(result.collected_at, '2026-11-27T07:50:00Z');
  assert.equal(result.retained_collection_time_count, 0);
});

test('allows repeated source records and reports first collection timestamps retained by idempotent imports', async (t) => {
  const context = setup(t);
  const value = await collection();
  value.records.splice(1, 0, structuredClone(value.records[0]));
  const first = importCollection(context, value);
  assert.equal(first.record_count, 4);
  assert.equal(first.input_ids.length, 3);
  assert.equal(auditWeatherImport(context.store, context).zero_count, 2);
  for (const entry of value.records) entry.record.collected_at = '2026-11-27T07:51:00Z';
  value.age_minutes += 1;
  const retry = importCollection(context, value);
  const result = auditWeatherImport(context.store, context);
  assert.deepEqual(retry.input_ids, first.input_ids);
  assert.equal(retry.inserted_count, 0);
  assert.equal(result.collected_at, '2026-11-27T07:51:00Z');
  assert.equal(result.retained_collection_time_count, 4);
  assert.equal(context.store.readInput(first.input_ids[0]).collected_at, '2026-11-27T07:50:00Z');
});

test('audits no_data as an empty collection without inventing a site, timestamp or rainfall', (t) => {
  const context = setup(t);
  const value = { status: 'no_data', operation: 'getUltraSrtFcst',
    requested_cycle: { base_date: '20261127', base_time: '1630' },
    issued_at: null, cycles_back: null, age_minutes: null, records: [] };
  const receipt = importCollection(context, value);
  const result = auditWeatherImport({ readInput() { assert.fail('Empty collections must not read DB inputs.'); } }, context);
  assert.deepEqual(result, { status: 'verified', collection_status: 'no_data', operation: value.operation,
    requested_cycle: value.requested_cycle, issued_at: null, collected_at: null, valid_from: null, valid_to: null,
    site: null, record_count: 0, zero_count: 0, positive_count: 0, missing_count: 0,
    input_ids: [], input_artifacts: receipt.input_artifacts, retained_collection_time_count: 0 });
  assert.equal(context.store.readInput(1), null);
});

test('rejects malformed receipt counts, flags, mappings and artifacts before trusting IDs', async (t) => {
  const context = setup(t);
  const original = importCollection(context, await collection());
  const mutations = [
    (r) => { r.status = 'no_data'; },
    (r) => { r.record_count = 3.5; },
    (r) => { r.inserted_count = -1; },
    (r) => { r.existing_count += 1; },
    (r) => { r.records.pop(); },
    (r) => { r.records[1].record_index = 0; },
    (r) => { r.records.reverse(); },
    (r) => { r.records[0].inserted = 'true'; },
    (r) => { r.records[0].inserted = false; },
    (r) => { r.records[1].input_id = r.records[0].input_id; r.input_ids.splice(1, 1); },
    (r) => { r.input_ids.reverse(); },
    (r) => { r.input_ids.push(r.input_ids[0]); },
    (r) => { r.input_ids[0] = 0; },
    (r) => { r.input_artifacts = []; },
    (r) => { r.input_artifacts.push(r.input_artifacts[0]); },
    (r) => { r.input_artifacts[0].source = 'relative.json'; },
    (r) => { r.input_artifacts[0].sha256 = 'invalid'; },
  ];
  for (const mutate of mutations) {
    const receipt = structuredClone(original);
    mutate(receipt);
    saveReceipt(context, receipt);
    assert.throws(() => auditWeatherImport(context.store, context), { code: 'INVALID_INPUT' });
  }
});

test('detects changed source bytes and missing or incorrectly mapped DB records', async (t) => {
  const context = setup(t);
  const receipt = importCollection(context, await collection());
  const original = readFileSync(receipt.input_artifacts[0].source);
  writeFileSync(receipt.input_artifacts[0].source, Buffer.concat([original, Buffer.from('\n')]));
  assert.throws(() => auditWeatherImport(context.store, context), { code: 'CONFLICT' });
  writeFileSync(receipt.input_artifacts[0].source, original);
  const missing = structuredClone(receipt);
  missing.records[0].input_id = 999;
  missing.input_ids[0] = 999;
  saveReceipt(context, missing);
  assert.throws(() => auditWeatherImport(context.store, context), { code: 'CONFLICT' });
  const swapped = structuredClone(receipt);
  [swapped.records[0].input_id, swapped.records[1].input_id] = [swapped.records[1].input_id, swapped.records[0].input_id];
  [swapped.input_ids[0], swapped.input_ids[1]] = [swapped.input_ids[1], swapped.input_ids[0]];
  saveReceipt(context, swapped);
  assert.throws(() => auditWeatherImport(context.store, context), { code: 'CONFLICT' });
});

test('compares every normalized DB field while ignoring producer-only properties', async (t) => {
  const context = setup(t);
  const value = await collection();
  value.records[0].record.producer_note = 'discarded by ingestRain';
  importCollection(context, value);
  assert.equal(auditWeatherImport(context.store, context).status, 'verified');
  const mutations = [
    (r) => { r.data_mode = 'fixture'; }, (r) => { r.source = 'other'; },
    (r) => { r.revision = 'other'; }, (r) => { r.kind = 'observation'; },
    (r) => { r.area_id = 'other'; }, (r) => { r.point.lat += 0.01; },
    (r) => { r.issued_at = '2026-11-27T07:00:00Z'; }, (r) => { r.valid_at = '2026-11-27T11:00:00Z'; },
    (r) => { r.rain_mm = 10; }, (r) => { r.interval_min = 30; },
    (r) => { r.source_record_id = 'other'; }, (r) => { r.collected_at = 'invalid'; },
  ];
  for (const mutate of mutations) {
    const reader = { readInput(id) { const record = context.store.readInput(id); mutate(record); return record; } };
    assert.throws(() => auditWeatherImport(reader, context), { code: 'CONFLICT' });
  }
});

test('validates archived collection envelopes and receipt-to-collection coverage', async (t) => {
  const context = setup(t);
  const value = await collection();
  let receipt = importCollection(context, value);
  const originalBytes = readFileSync(receipt.input_artifacts[0].source);
  const malformed = structuredClone(value);
  malformed.records[0].provenance.requery_url += '&serviceKey=never-print-this-value';
  replaceArtifact(context, receipt, Buffer.from(JSON.stringify(malformed)));
  assert.throws(() => auditWeatherImport(context.store, context), (error) => {
    assert.equal(error.code, 'INVALID_INPUT');
    assert.ok(!error.message.includes('never-print-this-value'));
    return true;
  });
  writeFileSync(receipt.input_artifacts[0].source, originalBytes);
  receipt = importCollection(context, value);
  const shorter = structuredClone(value);
  shorter.records.pop();
  replaceArtifact(context, receipt, Buffer.from(JSON.stringify(shorter)));
  assert.throws(() => auditWeatherImport(context.store, context), { code: 'CONFLICT' });
});

test('rejects malformed JSON and non-UTF-8 receipts and archives without exposing their content', async (t) => {
  const context = setup(t);
  const receipt = importCollection(context, await collection());
  for (const bytes of [Buffer.from('{private-invalid-json'), Buffer.from([0xc3, 0x28])]) {
    writeFileSync(context.receiptPath, bytes);
    assert.throws(() => auditWeatherImport(context.store, context), (error) => {
      assert.equal(error.code, 'INVALID_INPUT');
      assert.ok(!error.message.includes('private-invalid-json'));
      return true;
    });
    replaceArtifact(context, receipt, bytes);
    assert.throws(() => auditWeatherImport(context.store, context), { code: 'INVALID_INPUT' });
  }
});

test('sanitizes missing-file and DB-access errors as storage failures', async (t) => {
  const context = setup(t);
  const receipt = importCollection(context, await collection());
  const missingPath = join(context.directory, 'private-missing-path.json');
  const assertStorage = (action) => assert.throws(action, (error) => {
    assert.equal(error.code, 'SERVICE_UNAVAILABLE');
    assert.equal(error.message, 'Forecast storage is unavailable.');
    return true;
  });
  assertStorage(() => auditWeatherImport(context.store, { receiptPath: missingPath }));
  assertStorage(() => auditWeatherImport({ readInput() { throw new Error('private-database-detail'); } }, context));
  assertStorage(() => auditWeatherImport({ readInput() { throw new ForecastStorageError(new Error('private-detail')); } }, context));
  receipt.input_artifacts[0].source = missingPath;
  saveReceipt(context, receipt);
  assertStorage(() => auditWeatherImport(context.store, context));
});
