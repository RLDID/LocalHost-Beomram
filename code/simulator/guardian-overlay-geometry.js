import { depthColorCm } from './operator-district-palette.js';
import { groundPaintLayers, streetSurface } from './city-ground.js';

// WGS84 sample centres. Rows run north to south; heights are metres above the DEM datum.
export function readTerrain(grid) {
  if (!grid || !Array.isArray(grid.bounds) || grid.bounds.length !== 4) return null;
  const { columns, rows, elevationsM: heights } = grid;
  const [west, south, east, north] = grid.bounds;
  if (!grid.bounds.every(Number.isFinite) || west >= east || south >= north || west < -180 || east > 180 || south < -90 || north > 90 ||
      !Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) || columns < 2 || rows < 2 || heights?.length !== rows * columns) return null;
  const dx = (east - west) / (columns - 1), dy = (north - south) / (rows - 1);
  const at = (col, row) => ({ lon: west + col * dx, lat: north - row * dy, groundM: heights[row * columns + col] });

  function sample(lon, lat) {
    const x = (lon - west) / dx, y = (north - lat) / dy;
    const epsilon = 1e-8;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -epsilon || y < -epsilon || x > columns - 1 + epsilon || y > rows - 1 + epsilon) return null;
    const col = Math.min(columns - 2, Math.max(0, Math.floor(x)));
    const row = Math.min(rows - 2, Math.max(0, Math.floor(y)));
    const u = Math.min(1, Math.max(0, x - col)), v = Math.min(1, Math.max(0, y - row));
    const i = row * columns + col;
    // Use the same NW–SE triangles as the shaded surface, even beside a missing vertex.
    const corners = u >= v ? [[i, 1-u], [i+1, u-v], [i+columns+1, v]] : [[i, 1-v], [i+columns, v-u], [i+columns+1, u]];
    let height = 0;
    for (const [index, weight] of corners) {
      if (weight <= epsilon) continue;
      if (!Number.isFinite(heights[index])) return null;
      height += heights[index] * weight;
    }
    return height;
  }
  return { columns, rows, at, sample, dx, dy, west, north };
}

function vertex(pair) {
  if (!Array.isArray(pair)) return null;
  const [lon, lat] = pair;
  return Number.isFinite(lon) && Math.abs(lon) <= 180 && Number.isFinite(lat) && Math.abs(lat) <= 90 ? { lon, lat } : null;
}

// Sample intermediate points too, so long roads and polygon edges follow local relief.
function lineOf(coords, terrain, closed) {
  if (!Array.isArray(coords)) return [];
  const vertices = coords.map(vertex);
  if (vertices.includes(null)) return [];
  const a = vertices[0], b = vertices.at(-1);
  if (closed && a && b && a.lon === b.lon && a.lat === b.lat) vertices.pop();
  if (vertices.length < (closed ? 3 : 2)) return [];
  const points = [];
  for (let i = 0; i < vertices.length; i++) {
    const start = vertices[i], end = vertices[i+1] || (closed ? vertices[0] : null);
    const divisions = terrain && end ? Math.min(512, Math.max(1, Math.ceil(Math.max(
      Math.abs(end.lon - start.lon) / terrain.dx, Math.abs(end.lat - start.lat) / terrain.dy) * 2))) : 1;
    for (let j = 0; j < divisions; j++) {
      const lon = j ? start.lon + (end.lon - start.lon) * j / divisions : start.lon;
      const lat = j ? start.lat + (end.lat - start.lat) * j / divisions : start.lat;
      points.push({ lon, lat, groundM: terrain?.sample(lon, lat) ?? null });
    }
  }
  return points;
}

function contains(rings, lon, lat) {
  let inside = false;
  for (const ring of rings) {
    let a = ring.at(-1);
    for (const b of ring) {
      if ((b.lat > lat) !== (a.lat > lat) && lon < (a.lon - b.lon) * (lat - b.lat) / (a.lat - b.lat) + b.lon) inside = !inside;
      a = b;
    }
  }
  return inside;
}

function polygon(parts, terrain) {
  if (!Array.isArray(parts) || !parts.length) return null;
  const rings = parts.map(r => lineOf(r, terrain, true));
  if (rings.some(r => !r.length)) return null;
  let min = Infinity, max = -Infinity, complete = true;
  const include = h => {
    if (Number.isFinite(h)) { min = Math.min(min, h); max = Math.max(max, h); }
    else complete = false;
  };
  for (const ring of rings) for (const point of ring) include(point.groundM);
  if (terrain && complete) {
    const outer = rings[0];
    const xs = outer.map(p => (p.lon - terrain.west) / terrain.dx), ys = outer.map(p => (terrain.north - p.lat) / terrain.dy);
    const left = Math.max(0, Math.ceil(Math.min(...xs))), right = Math.min(terrain.columns - 1, Math.floor(Math.max(...xs)));
    const top = Math.max(0, Math.ceil(Math.min(...ys))), bottom = Math.min(terrain.rows - 1, Math.floor(Math.max(...ys)));
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const p = terrain.at(x, y);
      if (contains(rings, p.lon, p.lat)) include(p.groundM);
    }
  }
  return { rings, groundRangeM: complete ? [min, max] : null };
}

function polygons(geometry, terrain) {
  if (!Array.isArray(geometry?.coordinates)) return [];
  const parts = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
  return parts.map(p => polygon(p, terrain)).filter(Boolean);
}

