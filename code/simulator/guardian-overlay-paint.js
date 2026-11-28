const metresPerDegree = Math.PI * 6378137 / 180;

function pathOf(rings) {
  const path = new Path2D();
  for (const ring of rings) {
    path.moveTo(ring[0].x, ring[0].y);
    for (const p of ring.slice(1)) path.lineTo(p.x, p.y);
    path.closePath();
  }
  return path;
}

function paintFace(ctx, rings, color, opacity) {
  const path = pathOf(rings);
  ctx.fillStyle = color;
  ctx.globalAlpha = opacity;
  ctx.fill(path, 'evenodd');
  ctx.globalAlpha = 1;
  return path;
}

function sideWalls(ctx, bottom, top, color, opacity, hitPaths) {
  for (let r = 0; r < top.length; r++) {
    const ring = bottom[r];
    let twiceArea = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      twiceArea += a.x * b.y - b.x * a.y;
    }
    const outward = Math.sign(twiceArea) * (r === 0 ? 1 : -1);
    for (let i = 0; i < top[r].length; i++) {
      const next = (i + 1) % top[r].length;
      // The extrusion points up the screen. Draw the faces facing the viewer.
      if ((ring[next].x - ring[i].x) * outward >= 0) continue;
      const path = paintFace(ctx, [[bottom[r][i], bottom[r][next], top[r][next], top[r][i]]], color, opacity);
      hitPaths?.push(path);
    }
  }
}

function terrainShade(ctx, terrain, project) {
  if (!terrain) return;
  for (let y = 0; y < terrain.rows - 1; y++) {
    for (let x = 0; x < terrain.columns - 1; x++) {
      const nw = terrain.at(x, y), ne = terrain.at(x + 1, y), sw = terrain.at(x, y + 1), se = terrain.at(x + 1, y + 1);
      const width = terrain.dx * metresPerDegree * Math.cos(nw.lat * Math.PI / 180);
      const height = terrain.dy * metresPerDegree;
      for (const [tri, eastRise, southRise] of [
        [[nw, ne, se], ne.groundM - nw.groundM, se.groundM - ne.groundM],
        [[nw, se, sw], se.groundM - sw.groundM, sw.groundM - nw.groundM]
      ]) {
        if (tri.some(p => !Number.isFinite(p.groundM))) continue;
        const pixels = tri.map(project);
        if (pixels.some(p => !p)) continue;
        const slope = eastRise / width + southRise / height;
        paintFace(ctx, [pixels], slope >= 0 ? '#33403a' : '#ffffef', Math.min(.35, .05 + Math.abs(slope) * .65));
      }
    }
  }
}

function drawRoads(ctx, roads, project, color='#48555b', width=1.35) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.globalAlpha = .7;
  ctx.beginPath();
  for (const line of roads) {
    let connected = false;
    for (const p of line) {
      const xy = Number.isFinite(p.groundM) && project(p);
      if (!xy) { connected = false; continue; }
      if (connected) ctx.lineTo(xy.x, xy.y);
      else ctx.moveTo(xy.x, xy.y);
      connected = true;
    }
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}

const lift = (rings, pixels) => rings.map(r => r.map(p => ({ x: p.x, y: p.y - pixels })));
const groundPlan = (part, project) => {
  const rings = part.rings.map(r => r.map(project));
  return rings.some(r => r.some(p => !p)) ? null : rings;
};

// These are cartographic surfaces of a standalone map. The NAVER overlay stays transparent.
const baseColors={ land:'#e9e3d4', green:'#b9c99e', beach:'#ead09b', ocean:'#73b9aa' };
function drawBaseMap(ctx, cover, project) {
  if(!cover)return;
  for(const [kind,shade] of Object.entries(baseColors)) {
    for(const part of cover[kind]) {
      const rings=groundPlan(part,project);
      if(rings)paintFace(ctx,rings,shade,1);
    }
    if (kind === 'land') for (const {fill, parts} of cover.surfaces) for (const part of parts) {
      const rings=groundPlan(part,project);
      if(rings)paintFace(ctx,rings,fill,1);
    }
  }
  ctx.strokeStyle='#438f82'; ctx.lineWidth=1.15;
  ctx.beginPath();
  for(const line of cover.coastline) {
    let connected=false;
    for(const vertex of line) {
      const p=project(vertex);
      if(!p){connected=false;continue;}
      if(connected)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);
      connected=true;
    }
  }
  ctx.stroke();
}

