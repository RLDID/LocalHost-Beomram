import { ForecastValidationError } from './errors.js';

export function assert(condition, message) {
  if (!condition) throw new ForecastValidationError(message);
}

export function object(value, label) {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be an object.`);
  return value;
}

export function text(value, label) {
  assert(typeof value === 'string' && value.trim().length > 0, `${label} must be a nonempty string.`);
  return value;
}

export function number(value, label, min = -Infinity, max = Infinity) {
  assert(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max,
    `${label} must be a finite number between ${min} and ${max}.`);
  return value;
}

export function mode(value) {
  assert(value === 'fixture' || value === 'live', 'data_mode must be fixture or live.');
  return value;
}

export function timestamp(value, label = 'timestamp') {
  assert(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value),
    `${label} must be a UTC ISO 8601 timestamp ending in Z.`);
  const parsed = new Date(value);
  assert(Number.isFinite(parsed.getTime()), `${label} is invalid.`);
  // Reject calendar overflows such as February 30, which Date otherwise normalizes.
  assert(parsed.toISOString().slice(0, 19) === value.slice(0, 19), `${label} is invalid.`);
  return parsed.toISOString().replace('.000Z', 'Z');
}

export function point(value) {
  object(value, 'point');
  return { lat: number(value.lat, 'lat', -90, 90), lon: number(value.lon, 'lon', -180, 180) };
}

export function bounds(value) {
  object(value, 'bounds');
  const result = {
    west: number(value.west, 'west', -180, 180),
    south: number(value.south, 'south', -90, 90),
    east: number(value.east, 'east', -180, 180),
    north: number(value.north, 'north', -90, 90),
  };
  assert(result.west < result.east && result.south < result.north, 'bounds must have positive width and height.');
  return result;
}

export function contains(location, position) {
  const b = location.bounds;
  return b ? position.lon >= b.west && position.lon < b.east && position.lat >= b.south && position.lat < b.north
    : position.lat === location.point.lat && position.lon === location.point.lon;
}

export function depthRange(value, label = 'depth_range_m') {
  assert(Array.isArray(value) && value.length === 2, `${label} must contain two numbers.`);
  const result = value.map((item) => number(item, label, 0));
  assert(result[0] <= result[1], `${label} lower bound must not exceed upper bound.`);
  return result;
}

function polygon(coordinates) {
  assert(Array.isArray(coordinates) && coordinates.length > 0, 'Polygon requires rings.');
  for (const ring of coordinates) {
    assert(Array.isArray(ring) && ring.length >= 4, 'Polygon ring requires at least four positions.');
    for (const position of ring) {
      assert(Array.isArray(position) && position.length === 2, 'GeoJSON position must be [lon, lat].');
      number(position[0], 'longitude', -180, 180);
      number(position[1], 'latitude', -90, 90);
    }
    assert(ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1], 'Polygon ring must be closed.');
    const area = ring.slice(1).reduce((sum, current, i) => sum
      + (ring[i][0] - ring[0][0]) * (current[1] - ring[0][1])
      - (current[0] - ring[0][0]) * (ring[i][1] - ring[0][1]), 0);
    assert(area !== 0, 'Polygon ring must have nonzero area.');
  }
}

export function extent(value) {
  if (value === null) return null;
  object(value, 'extent');
  assert(value.type === 'FeatureCollection' && Array.isArray(value.features), 'extent must be a FeatureCollection or null.');
  for (const feature of value.features) {
    object(feature, 'feature');
    assert(feature.type === 'Feature', 'extent requires GeoJSON Features.');
    object(feature.properties, 'properties');
    depthRange(feature.properties.depth_range_m, 'properties.depth_range_m');
    object(feature.geometry, 'geometry');
    if (feature.geometry.type === 'Polygon') polygon(feature.geometry.coordinates);
    else {
      assert(feature.geometry.type === 'MultiPolygon' && Array.isArray(feature.geometry.coordinates)
        && feature.geometry.coordinates.length > 0, 'Only Polygon and MultiPolygon extents are supported.');
      feature.geometry.coordinates.forEach(polygon);
    }
  }
  return JSON.parse(canonical(value));
}

export function frame(value) {
  object(value, 'frame');
  const result = { valid_at: timestamp(value.valid_at, 'valid_at'), quality: value.quality,
    depth_m: value.depth_m, depth_range_m: value.depth_range_m };
  if (value.quality === 'estimated') {
    number(value.depth_m, 'depth_m', 0);
    assert(value.depth_range_m === null, 'estimated requires depth_range_m=null.');
  } else if (value.quality === 'range_only') {
    assert(value.depth_m === null, 'range_only requires depth_m=null.');
    result.depth_range_m = depthRange(value.depth_range_m);
  } else {
    assert(value.quality === 'unavailable', 'Unknown quality.');
    assert(value.depth_m === null && value.depth_range_m === null, 'unavailable requires null depths.');
    result.reason = text(value.reason, 'reason');
  }
  result.extent = extent(value.extent);
  assert(Array.isArray(value.risk_types) && value.risk_types.every((risk) => ['flood', 'wind'].includes(risk))
    && new Set(value.risk_types).size === value.risk_types.length, 'risk_types must contain unique flood/wind values.');
  result.risk_types = [...value.risk_types];
  return result;
}

export function canonical(value) {
  // Stable equality/hash for JSON data, independent of object key ordering.
  if (value === null || typeof value !== 'object') {
    assert(value !== undefined && (typeof value !== 'number' || Number.isFinite(value)), 'Invalid JSON value.');
    assert(['string', 'number', 'boolean'].includes(typeof value) || value === null, 'Invalid JSON value.');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}
