import { createHash } from 'node:crypto';
import { ForecastConflictError } from './errors.js';
import * as v from './validation.js';

function observationSite(observations) {
  v.object(observations, 'observations');
  const isPeak = observations.kind === 'surveyed_peak_depth';
  v.assert(isPeak || observations.kind === 'observed_point_depth', 'Unsupported kind of depth observation.');
  const supported = ['kind', 'data_mode', 'event_id', 'source', 'source_record_id', 'revision',
    'crs', 'depth_unit', 'vertical_reference', 'temporal_statistic', 'site',
    ...(isPeak ? ['window_start', 'window_end', 'peak_depth_m'] : ['records'])];
  v.assert(Object.keys(observations).every(key => supported.includes(key)),
    'Unknown observation fields must be resolved before comparison.');
  v.assert(observations.data_mode === 'live',
    'Accuracy comparison requires live point depth observations.');
  v.assert(observations.crs === 'EPSG:4326' && observations.depth_unit === 'm' &&
    observations.vertical_reference === 'ground', 'Expected local-ground depth in meters at a WGS84 point.');
  v.assert(observations.temporal_statistic === (isPeak ? 'event_maximum' : 'instantaneous'),
    'Observation temporal statistic does not match its kind.');
  for (const key of ['event_id', 'source', 'source_record_id', 'revision']) v.text(observations[key], key);
  v.object(observations.site, 'site');
  v.assert(Object.keys(observations.site).every(key => key === 'site_id' || key === 'point'), 'Unexpected site fields.');
  v.text(observations.site.site_id, 'site_id');
  const point = v.point(observations.site.point);
  v.assert(Object.keys(observations.site.point).every(key => key === 'lat' || key === 'lon'), 'Unexpected point fields.');
  return point;
}

function observationSeries(records) {
  v.assert(Array.isArray(records), 'records must be an array.');
  const byTime = new Map();
  for (const record of records) {
    v.object(record, 'observation');
    // One product, reference, unit and site apply to this entire series.
    v.assert(Object.keys(record).every((key) => key === 'observed_at' || key === 'depth_m'),
      'Each normalized observation accepts only observed_at and depth_m.');
    const time = v.timestamp(record.observed_at, 'observed_at');
    const depth = record.depth_m === null ? null : v.number(record.depth_m, 'observed depth_m', 0);
    if (byTime.has(time) && byTime.get(time) !== depth) {
      throw new ForecastConflictError('Conflicting observations have the same observed_at.');
    }
    byTime.set(time, depth);
  }
  return byTime;
}

function pointErrors(errors) {
  if (errors.length === 0) return { mae_m: null, rmse_m: null };
  // Scale first so large finite depths do not overflow when squared or summed.
  const scale = errors.reduce((maximum, error) => Math.max(maximum, error), 0) || 1;
  let absolute = 0;
  let squared = 0;
  for (const error of errors) {
    const scaled = error / scale;
    absolute += scaled;
    squared += scaled * scaled;
  }
  return { mae_m: (absolute / errors.length) * scale, rmse_m: Math.sqrt(squared / errors.length) * scale };
}

function compareAtObservationTimes(modelFrames, records) {
  const byTime = observationSeries(records);
  const frames = new Map(modelFrames.map((frame) => [frame.valid_at, frame]));
  const counts = {
    forecast_frames: frames.size,
    observation_rows: records.length,
    duplicate_observations: records.length - byTime.size,
    missing_observations: 0,
    positive_observations: 0,
    unmatched_observations: 0,
    unobserved_forecast_frames: frames.size,
    unavailable_forecasts: 0,
    point_pairs: 0, positive_point_pairs: 0,
    range_pairs: 0, positive_range_pairs: 0, range_hits: 0,
  };
  const errors = [];
  for (const [time, depth] of byTime) {
    if (depth === null) {
      counts.missing_observations++;
      continue;
    }
    if (depth > 0) counts.positive_observations++;
    const frame = frames.get(time);
    if (!frame) {
      counts.unmatched_observations++;
      continue;
    }
    counts.unobserved_forecast_frames--;
    if (frame.quality === 'estimated') {
      errors.push(Math.abs(frame.depth_m - depth));
      counts.point_pairs++;
      if (depth > 0) counts.positive_point_pairs++;
    } else if (frame.quality === 'range_only') {
      const [lower, upper] = frame.depth_range_m;
      counts.range_pairs++;
      if (depth > 0) counts.positive_range_pairs++;
      if (lower <= depth && depth <= upper) counts.range_hits++;
    } else {
      counts.unavailable_forecasts++;
    }
  }
  return { counts, ...pointErrors(errors), range_hit_rate: counts.range_pairs ? counts.range_hits / counts.range_pairs : null };
}

