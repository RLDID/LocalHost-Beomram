import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildGridFrames, sampleModeledGrid } from '../src/grid.js';
import { importModeledDepthGrid } from '../src/live-depth.js';
import { openForecastStore } from '../src/store.js';
import { canonical } from '../src/validation.js';

function example() {
  return {
    data_mode: 'live', kind: 'modeled_depth_grid', event_id: 'test-event', model_version: 'test-model/1',
    source: 'test dataset', source_record_id: 'test-grid', revision: '1',
    issued_at: '2026-11-27T00:00:00Z', run_id: 'test-run',
    site: { site_id: 'target', point: { lat: 35.16094, lon: 129.1672 } },
    crs: 'EPSG:4326', depth_unit: 'm', vertical_reference: 'ground', temporal_statistic: 'instantaneous',
    grid: { west: 129.16, south: 35.16, cell_width: 0.01, cell_height: 0.01,
      row_order: 'south_to_north', column_order: 'west_to_east' },
    slices: [
      { valid_at: '2026-11-27T00:20:00Z', rows: [[null, 2]] },
      { valid_at: '2026-11-27T00:10:00Z', rows: [[0.12, { depth_range_m: [0.1, 0.3] }]] },
      { valid_at: '2026-11-27T00:00:00Z', rows: [[0, 0]] },
    ],
  };
}

test('decimal grid edges assign exact and adjacent points to the same cells drawn by GeoJSON', () => {
  const grid = {
    valid_at: '2026-11-27T00:00:00Z', west: 129.001, south: 35.002,
    cell_width: 0.002, cell_height: 0.002, rows: [[0.1, 1.5], [2, 3]],
  };
  const sample = (lon, lat, rows = grid.rows) => sampleModeledGrid({ ...grid, rows }, { lon, lat }).frame;
  // The IEEE-754 neighbours on each side of these positive coordinates.
  function neighbor(coordinate, direction) {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, coordinate);
    view.setBigUint64(0, view.getBigUint64(0) + BigInt(direction));
    return view.getFloat64(0);
  }
  const edgeX = 129.003;
  const edgeY = 35.004;
  assert.equal(sample(neighbor(edgeX, -1), neighbor(edgeY, -1)).depth_m, 0.1);
  assert.equal(sample(edgeX, neighbor(edgeY, -1)).depth_m, 1.5);
  assert.equal(sample(neighbor(edgeX, -1), edgeY).depth_m, 2);
  const corner = sample(edgeX, edgeY);
  assert.equal(corner.depth_m, 3);
  assert.equal(sample(neighbor(edgeX, 1), neighbor(edgeY, 1)).depth_m, 3);
  for (const feature of corner.extent.features) {
    assert.ok(feature.geometry.coordinates[0].some(([x, y]) => x === edgeX && y === edgeY));
  }

  const oneCell = [[0.1]];
  assert.equal(sample(grid.west, grid.south, oneCell).depth_m, 0.1);
  assert.equal(sample(neighbor(edgeX, -1), neighbor(edgeY, -1), oneCell).depth_m, 0.1);
  for (const [lon, lat] of [[neighbor(grid.west, -1), grid.south], [grid.west, neighbor(grid.south, -1)],
    [edgeX, grid.south], [neighbor(edgeX, 1), grid.south], [grid.west, edgeY], [grid.west, neighbor(edgeY, 1)]]) {
    assert.throws(() => sample(lon, lat, oneCell), { code: 'INVALID_INPUT' });
  }
  const old = buildGridFrames({ ...grid, grid_id: 'historical', data_mode: 'fixture' });
  assert.equal(old[0].bounds.east, grid.west + grid.cell_width);
  assert.equal(old[0].bounds.north, grid.south + grid.cell_height);
});

test('signed and scientific-notation decimal edges include the internal border and exclude the outer border', () => {
  const grid = { west: -3e-7, south: -0.2, cell_width: 1e-7, cell_height: 0.1,
    valid_at: '2026-11-27T00:00:00Z', rows: [[1, 2], [3, 4]] };
  assert.equal(sampleModeledGrid(grid, { lon: -2e-7, lat: -0.1 }).frame.depth_m, 4);
  assert.throws(() => sampleModeledGrid(grid, { lon: -1e-7, lat: -0.15 }), { code: 'INVALID_INPUT' });
  assert.throws(() => sampleModeledGrid(grid, { lon: -2e-7, lat: 0 }), { code: 'INVALID_INPUT' });
});

