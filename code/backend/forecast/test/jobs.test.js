import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openForecastStore, seedDemo, runFixtureGrid, ForecastConflictError, ForecastValidationError } from '../src/index.js';

const grid = JSON.parse(readFileSync(new URL('../fixtures/grid-demo.json', import.meta.url), 'utf8'));
const rain = JSON.parse(readFileSync(new URL('../../../../data/examples/rain.json', import.meta.url), 'utf8'));
function setup(t) {
  const store = openForecastStore(':memory:');
  t.after(() => store.close());
  return store;
}
function job(grids = [grid]) {
  return { run_id: 'grid-job', issued_at: '2026-11-27T08:30:00Z', area_id: 'grid-area', grids };
}

test('demo provenance tracks fixture content and keeps rain separate', (t) => {
  const store = setup(t);
  seedDemo(store);
  seedDemo(store);
  const run = store.inspectRun('demo-01');
  assert.equal(run.state, 'published');
  assert.equal(run.model_version, 'fixture-import-v1');
  assert.deepEqual(run.input_ids, []);
  assert.match(run.input_artifacts[0].sha256, /^[0-9a-f]{64}$/);
  const input = store.ingestRain(rain);
  assert.equal(input.inserted, false);
  assert.deepEqual(store.readInput(input.id), rain);
  assert.equal(store.readInput(9999), null);
  assert.equal(store.inspectRun('missing'), null);
  const copy = store.readInput(input.id);
  copy.rain_mm = 1000;
  assert.equal(store.readInput(input.id).rain_mm, 12);
});

test('same grid job retries safely and changed source cannot overwrite the run', (t) => {
  const store = setup(t);
  assert.equal(runFixtureGrid(store, job()).frame_count, 6);
  assert.equal(runFixtureGrid(store, job()).frame_count, 6);
  const changed = structuredClone(grid);
  changed.rows[0][1] = 2;
  assert.throws(() => runFixtureGrid(store, job([changed])), ForecastConflictError);
  const result = store.readLatestForecast(35.5411, 129.3113, 'fixture');
  assert.equal(result.frames[0].depth_m, 0.1);
  assert.equal(result.frames[0].extent.features.length, 4);
});

test('invalid or mismatched time slices are rejected before locations and run are staged', (t) => {
  const store = setup(t);
  const bad = structuredClone(grid);
  bad.valid_at = '2026-11-27T10:00:00Z';
  bad.west += 1;
  assert.throws(() => runFixtureGrid(store, job([grid, bad])), ForecastValidationError);
  assert.equal(store.inspectRun('grid-job'), null);
  assert.equal(store.readLatestForecast(35.5411, 129.3113, 'fixture').status, 'out_of_coverage');
});

test('a processing failure marks the job failed and preserves the prior published result', (t) => {
  const store = setup(t);
  runFixtureGrid(store, job());
  const failure = new Error('injected processing interruption');
  const originalSave = store.saveFrame.bind(store);
  let count = 0;
  store.saveFrame = (...args) => {
    if (++count === 2) throw failure;
    originalSave(...args);
  };
  const next = { ...job(), run_id: 'failed-grid', issued_at: '2026-11-27T09:30:00Z' };
  assert.throws(() => runFixtureGrid(store, next), (error) => error === failure);
  assert.equal(store.inspectRun('failed-grid').state, 'failed');
  assert.equal(store.readLatestForecast(35.5411, 129.3113, 'fixture').run_id, 'grid-job');
  assert.throws(() => runFixtureGrid(store, next), ForecastConflictError);
});

test('missing cells preserve known point depths while marking the whole map unavailable', (t) => {
  const store = setup(t);
  const missing = structuredClone(grid);
  missing.rows[1][0] = null;
  runFixtureGrid(store, job([missing]));
  const known = store.readLatestForecast(35.5411, 129.3113, 'fixture').frames[0];
  assert.equal(known.depth_m, 0.1);
  assert.equal(known.extent, null);
  const unavailable = store.readLatestForecast(35.5413, 129.3111, 'fixture').frames[0];
  assert.equal(unavailable.quality, 'unavailable');
  assert.ok(unavailable.reason);
});

test('reordering time slices keeps an otherwise identical job idempotent', (t) => {
  const store = setup(t);
  const later = structuredClone(grid);
  later.valid_at = '2026-11-27T10:00:00Z';
  later.rows[0][1] = 0.4;
  assert.equal(runFixtureGrid(store, job([grid, later])).frame_count, 12);
  assert.equal(runFixtureGrid(store, job([later, grid])).frame_count, 12);
  const response = store.readLatestForecast(35.5411, 129.3113, 'fixture');
  assert.equal(response.run_id, 'grid-job');
  assert.deepEqual(response.frames.map((frame) => frame.valid_at), [grid.valid_at, later.valid_at]);
  assert.deepEqual(response.frames.map((frame) => frame.depth_m), [0.1, 0.4]);
});

test('a conflicting published run id does not register a different grid coverage', (t) => {
  const store = setup(t);
  runFixtureGrid(store, job());
  const original = store.readLatestForecast(35.5411, 129.3113, 'fixture');
  const moved = structuredClone(grid);
  moved.grid_id = 'different-grid';
  moved.west += 1;
  assert.throws(() => runFixtureGrid(store, { ...job([moved]), area_id: 'different-area' }), ForecastConflictError);
  assert.equal(store.readLatestForecast(moved.south + moved.cell_height / 2,
    moved.west + moved.cell_width / 2, 'fixture').status, 'out_of_coverage');
  assert.deepEqual(store.readLatestForecast(35.5411, 129.3113, 'fixture'), original);
  assert.equal(store.inspectRun('grid-job').state, 'published');
});

test('overlap while staging a later cell rolls back earlier cells and the new run', (t) => {
  const store = setup(t);
  const latitude = grid.south + grid.cell_height / 2;
  const firstLongitude = grid.west + grid.cell_width / 2;
  const blockerLongitude = grid.west + grid.cell_width * 2.5;
  store.registerLocation({
    location_id: 'existing-point',
    area_id: 'existing-area',
    data_mode: 'fixture',
    point: { lat: latitude, lon: blockerLongitude },
  });
  assert.throws(() => runFixtureGrid(store, job()), ForecastConflictError);
  assert.equal(store.inspectRun('grid-job'), null);
  assert.equal(store.readLatestForecast(latitude, firstLongitude, 'fixture').status, 'out_of_coverage');
  assert.equal(store.readLatestForecast(latitude, blockerLongitude, 'fixture').status, 'no_data');
});
