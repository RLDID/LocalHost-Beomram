import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWardDepthSource } from '@beomram/flood-scene/ward-depth-source';
import { readWardDepthCm } from '@beomram/flood-scene/ward-depth';
import { createGuardianFrames } from '../guardian-state.js';

const samples = JSON.parse(await readFile(new URL('../examples/guardian/scenario.json', import.meta.url), 'utf8'));

function snapshot(stage, revision) {
  const risk = structuredClone(samples[stage]);
  const key = risk.frame_key;
  return {
    demo_id: key.demo_id, revision, environment_mode: 'scenario', risk,
    ward_location: structuredClone(samples.sites.find(site => site.site_id === key.site_id)),
    environment: { site_id: key.site_id, data_mode: 'fixture', scenario_id: key.scenario_id,
      simulated_at: key.valid_at ?? samples.danger.frame_key.valid_at }
  };
}

test('registered source and simulator agree on native metres, T09 centimetres, intervals and unavailable frames', () => {
  const feed = createWardDepthSource();
  let rendered;
  const simulator = createGuardianFrames(frame => { rendered = frame; });
  let revision = 0;
  const cases = [
    [{ quality:'estimated', depth_m:0, depth_range_m:null }, 0],
    [{ quality:'estimated', depth_m:.29, depth_range_m:null }, 29],
    [{ quality:'estimated', depth_cm:12.5, depth_range_cm:null }, 12.5],
    [{ quality:'range_only', depth_m:null, depth_range_m:[.3,.405] }, null],
    [{ quality:'unavailable', depth_cm:null, depth_range_cm:null }, null]
  ];
  for (const [input, expected] of cases) {
    const state = snapshot('danger', ++revision);
    delete state.risk.depth_cm;
    delete state.risk.depth_range_cm;
    Object.assign(state.risk, input);
    state.risk.frame_key.frame_revision = revision;
    feed.selectLocation(state.ward_location.site_id);
    assert.ok(feed.setFrame(state, feed.beginUpdate(state.risk.frame_key)));
    assert.ok(simulator.setState(state));
    assert.deepEqual(feed.read(), { depth_cm:expected });
    assert.equal(readWardDepthCm(rendered), expected);
    if (input.quality === 'range_only') assert.deepEqual(rendered.rangeCm, [30,40.5]);
  }
  feed.dispose();
  assert.deepEqual(feed.read(), { depth_cm:null });
});

test('a newer observation clears a pending keyed scenario and rejects delayed replies', () => {
  const feed = createWardDepthSource();
  const prior = snapshot('danger', 3);
  const key = prior.risk.frame_key;
  const current = { demo_id:prior.demo_id, revision:4, ward_location:prior.ward_location,
    environment_mode:'current', risk:null };
  const old = feed.beginUpdate(key);
  const latest = feed.beginUpdate(key);
  assert.equal(feed.setFrame({ ...current, demo_id:'other' }, latest), false);
  assert.equal(feed.setFrame({ ...current, ward_location:samples.sites[1] }, latest), false);
  assert.ok(feed.setFrame(prior, latest));
  assert.deepEqual(feed.read(), { depth_cm:40 });
  const change = feed.beginUpdate(key);
  assert.ok(feed.setFrame(current, change));
  assert.deepEqual(feed.read(), { depth_cm:null });
  assert.equal(feed.setFrame(prior, old), false);
  assert.equal(feed.setFrame(prior), false);
  assert.deepEqual(feed.read(), { depth_cm:null });
  assert.ok(feed.setFrame({ ...prior, revision:5 }, feed.beginUpdate(key)));
  assert.deepEqual(feed.read(), { depth_cm:40 });
  feed.dispose();
});

test('expected registration, revision and six-part frame key protect slow responses and pending reads', () => {
  const feed = createWardDepthSource();
  const dry = snapshot('outlook', 1), ten = snapshot('warning', 2), forty = snapshot('danger', 3);
  const geoje = snapshot('geoje', 4);
  feed.selectLocation(dry.ward_location.site_id);
  assert.ok(feed.setFrame(dry));
  const first = feed.beginUpdate(ten.risk.frame_key);
  assert.deepEqual(feed.read(), { depth_cm:null });
  const latest = feed.beginUpdate(forty.risk.frame_key);
  assert.equal(feed.beginUpdate(ten.risk.frame_key), null);
  assert.equal(feed.beginUpdate(geoje.risk.frame_key), null);
  assert.equal(feed.setFrame(ten, first), false);
  for (const [name, value] of [['run_id','earlier-run'], ['valid_at','2026-11-27T08:49:00Z'],
    ['scenario_id','different'], ['demo_id','other-family']]) {
    const wrong = structuredClone(forty);
    wrong.risk.frame_key[name] = value;
    assert.equal(feed.setFrame(wrong, latest), false);
    assert.equal(feed.beginUpdate(wrong.risk.frame_key), null);
  }
  const mismatch = structuredClone(forty);
  mismatch.risk.point.lon += .01;
  assert.equal(feed.setFrame(mismatch, latest), false);
  assert.deepEqual(feed.read(), { depth_cm:null });
  assert.ok(feed.setFrame(forty, latest));
  assert.deepEqual(feed.read(), { depth_cm:40 });
  assert.equal(feed.setFrame({ ...ten, revision:10 }), false);
  feed.selectLocation(geoje.ward_location.site_id);
  assert.deepEqual(feed.read(), { depth_cm:null });
  assert.equal(feed.setFrame(forty, latest), false);
  assert.ok(feed.setFrame(geoje, feed.beginUpdate(geoje.risk.frame_key)));
  assert.deepEqual(feed.read(), { depth_cm:null });
  assert.equal(feed.setFrame({ ...forty, revision:10 }), false);
  feed.selectLocation(forty.ward_location.site_id);
  assert.equal(feed.beginUpdate(ten.risk.frame_key), null);
  assert.equal(feed.setFrame({ ...ten, revision:11 }), false);
  feed.dispose();
  assert.equal(feed.beginUpdate(forty.risk.frame_key), null);
  assert.equal(feed.setFrame(forty), false);
});
