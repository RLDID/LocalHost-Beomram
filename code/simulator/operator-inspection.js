import { areaAt, readAreas, readTerrain } from './guardian-overlay-geometry.js';
import { readWardDepthCm } from './guardian-depth-feed.mjs';

const metresPerDegree = Math.PI * 6378137 / 180;
export const depthCentimetres = metres => readWardDepthCm({ quality: 'estimated', depth_m: metres });

const validPoint = p => Number.isFinite(p?.lon) && Math.abs(p.lon) <= 180 && Number.isFinite(p?.lat) && Math.abs(p.lat) <= 90;
const samePoint = (a, b) => Math.abs(a.lon - b.lon) < 1e-9 && Math.abs(a.lat - b.lat) < 1e-9;

// Geometry is referenced to the weather station. The person may be registered elsewhere.
export function registeredInspection(reading, registration) {
  if (!reading || !registration) return reading;
  if (!samePoint(reading.point, registration.location.point)) return { ...reading, atRegistered:false };
  const source = registration.environmentMode === 'current' ? 'unavailable' : 'registered';
  return { ...reading, atRegistered:true, source, quality:registration.quality,
    depthCm:registration.depthCm, rangeCm:registration.rangeCm, reason:registration.reason };
}

export function stepInspectionPoint(point, key, coarse = false) {
  if (!validPoint(point)) return null;
  const step = (coarse ? 25 : 5) / metresPerDegree;
  const east = step / Math.cos(point.lat * Math.PI / 180);
  switch (key) {
    case 'ArrowLeft': return { lon: point.lon - east, lat: point.lat };
    case 'ArrowRight': return { lon: point.lon + east, lat: point.lat };
    case 'ArrowUp': return { lon: point.lon, lat: point.lat + step };
    case 'ArrowDown': return { lon: point.lon, lat: point.lat - step };
    default: return null;
  }
}

function insideRing(ring, point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > point.lat) !== (by > point.lat) && point.lon < (point.lat - ay) * (bx - ax) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function onShore(line, point) {
  const east = metresPerDegree * Math.cos(point.lat * Math.PI / 180);
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1], [bx, by] = line[i];
    const x = (point.lon - ax) * east, y = (point.lat - ay) * metresPerDegree;
    const dx = (bx - ax) * east, dy = (by - ay) * metresPerDegree;
    const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
    // Matches the half-metre hit tolerance of the drawn 3D coastline.
    if (Math.hypot(x - t * dx, y - t * dy) <= .5) return true;
  }
  return false;
}

function flatGroundReader(geometry) {
  const terrain = readTerrain(geometry?.terrain);
  const bounds = geometry?.terrain?.bounds;
  const masks = { land: [], beach: [], ocean: [], coastline: [] };
  for (const feature of geometry?.coast?.features || []) {
    const list = masks[feature?.properties?.kind], shape = feature?.geometry;
    if (!Array.isArray(list) || !Array.isArray(shape?.coordinates)) continue;
    if (shape.type === 'Polygon' || shape.type === 'LineString') list.push(shape.coordinates);
    if (shape.type === 'MultiPolygon' || shape.type === 'MultiLineString') list.push(...shape.coordinates);
  }
  return point => {
    const site = (kind, elevationM = null) => ({ kind, elevationM });
    if (!terrain) return site('unknown');
    const [west, south, east, north] = bounds;
    if (point.lon < west || point.lon > east || point.lat < south || point.lat > north) return site('outside');
    if (masks.coastline.some(line => onShore(line, point))) return site('coast');
    const inside = polygons => polygons.some(([outer, ...holes]) => insideRing(outer, point) && !holes.some(ring => insideRing(ring, point)));
    if (inside(masks.ocean)) return site('ocean');
    const ground = terrain.sample(point.lon, point.lat);
    if (ground === null || (masks.land.length && !inside(masks.land))) return site('unknown');
    return site(inside(masks.beach) ? 'beach' : 'land', ground);
  };
}

const reasons = {
  outside: '지형 자료 범위 밖입니다.',
  coast: '해안 경계 · 육상 침수심 비대상',
  ocean: '바다 · 육상 침수심 비대상',
  unknown: '이 지점의 지면 표고가 없습니다.'
};

// Registration and source intervals take precedence over the illustrative land field.
export function createOperatorInspection(geometry) {
  const flatGround = flatGroundReader(geometry);
  let cachedExtent, areas = [];
  return (frame, selected, surfaceInfo, districtField) => {
    const registered = frame?.location?.point, point = selected ?? registered;
    if (!validPoint(registered) || !validPoint(point)) return null;
    const atRegistered = samePoint(registered, point);
    const ground = surfaceInfo ?? flatGround(point);
    const reading = { point: { ...point }, atRegistered, kind: ground.kind,
      groundM: Number.isFinite(ground.elevationM) ? ground.elevationM : null,
      areaId: null, areaName: null, source: 'unavailable', quality: 'unavailable', depthCm: null, rangeCm: null, reason: null };
    if (frame.environmentMode === 'current') {
      reading.reason = reasons[ground.kind] ?? frame.reason;
      return reading;
    }
    if (atRegistered) {
      return { ...reading, source: 'registered', quality: frame.quality, depthCm: frame.depthCm,
        rangeCm: frame.rangeCm ? [...frame.rangeCm] : null, reason: frame.reason };
    }
    if (ground.kind !== 'land' && ground.kind !== 'beach' || reading.groundM === null) {
      reading.reason = reasons[ground.kind] ?? reasons.unknown;
      return reading;
    }
    if (frame.extent !== cachedExtent) {
      areas = readAreas(frame.extent).areas;
      cachedExtent = frame.extent;
    }
    const area = areaAt(areas, point);
    if (area) return { ...reading, source: 'source-area', areaId: area.id, areaName: area.name,
      quality: 'range_only', rangeCm: area.rangeM.map(depthCentimetres) };
    const depth = frame.mode === 'fixture' ? districtField?.sample(point) : null;
    if (Number.isFinite(depth)) return { ...reading, source: 'district-model', quality: 'estimated', depthCm: depth };
    reading.reason = frame.extent ? '이 지점을 포함하는 수심 구역이 없습니다.' : '이 시각의 구역별 수심 자료가 없습니다.';
    return reading;
  };
}