test('published live series pins the source revision, time, actual target and full-coverage extent', t => {
  const store = openForecastStore(':memory:');
  t.after(() => store.close());
  const data = example();
  const receipt = importModeledDepthGrid(store, data);
  const series = store.readPublishedSiteSeries('test-run', 'target');
  assert.equal(series.event_id, data.event_id);
  assert.equal(series.model_version, data.model_version);
  assert.deepEqual(series.point, data.site.point);
  const source = store.readInput(receipt.input_id);
  assert.deepEqual(source.grid, data.grid);
  assert.deepEqual(source.slices[1], data.slices[1]);
  assert.deepEqual(series.input_ids, [receipt.input_id]);
  assert.equal(series.input_artifacts[0].sha256, createHash('sha256').update(canonical(source)).digest('hex'));
  assert.deepEqual({ ...series.input_sources[0] }, { source: data.source, source_record_id: data.source_record_id,
    revision: data.revision, kind: data.kind, event_id: data.event_id });
  const [dry, wet, missing] = series.frames;
  assert.equal(dry.depth_m, 0);
  assert.deepEqual(dry.extent.features, []);
  assert.equal(wet.depth_m, 0.12);
  assert.deepEqual(wet.extent.features.map(f => f.properties.depth_range_m), [[0.12, 0.12], [0.1, 0.3]]);
  assert.equal(missing.quality, 'unavailable');
  assert.equal(missing.extent, null);
  assert.equal(store.readLatestForecast(series.point.lat, series.point.lon, 'live').run_id, series.run_id);
  assert.equal(store.readLatestForecast(series.point.lat, series.point.lon, 'fixture').status, 'out_of_coverage');
  assert.deepEqual(importModeledDepthGrid(store, { ...data, slices: data.slices.toReversed() }), receipt);
  const otherSite = { site_id: 'other', point: { lat: 35.161, lon: 129.175 } };
  assert.equal(importModeledDepthGrid(store, { ...data, run_id: 'other-run', site: otherSite }).input_id, receipt.input_id);
  const other = store.readPublishedSiteSeries('other-run', 'other');
  assert.deepEqual(other.frames[1].depth_range_m, [0.1, 0.3]);
  assert.equal(other.frames[2].depth_m, 2);
  assert.equal(other.frames[2].extent, null);
  assert.equal(store.readPublishedSiteSeries('other-run', 'target'), null);
  const corrected = { ...data, revision: '2', issued_at: '2026-11-27T00:05:00Z', run_id: 'correction' };
  importModeledDepthGrid(store, corrected);
  assert.equal(store.readLatestForecast(series.point.lat, series.point.lon, 'live').run_id, 'correction');
  assert.deepEqual(store.readPublishedSiteSeries('test-run', 'target'), series);
  store.createRun({ ...store.inspectRun('test-run'), run_id: 'partial' });
  store.saveFrame('partial', 'target', dry);
  assert.equal(store.readPublishedSiteSeries('partial', 'target'), null);
  store.failRun('partial', 'test interruption');
  assert.equal(store.readPublishedSiteSeries('partial', 'target'), null);
});

test('invalid source semantics, shape, site bounds and cells cannot publish', t => {
  const store = openForecastStore(':memory:');
  t.after(() => store.close());
  const input = example();
  const wrongFields = [
    { data_mode: 'fixture' }, { kind: 'rain' }, { vertical_reference: 'river_datum' },
    { temporal_statistic: 'event_maximum' }, { crs: 'EPSG:5179' }, { depth_unit: 'cm' },
    { revision: '' }, { event_id: '' }, { model_version: '' },
    { site: { ...input.site, point: { lat: 35.16, lon: 129.18 } } },
    { grid: { ...input.grid, row_order: 'north_to_south' } },
    { grid: { ...input.grid, nodata_value: 0 } },
    { slices: [{ ...input.slices[0], data_mode: 'fixture' }] },
    { slices: [{ ...input.slices[0], rows: [[0.1, -9999]] }] },
    { slices: [{ ...input.slices[0], rows: [[0.1, '']] }] },
    { slices: [{ ...input.slices[0], rows: [[1, 1], [1]] }] },
    { slices: [input.slices[0], { ...input.slices[1], rows: [[0]] }] },
    { slices: [input.slices[0], input.slices[0]] },
  ];
  for (const invalid of wrongFields) {
    assert.throws(() => importModeledDepthGrid(store, { ...input, ...invalid }), { code: 'INVALID_INPUT' });
  }
  assert.equal(store.readInput(1), null);
  assert.equal(store.readPublishedSiteSeries(input.run_id, input.site.site_id), null);
  assert.equal(store.readLatestForecast(35.16094, 129.1672, 'live').status, 'out_of_coverage');
});

