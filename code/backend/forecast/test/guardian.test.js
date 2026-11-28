import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openForecastStore, readGuardianFrame, seedDemo, seedGuardianDemo } from '../src/index.js';

const example = JSON.parse(readFileSync(new URL('../../../../data/examples/guardian-demo.json', import.meta.url), 'utf8'));
const hotel = example.site_presets.find((site) => site.site_id === example.danger_frame.frame_key.site_id);
const geoje = example.site_switch_cases.geoje_no_forecast;
const runId = example.danger_frame.frame_key.run_id;

function memoryStore(t) {
  const store = openForecastStore(':memory:');
  t.after(() => store.close());
  return store;
}

test('publishes the registered hotel frames in meters without replacing the older demo or any live result', (t) => {
  const store = memoryStore(t);
  seedDemo(store);
  const previous = store.readLatestForecast(35.54, 129.31, 'fixture');
  const first = seedGuardianDemo(store);
  assert.deepEqual(seedGuardianDemo(store), first);

  const result = store.readLatestForecast(hotel.point.lat, hotel.point.lon, 'fixture');
  assert.equal(result.status, 'ok');
  assert.equal(result.data_mode, 'fixture');
  assert.equal(result.run_id, runId);
  assert.deepEqual(result.point, hotel.point);
  for (const phase of ['outlook', 'warning', 'danger']) {
    const step = example.steps.find((item) => item.expected.phase === phase);
    assert.ok(Number.isFinite(step?.expected.city_depth_cm), phase);
    const frame = result.frames.find((item) => item.valid_at === step.simulated_at);
    assert.ok(frame, step.simulated_at);
    assert.equal(frame.quality, 'estimated');
    assert.equal(frame.depth_m, step.expected.city_depth_cm / 100);
    assert.equal(frame.depth_range_m, null);
  }
  for (const expected of [example.warning_frame, example.danger_frame]) {
    const frame = result.frames.find((item) => item.valid_at === expected.frame_key.valid_at);
    assert.deepEqual(frame.extent, expected.extent);
  }
  const manifest = store.inspectRun(runId);
  assert.equal(manifest.state, 'published');
  assert.deepEqual(manifest.input_ids, []);
  assert.ok(manifest.input_artifacts.length > 0);
  assert.deepEqual(store.readLatestForecast(35.54, 129.31, 'fixture'), previous);
  assert.equal(store.readLatestForecast(hotel.point.lat, hotel.point.lon, 'live').status, 'out_of_coverage');
  const empty = store.readLatestForecast(geoje.point.lat, geoje.point.lon, 'fixture');
  assert.equal(empty.status, 'no_data');
  assert.equal(empty.run_id, null);
  assert.deepEqual(empty.frames, []);
});

test('selects the latest applicable hotel frame at the simulated time and preserves an explicitly missing depth', (t) => {
  const store = memoryStore(t);
  seedGuardianDemo(store);
  const atHotel = (at) => readGuardianFrame(store, { site_id: hotel.site_id, at });
  const before = atHotel('2026-11-27T08:29:59.999Z');
  assert.equal(before.quality, 'unavailable');
  assert.equal(before.run_id, null);
  assert.equal(before.valid_at, null);
  assert.equal(before.depth_m, null);
  assert.equal(before.extent, null);
  assert.ok(before.reason);

  for (const expected of [example.warning_frame, example.danger_frame]) {
    const utc = expected.frame_key.valid_at;
    const frame = atHotel(utc);
    assert.equal(frame.site_id, hotel.site_id);
    assert.deepEqual(frame.point, hotel.point);
    assert.equal(frame.data_mode, 'fixture');
    assert.equal(frame.run_id, runId);
    assert.equal(frame.valid_at, utc);
    assert.equal(frame.quality, expected.quality);
    assert.equal(frame.depth_m, expected.depth_cm / 100);
    assert.equal(frame.depth_range_m, null);
    assert.equal(frame.reason, null);
    assert.deepEqual(frame.extent, expected.extent);
    assert.deepEqual(atHotel(utc.replace('Z', '.001Z')), frame);
  }
  assert.equal(atHotel('2026-11-27T08:49:59.999Z').valid_at, example.warning_frame.frame_key.valid_at);
  const cleared = atHotel('2026-11-27T09:05:00Z');
  assert.equal(cleared.run_id, runId);
  assert.equal(cleared.valid_at, '2026-11-27T09:05:00Z');
  assert.equal(cleared.quality, 'unavailable');
  assert.equal(cleared.depth_m, null);
  assert.equal(cleared.depth_range_m, null);
  assert.equal(cleared.extent, null);
  assert.ok(cleared.reason);
});

