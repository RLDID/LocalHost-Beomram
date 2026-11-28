import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createGuardianFrames } from '../guardian-state.js';
import { showCrossingReferenceZero } from '../crossing-reference.js';
import { wardLocation, wardSample } from '../../web/server/ward-crossing.mjs';

const fixtures = JSON.parse(await readFile(new URL('../examples/guardian/scenario.json', import.meta.url)));
test('the local example uses the published T09 risk frames, site presets and dry opening', async () => {
  const canonical = JSON.parse(await readFile(new URL('../../../data/examples/guardian-demo.json', import.meta.url)));
  assert.deepEqual(fixtures.sites, canonical.site_presets);
  assert.deepEqual(fixtures.warning, canonical.warning_frame);
  assert.deepEqual(fixtures.danger, canonical.danger_frame);
  assert.deepEqual(fixtures.geoje, { ...canonical.site_switch_cases.geoje_no_forecast, data_mode: 'fixture' });
  assert.equal(fixtures.outlook.frame_key.valid_at, canonical.steps[0].simulated_at);
  assert.equal(fixtures.outlook.depth_cm, canonical.steps[0].expected.city_depth_cm);
});

function state(name, revision) {
  const risk = structuredClone(fixtures[name]), key = risk.frame_key;
  return { demo_id: key.demo_id, revision, environment_mode: 'scenario', ward_location: fixtures.sites.find(s => s.site_id === key.site_id),
    environment: { site_id: key.site_id, data_mode: 'fixture', scenario_id: key.scenario_id,
      simulated_at: key.valid_at ?? fixtures.danger.frame_key.valid_at }, risk };
}

const observedAt = '2026-11-28T19:00:00+09:00';
const currentWeather = { status: 'fresh', observed_at: observedAt, rain_1h_mm: 4.5 };

test('only a missing point reading at the registered crossing qualifies for the portrait ground reference', () => {
  const sample = state('danger', 1);
  const missing = wardSample({ ...sample.risk, data_mode: 'live' });
  function reference(response) {
    let frame;
    const view = createGuardianFrames(value => { frame = value; });
    assert.ok(view.setState(response));
    return showCrossingReferenceZero(frame);
  }
  for (const environment_mode of ['current', 'scenario']) {
    const response = { ...sample, environment_mode, ward_sample: missing };
    assert.equal(reference(response), true);
    assert.equal(reference({ ...response, ward_sample: undefined }), false);
    assert.equal(reference({ ...response, ward_sample: { ...missing, point: sample.ward_location.point } }), false);
  }
  // A GPS-only/current point even at the exact crossing has no ward registration.
  assert.equal(reference({ ...sample, environment_mode: 'current', ward_location: wardLocation }), false);
  assert.equal(reference({ ...state('geoje', 1), ward_sample: missing }), false);
  const atCrossing = { ...sample, ward_sample: wardSample(sample.risk) };
  assert.notEqual(atCrossing.ward_sample.depth_cm, null);
  assert.equal(reference(atCrossing), false);
  assert.equal(reference({ ...sample, ward_sample: { ...missing, quality: 'estimated', depth_cm: 0 } }), false);
  assert.equal(reference({ ...sample, ward_sample: { ...missing, quality: 'range_only', depth_range_cm: [25, 40] } }), false);
});

test('current is the default and uses only the observed hour for both registered points', () => {
  const frames = [], view = createGuardianFrames(f => frames.push(f));
  const current = { ...state('danger', 5), current_weather: currentWeather };
  delete current.environment_mode;
  current.environment.rain_mm = 300;
  current.ward_sample = { point: { lat: 35.161, lon: 129.167 }, label: '횡단보도', depth_cm: 72, source: 'district-model' };
  assert.ok(view.setState(current));
  const person = frames.at(-1), map = person.mapFrame;
  assert.deepEqual(person.location.point, current.ward_sample.point);
  assert.deepEqual(map.location, current.ward_location);
  for (const frame of [person, map]) {
    assert.equal(frame.environmentMode, 'current');
    assert.equal(frame.mode, 'live');
    assert.equal(frame.weatherStatus, 'fresh');
    assert.equal(frame.rainMm, 4.5);
    assert.equal(frame.time, observedAt);
    assert.equal(frame.simulatedAt, observedAt);
    assert.equal(frame.quality, 'unavailable');
    for (const field of ['depthCm', 'rangeCm', 'extent']) assert.equal(frame[field], null);
    assert.deepEqual(frame.key, { demo_id: current.demo_id, site_id: current.ward_location.site_id,
      scenario_id: 'current-weather', run_id: null, valid_at: null, frame_revision: 5 });
  }
  assert.equal(view.depthCm, null);
  assert.equal(view.setExtent(person.key, current.risk.extent), false);
});

