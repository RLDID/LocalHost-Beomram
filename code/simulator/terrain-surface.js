import * as THREE from 'three';

const METRES_PER_DEGREE = Math.PI * 6378137 / 180;
const EPS = 1e-7;
const clamp = (n, low, high) => Math.max(low, Math.min(n, high));
const area2 = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const mercatorY = lat => Math.asinh(Math.tan(clamp(lat, -85.05112878, 85.05112878) * Math.PI / 180));

function validBounds(bounds) {
  return Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite)
    && bounds[0] >= -180 && bounds[2] <= 180 && bounds[0] < bounds[2]
    && bounds[1] > -90 && bounds[3] < 90 && bounds[1] < bounds[3];
}

function readRing(coordinates, toGrid) {
  if (!Array.isArray(coordinates)) return [];
  const ring = [];
  for (const pair of coordinates) {
    if (!Array.isArray(pair) || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1])) return [];
    const p = toGrid(pair[0], pair[1]);
    if (!ring.length || p.distanceToSquared(ring.at(-1)) > EPS * EPS) ring.push(p);
  }
  if (ring.length > 1 && ring[0].distanceToSquared(ring.at(-1)) < EPS * EPS) ring.pop();
  return ring;
}

function readMasks(coast, toGrid) {
  const parts = { land: [], beach: [], ocean: [], coastline: [] };
  for (const feature of coast?.features || []) {
    const kind = feature?.properties?.kind;
    const g = feature?.geometry;
    if (!g || !Object.hasOwn(parts, kind)) continue;
    if (kind === 'coastline') {
      const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const line of lines) {
        const vertices = readRing(line, toGrid);
        for (let i = 1; i < vertices.length; i++) parts.coastline.push([vertices[i - 1], vertices[i]]);
        if (vertices.length > 2 && line?.length > 2 && line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1])
          parts.coastline.push([vertices.at(-1), vertices[0]]);
      }
      continue;
    }
    const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const polygon of polygons) {
      const rings = polygon.map(r => readRing(r, toGrid));
      if (rings.length && rings.every(r => r.length >= 3)) parts[kind].push(rings);
    }
  }
  return parts;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j], b = ring[i];
    if (x >= Math.min(a.x, b.x) - EPS && x <= Math.max(a.x, b.x) + EPS &&
        y >= Math.min(a.y, b.y) - EPS && y <= Math.max(a.y, b.y) + EPS &&
        Math.abs((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) < EPS) return true;
    if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

function insideMasks(x, y, masks) {
  return masks.some(([outer, ...holes]) => inRing(x, y, outer) && !holes.some(h => inRing(x, y, h)));
}

// Clip a convex polygon to a half-plane. Distances are positive on the retained side.
function clip(points, distance) {
  if (!points.length) return points;
  const result = [];
  let prev = points.at(-1), prevD = distance(prev);
  for (const next of points) {
    const nextD = distance(next);
    if ((prevD >= 0) !== (nextD >= 0)) {
      const t = prevD / (prevD - nextD);
      result.push(new THREE.Vector2(prev.x + t * (next.x - prev.x), prev.y + t * (next.y - prev.y)));
    }
    if (nextD >= 0) result.push(next);
    prev = next;
    prevD = nextD;
  }
  return result;
}

function clipBox(points, left, top, right, bottom) {
  let part = clip(points, p => p.x - left);
  part = clip(part, p => right - p.x);
  part = clip(part, p => p.y - top);
  return clip(part, p => bottom - p.y);
}

function forTriangles(masks, emit) {
  for (const rings of masks) {
    const flat = rings.flat();
    for (const indices of THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1))) {
      emit(indices.map(i => flat[i]));
    }
  }
}

