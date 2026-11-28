import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerrainSurface } from '../terrain-surface.js';

const grid = { columns: 3, rows: 3, bounds: [0, 0, 2, 2], elevationsM: [10, 12, 14, 6, 8, 10, 2, 4, 6] };
const origin = { lon: 1, lat: 1 };
const polygon = (kind, ring) => ({
  type: 'Feature', properties: { kind }, geometry: { type: 'Polygon', coordinates: [ring] }
});
const coast = { type: 'FeatureCollection', features: [
  polygon('land', [[0, 0], [2, 2], [0, 2], [0, 0]]),
  polygon('ocean', [[0, 0], [2, 0], [2, 2], [0, 0]]),
  polygon('beach', [[0, 0], [2, 2], [1.8, 2], [0, 0]]),
  { type: 'Feature', properties: { kind: 'coastline' }, geometry: { type: 'LineString', coordinates: [[0, 0], [2, 2]] } }
] };
const close = (actual, expected, tolerance = 1e-7) => assert.ok(Math.abs(actual - expected) < tolerance, actual + ' vs ' + expected);

test('NW row-major samples, bilinear interpolation and metre conversions retain zero and no-data', () => {
  const surface = createTerrainSurface({ grid, origin });
  assert.equal(surface.referenceElevationM, 8);
  assert.equal(surface.elevationAt(0, 2), 10);
  close(surface.elevationAt(0.25, 1.5), 8.5);
  assert.equal(surface.groundYAt(1, 1), 0);
  assert.equal(surface.elevationAt(-0.3, 1), null);
  const world = surface.project(1.25, 0.3);
  assert.ok(world.x > 0 && world.z > 0);
  close(surface.geographic(world.x, world.z).lat, 0.3);
  close(surface.groundYAtWorld(world.x, world.z), surface.groundYAt(1.25, 0.3));
  surface.dispose();
  const missing = createTerrainSurface({ grid: { ...grid, elevationsM: [null, 12, 14, 6, 8, 10, 0, 4, 6] }, origin });
  assert.equal(missing.elevationAt(0, 0), 0);
  assert.equal(missing.elevationAt(0.5, 1.5), null);
  assert.equal(missing.elevationAt(1, 2), 12);
  missing.dispose();
});

test('land, beach and sea are clipped to the diagonal shoreline and use the same relative datum', () => {
  const surface = createTerrainSurface({ grid, coast, origin: { lon: 0, lat: 2 } });
  assert.ok(surface.isLandAt(0.2, 1.8));
  assert.ok(surface.isOceanAt(1.8, 0.2));
  assert.equal(surface.groundYAt(1.8, 0.2), null);
  close(surface.groundYAt(0.5, 0.5), surface.seaY, 1e-6); // Float32 rendered vertices, metre units.
  const children = surface.group.children;
  assert.deepEqual(children.map(m => m.name), ['land', 'beach', 'ocean']);
  for (const mesh of children) {
    const { position, uv, normal } = mesh.geometry.attributes;
    assert.equal(uv.count, position.count);
    for (let i = 0; i < position.count; i++) {
      const p = surface.geographic(position.getX(i), position.getZ(i));
      if (mesh.name === 'ocean') {
        assert.ok(p.lon >= p.lat - 1e-6);
        close(position.getY(i), surface.seaY);
      } else {
        assert.ok(p.lon <= p.lat + 1e-6);
      }
      assert.ok(normal.getY(i) > 0);
    }
  }
  const landUV = children[0].geometry.getAttribute('uv').array.slice();
  assert.ok(surface.setUvBounds([-1, -1, 3, 3]));
  assert.notDeepEqual(children[0].geometry.getAttribute('uv').array, landUV);
  assert.equal(surface.setUvBounds([1, 1, -1, -1]), false);
  surface.dispose();
  assert.equal(surface.group.children.length, 0);
});

test('an invalid grid or a reference point without a usable elevation falls back', () => {
  assert.equal(createTerrainSurface({ origin }), null);
  assert.equal(createTerrainSurface({ grid: { ...grid, elevationsM: [1] }, origin }), null);
  assert.equal(createTerrainSurface({ grid, origin: { lon: 5, lat: 5 } }), null);
  assert.equal(createTerrainSurface({ grid: { ...grid, elevationsM: Array(9).fill(null) }, origin }), null);
});
