import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  openForecastStore,
  ForecastValidationError,
  ForecastConflictError,
  ForecastStorageError,
} from '../src/index.js';

const rainExample = JSON.parse(readFileSync(new URL('../../../../data/examples/rain.json', import.meta.url), 'utf8'));
const forecastExample = JSON.parse(readFileSync(new URL('../../../../data/examples/forecast.json', import.meta.url), 'utf8'));
const point = { lat: 35.54, lon: 129.31 };
const location = {
  location_id: 'demo-point',
  area_id: 'demo-area-01',
  data_mode: 'fixture',
  point,
};
const firstTime = '2026-11-27T09:00:00Z';
const secondTime = '2026-11-27T10:00:00Z';

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'flood-store-test-'));
  const filename = join(directory, 'forecast.sqlite');
  const handles = [];
  const open = (options) => {
    const store = openForecastStore(filename, options);
    handles.push(store);
    return store;
  };
  t.after(() => {
    for (const handle of handles) handle.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store: open(), open, filename };
}

function frame(depth = 0.1, validAt = firstTime) {
  return {
    valid_at: validAt,
    quality: 'estimated',
    depth_m: depth,
    depth_range_m: null,
    extent: { type: 'FeatureCollection', features: [] },
    risk_types: depth > 0 ? ['flood'] : [],
  };
}

function createRun(store, id, options = {}) {
  store.createRun({
    run_id: id,
    issued_at: '2026-11-27T08:30:00Z',
    data_mode: 'fixture',
    model_version: 'test-fixture-v1',
    input_ids: [],
    expected: [{ location_id: location.location_id, valid_at: firstTime }],
    ...options,
  });
}

function publish(store, id, depth = 0.1, options = {}) {
  createRun(store, id, options);
  store.saveFrame(id, location.location_id, frame(depth));
  store.publishRun(id);
}

function current(store, dataMode = 'fixture') {
  return store.readLatestForecast(point.lat, point.lon, dataMode);
}

function normalizedTimes(response) {
  return {
    ...response,
    issued_at: new Date(response.issued_at).toISOString(),
    frames: response.frames.map((item) => ({ ...item, valid_at: new Date(item.valid_at).toISOString() })),
  };
}

test('demo-01 survives a database reopen with both frames and matching extents', (t) => {
  const { store, open } = setup(t);
  store.registerLocation(location);
  const input = store.ingestRain(rainExample);
  createRun(store, forecastExample.run_id, {
    issued_at: forecastExample.issued_at,
    input_ids: [input.id],
    expected: forecastExample.frames.map((item) => ({ location_id: location.location_id, valid_at: item.valid_at })),
  });
  for (const item of [...forecastExample.frames].reverse()) store.saveFrame(forecastExample.run_id, location.location_id, item);
  store.publishRun(forecastExample.run_id);
  store.close();
  const reopened = open({ readOnly: true });
  assert.deepEqual(normalizedTimes(current(reopened)), normalizedTimes(forecastExample));
});

test('unknown coordinates and registered points without published data have distinct states', (t) => {
  const { store } = setup(t);
  const outside = current(store);
  assert.equal(outside.status, 'out_of_coverage');
  store.registerLocation(location);
  const missing = current(store);
  assert.equal(missing.status, 'no_data');
  for (const response of [outside, missing]) {
    assert.equal(response.schema_version, '1.0');
    assert.equal(response.data_mode, 'fixture');
    assert.equal(response.run_id, null);
    assert.equal(response.issued_at, null);
    assert.deepEqual(response.frames, []);
    assert.equal(typeof response.reason, 'string');
    assert.ok(response.reason.length > 0);
  }
});

test('source retries are idempotent while new revisions retain their own identities', (t) => {
  const { store } = setup(t);
  const first = store.ingestRain(rainExample);
  const retry = store.ingestRain({ ...rainExample, collected_at: '2026-11-27T08:40:00Z' });
  const revision = store.ingestRain({ ...rainExample, revision: '2', rain_mm: 13 });
  assert.equal(first.inserted, true);
  assert.equal(retry.inserted, false);
  assert.equal(retry.id, first.id);
  assert.notEqual(revision.id, first.id);
  assert.equal(revision.inserted, true);
  assert.throws(() => store.ingestRain({ ...rainExample, rain_mm: 14 }), ForecastConflictError);
  assert.equal(store.ingestRain(rainExample).id, first.id);
});

