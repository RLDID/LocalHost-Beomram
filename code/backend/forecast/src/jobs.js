import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildGridFrames } from './grid.js';
import { ForecastConflictError, ForecastStorageError } from './errors.js';
import * as v from './validation.js';

function artifact(source, value) {
  return { source, sha256: createHash('sha256').update(v.canonical(value)).digest('hex') };
}

function completeRun(store, definition, entries, locations) {
  store.stageRun(definition, locations);
  const run = store.inspectRun(definition.run_id);
  // Definitions include source digests, so retries with changed source data conflict.
  if (run.state === 'published') return;
  if (run.state === 'failed') throw new ForecastConflictError('A failed job requires a new run_id.');
  try {
    for (const entry of entries) store.saveFrame(definition.run_id, entry.location_id, entry.frame);
    store.publishRun(definition.run_id);
  } catch (error) {
    // Storage failures do not prove the input or calculation failed. Keep committed
    // progress so the same job can resume after the caller restores DB access.
    if (error instanceof ForecastStorageError) throw error;
    try { store.failRun(definition.run_id, 'Frame processing or publication failed.'); } catch { /* Original error wins. */ }
    if (error instanceof ForecastConflictError) {
      // Another writer may have completed this exact manifest after our state read.
      // failRun cannot change a published run; check afterwards to cover that race.
      try {
        if (store.inspectRun(definition.run_id)?.state === 'published') return;
      } catch { /* Preserve the original conflict if completion cannot be confirmed. */ }
    }
    throw error;
  }
}

function publishFixtureForecast(store, forecast, source, locationId, locations) {
  v.assert(forecast.data_mode === 'fixture', 'A fixture forecast is required.');
  const entries = forecast.frames.map((frame) => ({ location_id: locationId, frame: v.frame(frame) }));
  completeRun(store, {
    run_id: forecast.run_id, issued_at: forecast.issued_at, data_mode: 'fixture', model_version: 'fixture-import-v1',
    input_ids: [], // The fixture defines the depths independently of any stored rainfall.
    input_artifacts: [artifact(source, forecast)],
    expected: entries.map((item) => ({ location_id: item.location_id, valid_at: item.frame.valid_at })),
  }, entries, locations);
  return { run_id: forecast.run_id, frame_count: entries.length };
}

/** Load the repository's exact API contract example as an explicitly synthetic run. */
export function seedDemo(store) {
  const examples = new URL('../../../../data/examples/', import.meta.url);
  const forecast = JSON.parse(readFileSync(new URL('forecast.json', examples), 'utf8'));
  const rain = JSON.parse(readFileSync(new URL('rain.json', examples), 'utf8'));
  store.ingestRain(rain);
  const locationId = 'demo-point-01';
  const location = { location_id: locationId, area_id: 'demo-area-01', data_mode: 'fixture', point: forecast.point };
  return publishFixtureForecast(store, forecast, 'data/examples/forecast.json', locationId, [location]);
}

/** Register both T09 sites together, publishing only the hotel source frames. */
export function seedGuardianDemo(store) {
  const forecast = JSON.parse(readFileSync(new URL('../fixtures/guardian-hotel.json', import.meta.url), 'utf8'));
  const locations = forecast.sites.map(({ site_id, point }) => ({
    location_id: site_id, area_id: site_id, data_mode: 'fixture', point,
  }));
  return publishFixtureForecast(store, forecast, 'code/backend/forecast/fixtures/guardian-hotel.json',
    forecast.site_id, locations);
}

/** Create all time/location frames before staging a fixture run in the database. */
export function runFixtureGrid(store, { run_id, issued_at, area_id, grids }) {
  v.text(area_id, 'area_id'); v.text(run_id, 'run_id'); v.timestamp(issued_at, 'issued_at');
  v.assert(Array.isArray(grids) && grids.length > 0, 'grids must contain at least one time slice.');
  const slices = grids.map(buildGridFrames);
  const layout = (cells) => v.canonical(cells.map(({ location_id, bounds, point }) => ({ location_id, bounds, point })));
  v.assert(slices.every((slice) => layout(slice) === layout(slices[0])), 'All times must use the same grid layout and grid_id.');
  const times = slices.map((slice) => slice[0].frame.valid_at);
  v.assert(new Set(times).size === times.length, 'Grid times must be unique.');
  const locations = slices[0].map((cell) => ({ location_id: cell.location_id, area_id, data_mode: 'fixture',
    point: cell.point, bounds: cell.bounds }));
  const entries = slices.flat();
  completeRun(store, {
    run_id, issued_at, data_mode: 'fixture', model_version: 'fixture-grid-v1', input_ids: [],
    input_artifacts: grids.map((grid) => artifact(`${grid.grid_id}@${grid.valid_at}`, grid)),
    expected: entries.map((item) => ({ location_id: item.location_id, valid_at: item.frame.valid_at })),
  }, entries, locations);
  return { run_id, frame_count: entries.length };
}