test('only a fresh, dated, finite nonnegative measurement renders rain or an observation clock', () => {
  for (const [mode, weather, status, rain] of [
    ['current', { ...currentWeather, rain_1h_mm: 0 }, 'fresh', 0],
    ['current', { ...currentWeather, status: 'stale' }, 'stale', null],
    ['current', { ...currentWeather, status: 'unavailable' }, 'unavailable', null],
    ['current', { ...currentWeather, rain_1h_mm: null }, 'unavailable', null],
    ['current', { ...currentWeather, rain_1h_mm: -1 }, 'unavailable', null],
    ['current', { ...currentWeather, observed_at: '2026-11-27' }, 'unavailable', null],
    ['current', undefined, 'unavailable', null],
    ['unknown', currentWeather, 'unavailable', null]
  ]) {
    let frame;
    const current = { ...state('danger', 1), risk: null, environment_mode: mode, current_weather: weather };
    assert.ok(createGuardianFrames(f => { frame = f; }).setState(current));
    assert.equal(frame.weatherStatus, status);
    assert.equal(frame.rainMm, rain);
    assert.equal(frame.time, status === 'fresh' ? observedAt : null);
    assert.equal(frame.simulatedAt, frame.time);
  }
});

test('switching modes with a reused forecast discards late scenario water and restores the explicit scenario', () => {
  const frames = [], view = createGuardianFrames(f => frames.push(f));
  const scenario = state('danger', 4);
  assert.ok(view.setState(scenario));
  assert.equal(view.depthCm, 40);
  const pending = view.beginUpdate(), selected = view.beginUpdate();
  const current = { ...scenario, revision: 5, environment_mode: 'current', current_weather: currentWeather };
  assert.ok(view.setState(current, selected));
  assert.equal(view.setState(scenario, pending), false);
  assert.equal(view.setState(scenario), false);
  assert.equal(view.setState({ ...scenario, revision: 5 }), false);
  assert.equal(view.setState({ ...scenario, revision: undefined }), false);
  assert.equal(view.setExtent(scenario.risk.frame_key, scenario.risk.extent), false);
  assert.equal(view.depthCm, null);
  assert.ok(view.setState({ ...scenario, revision: 6 }));
  assert.equal(view.depthCm, 40);
  assert.deepEqual(frames.at(-1).extent, scenario.risk.extent);
  assert.equal(view.setState(current), false);
});

test('an applied mode switch supersedes an already started request, including a response without a revision', () => {
  const view = createGuardianFrames();
  const scenario = state('danger', undefined);
  assert.ok(view.setState(scenario));
  const slow = view.beginUpdate();
  const observed = { demo_id: scenario.demo_id, ward_location: scenario.ward_location, current_weather: currentWeather };
  assert.ok(view.setState(observed));
  assert.equal(view.setState(scenario, slow), false);
  assert.equal(view.depthCm, null);
});

test('an observation can advance or expire between state edits without replaying older measurements', () => {
  const frames = [], view = createGuardianFrames(f => frames.push(f));
  const response = { ...state('danger', 5), environment_mode: 'current', current_weather: currentWeather };
  assert.ok(view.setState(response));
  const next = { ...response, current_weather: { ...currentWeather, rain_1h_mm: 0, observed_at: '2026-11-28T20:00:00+09:00' } };
  assert.ok(view.setState(next));
  assert.equal(view.setState(response), false);
  assert.equal(frames.at(-1).rainMm, 0);
  assert.ok(view.setState({ ...next, current_weather: { ...next.current_weather, status: 'stale' } }));
  assert.equal(frames.at(-1).rainMm, null);
  assert.equal(frames.at(-1).time, null);
  assert.equal(view.setState(next), false);
  assert.ok(view.setState({ ...next, current_weather: { ...next.current_weather, observed_at: '2026-11-28T21:00:00+09:00' } }));
  assert.equal(frames.at(-1).weatherStatus, 'fresh');
  const cached = { ...response, revision: 6, current_weather: { ...currentWeather, status: 'stale' } };
  assert.ok(view.setState(cached));
  assert.equal(frames.at(-1).time, null);
  assert.equal(frames.at(-1).rainMm, null);
  assert.equal(view.setState({ ...next, revision: 6 }), false);
});