test('nullable rain is preserved and unknown source record ids can be deterministic', (t) => {
  const { store } = setup(t);
  const record = { ...rainExample, rain_mm: null };
  delete record.source_record_id;
  const first = store.ingestRain(record);
  assert.equal(first.inserted, true);
  assert.deepEqual(store.ingestRain(record), { id: first.id, inserted: false });
});

test('malformed rainfall, intervals and UTC instants are rejected before insertion', (t) => {
  const { store } = setup(t);
  for (const patch of [
    { rain_mm: -1 }, { rain_mm: NaN }, { rain_mm: true },
    { interval_min: 0 }, { interval_min: -60 },
    { issued_at: '2026-11-27T08:30:00' }, { valid_at: '2026-02-30T09:00:00Z' },
    { point: { lat: 91, lon: 129.31 } }, { data_mode: 'demo' },
  ]) {
    assert.throws(() => store.ingestRain({ ...rainExample, ...patch }), ForecastValidationError);
  }
  assert.equal(store.ingestRain(rainExample).inserted, true);
});

test('an incomplete run stays hidden and cannot replace the previous complete run', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  publish(store, 'previous');
  createRun(store, 'next', {
    issued_at: '2026-11-27T08:45:00Z',
    expected: [
      { location_id: location.location_id, valid_at: firstTime },
      { location_id: location.location_id, valid_at: secondTime },
    ],
  });
  store.saveFrame('next', location.location_id, frame(0.3));
  assert.throws(() => store.publishRun('next'));
  assert.equal(current(store).run_id, 'previous');
  store.saveFrame('next', location.location_id, frame(0.5, secondTime));
  assert.equal(current(store).run_id, 'previous');
  store.publishRun('next');
  const response = current(store);
  assert.equal(response.run_id, 'next');
  assert.deepEqual(response.frames.map((item) => item.depth_m), [0.3, 0.5]);
});

test('publication waits for every location in the run', (t) => {
  const { store, open } = setup(t);
  store.registerLocation(location);
  store.registerLocation({ ...location, location_id: 'second-point', point: { lat: 35.55, lon: 129.32 } });
  createRun(store, 'multi-point', {
    expected: [
      { location_id: location.location_id, valid_at: firstTime },
      { location_id: 'second-point', valid_at: firstTime },
    ],
  });
  const reader = open({ readOnly: true });
  store.saveFrame('multi-point', location.location_id, frame(0.2));
  assert.throws(() => store.publishRun('multi-point'));
  assert.equal(current(reader).status, 'no_data');
  store.saveFrame('multi-point', 'second-point', frame(0.6));
  store.publishRun('multi-point');
  assert.equal(current(reader).run_id, 'multi-point');
  assert.equal(reader.readLatestForecast(35.55, 129.32, 'fixture').frames[0].depth_m, 0.6);
});

test('failed calculation leaves previous data and its issued_at visible', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  publish(store, 'previous');
  const previous = current(store);
  createRun(store, 'failed', { issued_at: '2026-11-27T09:30:00Z' });
  store.saveFrame('failed', location.location_id, frame(0.8));
  store.failRun('failed', 'required elevation data missing');
  assert.deepEqual(current(store), previous);
  assert.throws(() => store.publishRun('failed'));
  assert.throws(() => store.saveFrame('failed', location.location_id, frame(0.4)));
});

test('late publication of an older calculation does not displace the newest issued run', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  publish(store, 'newest', 0.7, { issued_at: '2026-11-27T09:30:00Z' });
  publish(store, 'late-old', 0.2, { issued_at: '2026-11-27T08:30:00Z' });
  assert.equal(current(store).run_id, 'newest');
  assert.equal(current(store).frames[0].depth_m, 0.7);
});

