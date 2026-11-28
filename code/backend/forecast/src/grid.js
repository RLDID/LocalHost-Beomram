import { assert, contains, number, point, timestamp } from './validation.js';

function readCell(cell, label, missingReason) {
  if (cell === null) {
    return {
      quality: 'unavailable',
      depth_m: null,
      depth_range_m: null,
      reason: missingReason,
      risk_types: [],
    };
  }

  if (typeof cell === 'number') {
    number(cell, label, 0, Infinity);
    return {
      quality: 'estimated',
      depth_m: cell,
      depth_range_m: null,
      risk_types: cell > 0 ? ['flood'] : [],
    };
  }

  assert(
    cell !== null && typeof cell === 'object' && !Array.isArray(cell)
      && Object.keys(cell).length === 1 && Object.hasOwn(cell, 'depth_range_m'),
    `${label} must be a nonnegative number, null, or { depth_range_m: [lower, upper] }`,
  );
  const range = cell.depth_range_m;
  assert(Array.isArray(range) && range.length === 2, `${label}.depth_range_m must contain two numbers`);
  number(range[0], `${label}.depth_range_m[0]`, 0, Infinity);
  number(range[1], `${label}.depth_range_m[1]`, range[0], Infinity);
  return {
    quality: 'range_only',
    depth_m: null,
    depth_range_m: [...range],
    risk_types: range[1] > 0 ? ['flood'] : [],
  };
}

function cellFeature(bounds, depth) {
  const { west, south, east, north } = bounds;
  const range = depth.depth_range_m ?? [depth.depth_m, depth.depth_m];
  return {
    type: 'Feature',
    properties: { depth_range_m: [...range] },
    geometry: {
      type: 'Polygon',
      coordinates: [[
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ]],
    },
  };
}

/**
 * Extract point depths and rectangular inundation polygons from a synthetic grid.
 * Rows run south to north and columns west to east. Bounds are [west, east) and
 * [south, north); each returned point is the cell center. A missing cell makes
 * the whole extent unavailable, while each known point retains its own depth.
 * Polygon depth ranges preserve the cell values, with [depth, depth] for a
 * numeric depth. This avoids inventing additional precision or upper bounds.
 */
export function buildGridFrames(grid) {
  assert(grid !== null && typeof grid === 'object' && !Array.isArray(grid), 'grid must be an object');
  assert(grid.data_mode === 'fixture', 'grid.data_mode must be fixture');
  assert(typeof grid.grid_id === 'string' && grid.grid_id.trim().length > 0, 'grid.grid_id is required');
  const validAt = timestamp(grid.valid_at, 'grid.valid_at');
  const { cells, extent } = evaluateGrid(grid, null, '합성 격자의 수심 자료가 없습니다.');
  return cells.map(({ rowIndex, columnIndex, depth, ...location }) => ({
    location_id: `${grid.grid_id}-r${rowIndex}-c${columnIndex}`,
    ...location,
    frame: { valid_at: validAt, ...depth, extent: structuredClone(extent) },
  }));
}

/** Extract one registered point and a single copy of its modeled time slice's extent. */
export function sampleModeledGrid(grid, sitePoint) {
  const validAt = timestamp(grid.valid_at, 'grid.valid_at');
  const { cells, extent } = evaluateGrid(grid, point(sitePoint), '모형 격자의 해당 지점에 수심 자료가 없습니다.');
  assert(cells.length === 1, 'Target site must be inside the modeled grid.');
  return { bounds: cells[0].bounds, frame: { valid_at: validAt, ...cells[0].depth, extent } };
}

function decimalParts(value) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(whole + fraction), power: Number(exponent) - fraction.length };
}

function axisEdges(origin, spacing, count, modeled) {
  // Keep the original arithmetic for already-published synthetic grid geometries.
  if (!modeled) return Array.from({ length: count + 1 }, (_, i) => origin + i * spacing);
  const start = decimalParts(origin);
  const step = decimalParts(spacing);
  const power = Math.min(start.power, step.power);
  let coefficient = start.coefficient * 10n ** BigInt(start.power - power);
  const increment = step.coefficient * 10n ** BigInt(step.power - power);
  const edges = [];
  // These inputs are decimal geographic coordinates. Round each exact edge once,
  // so a point on it and the shared GeoJSON vertices use the same JS number.
  for (let i = 0; i <= count; i++) {
    edges.push(Number(`${coefficient}e${power}`));
    coefficient += increment;
  }
  return edges;
}

function evaluateGrid(grid, target, missingReason) {
  number(grid.west, 'grid.west', -180, 180);
  number(grid.south, 'grid.south', -90, 90);
  number(grid.cell_width, 'grid.cell_width', 0, 360);
  number(grid.cell_height, 'grid.cell_height', 0, 180);
  assert(grid.cell_width > 0 && grid.cell_height > 0, 'grid cell dimensions must be positive');
  assert(Array.isArray(grid.rows) && grid.rows.length > 0, 'grid.rows must contain at least one row');
  assert(Array.isArray(grid.rows[0]) && grid.rows[0].length > 0, 'grid rows must contain at least one cell');
  const columnCount = grid.rows[0].length;
  const longitudes = axisEdges(grid.west, grid.cell_width, columnCount, target !== null);
  const latitudes = axisEdges(grid.south, grid.cell_height, grid.rows.length, target !== null);
  number(longitudes.at(-1), 'grid east boundary', -180, 180);
  number(latitudes.at(-1), 'grid north boundary', -90, 90);

  const cells = [];
  const features = [];
  let hasMissingCell = false;
  for (let rowIndex = 0; rowIndex < grid.rows.length; rowIndex += 1) {
    const row = grid.rows[rowIndex];
    assert(Array.isArray(row) && row.length === columnCount, 'grid.rows must be rectangular');
    for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
      const depth = readCell(row[columnIndex], `grid.rows[${rowIndex}][${columnIndex}]`, missingReason);
      const bounds = {
        west: longitudes[columnIndex], south: latitudes[rowIndex],
        east: longitudes[columnIndex + 1], north: latitudes[rowIndex + 1],
      };
      assert(bounds.east > bounds.west && bounds.north > bounds.south, 'grid cell dimensions are below coordinate precision');
      const point = {
        lat: (bounds.south + bounds.north) / 2,
        lon: (bounds.west + bounds.east) / 2,
      };
      assert(point.lat > bounds.south && point.lat < bounds.north
        && point.lon > bounds.west && point.lon < bounds.east, 'grid cell center is below coordinate precision');
      if (target === null || contains({ bounds }, target)) {
        cells.push({ rowIndex, columnIndex, point, bounds, depth });
      }
      hasMissingCell ||= depth.quality === 'unavailable';
      if (depth.risk_types.includes('flood')) features.push(cellFeature(bounds, depth));
    }
  }

  // An empty collection is a fully evaluated dry grid. null means incomplete coverage.
  const extent = hasMissingCell ? null : { type: 'FeatureCollection', features };
  return { cells, extent };
}