function compareSurveyedPeak(frames, survey) {
  const windowStart = v.timestamp(survey.window_start, 'window_start');
  const windowEnd = v.timestamp(survey.window_end, 'window_end');
  const start = Date.parse(windowStart);
  const end = Date.parse(windowEnd);
  v.assert(start < end, 'The surveyed event window must have a positive duration.');
  const surveyedPeak = v.number(survey.peak_depth_m, 'peak_depth_m', 0);
  // The published site series is ordered by its actual UTC valid times.
  const inWindow = frames.filter(frame => {
    const at = Date.parse(frame.valid_at);
    return start <= at && at <= end;
  });
  const counts = { forecast_frames: frames.length, window_frames: inWindow.length,
    numeric_frames: 0, range_frames: 0, unavailable_frames: 0 };
  let lower = null;
  let upper = null;
  let highestLowerAt = null;
  let lastUsable = start;
  let largestGap = 0;
  for (const frame of inWindow) {
    if (frame.quality === 'unavailable') {
      counts.unavailable_frames++;
      continue;
    }
    const sampleTime = Date.parse(frame.valid_at);
    largestGap = Math.max(largestGap, sampleTime - lastUsable);
    lastUsable = sampleTime;
    let low = frame.depth_m;
    let high = frame.depth_m;
    if (frame.quality === 'range_only') {
      [low, high] = frame.depth_range_m;
      counts.range_frames++;
    } else {
      counts.numeric_frames++;
    }
    if (lower === null || low > lower) {
      lower = low;
      highestLowerAt = frame.valid_at;
    }
    upper = upper === null ? high : Math.max(upper, high);
  }
  // A missing frame can have been deeper than every available frame.
  if (counts.unavailable_frames > 0) upper = null;
  const exactPeak = lower !== null && lower === upper;
  const coversWindow = frames.length > 0 && Date.parse(frames[0].valid_at) <= start && Date.parse(frames.at(-1).valid_at) >= end;
  return {
    comparison: 'surveyed_peak_vs_sampled_window', window_start: windowStart, window_end: windowEnd,
    surveyed_peak_m: surveyedPeak, counts, model_spans_window: coversWindow,
    first_sample_at: inWindow[0]?.valid_at ?? null, last_sample_at: inWindow.at(-1)?.valid_at ?? null,
    longest_unsampled_interval_s: Math.max(largestGap, end - lastUsable) / 1000,
    sampled_peak_lower_m: lower, sampled_peak_upper_m: upper,
    sampled_peak_m: exactPeak ? lower : null, sampled_peak_at: exactPeak ? highestLowerAt : null,
    sampled_peak_minus_survey_m: coversWindow && exactPeak ? lower - surveyedPeak : null,
    sampled_peak_minus_survey_range_m: coversWindow && !exactPeak && upper !== null ? [lower - surveyedPeak, upper - surveyedPeak] : null,
  };
}

/** Compare a published model event with an independent series or a documented surveyed maximum. */
export function evaluateDepthAccuracy(store, { runId, siteId, observations }) {
  v.text(runId, 'run_id'); v.text(siteId, 'site_id');
  const point = observationSite(observations);
  v.assert(observations.site.site_id === siteId, 'Observation site_id must match the requested site.');
  const series = store.readPublishedSiteSeries(runId, siteId);
  v.assert(series && series.data_mode === 'live', 'The requested site requires a published live forecast run.');
  v.assert(series.point.lat === point.lat && series.point.lon === point.lon, 'Observation and forecast coordinates must match.');
  v.assert(series.event_id === observations.event_id, 'Observation and modeled event_id must match.');
  v.assert(!series.input_sources.some((input) => input.source === observations.source &&
    input.source_record_id === observations.source_record_id), 'The observation product also supplied an input to this model run.');
  const result = observations.kind === 'surveyed_peak_depth'
    ? compareSurveyedPeak(series.frames, observations) : compareAtObservationTimes(series.frames, observations.records);
  return {
    run_id: series.run_id, site_id: siteId, point, event_id: series.event_id,
    issued_at: series.issued_at, model_version: series.model_version,
    source: observations.source, source_record_id: observations.source_record_id, revision: observations.revision,
    observations_sha256: createHash('sha256').update(v.canonical(observations)).digest('hex'),
    ...result,
  };
}
