import { readFileSync } from 'node:fs';

function readExample(name) {
  return JSON.parse(readFileSync(new URL(`../../../data/examples/${name}.json`, import.meta.url), 'utf8'));
}

const alerts = readExample('alerts');
const forecast = readExample('forecast');
const scenarioAlerts = readExample('rain-scenario-alerts');
const extreme = readExample('rain-extreme-forecast');
const timeline = readExample('rain-demo-timeline');
const scenarioDates = new Map(timeline.steps.map(step => [step.scenario_id, step.valid_at]));

// Independent rainfall fixtures for demo and API responses.
const standardScenarioFrames = new Map([
  ['rain-none', {
    quality: 'estimated', depth_m: 0, depth_range_m: null, risk_types: [],
    extent: { type: 'FeatureCollection', features: [] },
  }],
  ['rain-advisory', forecast.frames[0]],
  ['rain-warning', forecast.frames[1]],
]);

const outsideReason = '고정 시연 지점에서만 합성 자료를 제공합니다.';
export const scenarioIds = new Set(scenarioAlerts.scenario_options.map(option => option.scenario_id));
export const fixturePoint = forecast.point;

export function isFixturePoint({ lat, lon }) {
  return lat === fixturePoint.lat && lon === fixturePoint.lon;
}

export function emptyAlerts(dataMode, status, reason) {
  return {
    schema_version: '1.0', data_mode: dataMode, status, reason, as_of: null, alerts: [],
  };
}

export function emptyForecast(dataMode, point, status, reason) {
  return {
    schema_version: '1.0', data_mode: dataMode, status, reason,
    run_id: null, issued_at: null, point, frames: [],
  };
}

export function fixtureAlerts(point, scenarioId) {
  let response = scenarioId === null ? alerts : {
    ...scenarioAlerts, as_of: scenarioDates.get(scenarioId),
  };
  if (!isFixturePoint(point)) response = emptyAlerts('fixture', 'out_of_coverage', outsideReason);
  return { ...response, scenario_id: scenarioId, scenario_options: scenarioAlerts.scenario_options };
}

export function fixtureForecast(point, scenarioId) {
  if (!isFixturePoint(point)) {
    return { ...emptyForecast('fixture', point, 'out_of_coverage', outsideReason), scenario_id: scenarioId };
  }
  if (scenarioId === null) return { ...forecast, scenario_id: null };
  if (scenarioId === extreme.scenario_id) return extreme;

  const frame = standardScenarioFrames.get(scenarioId);
  const validAt = scenarioDates.get(scenarioId);
  if (!frame || !validAt) {
    return {
      ...emptyForecast('fixture', point, 'no_data', '이 장면의 합성 예측 자료가 없습니다.'),
      scenario_id: scenarioId,
    };
  }
  return {
    ...forecast, scenario_id: scenarioId, run_id: `demo-${scenarioId}-01`,
    issued_at: extreme.issued_at, frames: [{ ...frame, valid_at: validAt }],
  };
}