test('cm values, polygon metres and missing forecast stay independent, including a run without a timestamp', () => {
  const shown = [], view = createGuardianFrames(frame => shown.push(frame));
  for (const [i, id] of ['outlook', 'warning', 'danger'].entries()) assert.ok(view.setState(state(id, i + 1)));
  assert.deepEqual(shown.map(f => f.depthCm), [0, 10, 40]);
  assert.deepEqual(shown[2].extent.features.map(f => f.properties.depth_range_m), [[.3,.5],[.8,1.2]]);
  const next = state('danger', 4);
  next.risk.frame_key.frame_revision = 4;
  next.risk.depth_cm = 12.5;
  assert.ok(view.setState(next));
  assert.equal(shown.at(-1).depthCm, 12.5);
  const range = state('danger', 5);
  range.risk.frame_key.frame_revision = 5;
  Object.assign(range.risk, { quality: 'range_only', depth_cm: null, depth_range_cm: [40,60] });
  assert.ok(view.setState(range));
  assert.equal(shown.at(-1).depthCm, null);
  assert.deepEqual(shown.at(-1).rangeCm, [40,60]);
  const invalid = structuredClone(range);
  invalid.revision++; invalid.risk.frame_key.frame_revision++;
  invalid.risk.depth_range_cm.reverse();
  assert.ok(view.setState(invalid));
  assert.equal(shown.at(-1).quality, 'unavailable');
  assert.equal(shown.at(-1).extent.features.length, 2);
  const geoje = state('geoje', 7);
  assert.ok(view.setState(geoje));
  assert.equal(shown.at(-1).quality, 'unavailable');
  assert.equal(shown.at(-1).key.valid_at, null);
  assert.equal(shown.at(-1).time, geoje.environment.simulated_at);
  assert.equal(shown.at(-1).reason, geoje.risk.reason);
  assert.equal(shown.at(-1).extent, null);
  geoje.revision++;
  geoje.environment.simulated_at = '2026-11-27T09:05:00Z';
  assert.ok(view.setState(geoje));
  assert.equal(shown.at(-1).time, geoje.environment.simulated_at);
  assert.equal(shown.at(-1).depthCm, null);
});

test('tickets, global state order and per-site frame keys protect switches, newer runs and intentional rewinds', () => {
  const shown = [], view = createGuardianFrames(f => shown.push(f));
  const warning = state('warning', 10), danger = state('danger', 11), other = state('geoje', 12);
  const slow = view.beginUpdate(), fast = view.beginUpdate();
  assert.ok(view.setState(danger, fast));
  assert.equal(view.setState(warning, slow), false);
  assert.equal(view.setState(warning), false);
  const conflict = structuredClone(danger);
  conflict.revision++;
  conflict.risk.frame_key.run_id = 'different-run';
  assert.equal(view.setState(conflict), false);
  const oldFrame = state('warning', 20);
  assert.equal(view.setState(oldFrame), false);
  const pending = view.beginUpdate();
  view.selectLocation(other.ward_location.site_id);
  assert.equal(shown.at(-1), null);
  assert.equal(view.setState(danger, pending), false);
  assert.equal(view.setState(danger), false);
  assert.ok(view.setState(other));
  assert.equal(view.setState(danger), false);
  const rewind = state('warning', 13);
  rewind.risk.frame_key.frame_revision = 4;
  assert.ok(view.setState(rewind)); // Remote registration switched back, with a newer revision.
  assert.equal(shown.at(-1).time, warning.risk.frame_key.valid_at);
  const count = shown.length;
  assert.ok(view.setState({ ...rewind, revision: 14 }));
  assert.equal(shown.length, count);
  assert.equal(view.setState(other), false);
  const oldRun = state('danger', 15);
  oldRun.risk.frame_key.run_id = 'old';
  assert.equal(view.setState(oldRun), false);
  assert.equal(shown.at(-1).depthCm, 10);
});

