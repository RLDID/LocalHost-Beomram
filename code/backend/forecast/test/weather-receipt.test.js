import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  importWeatherCollection, openForecastStore, ForecastConflictError, ForecastStorageError, ForecastValidationError,
} from '../src/index.js';
import { collectKmaWeather } from '../../api/kma-weather.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

async function collection(amount = '0') {
  return collectKmaWeather({
    operation: 'getUltraSrtFcst', serviceKey: 'local-test-only',
    site: { area_id: 'test-area', point: { lat: 35.16, lon: 129.16 }, grid: { nx: 99, ny: 75 } },
    now: new Date('2026-11-27T07:50:00Z'),
    fetchImpl: async (input) => {
      const url = new URL(input);
      return Response.json({ response: { header: { resultCode: '00' }, body: {
        pageNo: Number(url.searchParams.get('pageNo')), numOfRows: Number(url.searchParams.get('numOfRows')),
        totalCount: 2, items: { item: [amount, '1mm 미만'].map((fcstValue, index) => ({
          baseDate: '20261127', baseTime: '1630', nx: 99, ny: 75, category: 'RN1',
          fcstDate: '20261127', fcstTime: `${17 + index}00`, fcstValue,
        })) },
      } } });
    },
  });
}

async function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-weather-receipt-'));
  const dbPath = join(directory, 'forecast.sqlite');
  const inputPath = join(directory, 'weather input.json');
  const archiveDirectory = join(directory, 'source archive');
  const receiptPath = join(directory, 'receipt.json');
  const store = openForecastStore(dbPath);
  const value = await collection();
  writeFileSync(inputPath, JSON.stringify(value, null, 2) + '\n');
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'beomram-weather-receipt-')));
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return { directory, dbPath, inputPath, archiveDirectory, receiptPath, store, value };
}