test('latest-run ordering is chronological for UTC instants with different precision', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  publish(store, 'fractional', 0.4, { issued_at: '2026-11-27T08:30:00.900Z' });
  publish(store, 'whole-second', 0.2, { issued_at: '2026-11-27T08:30:00Z' });
  assert.equal(current(store).run_id, 'fractional');
});

test('each point reads its newest supporting run and returned objects cannot mutate persisted data', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  store.registerLocation({ ...location, location_id: 'remote-point', point: { lat: 36, lon: 130 } });
  publish(store, 'local-run');
  createRun(store, 'remote-run', {
    issued_at: '2026-11-27T09:00:00Z',
    expected: [{ location_id: 'remote-point', valid_at: firstTime }],
  });
  store.saveFrame('remote-run', 'remote-point', frame(0.8));
  store.publishRun('remote-run');
  const response = current(store);
  assert.equal(response.run_id, 'local-run');
  response.frames[0].depth_m = 99;
  response.point.lat = 0;
  assert.equal(current(store).frames[0].depth_m, 0.1);
  assert.deepEqual(current(store).point, point);
  assert.equal(store.readLatestForecast(36, 130, 'fixture').run_id, 'remote-run');
});

test('published data and run ids are immutable', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  publish(store, 'fixed');
  const original = current(store);
  assert.throws(() => store.saveFrame('fixed', location.location_id, frame(9)));
  assert.throws(() => store.failRun('fixed', 'late error'));
  assert.throws(() => createRun(store, 'fixed', { issued_at: '2026-11-27T09:30:00Z' }));
  assert.deepEqual(current(store), original);
});

test('fixture and live locations, source ids and published runs remain isolated', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  const fixtureInput = store.ingestRain(rainExample);
  const liveInput = store.ingestRain({ ...rainExample, data_mode: 'live' });
  assert.notEqual(fixtureInput.id, liveInput.id);
  publish(store, 'fixture-run');
  assert.equal(current(store, 'live').status, 'out_of_coverage');
  store.registerLocation({ ...location, data_mode: 'live' });
  assert.equal(current(store, 'live').status, 'no_data');
  assert.throws(() => createRun(store, 'bad-mode', { data_mode: 'live', input_ids: [fixtureInput.id] }));
  publish(store, 'live-run', 0.4, { data_mode: 'live', input_ids: [liveInput.id] });
  assert.equal(current(store, 'live').run_id, 'live-run');
  assert.equal(current(store).run_id, 'fixture-run');
});

test('depth zero, intervals, unavailable points and spatial absence round-trip distinctly', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  const values = [
    frame(0, firstTime),
    { ...frame(0, secondTime), quality: 'range_only', depth_m: null, depth_range_m: [0.1, 0.4], risk_types: ['flood'] },
    { ...frame(0, '2026-11-27T11:00:00Z'), quality: 'unavailable', depth_m: null, reason: 'terrain unavailable', extent: null },
    { ...frame(0.2, '2026-11-27T12:00:00Z'), extent: null },
  ];
  createRun(store, 'qualities', { expected: values.map((item) => ({ location_id: location.location_id, valid_at: item.valid_at })) });
  for (const item of values) store.saveFrame('qualities', location.location_id, item);
  store.publishRun('qualities');
  const result = current(store).frames;
  assert.equal(result[0].depth_m, 0);
  assert.deepEqual(result[0].extent, { type: 'FeatureCollection', features: [] });
  assert.equal(result[1].depth_m, null);
  assert.deepEqual(result[1].depth_range_m, [0.1, 0.4]);
  assert.equal(result[2].quality, 'unavailable');
  assert.equal(result[2].reason, 'terrain unavailable');
  assert.equal(result[2].extent, null);
  assert.equal(result[3].depth_m, 0.2);
  assert.equal(result[3].extent, null);
});