test('import preserves an existing area ID and any registered coverage contained in the sampled cell', t => {
  const input = example();
  const fullCell = { west: 129.16, south: 35.16, east: 129.17, north: 35.17 };
  for (const footprint of [undefined, fullCell, { ...fullCell, east: 129.169, north: 35.165 }]) {
    const store = openForecastStore(':memory:');
    t.after(() => store.close());
    const registration = { location_id: input.site.site_id, area_id: 'separate-area-id',
      data_mode: 'live', point: input.site.point, ...(footprint ? { bounds: footprint } : {}) };
    store.registerLocation(registration);
    const receipt = importModeledDepthGrid(store, input);
    assert.deepEqual(importModeledDepthGrid(store, input), receipt);
    // registerLocation checks the entire stored definition for immutable equality.
    store.registerLocation(registration);
    const nearby = store.readLatestForecast(35.163, 129.168, 'live');
    if (footprint) {
      assert.equal(nearby.run_id, input.run_id);
      assert.equal(nearby.frames[1].depth_m, 0.12);
    } else assert.equal(nearby.status, 'out_of_coverage');
  }
});

test('a changed registered point or coverage crossing any sampled cell edge rejects the entire run', t => {
  const input = example();
  const fullCell = { west: 129.16, south: 35.16, east: 129.17, north: 35.17 };
  for (const mismatch of [
    { point: { ...input.site.point, lat: 35.161 } },
    { bounds: { ...fullCell, west: 129.159 } }, { bounds: { ...fullCell, south: 35.159 } },
    { bounds: { ...fullCell, east: 129.171 } }, { bounds: { ...fullCell, north: 35.171 } },
  ]) {
    const store = openForecastStore(':memory:');
    t.after(() => store.close());
    const registration = { location_id: input.site.site_id, area_id: 'separate-area-id',
      data_mode: 'live', point: input.site.point, ...mismatch };
    store.registerLocation(registration);
    assert.throws(() => importModeledDepthGrid(store, input), { code: 'CONFLICT' });
    assert.equal(store.inspectRun(input.run_id), null);
    assert.equal(store.readInput(1), null);
    store.registerLocation(registration);
  }
});

test('changes in non-target cells require a new source revision; conflicting runs roll back that source', t => {
  const store = openForecastStore(':memory:');
  t.after(() => store.close());
  const input = example();
  const receipt = importModeledDepthGrid(store, input);
  input.slices[0].rows[0][1] = 3;
  assert.throws(() => importModeledDepthGrid(store, input), { code: 'CONFLICT' });
  assert.throws(() => importModeledDepthGrid(store, { ...input, revision: '2' }), { code: 'CONFLICT' });
  assert.equal(store.readInput(receipt.input_id + 1), null);
  assert.equal(store.readInput(receipt.input_id).slices.at(-1).rows[0][1], 2);
});

test('a real SQLite lock leaves no partial source or run; the same import can recover', t => {
  const directory = mkdtempSync(join(tmpdir(), 'forecast-depth-'));
  const filename = join(directory, 'model.sqlite');
  const store = openForecastStore(filename);
  const blocker = new DatabaseSync(filename);
  t.after(() => { blocker.close(); store.close(); rmSync(directory, { recursive: true, force: true }); });
  const input = example();
  blocker.exec('BEGIN IMMEDIATE');
  try {
    assert.throws(() => importModeledDepthGrid(store, input), { code: 'SERVICE_UNAVAILABLE' });
    assert.equal(store.readInput(1), null);
    assert.equal(store.inspectRun(input.run_id), null);
  } finally { blocker.exec('ROLLBACK'); }
  assert.equal(importModeledDepthGrid(store, input).frame_count, 3);
});