test('a fixed person sample uses its own depth and cannot use a missing weather run', () => {
  const view = createGuardianFrames();
  const response = state('danger',3);
  const point = { lat:35.1606053, lon:129.1662462 };
  response.ward_sample = {point,label:'호텔 앞 횡단보도',depth_cm:25.2,source:'district-model'};
  assert.ok(view.setState(response));
  assert.equal(view.depthCm,25.2);
  response.risk.frame_key.run_id = response.risk.frame_key.valid_at = null;
  response.risk.quality = 'unavailable';
  assert.equal(view.setState(response),false);
  assert.equal(view.depthCm,25.2);
});

test('asynchronous extent attaches to all six key fields, and mismatched locations, modes and disposed views reject data', () => {
  let frame;
  const view = createGuardianFrames(f => { frame = f; });
  const danger = state('danger', 1);
  const extent = danger.risk.extent;
  delete danger.risk.extent;
  assert.ok(view.setState(danger));
  const key = danger.risk.frame_key;
  assert.equal(frame.extent, null);
  assert.ok(view.setExtent(key, extent));
  assert.equal(frame.extent.features.length, 2);
  for (const field of Object.keys(key)) {
    assert.equal(view.setExtent({ ...key, [field]: field === 'frame_revision' ? 2 : 'other' }, null), false);
    assert.equal(frame.extent.features.length, 2);
  }
  for (const change of [
    s => { s.environment.site_id = 'other'; },
    s => { s.environment.data_mode = 'live'; },
    s => { s.risk.frame_key.demo_id = 'other'; },
    s => { s.risk.point.lon += 1; },
    s => { s.risk.frame_key.valid_at = null; }
  ]) {
    const broken = structuredClone(danger);
    change(broken);
    assert.equal(view.setState(broken), false);
  }
  assert.ok(view.setExtent(key, { type: 'FeatureCollection', features: [] }));
  assert.deepEqual(frame.extent.features, []);
  assert.ok(view.setExtent(key, null));
  assert.equal(frame.extent, null);
  view.dispose();
  assert.equal(view.setState(danger), false);
  assert.equal(view.setExtent(key, extent), false);
});

test('a late correction for the same forecast time cannot replace a newer point depth', () => {
  let shown;
  const view = createGuardianFrames(frame => { shown = frame; });
  const current = state('danger', 8);
  current.risk.frame_key.frame_revision = 4;
  current.risk.depth_cm = 40.5;
  assert.ok(view.setState(current));
  const old = state('danger', 9);
  assert.equal(old.risk.frame_key.valid_at, current.risk.frame_key.valid_at);
  assert.equal(view.setState(old), false);
  assert.equal(shown.depthCm, 40.5);
  assert.ok(view.setState(current));
});

test('operator weather updates preserve the accepted forecast and separately delivered extent', () => {
  const published = [], view = createGuardianFrames(frame => published.push(frame));
  const first = state('danger', 1);
  first.environment.rain_mm = 10;
  assert.ok(view.setState(first));
  const extent = first.risk.extent;
  assert.ok(view.setExtent(first.risk.frame_key, extent));
  const next = structuredClone(first);
  next.revision++;
  next.environment.rain_mm = 55;
  next.environment.simulated_at = '2026-11-27T09:00:00Z';
  assert.ok(view.setState(next));
  assert.equal(published.at(-1).rainMm, 55);
  assert.equal(published.at(-1).simulatedAt, next.environment.simulated_at);
  assert.equal(published.at(-1).time, first.risk.frame_key.valid_at);
  assert.equal(published.at(-1).extent, extent);
  assert.equal(published.at(-1).depthCm, 40);
  assert.equal(view.setState(first), false);
  const stillPlaying = structuredClone(next);
  stillPlaying.environment.simulated_at = '2026-11-27T09:01:00Z';
  assert.ok(view.setState(stillPlaying));
  assert.equal(published.at(-1).simulatedAt, stillPlaying.environment.simulated_at);
  assert.ok(view.setState(next));
  assert.equal(published.at(-1).simulatedAt, stillPlaying.environment.simulated_at);
  assert.equal(published.at(-1).extent, extent);
});
