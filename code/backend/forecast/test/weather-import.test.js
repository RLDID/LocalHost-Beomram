import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  openForecastStore, importWeatherCollection, ForecastValidationError, ForecastConflictError, ForecastStorageError,
} from '../src/index.js';
import { collectKmaWeather } from '../../api/kma-weather.js';

const rain = JSON.parse(readFileSync(new URL('../../../../data/examples/rain.json', import.meta.url), 'utf8'));
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-weather-'));
  const dbPath = join(directory, 'test.sqlite');
  const inputPath = join(directory, 'input collection.json');
  const archiveDirectory = join(directory, 'source archive');
  const store = openForecastStore(dbPath);
  t.after(() => {
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'beomram-weather-')));
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, directory, dbPath, inputPath, archiveDirectory };
}

async function collection() {
  return collectKmaWeather({
    operation: 'getUltraSrtFcst', serviceKey: 'local-test-only',
    site: { area_id: 'test-area', point: { lat: 35.16, lon: 129.16 }, grid: { nx: 99, ny: 75 } },
    now: new Date('2026-11-27T07:50:00Z'),
    fetchImpl: async (input) => {
      const url = new URL(input);
      return Response.json({ response: { header: { resultCode: '00' }, body: {
        pageNo: Number(url.searchParams.get('pageNo')), numOfRows: Number(url.searchParams.get('numOfRows')),
        totalCount: 2, items: { item: ['0', '1mm 미만'].map((fcstValue, index) => ({
          baseDate: '20261127', baseTime: '1630', nx: 99, ny: 75, category: 'RN1',
          fcstDate: '20261127', fcstTime: `${17 + index}00`, fcstValue,
        })) },
      } } });
    },
  });
}

test('rain batches preserve single-input behavior and atomically roll back a late conflict', (t) => {
  const { store } = setup(t);
  const original = store.ingestRain(rain);
  const next = { ...rain, revision: '2', rain_mm: 13 };
  assert.throws(() => store.ingestRainBatch([next, { ...rain, rain_mm: 999 }]), ForecastConflictError);
  assert.deepEqual(store.readInput(original.id), rain);
  assert.equal(store.readInput(original.id + 1), null);
  const [inserted, repeated] = store.ingestRainBatch([next, { ...next, collected_at: '2026-11-27T08:50:00Z' }]);
  assert.equal(inserted.inserted, true);
  assert.deepEqual(repeated, { id: inserted.id, inserted: false });
  assert.deepEqual(store.readInput(inserted.id), next);
});

test('invalid or sparse batches leave no partial inputs and empty batches are no-ops', (t) => {
  const { store } = setup(t);
  for (const records of [[rain, { ...rain, rain_mm: -1 }], [rain, , rain]]) {
    assert.throws(() => store.ingestRainBatch(records), ForecastValidationError);
    assert.equal(store.readInput(1), null);
  }
  assert.throws(() => store.ingestRainBatch(null), ForecastValidationError);
  assert.deepEqual(store.ingestRainBatch([]), []);
  assert.equal(store.ingestRain(rain).inserted, true);
});

test('import archives exact UTF-8 bytes with BOM, maps source rows and reuses existing input IDs', async (t) => {
  const context = setup(t);
  const value = await collection();
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(value, null, 2))]);
  writeFileSync(context.inputPath, bytes);
  const first = importWeatherCollection(context.store, context);
  assert.equal(first.status, 'ok');
  assert.equal(first.record_count, 2);
  assert.equal(first.inserted_count, 2);
  assert.equal(first.existing_count, 0);
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.deepEqual(first.input_artifacts, [{ source: join(context.archiveDirectory, `${digest}.json`), sha256: digest }]);
  assert.deepEqual(readFileSync(first.input_artifacts[0].source), bytes);
  assert.deepEqual(readdirSync(context.archiveDirectory), [`${digest}.json`]);
  first.records.forEach(({ input_id, record_index, inserted }, index) => {
    assert.equal(record_index, index);
    assert.equal(inserted, true);
    assert.equal(input_id, first.input_ids[index]);
    assert.deepEqual(context.store.readInput(input_id), value.records[index].record);
  });
  const retry = importWeatherCollection(context.store, context);
  assert.equal(retry.inserted_count, 0);
  assert.equal(retry.existing_count, 2);
  assert.deepEqual(retry.input_ids, first.input_ids);
  assert.deepEqual(retry.input_artifacts, first.input_artifacts);
});

test('malformed or non-UTF-8 input fails before archive or DB writes', (t) => {
  const context = setup(t);
  for (const content of ['{broken', Buffer.from('{"status":"ok"}', 'utf16le')]) {
    writeFileSync(context.inputPath, content);
    assert.throws(() => importWeatherCollection(context.store, context), ForecastValidationError);
    assert.equal(context.store.readInput(1), null);
    assert.ok(!readdirSync(context.directory).includes('source archive'));
  }
});

test('a corrupt existing archive is never replaced and no rows are inserted', async (t) => {
  const context = setup(t);
  const bytes = Buffer.from(JSON.stringify(await collection()));
  const digest = createHash('sha256').update(bytes).digest('hex');
  writeFileSync(context.inputPath, bytes);
  mkdirSync(context.archiveDirectory);
  const source = join(context.archiveDirectory, `${digest}.json`);
  writeFileSync(source, 'damaged');
  assert.throws(() => importWeatherCollection(context.store, context), ForecastConflictError);
  assert.equal(readFileSync(source, 'utf8'), 'damaged');
  assert.equal(context.store.readInput(1), null);
});

test('archive failures prevent DB writes, and failed DB batches retain the source for retry', async (t) => {
  const context = setup(t);
  const value = await collection();
  writeFileSync(context.inputPath, JSON.stringify(value));
  writeFileSync(context.archiveDirectory, 'not a directory');
  assert.throws(() => importWeatherCollection(context.store, context), ForecastStorageError);
  assert.equal(context.store.readInput(1), null);
  const options = { ...context, archiveDirectory: join(context.directory, 'valid archive') };
  const previous = context.store.ingestRain({ ...value.records[1].record, rain_mm: 99 });
  assert.throws(() => importWeatherCollection(context.store, options), ForecastConflictError);
  assert.equal(context.store.readInput(previous.id + 1), null);
  assert.equal(context.store.readInput(previous.id).rain_mm, 99);
  const [archived] = readdirSync(options.archiveDirectory);
  assert.deepEqual(readFileSync(join(options.archiveDirectory, archived)), readFileSync(context.inputPath));
});

test('weather CLI imports the collector envelope and emits a reusable receipt', async (t) => {
  const context = setup(t);
  writeFileSync(context.inputPath, JSON.stringify(await collection()));
  const args = [cli, 'ingest-weather', '--db', context.dbPath, '--input', context.inputPath,
    '--archive-dir', context.archiveDirectory];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(first.status, 0, first.stderr);
  const receipt = JSON.parse(first.stdout);
  assert.equal(receipt.inserted_count, 2);
  assert.deepEqual(receipt.input_ids.map((id) => context.store.readInput(id).rain_mm), [0, null]);
  const second = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).existing_count, 2);
  const missingOption = spawnSync(process.execPath, args.slice(0, -2), { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(missingOption.status, 1);
  const errorLine = missingOption.stderr.split(/\r?\n/).find((line) => line.startsWith('{'));
  assert.equal(JSON.parse(errorLine).error.code, 'INVALID_INPUT');
  assert.equal(missingOption.stdout, '');
});