function drawBuildings(ctx, buildings, project, ground, scale, relief, localPlan) {
  const footprints = [];
  for (const building of buildings) {
    const base = groundPlan(building, building.groundRangeM ? ground : project);
    if (base) footprints.push({ base, building, sortY: Math.max(...base[0].map(p => p.y)) });
  }
  footprints.sort((a, b) => {
    if (localPlan) {
      const upper = Number(a.building.partParent != null) - Number(b.building.partParent != null);
      if (upper) return upper;
      if (a.building.partParent != null) return a.building.heightM - b.building.heightM || a.sortY - b.sortY;
    }
    return a.sortY - b.sortY;
  });
  for (const { base, building } of footprints) {
    let roof = base;
    if (relief && building.groundRangeM && building.heightM !== null) {
      const roofM = building.groundRangeM[1] + building.heightM;
      // Each base vertex is on the DEM; a level roof sits above the highest foundation point.
      roof = base.map((r, i) => r.map((p, j) => ({ x: p.x, y: p.y - (roofM - building.rings[i][j].groundM) * scale })));
      sideWalls(ctx, base, roof, '#737d85', .65);
    }
    paintFace(ctx, roof, localPlan && building.partParent != null ? '#8b9fa9' : '#c9cdd0', .76);
    ctx.strokeStyle = '#707980';
    ctx.lineWidth = .8;
    ctx.setLineDash(building.heightM === null || !building.groundRangeM ? [3, 2] : []);
    ctx.stroke(pathOf(roof));
  }
  ctx.setLineDash([]);
}

function drawArea(ctx, area, project, ground, scale, relief, selected) {
  const [lo, hi] = area.rangeM;
  const paths = [];
  for (const part of area.parts) {
    const raised = relief && part.groundRangeM !== null;
    const base = groundPlan(part, raised ? ground : project);
    if (!base) continue;
    const lower = raised ? lift(base, lo * scale) : base;
    const upper = raised ? lift(base, hi * scale) : base;
    // Flood tops follow the terrain. At every vertex the two surfaces have world
    // elevations groundM + lo/hi; no point depth or global flood plane is used.
    if (raised && lo > 0) sideWalls(ctx, base, lower, area.color, .75, paths);
    if (raised && hi > lo) sideWalls(ctx, lower, upper, area.color, .36, paths);
    // The flat footprint composites the same two faces that the WebGL source-range mesh draws.
    const lowerAlpha=lo===0?.26:.65, upperAlpha=hi>lo?.22:0;
    paths.push(paintFace(ctx, lower, area.color, raised?lowerAlpha:lowerAlpha+(1-lowerAlpha)*upperAlpha));
    if (raised && hi > lo) paths.push(paintFace(ctx, upper, area.color, upperAlpha));
    const outline = pathOf(upper);
    if (selected) {
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = '#fff';
      ctx.stroke(outline);
    }
    ctx.lineWidth = selected ? 2.5 : 1.5;
    ctx.strokeStyle = area.color;
    ctx.setLineDash(lo === 0 && hi > 0 ? [4, 3] : []);
    ctx.stroke(outline);
    ctx.setLineDash([]);
  }
  return { area, paths };
}

export function paintGuardianMap(ctx, project, site, areas, selected, origin, low, paintGroundOverlay, paintBaseMap=false) {
  // Measure the SDK's horizontal metres in CSS pixels on every map redraw.
  const center = project(origin), north = project({ lat: origin.lat + 5 / metresPerDegree, lon: origin.lon });
  if (!center || !north) return null;
  const scale = Math.hypot(north.x - center.x, north.y - center.y) / 5 * .5; // oblique vertical axis
  const datumM = site?.terrain?.sample(origin.lon, origin.lat);
  const relief = !low && Number.isFinite(datumM);
  // Register the SDK map at the pin. All other ground vertices rise or fall on
  // this same axis, with roofs and inundation depths added only after draping.
  function ground(point) {
    const xy = project(point);
    if (!xy || !relief || !Number.isFinite(point.groundM)) return xy;
    return { x: xy.x, y: xy.y - (point.groundM - datumM) * scale };
  }
  if (site) {
    if (paintBaseMap) drawBaseMap(ctx,site.landCover,project);
    if (relief) terrainShade(ctx, site.terrain, ground);
    if (paintBaseMap && site.roadClasses.size) {
      for (const [kind,color,width] of [['road','#48555b',1.7],['alley','#686660',1],
        ['paved','#a38470',1.45],['walk','#b28f75',1.1],['crossing','#f8edcc',1.35]]) {
        const lines=site.roadClasses.get(kind);
        if (!lines) continue;
        if (kind==='crossing') ctx.setLineDash([1.3,1.1]);
        drawRoads(ctx, lines, ground, color, width);
      }
      ctx.setLineDash([]);
    } else drawRoads(ctx, site.roads, ground);
    paintGroundOverlay?.(ctx, ground);
    drawBuildings(ctx, site.buildings, project, ground, scale, relief, paintBaseMap && !relief);
  }
  // Contract polygons remain readable and selectable even over a building's footprint.
  return areas.map(area => drawArea(ctx, area, project, ground, scale, relief, area === selected));
}