function meshWriter(position) {
  const cache = new Map(), xyz = [], indices = [];
  function vertex(p) {
    const key = Math.round(p.x / EPS) + ',' + Math.round(p.y / EPS);
    if (cache.has(key)) return cache.get(key);
    const v = position(p);
    if (!v) { cache.set(key, -1); return -1; }
    const index = xyz.length / 3;
    xyz.push(v.x, v.y, v.z);
    cache.set(key, index);
    return index;
  }
  function add(polygon) {
    for (let i = 2; i < polygon.length; i++) {
      const a = polygon[0], b = polygon[i - 1], c = polygon[i];
      const signed = area2(a, b, c);
      if (Math.abs(signed) < EPS * EPS) continue;
      const ia = vertex(a), ib = vertex(b), ic = vertex(c);
      if (ia < 0 || ib < 0 || ic < 0 || ia === ib || ib === ic || ia === ic) continue;
      // Raster row coordinates and world +z both point south.
      if (signed > 0) indices.push(ia, ic, ib);
      else indices.push(ia, ib, ic);
    }
  }
  function finish() {
    if (!indices.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
  return { add, finish };
}

/** NW-first point grid; bounds give the centres of the outermost samples. Heights are metres. */
export function createTerrainSurface({ grid, coast, origin, seaLevelM = 0, uvBounds = grid?.bounds, maxCellsPerAxis = 144 } = {}) {
  if (!validBounds(grid?.bounds) || !validBounds(uvBounds) || !Number.isFinite(seaLevelM)
      || !Number.isFinite(origin?.lat) || !Number.isFinite(origin?.lon)) return null;
  const { columns, rows, elevationsM } = grid;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 2 || rows < 2
      || !(Array.isArray(elevationsM) || ArrayBuffer.isView(elevationsM)) || elevationsM.length !== rows * columns) return null;
  const [west, south, east, north] = grid.bounds;
  const dx = (east - west) / (columns - 1), dy = (north - south) / (rows - 1);
  const scaleX = METRES_PER_DEGREE * Math.cos(origin.lat * Math.PI / 180);
  const cellWidth = dx * scaleX, cellHeight = dy * METRES_PER_DEGREE;
  if (cellWidth <= 0 || origin.lon < west || origin.lon > east || origin.lat < south || origin.lat > north) return null;
  const toGrid = (lon, lat) => new THREE.Vector2((lon - west) / dx, (north - lat) / dy);
  const project = (lon, lat) => ({ x: (lon - origin.lon) * scaleX, z: (origin.lat - lat) * METRES_PER_DEGREE });
  const geographic = (x, z) => ({ lon: origin.lon + x / scaleX, lat: origin.lat - z / METRES_PER_DEGREE });
  const masks = readMasks(coast, toGrid);
  const implicitLand = masks.land.length === 0;
  const rectangle = [new THREE.Vector2(0, 0), new THREE.Vector2(columns - 1, 0),
    new THREE.Vector2(columns - 1, rows - 1), new THREE.Vector2(0, rows - 1)];
  if (!masks.land.length) {
    if (masks.ocean.length) return null;
    masks.land.push([rectangle]);
  }
  function inGrid(x, y) {
    return Number.isFinite(x) && Number.isFinite(y) && x >= -EPS && y >= -EPS && x <= columns - 1 + EPS && y <= rows - 1 + EPS;
  }
  function sample(x, y, fillSea) {
    if (!inGrid(x, y)) return null;
    x = clamp(x, 0, columns - 1); y = clamp(y, 0, rows - 1);
    const col = Math.min(columns - 2, Math.floor(x)), row = Math.min(rows - 2, Math.floor(y));
    const fx = x - col, fy = y - row;
    let height = 0, total = 0;
    for (let j = 0; j <= 1; j++) {
      for (let i = 0; i <= 1; i++) {
        const weight = (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
        if (weight < EPS) continue;
        let h = elevationsM[(row + j) * columns + col + i];
        if (!Number.isFinite(h)) {
          if (!fillSea || !insideMasks(col + i, row + j, masks.ocean)) return null;
          h = seaLevelM;
        }
        total += weight;
        height += weight * h;
      }
    }
    return total ? height / total : null;
  }
  // Only the displayed coastal edge is fitted to the sea within one sample spacing.
  // The raw elevation remains available through elevationAt().
  const shoreRadius = Math.min(cellWidth, cellHeight);
  function distanceToShore(x, y, radius) {
    const marginX=radius/cellWidth, marginY=radius/cellHeight;
    let nearestSq = radius * radius;
    for (const [a, b] of masks.coastline) {
      if (x < Math.min(a.x,b.x)-marginX || x > Math.max(a.x,b.x)+marginX || y < Math.min(a.y,b.y)-marginY || y > Math.max(a.y,b.y)+marginY) continue;
      const vx = (b.x - a.x) * cellWidth, vz = (b.y - a.y) * cellHeight;
      const px = (x - a.x) * cellWidth, pz = (y - a.y) * cellHeight;
      const lengthSq = vx * vx + vz * vz;
      const t = lengthSq ? clamp((px * vx + pz * vz) / lengthSq, 0, 1) : 0;
      nearestSq = Math.min(nearestSq, (px - t * vx) ** 2 + (pz - t * vz) ** 2);
    }
    return Math.sqrt(nearestSq);
  }
  function renderedHeight(x, y) {
    const raster = sample(x, y, true);
    if (raster === null || !masks.coastline.length) return raster;
    const mix = distanceToShore(x,y,shoreRadius) / shoreRadius;
    return seaLevelM + (raster - seaLevelM) * mix;
  }
  function elevationAt(lon, lat) {
    const p = toGrid(lon, lat);
    return sample(p.x, p.y, false);
  }
  function isOceanAt(lon, lat) {
    const p = toGrid(lon, lat);
    return inGrid(p.x, p.y) && insideMasks(p.x, p.y, masks.ocean);
  }
  function describePoint(lon,lat) {
    const p=toGrid(lon,lat);
    const result=(kind,groundY=null,markerY=groundY)=>({kind,groundY,markerY,elevationM:groundY===null?null:groundY+referenceElevationM});
    if(!inGrid(p.x,p.y))return result('outside');
    // Half a metre only resolves clicks on the drawn shoreline. It is not a surveyed buffer.
    for(const [a,b] of masks.coastline) {
      const ex=(b.x-a.x)*cellWidth, ez=(b.y-a.y)*cellHeight;
      const px=(p.x-a.x)*cellWidth, pz=(p.y-a.y)*cellHeight;
      const t=clamp((px*ex+pz*ez)/(ex*ex+ez*ez || 1),0,1);
      if(Math.hypot(px-t*ex,pz-t*ez)<=.5) return result('coast',null,seaY);
    }
    if(isOceanAt(lon,lat))return result('ocean',null,seaY);
    const y=groundYAt(lon,lat);
    if(y===null || !isLandAt(lon,lat))return result('unknown');
    return result(insideMasks(p.x,p.y,masks.beach)?'beach':'land',y);
  }
  function isLandAt(lon, lat) {
    const p = toGrid(lon, lat);
    return inGrid(p.x, p.y) && (implicitLand || insideMasks(p.x, p.y, masks.land));
  }
  const originGrid = toGrid(origin.lon, origin.lat);
  let referenceElevationM = isOceanAt(origin.lon, origin.lat) ? seaLevelM : renderedHeight(originGrid.x, originGrid.y);
  if (referenceElevationM === null) return null;
  let seaY = seaLevelM - referenceElevationM, sampleLandMesh = null;
  let drapeLandPolygon = () => null;
  let pinCorrection = 0;
  function groundYAt(lon, lat) {
    if (sampleLandMesh) { const p = project(lon,lat); return groundYAtWorld(p.x,p.z); }
    if (!isLandAt(lon, lat)) return null;
    const p = toGrid(lon, lat);
    const height = renderedHeight(p.x, p.y);
    return height === null ? null : height - referenceElevationM;
  }
  function groundYAtWorld(x, z) {
    if (sampleLandMesh) {
      const y = sampleLandMesh(x,z);
      return y === null ? null : y - pinCorrection;
    }
    const point = geographic(x, z);
    return groundYAt(point.lon, point.lat);
  }
  const cap = Number.isFinite(maxCellsPerAxis) ? Math.max(2, Math.floor(maxCellsPerAxis)) : 144;
  const stride = Math.max(1, Math.ceil(Math.max(columns - 1, rows - 1) / cap));
  function maskedGeometry(polygons, flatSea = false) {
    if (!polygons.length) return null;
    const writer = meshWriter(p => {
      const height = flatSea ? seaLevelM : renderedHeight(p.x, p.y);
      return height === null ? null : { ...project(west + p.x * dx, north - p.y * dy), y: height - referenceElevationM };
    });
    forTriangles(polygons, tri => {
      if (flatSea && !masks.coastline.length) { writer.add(clipBox(tri, 0, 0, columns - 1, rows - 1)); return; }
      const xs = tri.map(p => p.x), ys = tri.map(p => p.y);
      // The sea remains exactly level. A coarse grid samples its colour transition along a curved shore.
      const firstCol = Math.max(0, Math.floor(Math.min(...xs) / stride) * stride);
      const firstRow = Math.max(0, Math.floor(Math.min(...ys) / stride) * stride);
      const lastCol = Math.min(columns - 1, Math.max(...xs)), lastRow = Math.min(rows - 1, Math.max(...ys));
      for (let row = firstRow; row < lastRow; row += stride) {
        const bottom = Math.min(row + stride, rows - 1);
        const strip = clip(clip(tri, p => p.y - row), p => bottom - p.y);
        if (strip.length < 3) continue;
        for (let col = firstCol; col < lastCol; col += stride) {
          const right = Math.min(col + stride, columns - 1);
          const cell = clip(clip(strip, p => p.x - col), p => right - p.x);
          if (cell.length < 3) continue;
          if (flatSea) { writer.add(cell); continue; }
          const diagonal = p => 1 - (p.x - col) / (right - col) - (p.y - row) / (bottom - row);
          writer.add(clip(cell, diagonal));
          writer.add(clip(cell, p => -diagonal(p)));
        }
      }
    });
    return writer.finish();
  }
  const group = new THREE.Group();
  group.name = 'terrain-surface';
  const landMaterial = new THREE.MeshStandardMaterial({ color: 0x8a9a87, roughness: 0.94 });
  const beachMaterial = new THREE.MeshStandardMaterial({ color: 0xd6bf91, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const oceanMaterial = new THREE.MeshStandardMaterial({ color: 0x387f96, roughness: 0.46, metalness: 0.10 });
  function addMesh(kind, material) {
    const geometry = maskedGeometry(masks[kind], kind === 'ocean');
    if (!geometry) return;
    if (kind==='beach' || kind==='ocean') {
      const position=geometry.getAttribute('position'), distances=new Float32Array(position.count);
      for (let i=0;i<position.count;i++) {
        const {lon,lat}=geographic(position.getX(i),position.getZ(i)), p=toGrid(lon,lat);
        distances[i]=distanceToShore(p.x,p.y,160);
      }
      geometry.setAttribute('shoreDistance',new THREE.BufferAttribute(distances,1));
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = kind;
    group.add(mesh);
  }
  addMesh('land', landMaterial);
  addMesh('beach', beachMaterial);
  addMesh('ocean', oceanMaterial);
  // Query the rendered triangles for props and water. Bilinear DEM lookup alone can
  // put a road beneath the triangle it is meant to rest on near a crest or shore.
  const land = group.children.find(mesh => mesh.name === 'land');
  if (land) {
    const pos = land.geometry.getAttribute('position'), indices = land.geometry.index.array;
    const bins = new Map(), sx = cellWidth * stride, sz = cellHeight * stride;
    for (let i=0; i<indices.length; i+=3) {
      const a=indices[i], b=indices[i+1], c=indices[i+2];
      const xs=[pos.getX(a),pos.getX(b),pos.getX(c)], zs=[pos.getZ(a),pos.getZ(b),pos.getZ(c)];
      for(let j=Math.floor(Math.min(...zs)/sz);j<=Math.floor(Math.max(...zs)/sz);j++)
        for(let k=Math.floor(Math.min(...xs)/sx);k<=Math.floor(Math.max(...xs)/sx);k++){
          const key=k+','+j;
          if(!bins.has(key)) bins.set(key,[]);
          bins.get(key).push(i);
        }
    }
    sampleLandMesh = (x,z) => {
      const faces=bins.get(Math.floor(x/sx)+','+Math.floor(z/sz)) || [];
      for (const face of faces) {
        const a=indices[face], b=indices[face+1], c=indices[face+2];
        const ax=pos.getX(a), az=pos.getZ(a), bx=pos.getX(b)-ax, bz=pos.getZ(b)-az;
        const cx=pos.getX(c)-ax, cz=pos.getZ(c)-az, denom=bx*cz-bz*cx;
        if(Math.abs(denom)<1e-10) continue;
        const wb=((x-ax)*cz-(z-az)*cx)/denom, wc=(bx*(z-az)-bz*(x-ax))/denom;
        if(wb>=-1e-7 && wc>=-1e-7 && wb+wc<=1.0000001)
          return (1-wb-wc)*pos.getY(a)+wb*pos.getY(b)+wc*pos.getY(c);
      }
      return null;
    };
    pinCorrection = sampleLandMesh(0,0) ?? 0;
    group.position.y = -pinCorrection;
    referenceElevationM += pinCorrection; seaY -= pinCorrection;

    // Intersect each input triangle (including holes) with the actual rendered land
    // triangles. This keeps a region on the same relief as roads and clips sea/no-data.
    drapeLandPolygon = geographicRings => {
      const rings = geographicRings.map(ring => readRing(ring, (lon,lat) => {
        const p = project(lon,lat); return new THREE.Vector2(p.x,p.z);
      }));
      if (!rings.length || rings.some(ring => ring.length < 3)) return null;
      const writer = meshWriter(p => {
        const y = groundYAtWorld(p.x,p.y);
        return y === null ? null : {x:p.x, y, z:p.y};
      });
      const nw = project(west,north), se = project(east,south);
      forTriangles([rings], triangle => {
        const clipped = clipBox(triangle, nw.x, nw.z, se.x, se.z);
        if (clipped.length < 3) return;
        const box = new THREE.Box2().setFromPoints(clipped);
        const candidates = new Set();
        for (let row=Math.floor(box.min.y/sz); row<=Math.floor(box.max.y/sz); row++) {
          for (let col=Math.floor(box.min.x/sx); col<=Math.floor(box.max.x/sx); col++) {
            for (const face of bins.get(col+','+row) || []) candidates.add(face);
          }
        }
        for (const face of candidates) {
          const corners = [0,1,2].map(k => {
            const vertex = indices[face+k];
            return new THREE.Vector2(pos.getX(vertex),pos.getZ(vertex));
          });
          const orientation = Math.sign(area2(...corners));
          if (!orientation) continue;
          let overlap = clipped;
          for (let k=0; k<3 && overlap.length>=3; k++) {
            overlap = clip(overlap, p => orientation * area2(corners[k],corners[(k+1)%3],p));
          }
          writer.add(overlap);
        }
      });
      return writer.finish();
    };
  }
  function setUvBounds(bounds) {
    if (!validBounds(bounds)) return false;
    const [left, lower, right, upper] = bounds;
    const lowerY = mercatorY(lower), height = mercatorY(upper) - lowerY;
    for (const mesh of group.children) {
      const position = mesh.geometry.getAttribute('position');
      const uv = new Float32Array(position.count * 2);
      for (let i = 0; i < position.count; i++) {
        const { lon, lat } = geographic(position.getX(i), position.getZ(i));
        uv[2 * i] = (lon - left) / (right - left);
        uv[2 * i + 1] = (mercatorY(lat) - lowerY) / height;
      }
      mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    return true;
  }
  function dispose() {
    group.removeFromParent();
    for (const mesh of group.children) mesh.geometry.dispose();
    group.clear();
    landMaterial.dispose();
    beachMaterial.dispose();
    oceanMaterial.dispose();
  }
  setUvBounds(uvBounds);
  function shoreDistanceAtWorld(x,z,radius=160) {
    if(!masks.coastline.length)return null;
    const {lon,lat}=geographic(x,z), p=toGrid(lon,lat);
    return distanceToShore(p.x,p.y,radius);
  }
  return { group, elevationAt, groundYAt, groundYAtWorld, drapeLandPolygon, project, geographic, referenceElevationM,
    seaY, landMaterial, beachMaterial, oceanMaterial, setUvBounds, shoreDistanceAtWorld, isLandAt, isOceanAt, describePoint, dispose };
}