test('ignores other published runs at the same hotel coordinates and keeps Geoje independent', (t) => {
  const store = memoryStore(t);
  seedGuardianDemo(store);
  const at = example.danger_frame.frame_key.valid_at;
  const original = readGuardianFrame(store, { site_id: hotel.site_id, at });
  const locationId = store.inspectRun(runId).expected[0].location_id;
  const otherId = 'another-hotel-fixture';
  store.createRun({
    run_id: otherId, issued_at: '2026-11-27T10:00:00Z', data_mode: 'fixture',
    model_version: 'another-scenario', input_ids: [], expected: [{ location_id: locationId, valid_at: at }],
  });
  store.saveFrame(otherId, locationId, {
    valid_at: at, quality: 'estimated', depth_m: 1.2, depth_range_m: null, extent: null, risk_types: [],
  });
  store.publishRun(otherId);
  assert.equal(store.readLatestForecast(hotel.point.lat, hotel.point.lon, 'fixture').run_id, otherId);
  assert.deepEqual(readGuardianFrame(store, { site_id: hotel.site_id, at }), original);

  const result = readGuardianFrame(store, { site_id: geoje.frame_key.site_id, at });
  assert.equal(result.site_id, geoje.frame_key.site_id);
  assert.deepEqual(result.point, geoje.point);
  assert.equal(result.data_mode, 'fixture');
  assert.equal(result.run_id, null);
  assert.equal(result.valid_at, null);
  assert.equal(result.quality, geoje.quality);
  assert.equal(result.extent, null);
  assert.equal(result.depth_m, null);
  assert.equal(result.depth_range_m, null);
  assert.equal(result.reason, geoje.reason);
});

test('independent operator stage selection keeps the matching site and source time', (t) => {
  const store = memoryStore(t);
  seedGuardianDemo(store);
  const selected = (scenario_id, at) => readGuardianFrame(store, { site_id: hotel.site_id, scenario_id, at });
  const warning = selected('haeundae-care-warning', '2026-11-27T08:51:00Z');
  assert.equal(warning.depth_m, 0.1);
  assert.equal(warning.valid_at, example.warning_frame.frame_key.valid_at);
  const early = selected('haeundae-care-danger', '2026-11-27T08:49:59.999Z');
  assert.equal(early.quality, 'unavailable');
  assert.equal(early.run_id, null);
  assert.throws(() => selected('geoje-care-danger', example.danger_frame.frame_key.valid_at),
    { code: 'INVALID_INPUT' });
});

test('offstage fractional and range inputs stay in meters and become visible only after publication', (t) => {
  const store = memoryStore(t);
  const fractional = example.depth_cases.find((item) => item.source.depth_m === 0.125);
  const range = example.depth_cases.find((item) => item.expected.quality === 'range_only');
  const entries = [
    { at: example.warning_frame.frame_key.valid_at, source: fractional.source, quality: fractional.expected.quality },
    { at: example.danger_frame.frame_key.valid_at, source: range.source, quality: range.expected.quality },
  ];
  store.stageRun({
    run_id: runId, issued_at: '2026-11-27T08:30:00Z', data_mode: 'fixture',
    model_version: 'offstage-rehearsal', input_ids: [],
    expected: entries.map(({ at }) => ({ location_id: hotel.site_id, valid_at: at })),
  }, [{ location_id: hotel.site_id, area_id: hotel.site_id, data_mode: 'fixture', point: hotel.point }]);
  for (const entry of entries) {
    store.saveFrame(runId, hotel.site_id, {
      valid_at: entry.at, quality: entry.quality, ...entry.source, extent: null, risk_types: [],
    });
  }
  const read = (at) => readGuardianFrame(store, { site_id: hotel.site_id, at });
  assert.equal(read(entries[1].at).run_id, null);
  store.publishRun(runId);
  for (const entry of entries) {
    const frame = read(entry.at);
    assert.equal(frame.quality, entry.quality);
    assert.equal(frame.depth_m, entry.source.depth_m);
    assert.deepEqual(frame.depth_range_m, entry.source.depth_range_m);
    assert.equal(frame.extent, null);
  }
});

test('separate CLI processes seed and read the T09 frame from the same database', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'forecast-guardian-'));
  t.after(() => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'forecast-guardian-')));
    rmSync(directory, { recursive: true, force: true });
  });
  const db = join(directory, 'forecast.sqlite');
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--db', db], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
  }));
  run('guardian-demo');
  const result = run('query-guardian', '--site-id', hotel.site_id, '--at', '2026-11-27T08:49:59Z');
  assert.equal(result.run_id, runId);
  assert.equal(result.valid_at, example.warning_frame.frame_key.valid_at);
  assert.equal(result.depth_m, 0.1);
});
