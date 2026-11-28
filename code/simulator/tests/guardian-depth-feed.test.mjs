import test from 'node:test';
import assert from 'node:assert/strict';
import { readWardDepthCm } from '../guardian-depth-feed.mjs';

test('the relay and the 3D frame return the same finite number in cm without a DOM', () => {
  for (const [metres, cm] of [[0, 0], [.1, 10], [.4, 40], [.125, 12.5], [.405, 40.5], [.29, 29], [1.2e-7, .000012]]) {
    assert.equal(readWardDepthCm({ quality: 'estimated', depth_m: metres, depth_range_m: null }), cm);
    assert.equal(readWardDepthCm({ quality: 'estimated', depth_cm: cm, depth_range_cm: null }), cm);
    assert.equal(readWardDepthCm({ quality: 'estimated', depthCm: cm, rangeCm: null }), cm);
  }
});

test('missing, ambiguous, interval and malformed depths never produce a single estimate', () => {
  for (const frame of [
    null, {}, { quality: 'unavailable', depth_m: 0 },
    { quality: 'range_only', depth_m: null, depth_range_m: [0,.4] },
    { quality: 'range_only', depth_cm: 40, depth_range_cm: [40,60] },
    { quality: 'estimated', depthCm: 40, rangeCm: [40,60] },
    { quality: 'estimated', depth_cm: null, depth_m: .4 },
    ...[null, undefined, -1, '0', Infinity, NaN, Number.MAX_VALUE].map(depth_m => ({ quality: 'estimated', depth_m }))
  ]) assert.equal(readWardDepthCm(frame), null);
});
