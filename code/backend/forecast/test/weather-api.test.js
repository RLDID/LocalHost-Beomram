import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { collectKmaWeather } from '../../api/kma-weather.js';
import { createApiServer } from '../../api/server.js';
import { importWeatherCollection, openForecastStore, seedDemo } from '../src/index.js';

// This is a transport fixture, not a verified geographic grid assignment.
const site = {
  area_id: 'test-weather-area', point: { lat: 35.54, lon: 129.31 }, grid: { nx: 99, ny: 75 },
};
const location = { location_id: 'test-live-point', area_id: site.area_id, point: site.point, data_mode: 'live' };
const serviceKey = 'test-only-weather-key';
const firstCollectionTime = '2026-11-27T07:50:00Z';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-weather-api-'));
  const databasePath = join(directory, 'forecast.sqlite');
  const store = openForecastStore(databasePath);
  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      if (!server.listening) continue;
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => error ? rejectClose(error) : resolveClose());
        server.closeAllConnections();
      });
    }
    store.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'beomram-weather-api-')));
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return {
    store, databasePath,
    ingest(collection, name = 'collection') {
      const inputPath = join(directory, `${name}.json`);
      const bytes = Buffer.from(JSON.stringify(collection, null, 2) + '\n');
      writeFileSync(inputPath, bytes);
      const receipt = importWeatherCollection(store, {
        inputPath, archiveDirectory: join(directory, 'archive'),
      });
      return { receipt, bytes };
    },
    async listen(dataMode) {
      const server = createApiServer({ dataMode, databasePath });
      servers.push(server);
      const listening = once(server, 'listening');
      server.listen(0, '127.0.0.1');
      await listening;
      return async () => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}`
          + `/api/v1/flood-forecast?lat=${site.point.lat}&lon=${site.point.lon}`);
        return { status: response.status, body: await response.json() };
      };
    },
  };
}

async function collectForecast({ now = firstCollectionTime, amount = '12.3mm', noData = false } = {}) {
  return collectKmaWeather({
    operation: 'getUltraSrtFcst', serviceKey, site, now: new Date(now),
    fetchImpl: async (input) => {
      const url = new URL(input);
      assert.equal(url.pathname.split('/').at(-1), 'getUltraSrtFcst');
      assert.equal(url.searchParams.get('serviceKey'), serviceKey);
      if (noData) return Response.json({ response: { header: { resultCode: '03' } } });
      const firstForecastHour = Number(url.searchParams.get('base_time').slice(0, 2)) + 1;
      const items = ['강수 없음', '1mm 미만', amount].map((fcstValue, index) => ({
        baseDate: url.searchParams.get('base_date'), baseTime: url.searchParams.get('base_time'),
        nx: site.grid.nx, ny: site.grid.ny, category: 'RN1',
        fcstDate: '20261127', fcstTime: `${firstForecastHour + index}00`, fcstValue,
      }));
      return Response.json({ response: {
        header: { resultCode: '00' },
        body: {
          pageNo: Number(url.searchParams.get('pageNo')), numOfRows: Number(url.searchParams.get('numOfRows')),
          totalCount: items.length, items: { item: items },
        },
      } });
    },
  });
}

function counts(databasePath) {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return Object.fromEntries(['normalized_inputs', 'locations', 'runs', 'frames'].map((table) =>
      [table, db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count]));
  } finally { db.close(); }
}

test('the real collector output imports with provenance while live forecasts remain uncalculated', async (t) => {
  const environment = setup(t);
  const { store } = environment;
  seedDemo(store);
  store.registerLocation(location);
  const requestLive = await environment.listen('live');
  const requestFixture = await environment.listen('fixture');
  const initialLive = await requestLive();
  const initialFixture = await requestFixture();
  assert.equal(initialLive.status, 200);
  assert.equal(initialLive.body.status, 'no_data');
  assert.equal(initialFixture.body.run_id, 'demo-01');

  const collection = await collectForecast();
  const { receipt, bytes } = environment.ingest(collection);
  assert.equal(receipt.status, 'ok');
  assert.equal(receipt.record_count, 3);
  assert.equal(receipt.inserted_count, 3);
  assert.equal(receipt.existing_count, 0);
  assert.equal(receipt.input_ids.length, 3);
  assert.equal(receipt.input_artifacts.length, 1);
  const [artifact] = receipt.input_artifacts;
  assert.ok(isAbsolute(artifact.source));
  assert.equal(artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(readFileSync(artifact.source), bytes);
  const archived = JSON.parse(readFileSync(artifact.source, 'utf8'));
  assert.deepEqual(archived, collection);
  assert.ok(!JSON.stringify(archived).includes(serviceKey));
  assert.deepEqual(archived.records.map(({ provenance }) => provenance.raw_value),
    ['강수 없음', '1mm 미만', '12.3mm']);
  for (const [recordIndex, inputId] of receipt.input_ids.entries()) {
    assert.deepEqual(store.readInput(inputId), collection.records[recordIndex].record);
    assert.deepEqual(receipt.records[recordIndex], {
      record_index: recordIndex, input_id: inputId, inserted: true,
    });
  }
  assert.deepEqual(receipt.input_ids.map((id) => store.readInput(id).rain_mm), [0, null, 12.3]);
  // This uses independent read-only connections inside the actual HTTP server.
  store.close();
  assert.deepEqual(await requestLive(), initialLive);
  assert.deepEqual(await requestFixture(), initialFixture);
  assert.deepEqual(counts(environment.databasePath), { normalized_inputs: 4, locations: 2, runs: 1, frames: 2 });
});

test('later collections and revisions preserve a published live run and its original input artifacts', async (t) => {
  const environment = setup(t);
  const { store } = environment;
  seedDemo(store);
  store.registerLocation(location);
  const collection = await collectForecast();
  const { receipt } = environment.ingest(collection, 'first');
  const times = collection.records.map(({ record }) => record.valid_at);
  // Explicit synthetic test frames exercise the live storage/HTTP path only.
  // They are not depths calculated from these mock weather observations.
  const frames = [
    { quality: 'estimated', depth_m: 0, depth_range_m: null, extent: { type: 'FeatureCollection', features: [] } },
    { quality: 'range_only', depth_m: null, depth_range_m: [0.1, 0.4], extent: null },
    { quality: 'unavailable', depth_m: null, depth_range_m: null, extent: null, reason: 'test-only missing depth input' },
  ].map((frame, index) => ({ ...frame, valid_at: times[index], risk_types: [] }));
  store.createRun({
    run_id: 'test-live-handoff', issued_at: '2026-11-27T08:00:00Z', data_mode: 'live',
    model_version: 'test-only-response-contract', input_ids: receipt.input_ids, input_artifacts: receipt.input_artifacts,
    expected: times.map((valid_at) => ({ location_id: location.location_id, valid_at })),
  });
  for (const frame of frames) store.saveFrame('test-live-handoff', location.location_id, frame);
  store.publishRun('test-live-handoff');
  const publishedRun = store.inspectRun('test-live-handoff');
  const requestLive = await environment.listen('live');
  const requestFixture = await environment.listen('fixture');
  const published = await requestLive();
  const fixture = await requestFixture();
  assert.equal(published.status, 200);
  assert.equal(published.body.run_id, 'test-live-handoff');
  assert.equal(published.body.data_mode, 'live');
  assert.deepEqual(published.body.frames, frames);
  assert.equal(Object.hasOwn(published.body, 'scenario_id'), false);

  const retry = await collectForecast({ now: '2026-11-27T07:55:00Z' });
  const retryReceipt = environment.ingest(retry, 'retry').receipt;
  assert.deepEqual(retryReceipt.input_ids, receipt.input_ids);
  assert.equal(retryReceipt.inserted_count, 0);
  assert.equal(retryReceipt.existing_count, 3);
  assert.equal(store.readInput(receipt.input_ids[0]).collected_at, firstCollectionTime);

  const corrected = await collectForecast({ amount: '14.5mm' });
  const correctedReceipt = environment.ingest(corrected, 'correction').receipt;
  assert.equal(correctedReceipt.inserted_count, 1);
  assert.equal(correctedReceipt.existing_count, 2);
  assert.notEqual(correctedReceipt.input_ids[2], receipt.input_ids[2]);
  assert.equal(store.readInput(receipt.input_ids[2]).rain_mm, 12.3);
  assert.equal(store.readInput(correctedReceipt.input_ids[2]).rain_mm, 14.5);

  const later = await collectForecast({ now: '2026-11-27T08:50:00Z', amount: '20.0mm' });
  const laterReceipt = environment.ingest(later, 'next-release').receipt;
  assert.equal(laterReceipt.inserted_count, 3);
  assert.equal(laterReceipt.existing_count, 0);
  assert.ok(laterReceipt.input_ids.every((id) => !receipt.input_ids.includes(id)));
  assert.equal(store.readInput(laterReceipt.input_ids[0]).issued_at, '2026-11-27T08:30:00Z');

  const empty = await collectForecast({ noData: true });
  const beforeEmpty = counts(environment.databasePath);
  const emptyReceipt = environment.ingest(empty, 'no-data').receipt;
  assert.equal(emptyReceipt.status, 'no_data');
  assert.equal(emptyReceipt.record_count, 0);
  assert.deepEqual(emptyReceipt.input_ids, []);
  assert.deepEqual(counts(environment.databasePath), beforeEmpty);

  assert.deepEqual(await requestLive(), published);
  assert.deepEqual(await requestFixture(), fixture);
  assert.deepEqual(store.inspectRun('test-live-handoff'), publishedRun);
  assert.deepEqual(publishedRun.input_artifacts, receipt.input_artifacts);
  assert.deepEqual(JSON.parse(readFileSync(publishedRun.input_artifacts[0].source, 'utf8')), collection);
  assert.deepEqual(counts(environment.databasePath), { normalized_inputs: 8, locations: 2, runs: 2, frames: 5 });
});

test('an empty weather collection never creates locations, inputs or prediction runs', async (t) => {
  const environment = setup(t);
  const request = await environment.listen('live');
  const before = await request();
  assert.equal(before.status, 200);
  assert.equal(before.body.status, 'out_of_coverage');
  const collection = await collectForecast({ noData: true });
  const { receipt } = environment.ingest(collection);
  assert.equal(receipt.status, 'no_data');
  assert.equal(receipt.record_count, 0);
  assert.equal(receipt.inserted_count, 0);
  assert.equal(receipt.existing_count, 0);
  assert.deepEqual(receipt.input_ids, []);
  assert.deepEqual(receipt.records, []);
  assert.deepEqual(counts(environment.databasePath), { normalized_inputs: 0, locations: 0, runs: 0, frames: 0 });
  assert.deepEqual(await request(), before);
});
