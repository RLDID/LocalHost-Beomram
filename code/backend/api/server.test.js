import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openForecastStore, seedDemo } from '../forecast/src/index.js';
import { createApiServer } from './server.js';

const query = 'lat=35.54&lon=129.31';
const forecastPath = '/api/v1/flood-forecast';
const alertsPath = '/api/v1/alerts';

async function listen(t, options) {
  const server = createApiServer(options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));

  return async (path, search = query, options) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}?${search}`, options);
    return { status: response.status, headers: response.headers, body: await response.json() };
  };
}

function temporaryDb(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-api-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'test.sqlite');
}

test('fixture mode returns the original baseline alerts and the two demo-01 frames', async t => {
  const request = await listen(t);
  const [alerts, forecast] = await Promise.all([request(alertsPath), request(forecastPath)]);
  assert.equal(alerts.status, 200);
  assert.equal(alerts.body.alerts[0].type, 'flood_advisory');
  assert.equal(alerts.body.scenario_id, null);
  assert.equal(alerts.body.scenario_options.length, 4);
  assert.equal(forecast.status, 200);
  assert.equal(forecast.body.run_id, 'demo-01');
  assert.equal(forecast.body.data_mode, 'fixture');
  assert.deepEqual(forecast.body.frames.map(({ valid_at, depth_m }) => [valid_at, depth_m]), [
    ['2026-11-27T09:00:00Z', 0.1], ['2026-11-27T10:00:00Z', 0.4],
  ]);
});

test('each preset returns the documented depth and time at the fixed fixture point', async t => {
  const request = await listen(t);
  const scenarios = [
    ['rain-none', '08:00', 0, 0],
    ['rain-advisory', '09:00', 0.1, 1],
    ['rain-warning', '09:30', 0.4, 1],
    ['rain-extreme', '10:00', 1.5, 3],
  ];
  const runIds = new Set();
  for (const [id, time, depth, features] of scenarios) {
    const search = `${query}&scenario_id=${id}`;
    const [alerts, forecast] = await Promise.all([request(alertsPath, search), request(forecastPath, search)]);
    assert.equal(alerts.body.scenario_id, id);
    assert.deepEqual(alerts.body.alerts, []);
    assert.equal(forecast.body.scenario_id, id);
    assert.equal(forecast.body.data_mode, 'fixture');
    assert.equal(forecast.body.frames.length, 1);
    const [frame] = forecast.body.frames;
    assert.equal(frame.valid_at, `2026-11-27T${time}:00Z`);
    assert.equal(frame.depth_m, depth);
    assert.equal(frame.quality, 'estimated');
    assert.equal(frame.extent.features.length, features);
    runIds.add(forecast.body.run_id);
  }
  assert.equal(runIds.size, scenarios.length);
  assert.ok(!runIds.has('demo-01'));
});

test('invalid coordinates and scenario IDs return distinct contract errors', async t => {
  const request = await listen(t);
  for (const search of ['lon=129', 'lat=&lon=129', 'lat=91&lon=0', 'lat=0x0&lon=0',
    'lat=NaN&lon=0', 'lat=35.54&lat=0&lon=129.31', 'lat=0&lon=181']) {
    const result = await request(alertsPath, search);
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, 'INVALID_COORDINATES');
  }
  for (const scenario of ['scenario_id=', 'scenario_id=missing', 'scenario_id=rain-none&scenario_id=rain-none']) {
    const result = await request(forecastPath, `${query}&${scenario}`);
    assert.equal(result.status, 400);
    assert.equal(result.body.error.code, 'INVALID_SCENARIO');
  }
  for (const path of [alertsPath, forecastPath]) {
    const result = await request(path, 'lat=35.16&lon=129.17');
    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'out_of_coverage');
    assert.equal(typeof result.body.reason, 'string');
  }
});

test('the forecast API reads published DB frames and recovers when the DB becomes available', async t => {
  const databasePath = temporaryDb(t);
  const request = await listen(t, { databasePath });
  const unavailable = await request(forecastPath);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error.code, 'SERVICE_UNAVAILABLE');
  assert.ok(!JSON.stringify(unavailable.body).includes(databasePath));
  const store = openForecastStore(databasePath);
  try {
    seedDemo(store);
  } finally {
    store.close();
  }
  const published = await request(forecastPath);
  assert.equal(published.status, 200);
  assert.equal(published.body.run_id, 'demo-01');
  assert.deepEqual(published.body.frames.map(frame => frame.depth_m), [0.1, 0.4]);
  const scene = await request(forecastPath, `${query}&scenario_id=rain-extreme`);
  assert.equal(scene.body.run_id, 'demo-rain-extreme-01');
});

test('T09 registered sites use the published hotel frames and report missing Geoje data', async t => {
  const demo = JSON.parse(readFileSync(
    new URL('../../../data/examples/guardian-demo.json', import.meta.url), 'utf8',
  ));
  const [hotel, geoje] = demo.site_presets;
  const { warning_frame: warning, danger_frame: danger } = demo;
  const runId = warning.frame_key.run_id;
  const issuedAt = '2026-11-27T08:40:00Z';
  const databasePath = temporaryDb(t);
  const frames = [
    { valid_at: issuedAt, depth_m: 0, extent: null },
    { valid_at: warning.frame_key.valid_at, depth_m: 0.1, extent: warning.extent },
    { valid_at: danger.frame_key.valid_at, depth_m: 0.4, extent: danger.extent },
  ];
  const store = openForecastStore(databasePath);
  try {
    seedDemo(store);
    for (const site of [hotel, geoje]) {
      store.registerLocation({
        location_id: site.site_id, area_id: site.site_id, point: site.point, data_mode: 'fixture',
      });
    }
    store.createRun({
      run_id: runId, issued_at: issuedAt, data_mode: 'fixture', model_version: 't09-test',
      input_ids: [],
      expected: frames.map(({ valid_at }) => ({ location_id: hotel.site_id, valid_at })),
    });
    for (const frame of frames) {
      store.saveFrame(runId, hotel.site_id, {
        ...frame, quality: 'estimated', depth_range_m: null, risk_types: [],
      });
    }
    store.publishRun(runId);
  } finally {
    store.close();
  }

  const request = await listen(t, { databasePath });
  const search = ({ point }) => new URLSearchParams(point).toString();
  const [hotelResponse, geojeResponse, original] = await Promise.all([
    request(forecastPath, search(hotel)),
    request(forecastPath, search(geoje)),
    request(forecastPath),
  ]);
  assert.equal(hotelResponse.status, 200);
  assert.equal(hotelResponse.body.status, 'ok');
  assert.equal(hotelResponse.body.data_mode, 'fixture');
  assert.equal(hotelResponse.body.scenario_id, null);
  assert.equal(hotelResponse.body.run_id, runId);
  assert.deepEqual(hotelResponse.body.point, hotel.point);
  assert.deepEqual(hotelResponse.body.frames, frames.map(frame => ({
    ...frame, quality: 'estimated', depth_range_m: null, risk_types: [],
  })));
  assert.equal(geojeResponse.status, 200);
  assert.equal(geojeResponse.body.status, 'no_data');
  assert.equal(geojeResponse.body.run_id, null);
  assert.deepEqual(geojeResponse.body.frames, []);
  assert.ok(geojeResponse.body.reason);
  assert.equal(original.status, 200);
  assert.equal(original.body.run_id, 'demo-01');
});

test('live mode ignores presets and preserves DB depth ranges and missing-data semantics', async t => {
  const databasePath = temporaryDb(t);
  const point = { lat: 35.16, lon: 129.17 };
  const search = `lat=${point.lat}&lon=${point.lon}&scenario_id=unrecognized&scenario_id=`;
  const validAt = ['2026-11-27T09:00:00Z', '2026-11-27T10:00:00Z', '2026-11-27T11:00:00Z'];
  const frames = [
    { quality: 'estimated', depth_m: 0, depth_range_m: null,
      extent: { type: 'FeatureCollection', features: [] } },
    { quality: 'range_only', depth_m: null, depth_range_m: [0.1, 0.4], extent: null },
    { quality: 'unavailable', depth_m: null, depth_range_m: null,
      extent: null, reason: 'missing model inputs' },
  ];
  const setupStore = openForecastStore(databasePath);
  try {
    setupStore.registerLocation({ point, location_id: 'test-location', area_id: 'test-area', data_mode: 'live' });
  } finally {
    setupStore.close();
  }
  const request = await listen(t, { dataMode: 'live', databasePath });
  const [alerts, missing] = await Promise.all([request(alertsPath, search), request(forecastPath, search)]);
  assert.equal(alerts.status, 200);
  assert.equal(alerts.body.status, 'no_data');
  assert.deepEqual(alerts.body.alerts, []);
  assert.equal(missing.status, 200);
  assert.equal(missing.body.status, 'no_data');
  assert.equal(missing.body.issued_at, null);
  assert.equal(missing.body.run_id, null);
  assert.deepEqual(missing.body.frames, []);
  const store = openForecastStore(databasePath);
  try {
    const input = store.ingestRain({
      data_mode: 'live', source: 'test-source', source_record_id: 'test-input',
      revision: '1', kind: 'forecast', area_id: 'test-area', point,
      issued_at: '2026-11-27T07:30:00Z', valid_at: validAt[0],
      collected_at: '2026-11-27T07:45:00Z', rain_mm: null, interval_min: 60,
    });
    store.createRun({
      run_id: 'test-live', issued_at: '2026-11-27T08:00:00Z', data_mode: 'live',
      model_version: 'test', input_ids: [input.id],
      expected: validAt.map(valid_at => ({ location_id: 'test-location', valid_at })),
    });
    frames.forEach((frame, index) => store.saveFrame('test-live', 'test-location', {
      ...frame, valid_at: validAt[index], risk_types: [],
    }));
    store.publishRun('test-live');
  } finally {
    store.close();
  }
  const result = await request(forecastPath, search);
  assert.equal(result.status, 200);
  assert.equal(result.body.data_mode, 'live');
  assert.equal(result.body.run_id, 'test-live');
  for (const response of [alerts.body, missing.body, result.body]) {
    assert.equal(Object.hasOwn(response, 'scenario_id'), false);
    assert.equal(Object.hasOwn(response, 'scenario_options'), false);
  }
  assert.equal(result.body.frames[0].depth_m, 0);
  assert.deepEqual(result.body.frames[0].extent.features, []);
  assert.deepEqual(result.body.frames[1].depth_range_m, [0.1, 0.4]);
  assert.equal(result.body.frames[1].extent, null);
  assert.equal(result.body.frames[2].reason, 'missing model inputs');
});

test('only a configured browser origin receives the CORS header', async t => {
  const webOrigin = 'http://localhost:5173';
  const request = await listen(t, { webOrigin });
  const trusted = await request(alertsPath, query, { headers: { origin: webOrigin } });
  assert.equal(trusted.headers.get('access-control-allow-origin'), webOrigin);
  const untrusted = await request(alertsPath, query, { headers: { origin: 'http://other.test' } });
  assert.equal(untrusted.headers.get('access-control-allow-origin'), null);
});