test('invalid depth combinations and malformed geometries never become visible', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  createRun(store, 'invalid-frames');
  const cases = [
    { depth_m: -1 }, { depth_m: NaN }, { depth_m: true },
    { depth_range_m: [0, 1] },
    { quality: 'range_only', depth_m: null, depth_range_m: [0.4, 0.1] },
    { quality: 'range_only', depth_m: null, depth_range_m: [-0.1, 0.4] },
    { quality: 'unavailable', depth_m: null, reason: '' },
    { extent: { type: 'FeatureCollection', features: null } },
    { risk_types: ['unsupported'] },
    { extent: { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { depth_range_m: [0.1, 0.2] }, geometry: { type: 'Polygon', coordinates: [[[129, 35], [130, 35], [130, 36]]] } }] } },
  ];
  for (const patch of cases) assert.throws(() => store.saveFrame('invalid-frames', location.location_id, { ...frame(), ...patch }), ForecastValidationError);
  assert.equal(current(store).status, 'no_data');
  store.saveFrame('invalid-frames', location.location_id, frame());
  store.publishRun('invalid-frames');
  assert.equal(current(store).frames[0].depth_m, 0.1);
});

test('run manifest rejects unknown locations, unknown sources and duplicate expected frames', (t) => {
  const { store } = setup(t);
  assert.throws(() => createRun(store, 'missing-location'));
  store.registerLocation(location);
  assert.throws(() => createRun(store, 'missing-input', { input_ids: [999] }));
  assert.throws(() => createRun(store, 'empty', { expected: [] }));
  assert.throws(() => createRun(store, 'duplicates', { expected: [
    { location_id: location.location_id, valid_at: firstTime },
    { location_id: location.location_id, valid_at: '2026-11-27T09:00:00.000Z' },
  ] }));
  createRun(store, 'valid');
  assert.throws(() => store.saveFrame('valid', location.location_id, frame(0.3, secondTime)));
  assert.throws(() => store.saveFrame('valid', 'unknown-point', frame()));
});

test('coverage uses calculation cells independently of flood polygons and excludes outer edges', (t) => {
  const { store } = setup(t);
  store.registerLocation({ ...location, bounds: { west: 129.30, south: 35.53, east: 129.32, north: 35.55 } });
  publish(store, 'dry', 0);
  const response = store.readLatestForecast(35.5301, 129.3001, 'fixture');
  assert.equal(response.status, 'ok');
  assert.deepEqual(response.point, point);
  assert.equal(response.frames[0].depth_m, 0);
  assert.equal(store.readLatestForecast(35.53, 129.30, 'fixture').status, 'ok');
  assert.equal(store.readLatestForecast(35.54, 129.32, 'fixture').status, 'out_of_coverage');
  assert.equal(store.readLatestForecast(35.55, 129.31, 'fixture').status, 'out_of_coverage');
});

test('a location is idempotent and conflicting coverage is rejected', (t) => {
  const { store } = setup(t);
  store.registerLocation(location);
  store.registerLocation(structuredClone(location));
  assert.throws(() => store.registerLocation({ ...location, point: { lat: 35.55, lon: 129.31 } }), ForecastConflictError);
  assert.throws(() => store.registerLocation({ ...location, location_id: 'overlap' }));
});

test('invalid request coordinates and data modes fail explicitly', (t) => {
  const { store } = setup(t);
  for (const value of [undefined, null, NaN, Infinity, true, '35.54', 91, -91]) {
    assert.throws(() => store.readLatestForecast(value, point.lon, 'fixture'), ForecastValidationError);
  }
  for (const value of [undefined, null, NaN, -181, 181, false, '129.31']) {
    assert.throws(() => store.readLatestForecast(point.lat, value, 'fixture'), ForecastValidationError);
  }
  assert.throws(() => current(store, 'unknown'), ForecastValidationError);
});

test('readonly and closed handles surface storage failures without replacing forecast data', (t) => {
  const { store, open } = setup(t);
  store.registerLocation(location);
  publish(store, 'published');
  const readonly = open({ readOnly: true });
  assert.throws(() => readonly.ingestRain(rainExample), ForecastStorageError);
  assert.equal(current(readonly).run_id, 'published');
  readonly.close();
  assert.throws(() => current(readonly), ForecastStorageError);
  assert.equal(current(store).run_id, 'published');
});
