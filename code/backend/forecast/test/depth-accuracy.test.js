import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateDepthAccuracy } from '../src/depth-accuracy.js';
import { ForecastConflictError, ForecastValidationError } from '../src/errors.js';
import { importModeledDepthGrid } from '../src/live-depth.js';
import { openForecastStore } from '../src/store.js';

const site = { site_id: 'test-street', point: { lat: 35.16094, lon: 129.1672 } };
const eventId = 'test-event';
const runId = 'test-model-run';
const range = { depth_range_m: [0.1, 0.3] };
const time = (minute) => `2026-11-27T08:${String(minute).padStart(2, '0')}:00Z`;
const row = (minute, depth_m) => ({ observed_at: time(minute), depth_m });

function modelStore(t, depths) {
  const store = openForecastStore(':memory:');
  t.after(() => store.close());
  importModeledDepthGrid(store, {
    kind: 'modeled_depth_grid', data_mode: 'live', run_id: runId, model_version: 'test-model/1',
    source: 'Example agency', source_record_id: 'test-model-product', revision: '1', event_id: eventId,
    site, issued_at: time(0), depth_unit: 'm', vertical_reference: 'ground', temporal_statistic: 'instantaneous',
    crs: 'EPSG:4326', grid: { west: 129.16, south: 35.16, cell_width: 0.01, cell_height: 0.01,
      row_order: 'south_to_north', column_order: 'west_to_east' },
    slices: depths.map((depth, minute) => ({ valid_at: time(minute), rows: [[depth]] })),
  });
  return store;
}

function readings(records, overrides) {
  return {
    kind: 'observed_point_depth', data_mode: 'live', site, event_id: eventId,
    source: 'Example agency', source_record_id: 'independent-road-sensor', revision: '2',
    crs: 'EPSG:4326', depth_unit: 'm', vertical_reference: 'ground', temporal_statistic: 'instantaneous',
    records, ...overrides,
  };
}

function evaluate(store, observations) {
  return evaluateDepthAccuracy(store, { runId, siteId: site.site_id, observations });
}

function surveyedPeak(start, end, depth, overrides) {
  const base = readings([]);
  delete base.records;
  return { ...base, kind: 'surveyed_peak_depth', temporal_statistic: 'event_maximum',
    source_record_id: 'independent-flood-mark-survey', window_start: start, window_end: end, peak_depth_m: depth, ...overrides };
}