function runCli(args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8', timeout: 15_000, windowsHide: true,
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

function success(args) {
  const result = runCli(args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function failure(args) {
  const result = runCli(args);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stdout, '');
  const line = result.stderr.split(/\r?\n/).findLast((value) => value.startsWith('{'));
  assert.ok(line, result.stderr);
  const { error } = JSON.parse(line);
  assert.equal(typeof error.code, 'string');
  assert.ok(error.code);
  return error;
}

function ingestArgs(context) {
  return ['ingest-weather', '--db', context.dbPath, '--input', context.inputPath,
    '--archive-dir', context.archiveDirectory, '--receipt', context.receiptPath];
}

test('automatic receipt persistence stores the returned result and retains the first receipt on retry', async (t) => {
  const context = await setup(t);
  const first = importWeatherCollection(context.store, context);
  const originalBytes = readFileSync(context.receiptPath);
  assert.deepEqual(JSON.parse(originalBytes.toString('utf8')), first);
  assert.equal(first.inserted_count, 2);
  assert.equal(first.existing_count, 0);
  assert.ok(first.records.every((record) => record.inserted));

  const retry = importWeatherCollection(context.store, context);
  assert.deepEqual(retry.input_ids, first.input_ids);
  assert.deepEqual(retry.input_artifacts, first.input_artifacts);
  assert.equal(retry.inserted_count, 0);
  assert.equal(retry.existing_count, 2);
  assert.ok(retry.records.every((record) => !record.inserted));
  assert.deepEqual(readFileSync(context.receiptPath), originalBytes);
  assert.equal(context.store.readInput(Math.max(...first.input_ids) + 1), null);
});

test('a different collection cannot reuse an existing receipt path or insert new inputs', async (t) => {
  const context = await setup(t);
  const first = importWeatherCollection(context.store, context);
  const originalReceipt = readFileSync(context.receiptPath);
  const originalArchive = readFileSync(first.input_artifacts[0].source);
  writeFileSync(context.inputPath, JSON.stringify(await collection('5.4mm')));

  assert.throws(() => importWeatherCollection(context.store, context), ForecastConflictError);
  assert.deepEqual(readFileSync(context.receiptPath), originalReceipt);
  assert.deepEqual(readFileSync(first.input_artifacts[0].source), originalArchive);
  assert.deepEqual(context.store.readInput(first.input_ids[0]), context.value.records[0].record);
  assert.equal(context.store.readInput(Math.max(...first.input_ids) + 1), null);
});

test('receipt path collisions preserve unrelated files, source JSON and the database', async (t) => {
  const context = await setup(t);
  const occupied = join(context.directory, 'existing-notes.txt');
  writeFileSync(occupied, 'existing project notes');
  for (const receiptPath of [occupied, context.inputPath, context.dbPath]) {
    const original = readFileSync(receiptPath);
    assert.throws(() => importWeatherCollection(context.store, { ...context, receiptPath }));
    assert.deepEqual(readFileSync(receiptPath), original);
    assert.equal(context.store.readInput(1), null);
  }
});

test('malformed existing receipt bytes are conflicts and remain unchanged without DB inserts', async (t) => {
  const context = await setup(t);
  for (const content of [Buffer.from([0xc3, 0x28]), Buffer.from('{bad'), Buffer.from('null'), Buffer.from('{}'),
    Buffer.from('{"input_artifacts":[1e400]}')]) {
    writeFileSync(context.receiptPath, content);
    assert.throws(() => importWeatherCollection(context.store, context), (error) => {
      assert.ok(error instanceof ForecastConflictError);
      assert.equal(error.code, 'CONFLICT');
      return true;
    });
    assert.deepEqual(readFileSync(context.receiptPath), content);
    assert.equal(context.store.readInput(1), null);
  }
});

test('a receipt cannot occupy the content-addressed collection archive path', async (t) => {
  const context = await setup(t);
  const content = readFileSync(context.inputPath);
  const digest = createHash('sha256').update(content).digest('hex');
  const receiptPath = join(context.archiveDirectory, `${digest}.json`);
  assert.throws(() => importWeatherCollection(context.store, { ...context, receiptPath }));
  assert.equal(context.store.readInput(1), null);
  assert.deepEqual(readFileSync(context.inputPath), content);
  // Rejection may happen before the archive is installed; if installed it must
  // still contain the original collection, never receipt JSON.
  if (existsSync(receiptPath)) assert.deepEqual(readFileSync(receiptPath), content);
});

test('a receipt write failure after DB commit can be recovered by replaying the same import', async (t) => {
  const context = await setup(t);
  const receiptDirectory = join(context.directory, 'receipts');
  mkdirSync(receiptDirectory);
  const receiptPath = join(receiptDirectory, 'saved.json');
  const originalIngest = context.store.ingestRainBatch.bind(context.store);
  context.store.ingestRainBatch = (records) => {
    const results = originalIngest(records);
    // The fault only replaces this test's empty receipt directory, after the DB
    // has committed. All source and database files remain untouched.
    assert.deepEqual(readdirSync(receiptDirectory), []);
    rmdirSync(receiptDirectory);
    writeFileSync(receiptDirectory, 'test-only blocked receipt directory');
    return results;
  };
  try {
    assert.throws(() => importWeatherCollection(context.store, { ...context, receiptPath }), ForecastStorageError);
  } finally {
    context.store.ingestRainBatch = originalIngest;
  }
  assert.deepEqual(context.store.readInput(1), context.value.records[0].record);
  assert.deepEqual(context.store.readInput(2), context.value.records[1].record);
  assert.equal(existsSync(receiptPath), false);
  assert.equal(dirname(resolve(receiptDirectory)), resolve(context.directory));
  unlinkSync(receiptDirectory);
  mkdirSync(receiptDirectory);

  const resumed = importWeatherCollection(context.store, { ...context, receiptPath });
  assert.equal(resumed.inserted_count, 0);
  assert.equal(resumed.existing_count, 2);
  assert.deepEqual(JSON.parse(readFileSync(receiptPath, 'utf8')), resumed);
  assert.equal(context.store.readInput(3), null);
});

test('the import CLI saves one receipt and audit CLI verifies it after retries', async (t) => {
  const context = await setup(t);
  const first = success(ingestArgs(context));
  assert.equal(first.inserted_count, 2);
  const originalReceipt = readFileSync(context.receiptPath);
  assert.deepEqual(JSON.parse(originalReceipt.toString('utf8')), first);
  const retry = success(ingestArgs(context));
  assert.equal(retry.inserted_count, 0);
  assert.equal(retry.existing_count, 2);
  assert.deepEqual(readFileSync(context.receiptPath), originalReceipt);

  const audit = success(['audit-weather', '--db', context.dbPath, '--receipt', context.receiptPath]);
  assert.equal(audit.status, 'verified');
  assert.deepEqual(readFileSync(context.receiptPath), originalReceipt);
  assert.deepEqual(readFileSync(first.input_artifacts[0].source), readFileSync(context.inputPath));
  assert.equal(context.store.readInput(3), null);
});

test('audit CLI never creates a database for a missing DB path', async (t) => {
  const context = await setup(t);
  importWeatherCollection(context.store, context);
  const missingDb = join(context.directory, 'does-not-exist.sqlite');
  const error = failure(['audit-weather', '--db', missingDb, '--receipt', context.receiptPath]);
  assert.equal(error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(existsSync(missingDb), false);
  assert.equal(existsSync(`${missingDb}-wal`), false);
  assert.equal(existsSync(`${missingDb}-shm`), false);
});

test('empty receipt options fail without adding inputs or writing a receipt', async (t) => {
  const context = await setup(t);
  assert.throws(() => importWeatherCollection(context.store, { ...context, receiptPath: '' }), ForecastValidationError);
  assert.equal(context.store.readInput(1), null);
  assert.equal(existsSync(context.receiptPath), false);
  for (const args of [
    ['audit-weather', '--db', context.dbPath],
    ['audit-weather', '--db', context.dbPath, '--receipt', ''],
    ['audit-weather', '--db', context.dbPath, '--receipt-path', context.receiptPath],
    [...ingestArgs(context).slice(0, -1), ''],
  ]) failure(args);
  assert.equal(context.store.readInput(1), null);
  assert.equal(existsSync(context.receiptPath), false);
});
