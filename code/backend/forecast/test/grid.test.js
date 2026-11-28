import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildGridFrames } from '../src/grid.js';

function grid(rows = [[0, 0.1], [0.4, 0]]) {
  return {
    grid_id: 'unit-grid',
    data_mode: 'fixture',
    valid_at: '2026-11-27T09:00:00Z',
    west: 129,
    south: 35,
    cell_width: 0.25,
    cell_height: 0.5,
    rows,
  };
}

test('grid extracts depth, cell centers, and matching inundation polygons', () => {
  const result = buildGridFrames(grid());
  assert.equal(result.length, 4);
  assert.deepEqual(result[0].point, { lat: 35.25, lon: 129.125 });
  assert.deepEqual(result[3].bounds, { west: 129.25, south: 35.5, east: 129.5, north: 36 });
  assert.equal(result[2].location_id, 'unit-grid-r1-c0');
  assert.equal(result[2].frame.depth_m, 0.4);
  assert.equal(result[2].frame.quality, 'estimated');
  assert.equal(result[2].frame.depth_range_m, null);
  assert.deepEqual(result[2].frame.risk_types, ['flood']);
  const features = result[2].frame.extent.features;
  assert.equal(features.length, 2);
  assert.deepEqual(features[0].properties.depth_range_m, [0.1, 0.1]);
  assert.deepEqual(features[1].geometry.coordinates[0], [
    [129, 35.5], [129.25, 35.5], [129.25, 36], [129, 36], [129, 35.5],
  ]);
});

test('shared cell edges agree exactly for decimal grid steps', () => {
  const input = { ...grid([[1, 2, 3]]), cell_width: 0.0002 };
  const result = buildGridFrames(input);
  assert.equal(result[0].bounds.east, result[1].bounds.west);
  assert.equal(result[1].bounds.east, result[2].bounds.west);
});

test('a fully dry grid returns zero depths and an empty extent', () => {
  for (const { frame } of buildGridFrames(grid([[0, 0]]))) {
    assert.equal(frame.depth_m, 0);
    assert.equal(frame.quality, 'estimated');
    assert.deepEqual(frame.risk_types, []);
    assert.deepEqual(frame.extent, { type: 'FeatureCollection', features: [] });
  }
});

test('a missing cell keeps valid point depths and makes extent unavailable', () => {
  const [known, missing] = buildGridFrames(grid([[0.2, null]]));
  assert.equal(known.frame.depth_m, 0.2);
  assert.equal(known.frame.extent, null);
  assert.equal(missing.frame.quality, 'unavailable');
  assert.equal(missing.frame.depth_m, null);
  assert.equal(missing.frame.depth_range_m, null);
  assert.equal(missing.frame.extent, null);
  assert.ok(missing.frame.reason.length > 0);
  assert.deepEqual(missing.frame.risk_types, []);
});

test('range-only depth stays a range in the frame and polygon', () => {
  const result = buildGridFrames(grid([[{ depth_range_m: [0.1, 0.4] }]]));
  const { frame } = result[0];
  assert.equal(frame.quality, 'range_only');
  assert.equal(frame.depth_m, null);
  assert.deepEqual(frame.depth_range_m, [0.1, 0.4]);
  assert.deepEqual(frame.extent.features[0].properties.depth_range_m, [0.1, 0.4]);
});

test('zero range contributes no wet polygon and very deep water remains finite', () => {
  const [zero, deep] = buildGridFrames(grid([[{ depth_range_m: [0, 0] }, 12]]));
  assert.deepEqual(zero.frame.risk_types, []);
  assert.equal(deep.frame.extent.features.length, 1);
  assert.deepEqual(deep.frame.extent.features[0].properties.depth_range_m, [12, 12]);
});

test('returned frame geometry and ranges do not share mutable state', () => {
  const input = grid([[{ depth_range_m: [0.1, 0.4] }, 0.2]]);
  const result = buildGridFrames(input);
  result[0].frame.extent.features[0].properties.depth_range_m[0] = 99;
  result[0].frame.depth_range_m[0] = 88;
  assert.deepEqual(result[1].frame.extent.features[0].properties.depth_range_m, [0.1, 0.4]);
  assert.deepEqual(input.rows[0][0].depth_range_m, [0.1, 0.4]);
});

test('synthetic grid rejects live mode and missing identity', () => {
  assert.throws(() => buildGridFrames({ ...grid(), data_mode: 'live' }), /fixture/);
  assert.throws(() => buildGridFrames({ ...grid(), grid_id: ' ' }), /grid_id/);
  assert.throws(() => buildGridFrames(null), /object/);
});

test('grid rejects invalid, nonfinite, coerced, and reversed depths', () => {
  const invalid = [-1, NaN, Infinity, true, '0.1', [], {},
    { depth_range_m: [0.4, 0.1] }, { depth_range_m: [0.1] },
    { depth_range_m: [0, Infinity] }, { depth_range_m: [false, 1] },
    { depth_range_m: [0, 1], unrecognized: true }];
  for (const cell of invalid) {
    assert.throws(() => buildGridFrames(grid([[cell]])), undefined, JSON.stringify(cell));
  }
});

test('grid rejects empty, ragged, or missing rows', () => {
  for (const rows of [[], [[]], [[0], [0, 1]], [[0], null], null]) {
    assert.throws(() => buildGridFrames(grid(rows)), /row|cell/);
  }
});

test('grid validates origin, dimensions, coordinate precision, and final bounds', () => {
  const invalid = [
    { west: 181 }, { south: -91 }, { west: '129' }, { south: true },
    { cell_width: 0 }, { cell_height: -1 }, { cell_width: NaN },
    { cell_height: Infinity }, { cell_width: Number.MIN_VALUE },
    { west: 179.9 }, { south: 89.5 },
  ];
  for (const change of invalid) assert.throws(() => buildGridFrames({ ...grid(), ...change }));
});

test('grid validates UTC timestamps', () => {
  for (const valid_at of ['today', '2026-11-27T09:00:00', '2026-02-30T09:00:00Z']) {
    assert.throws(() => buildGridFrames({ ...grid(), valid_at }));
  }
});

test('checked-in fixture provides six cells and four inundation polygons', () => {
  const input = JSON.parse(readFileSync(new URL('../fixtures/grid-demo.json', import.meta.url), 'utf8'));
  const result = buildGridFrames(input);
  assert.equal(result.length, 6);
  assert.equal(result[0].frame.extent.features.length, 4);
  assert.equal(result[4].frame.quality, 'range_only');
  assert.equal(result[0].frame.depth_m, 0);
});