test('scores exact point pairs including measured zero and counts range endpoints separately', (t) => {
  const store = modelStore(t, [0, 0.4, 0.1, range, range, range, null, 0.5, 0.2]);
  const observations = readings([
    row(0, 0), row(1, 0.1), row(2, 0.5), row(3, 0.1), row(4, 0.3), row(5, 0.5),
    row(6, 0.2), row(7, null), { observed_at: time(1).replace('Z', '.001Z'), depth_m: 0.2 },
    { observed_at: time(1).replace('Z', '.000Z'), depth_m: 0.1 },
  ]);
  const result = evaluate(store, observations);
  assert.equal(result.run_id, runId);
  assert.equal(result.event_id, eventId);
  assert.equal(result.site_id, site.site_id);
  assert.deepEqual(result.point, site.point);
  assert.equal(result.issued_at, time(0));
  assert.equal(result.model_version, 'test-model/1');
  assert.equal(result.source_record_id, observations.source_record_id);
  assert.match(result.observations_sha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(result.counts, {
    forecast_frames: 9, observation_rows: 10, duplicate_observations: 1,
    missing_observations: 1, positive_observations: 7, unmatched_observations: 1,
    unobserved_forecast_frames: 2, unavailable_forecasts: 1,
    point_pairs: 3, positive_point_pairs: 2, range_pairs: 3, positive_range_pairs: 3, range_hits: 2,
  });
  assert.ok(Math.abs(result.mae_m - (0.3 + 0.4) / 3) < 1e-14);
  assert.ok(Math.abs(result.rmse_m - Math.sqrt((0.09 + 0.16) / 3)) < 1e-14);
  assert.equal(result.range_hit_rate, 2 / 3);
});

test('zero error requires usable samples and missing samples cannot become perfect predictions', (t) => {
  const store = modelStore(t, [0]);
  for (const records of [[], [row(0, null)], [row(1, 0)]]) {
    const result = evaluate(store, readings(records));
    assert.equal(result.counts.point_pairs, 0);
    assert.equal(result.mae_m, null);
    assert.equal(result.rmse_m, null);
    assert.equal(result.range_hit_rate, null);
  }
  const result = evaluate(store, readings([row(0, 0)]));
  assert.equal(result.counts.point_pairs, 1);
  assert.equal(result.counts.positive_point_pairs, 0);
  assert.equal(result.mae_m, 0);
  assert.equal(result.rmse_m, 0);
});

test('rejects unrelated places, events, data products, references and unsupported observations', (t) => {
  const store = modelStore(t, [0]);
  for (const invalid of [
    { site: { ...site, site_id: 'another-street' } },
    { site: { ...site, point: { ...site.point, lat: site.point.lat + 0.00001 } } },
    { event_id: 'other-storm' }, { source_record_id: 'test-model-product' }, { source: '' }, { revision: '' },
    { data_mode: 'fixture' }, { kind: 'river_level' }, { vertical_reference: 'sea_level' },
    { temporal_statistic: 'event_maximum' }, { depth_unit: 'cm' }, { crs: 'EPSG:3857' },
    { nodata_value: 9999, records: [row(0, 9999)] }, { site: { ...site, offset_m: 2.5 } },
    { records: [row(0, -0.1)] }, { records: [row(0, '0.1')] },
    { records: [{ observed_at: '2026-02-30T08:00:00Z', depth_m: 0 }] },
    { records: [{ ...row(0, 0), site_id: 'another-street' }] },
  ]) {
    assert.throws(() => evaluate(store, readings([row(0, 0)], invalid)), ForecastValidationError);
  }
  for (const depth of [null, 0.2]) {
    assert.throws(() => evaluate(store, readings([row(0, 0), row(0, depth)])), ForecastConflictError);
  }
  const isolated = openForecastStore(':memory:');
  t.after(() => isolated.close());
  assert.throws(() => evaluate(isolated, readings([row(0, 0)])), ForecastValidationError);
  isolated.stageRun({
    run_id: runId, issued_at: time(0), data_mode: 'fixture', model_version: 'test-fixture', input_ids: [],
    expected: [{ location_id: site.site_id, valid_at: time(0) }],
  }, [{ location_id: site.site_id, area_id: site.site_id, data_mode: 'fixture', point: site.point }]);
  isolated.saveFrame(runId, site.site_id, {
    valid_at: time(0), quality: 'estimated', depth_m: 0, depth_range_m: null, extent: null, risk_types: [],
  });
  isolated.publishRun(runId);
  assert.throws(() => evaluate(isolated, readings([row(0, 0)])), ForecastValidationError);
});

test('compares an independent event survey with only the model samples inside its inclusive window', (t) => {
  const store = modelStore(t, [9, 0, 0.5, 0.5, range, 12]);
  const result = evaluate(store, surveyedPeak(time(1), time(4), 0.75));
  assert.equal(result.comparison, 'surveyed_peak_vs_sampled_window');
  assert.equal(result.model_spans_window, true);
  assert.equal(result.first_sample_at, time(1));
  assert.equal(result.last_sample_at, time(4));
  assert.equal(result.longest_unsampled_interval_s, 60);
  assert.deepEqual(result.counts, { forecast_frames: 6, window_frames: 4, numeric_frames: 3, range_frames: 1, unavailable_frames: 0 });
  assert.equal(result.surveyed_peak_m, 0.75);
  assert.equal(result.sampled_peak_lower_m, 0.5);
  assert.equal(result.sampled_peak_upper_m, 0.5);
  assert.equal(result.sampled_peak_m, 0.5);
  assert.equal(result.sampled_peak_at, time(2));
  assert.equal(result.sampled_peak_minus_survey_m, -0.25);
  assert.equal(result.sampled_peak_minus_survey_range_m, null);
  assert.equal('mae_m' in result || 'rmse_m' in result, false);
});

test('a peak survey reports remaining bounds, gaps and partial time coverage without extrapolating', (t) => {
  const store = modelStore(t, [0.125, { depth_range_m: [0.25, 0.75] }, null, 0.5]);
  const ranged = evaluate(store, surveyedPeak(time(0), time(1), 0.5));
  assert.equal(ranged.sampled_peak_m, null);
  assert.equal(ranged.sampled_peak_at, null);
  assert.deepEqual([ranged.sampled_peak_lower_m, ranged.sampled_peak_upper_m], [0.25, 0.75]);
  assert.deepEqual(ranged.sampled_peak_minus_survey_range_m, [-0.25, 0.25]);
  const missing = evaluate(store, surveyedPeak(time(0), time(3), 0.5));
  assert.equal(missing.counts.unavailable_frames, 1);
  assert.equal(missing.longest_unsampled_interval_s, 120);
  assert.equal(missing.sampled_peak_lower_m, 0.5);
  assert.equal(missing.sampled_peak_upper_m, null);
  assert.equal(missing.sampled_peak_minus_survey_m, null);
  assert.equal(missing.sampled_peak_minus_survey_range_m, null);
  const partial = evaluate(store, surveyedPeak(time(3), time(4), 0.25));
  assert.equal(partial.model_spans_window, false);
  assert.equal(partial.counts.window_frames, 1);
  assert.equal(partial.sampled_peak_m, 0.5);
  assert.equal(partial.sampled_peak_minus_survey_m, null);
  const unsampled = evaluate(store, surveyedPeak('2026-11-27T08:00:00.001Z', '2026-11-27T08:00:59Z', 0));
  assert.equal(unsampled.model_spans_window, true);
  assert.equal(unsampled.counts.window_frames, 0);
  assert.equal(unsampled.first_sample_at, null);
  assert.equal(unsampled.sampled_peak_lower_m, null);
  assert.equal(unsampled.sampled_peak_upper_m, null);
  assert.equal(unsampled.sampled_peak_minus_survey_m, null);
});

test('survey peaks require a positive duration, compatible independent provenance and an explicit nonnegative maximum', (t) => {
  const store = modelStore(t, [0, 0]);
  const dry = evaluate(store, surveyedPeak(time(0), time(1), 0));
  assert.equal(dry.sampled_peak_m, 0);
  assert.equal(dry.sampled_peak_minus_survey_m, 0);
  for (const override of [
    { window_start: time(1) }, { window_start: time(2) }, { peak_depth_m: null }, { peak_depth_m: -0.2 },
    { event_id: 'another-event' }, { vertical_reference: 'sea_level' }, { records: [] },
    { source_record_id: 'test-model-product' }, { temporal_statistic: 'instantaneous' },
  ]) {
    assert.throws(() => evaluate(store, surveyedPeak(time(0), time(1), 0, override)), ForecastValidationError);
  }
});