const positive = n => typeof n === 'number' && Number.isFinite(n) && n > 0;

function demFootprint(terrain) {
  const parts=[];
  if (!terrain) return parts;
  // Join complete neighbouring cells. Leave no-data gaps open, including a missing half-cell.
  for (let y=0; y<terrain.rows-1; y++) {
    let run=null;
    function flush(end) {
      if (run===null) return;
      parts.push({rings:[[terrain.at(run,y),terrain.at(end,y),terrain.at(end,y+1),terrain.at(run,y+1)]]});
      run=null;
    }
    for (let x=0;x<terrain.columns-1;x++) {
      const a=terrain.at(x,y), b=terrain.at(x+1,y), c=terrain.at(x+1,y+1), d=terrain.at(x,y+1);
      if ([a,b,c,d].every(p=>Number.isFinite(p.groundM))) { run??=x; continue; }
      flush(x);
      for (const tri of [[a,b,c],[a,c,d]]) if(tri.every(p=>Number.isFinite(p.groundM))) parts.push({rings:[tri]});
    }
    flush(terrain.columns-1);
  }
  return parts;
}

function readLandCover(data,terrain) {
  const cover={land:[],green:[],beach:[],ocean:[],coastline:[],surfaces:[]};
  for (const f of data.coast?.features || []) {
    const kind=f?.properties?.kind, g=f?.geometry;
    if (kind==='land' || kind==='beach' || kind==='ocean') cover[kind].push(...polygons(g,null));
    if (kind!=='coastline' || !g) continue;
    const lines=g.type==='LineString'?[g.coordinates]:g.type==='MultiLineString'?g.coordinates:[];
    for(const line of lines) {
      const points=lineOf(line,null,false);
      if(points.length)cover.coastline.push(points);
    }
  }
  const mapped = new Set();
  for (const {fill, features} of groundPaintLayers(data.groundAreas)) {
    const parts = [];
    for (const f of features) {
      parts.push(...polygons(f.geometry,null));
      if (f.properties.osm_id != null) mapped.add(f.properties.osm_type + '/' + f.properties.osm_id);
    }
    cover.surfaces.push({fill,parts});
  }
  for(const f of data.greenspace?.features || []) {
    if (!mapped.has(f?.properties?.osm_type + '/' + f?.properties?.osm_id)) cover.green.push(...polygons(f?.geometry,null));
  }
  if(!cover.land.length)cover.land=demFootprint(terrain);
  return cover;
}

export function readSiteGeometry(data, paintBaseMap=false) {
  if (!data?.site_id) return null;
  const terrain = readTerrain(data.terrain);
  const buildings = [], roads = [], roadClasses = new Map();
  for (const feature of data.buildings?.features || []) {
    const p = feature?.properties || {}, levels = Number(p.levels ?? p['building:levels']);
    const measured = Number(p.height_m ?? p.height);
    const heightM = positive(measured) ? measured : positive(levels) ? levels * 3 : null;
    const source = positive(measured) ? (p.height_source || 'height') : positive(levels) ? 'levels × 3 m' : null;
    for (const footprint of polygons(feature?.geometry, terrain)) buildings.push({ ...footprint, heightM, source, partParent:p.part_parent ?? null });
  }
  for (const feature of data.roads?.features || []) {
    const g = feature?.geometry;
    const kind = paintBaseMap ? streetSurface(feature?.properties) : 'road';
    if (kind === 'underground') continue;
    if (!Array.isArray(g?.coordinates)) continue;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const line of lines) {
      const vertices = lineOf(line, terrain, false);
      if (!vertices.length) continue;
      roads.push(vertices);
      if (paintBaseMap) {
        if (!roadClasses.has(kind)) roadClasses.set(kind,[]);
        roadClasses.get(kind).push(vertices);
      }
    }
  }
  return { siteId: data.site_id, terrain, buildings, roads, roadClasses, landCover:paintBaseMap?readLandCover(data,terrain):null };
}

// Categories use the upper end of the local range and stay fixed across sites and frames.
export function areaColor(high) {
  return Number.isFinite(high) ? depthColorCm(high*100) : null;
}

export function sourceAreaTitle(areas, extent) {
  if (areas.length) return '원천 수심 구간';
  return extent?.features?.length === 0 ? '원천 수심 구간 없음' : '원천 수심 구간 미제공';
}

export function readAreas(extent, terrain) {
  if (extent?.type !== 'FeatureCollection' || !Array.isArray(extent.features)) return { status: '구역 자료 없음', areas: [] };
  const areas = [];
  for (const [index, feature] of extent.features.entries()) {
    const range = feature?.properties?.depth_range_m;
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[0] < 0 || range[1] < range[0]) continue;
    const parts = polygons(feature.geometry, terrain);
    if (!parts.length) continue;
    const id = feature.id ?? index;
    const name = String(feature.properties.name || `구역 ${index+1}`);
    areas.push({ id, name, parts, rangeM: [...range], color: areaColor(range[1]) });
  }
  const status = areas.length ? '예상 침수 구역' : extent.features.length ? '구역별 수심 자료 없음' : '예상 침수 구역 없음';
  return { status, areas };
}

export function areaAt(areas, point) {
  if (!Number.isFinite(point?.lon) || !Number.isFinite(point?.lat)) return null;
  // Last drawn feature wins when input polygons overlap, as on the map.
  return areas.findLast(area => area.parts.some(p => contains(p.rings, point.lon, point.lat))) || null;
}
