import { createHash } from 'node:crypto';
import { sampleModeledGrid } from './grid.js';
import * as v from './validation.js';

/** Import one normalized external grid series at its specified WGS84 target. */
export function importModeledDepthGrid(store, collection) {
  return store.ingestModeledDepthGrid(collection);
}

function fields(value, label, allowed) {
  v.object(value, label);
  v.assert(Object.keys(value).every(key => allowed.includes(key)), `Unexpected field in ${label}.`);
  return value;
}

/** The source identity covers the model grid independently of the selected target and DB run. */
export function prepareModeledDepth(collection) {
  fields(collection, 'modeled depth input', ['data_mode', 'kind', 'event_id', 'source', 'source_record_id',
    'revision', 'model_version', 'run_id', 'issued_at', 'depth_unit', 'vertical_reference',
    'temporal_statistic', 'crs', 'site', 'grid', 'slices']);
  v.assert(collection.data_mode === 'live' && collection.kind === 'modeled_depth_grid',
    'A live modeled_depth_grid source is required.');
  v.assert(collection.depth_unit === 'm' && collection.vertical_reference === 'ground'
    && collection.temporal_statistic === 'instantaneous' && collection.crs === 'EPSG:4326',
    'Expected instantaneous ground-relative depth in metres on an EPSG:4326 grid.');
  // Reject provider-specific scale factors, NoData sentinels and per-slice overrides.
  // Such rasters must be normalized before 0 can safely be interpreted as a dry cell.
  const inputGrid = fields(collection.grid, 'grid', ['west', 'south', 'cell_width', 'cell_height',
    'row_order', 'column_order']);
  v.assert(inputGrid.row_order === 'south_to_north' && inputGrid.column_order === 'west_to_east',
    'Expected south_to_north rows and west_to_east columns.');
  const grid = {
    west: v.number(inputGrid.west, 'grid.west', -180, 180),
    south: v.number(inputGrid.south, 'grid.south', -90, 90),
    cell_width: v.number(inputGrid.cell_width, 'grid.cell_width', Number.MIN_VALUE, 360),
    cell_height: v.number(inputGrid.cell_height, 'grid.cell_height', Number.MIN_VALUE, 180),
    row_order: inputGrid.row_order, column_order: inputGrid.column_order,
  };
  const site = fields(collection.site, 'site', ['site_id', 'point']);
  fields(site.point, 'site.point', ['lat', 'lon']);
  const siteId = v.text(site.site_id, 'site.site_id');
  const location = { location_id: siteId, area_id: siteId, data_mode: 'live', point: v.point(site.point) };
  const runId = v.text(collection.run_id, 'run_id');
  v.assert(Array.isArray(collection.slices) && collection.slices.length > 0, 'Expected at least one time slice.');
  const slices = Array.from(collection.slices, (slice) => {
    fields(slice, 'slice', ['valid_at', 'rows']);
    return { valid_at: v.timestamp(slice.valid_at, 'slice.valid_at'), rows: slice.rows };
  }).sort((a, b) => Date.parse(a.valid_at) - Date.parse(b.valid_at));
  v.assert(new Set(slices.map((slice) => slice.valid_at)).size === slices.length, 'Duplicate modeled depth times.');
  const samples = slices.map((slice) => sampleModeledGrid({ ...grid, ...slice }, location.point));
  const frames = samples.map(sample => sample.frame);
  v.assert(slices.every(slice => slice.rows.length === slices[0].rows.length
    && slice.rows[0].length === slices[0].rows[0].length), 'All time slices must use the same grid layout.');
  const input = {
    data_mode: 'live', kind: collection.kind,
    source: v.text(collection.source, 'source'), source_record_id: v.text(collection.source_record_id, 'source_record_id'),
    revision: v.text(collection.revision, 'revision'), issued_at: v.timestamp(collection.issued_at, 'issued_at'),
    event_id: v.text(collection.event_id, 'event_id'), model_version: v.text(collection.model_version, 'model_version'),
    depth_unit: collection.depth_unit, vertical_reference: collection.vertical_reference,
    temporal_statistic: collection.temporal_statistic, crs: collection.crs, grid, slices,
  };
  const sha256 = createHash('sha256').update(v.canonical(input)).digest('hex');
  const definition = {
    data_mode: 'live', run_id: runId, issued_at: input.issued_at, model_version: input.model_version,
    input_artifacts: [{ source: input.source, sha256 }],
    expected: frames.map(({ valid_at }) => ({ valid_at, location_id: siteId })),
  };
  return { input, location, cellBounds: samples[0].bounds, definition, frames };
}
