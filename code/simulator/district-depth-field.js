import earcut from 'three/src/extras/lib/earcut.js';
import { readAreas, readTerrain } from './guardian-overlay-geometry.js';

const metresPerDegree = Math.PI * 6378137 / 180;
const siteId = 'haeundae-hotel';
const wetCm = .5, deepCm = 40, epsilon = 1e-9;
const cross = (a,b,c) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const clamp = (v,lo,hi) => Math.max(lo, Math.min(hi,v));
const between = (a,b,t) => a+(b-a)*t;
const validPoint = p => Number.isFinite(p?.lon) && Math.abs(p.lon)<=180 && Number.isFinite(p?.lat) && Math.abs(p.lat)<=90;
const samePoint = (a,b) => validPoint(a) && validPoint(b) && Math.abs(a.lon-b.lon)<1e-9 && Math.abs(a.lat-b.lat)<1e-9;

function bounds(vertices) {
  let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
  for (const p of vertices) {
    left=Math.min(left,p.x); right=Math.max(right,p.x); top=Math.min(top,p.y); bottom=Math.max(bottom,p.y);
  }
  return {left,right,top,bottom};
}
const overlaps = (a,b) => a.left < b.right+epsilon && a.right > b.left-epsilon && a.top < b.bottom+epsilon && a.bottom > b.top-epsilon;

function interpolate(a,b,t) {
  return {x:between(a.x,b.x,t), y:between(a.y,b.y,t), z:between(a.z,b.z,t),
    gain:between(a.gain,b.gain,t), threshold:between(a.threshold,b.threshold,t)};
}

// A clipped vertex inherits the same linear depth and ground elevation as the
// parent DEM triangle. Picking and rendering can therefore use identical edges.
function clip(poly, distance) {
  const result=[];
  let a=poly.at(-1), da=distance(a);
  for (const b of poly) {
    const db=distance(b);
    if ((da>=0)!==(db>=0)) result.push(interpolate(a,b,da/(da-db)));
    if (db>=0) result.push(b);
    a=b; da=db;
  }
  return result;
}

function forTriangles(poly, visit) {
  for (let i=2; i<poly.length; i++) {
    const area=Math.abs(cross(poly[0],poly[i-1],poly[i]))/2;
    if (area>epsilon) visit([poly[0],poly[i-1],poly[i]],area);
  }
}

function areaOf(poly) {
  let area=0;
  for (let i=2; i<poly.length; i++) area+=Math.abs(cross(poly[0],poly[i-1],poly[i]))/2;
  return area;
}

function weights(tri,p) {
  const [a,b,c]=tri, det=cross(a,b,c);
  if (Math.abs(det)<epsilon) return null;
  const wa=cross(b,c,p)/det, wb=cross(c,a,p)/det, wc=1-wa-wb;
  return Math.min(wa,wb,wc)>=-epsilon ? [wa,wb,wc] : null;
}

function footprint(rings) {
  const points=[], coords=[], holes=[], edges=[];
  for (const ring of rings) {
    if (!ring || ring.length<3 || ring.some(p=>!Number.isFinite(p?.x)||!Number.isFinite(p?.y))) return null;
    if (points.length) holes.push(points.length);
    let end=ring.length;
    if (Math.abs(ring[0].x-ring[end-1].x)<epsilon && Math.abs(ring[0].y-ring[end-1].y)<epsilon) end--;
    if (end<3) return null;
    for (let i=0; i<end; i++) {
      const p=ring[i]; points.push(p); coords.push(p.x,p.y);
      edges.push(bounds([p,ring[(i+1)%end]]));
    }
  }
  const indices=earcut(coords,holes), triangles=[];
  for (let i=0; i<indices.length; i+=3) {
    const tri=indices.slice(i,i+3).map(j=>points[j]);
    if (Math.abs(cross(...tri))>epsilon) triangles.push({tri,box:bounds(tri)});
  }
  return triangles.length ? {triangles,edges,box:bounds(points)} : null;
}

// Intersect a convex piece with a mask triangle, or keep its disjoint
// exterior pieces. Subtracting a triangulated polygon naturally keeps its holes.
function maskTriangle(polygon,tri,subtract) {
  const sign=Math.sign(cross(...tri));
  let inside=polygon;
  const outside=[];
  for (let i=0; i<3 && inside.length>=3; i++) {
    const a=tri[i], b=tri[(i+1)%3], distance=p=>sign*cross(a,b,p);
    if (inside.every(p=>distance(p)>=-epsilon)) continue;
    if (inside.every(p=>distance(p)<=epsilon)) {
      if (subtract) outside.push(inside);
      return outside;
    }
    if (subtract) {
      const part=clip(inside,p=>-distance(p));
      if (part.length>=3) outside.push(part);
    }
    inside=clip(inside,distance);
  }
  return subtract ? outside : inside.length>=3 ? [inside] : [];
}

function intersectLand(tri,shapes,cell,centre) {
  if (!shapes.length) return [tri];
  const result=[];
  for (const shape of shapes) {
    if (!overlaps(shape.box,cell)) continue;
    if (!shape.edges.some(box=>overlaps(box,cell))) {
      if (shape.triangles.some(({tri:part})=>weights(part,centre))) return [tri];
      continue;
    }
    for (const candidate of shape.triangles) {
      if (overlaps(candidate.box,cell)) result.push(...maskTriangle(tri,candidate.tri,false));
    }
  }
  return result;
}

function subtractShapes(polys,shapes,cell,centre) {
  let result=polys;
  for (const shape of shapes) {
    if (!result.length || !overlaps(shape.box,cell)) continue;
    if (!shape.edges.some(box=>overlaps(box,cell))) {
      if (shape.triangles.some(({tri})=>weights(tri,centre))) return [];
      continue;
    }
    for (const mask of shape.triangles) {
      if (overlaps(mask.box,cell)) result=result.flatMap(poly=>maskTriangle(poly,mask.tri,true));
    }
  }
  return result;
}

function coastMasks(coast,grid,sx,sy) {
  const land=[], exclude=[];
  for (const f of coast?.features || []) {
    const g=f?.geometry, kind=f?.properties?.kind;
    if (!Array.isArray(g?.coordinates)) continue;
    if (kind==='land' || kind==='ocean') {
      const polygons=g.type==='Polygon' ? [g.coordinates] : g.type==='MultiPolygon' ? g.coordinates : [];
      for (const rings of polygons) {
        const poly=footprint(rings.map(r=>r.map(([x,y])=>grid(x,y))));
        if (poly) (kind==='land'?land:exclude).push(poly);
      }
    }
    if (kind!=='coastline') continue;
    const lines=g.type==='LineString' ? [g.coordinates] : g.type==='MultiLineString' ? g.coordinates : [];
    for (const line of lines) for (let i=1; i<line.length; i++) {
      const a=grid(...line[i-1]), b=grid(...line[i]), dx=(b.x-a.x)*sx, dy=(b.y-a.y)*sy;
      const len=Math.hypot(dx,dy); if (len<epsilon) continue;
      // The operator's existing shore selection zone is half a metre wide on either side.
      const nx=-.5*dy/(len*sx), ny=.5*dx/(len*sy), ux=.5*dx/(len*sx), uy=.5*dy/(len*sy);
      const mask=footprint([[{x:a.x+nx-ux,y:a.y+ny-uy},{x:b.x+nx+ux,y:b.y+ny+uy},
        {x:b.x-nx+ux,y:b.y-ny+uy},{x:a.x-nx-ux,y:a.y-ny-uy}]]);
      if (mask) exclude.push(mask);
    }
  }
  return {land,exclude};
}

// Distance to a mapped road at each DEM sample. Work is limited to the
// buffered segment rather than testing every road against every grid point.
function roadDistances(roads,grid,cols,rows,sx,sy) {
  const radius=40, distances=new Float32Array(cols*rows).fill(radius);
  for (const f of roads?.features || []) {
    const g=f?.geometry;
    if (!g || ['steps','corridor','path'].includes(f.properties?.highway)) continue;
    const lines=g.type==='LineString' ? [g.coordinates] : g.type==='MultiLineString' ? g.coordinates : [];
    for (const line of lines) for (let i=1; i<line.length; i++) {
      const a=grid(...line[i-1]), b=grid(...line[i]), vx=(b.x-a.x)*sx, vy=(b.y-a.y)*sy, len2=vx*vx+vy*vy;
      if (!(len2>0)) continue;
      const left=Math.max(0,Math.ceil(Math.min(a.x,b.x)-radius/sx)), right=Math.min(cols-1,Math.floor(Math.max(a.x,b.x)+radius/sx));
      const top=Math.max(0,Math.ceil(Math.min(a.y,b.y)-radius/sy)), bottom=Math.min(rows-1,Math.floor(Math.max(a.y,b.y)+radius/sy));
      for (let y=top; y<=bottom; y++) for (let x=left; x<=right; x++) {
        const px=(x-a.x)*sx, py=(y-a.y)*sy, t=clamp((px*vx+py*vy)/len2,0,1), j=y*cols+x;
        distances[j]=Math.min(distances[j],Math.hypot(px-t*vx,py-t*vy));
      }
    }
  }
  return distances;
}

function cellNumber(p,cols,rows) {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -epsilon || p.y < -epsilon || p.x>cols-1+epsilon || p.y>rows-1+epsilon) return -1;
  return clamp(Math.floor(p.y),0,rows-2)*(cols-1)+clamp(Math.floor(p.x),0,cols-2);
}

function sourceGround(p,cols,rows,heights) {
  const cell=cellNumber(p,cols,rows);
  if (cell<0) return null;
  const col=cell%(cols-1), row=Math.floor(cell/(cols-1)), i=row*cols+col, x=p.x-col, y=p.y-row;
  const samples=x+y<=1 ? [[i,1-x-y],[i+1,x],[i+cols,y]] : [[i+1,1-y],[i+cols,1-x],[i+cols+1,x+y-1]];
  let z=0;
  for (const [n,w] of samples) {
    if (w<=epsilon) continue;
    if (!Number.isFinite(heights[n])) return null;
    z+=w*heights[n];
  }
  return z;
}

function staticGrid(geometry,origin,grid,sx,sy) {
  const {columns:cols,rows,elevationsM}=geometry.terrain;
  const anchor=grid(origin.lon,origin.lat), referenceM=sourceGround(anchor,cols,rows,elevationsM);
  if (referenceM===null) return null;
  const masks=coastMasks(geometry.coast,grid,sx,sy);
  const streets=roadDistances(geometry.roads,grid,cols,rows,sx,sy);
  const nodes=Array.from(elevationsM,(z,i)=>{
    const x=i%cols, y=Math.floor(i/cols);
    if (!Number.isFinite(z)) return null;
    let total=0, count=0;
    for (let r=Math.max(0,y-1); r<=Math.min(rows-1,y+1); r++) for (let c=Math.max(0,x-1); c<=Math.min(cols-1,x+1); c++) {
      const h=elevationsM[r*cols+c]; if (Number.isFinite(h)) {total+=h; count++;}
    }
    const depression=clamp(total/count-z,-3,3), relief=z-referenceM;
    const distance=Math.hypot((x-anchor.x)*sx,(y-anchor.y)*sy);
    // Artist-authored fixture response, not a surveyed hydraulic head.
    // Higher terrain, distance and distance from a street delay wetting;
    // low pockets retain a larger share of the registered depth.
    const threshold=Math.max(.026*distance+.10*streets[i], .068*distance+14*relief+.32*streets[i]-3*depression);
    const gain=clamp(1-.00018*distance-.055*relief+.045*depression,.48,1.5);
    return {x,y,z,gain,threshold};
  });
  const home={...anchor,z:referenceM,gain:1,threshold:0};
  const cells=Array.from({length:(cols-1)*(rows-1)},()=>[]);
  for (let y=0; y<rows-1; y++) for (let x=0; x<cols-1; x++) {
    const i=y*cols+x, cell={left:x,right:x+1,top:y,bottom:y+1}, centre={x:x+.5,y:y+.5};
    const store=cells[y*(cols-1)+x];
    const nw=nodes[i], ne=nodes[i+1], sw=nodes[i+cols], se=nodes[i+cols+1];
    for (const tri of [[nw,ne,sw],[ne,se,sw]]) {
      if (tri.includes(null)) continue;
      // Make the actual registered coordinate a vertex, including when it lies
      // on a shared edge. The surface then interpolates exactly through its depth.
      const parts=weights(tri,anchor) ? [[tri[0],tri[1],home],[tri[1],tri[2],home],[tri[2],tri[0],home]] : [tri];
      for (const part of parts) {
        if (Math.abs(cross(...part))<epsilon) continue;
        const land=intersectLand(part,masks.land,cell,centre);
        const remaining=subtractShapes(land,masks.exclude,cell,centre);
        for (const poly of remaining) forTriangles(poly,t=>store.push(t));
      }
    }
  }
  const homeCell=cellNumber(anchor,cols,rows);
  return cells[homeCell]?.some(t=>weights(t,anchor)) ? cells : null;
}

function withoutSourceAreas(cells,polygons,cols,grid) {
  const masks=[];
  for (const polygon of polygons) {
    const mask=footprint(polygon.map(r=>r.map(([lon,lat])=>grid(lon,lat))));
    if (mask) masks.push(mask);
  }
  if (!masks.length) return cells;
  return cells.map((triangles,i)=>{
    if (!triangles.length) return triangles;
    const x=i%(cols-1), y=Math.floor(i/(cols-1)), cell={left:x,right:x+1,top:y,bottom:y+1};
    const local=masks.filter(mask=>overlaps(mask.box,cell));
    if (!local.length) return triangles;
    const out=[];
    for (const poly of subtractShapes(triangles,local,cell,{x:x+.5,y:y+.5})) forTriangles(poly,tri=>out.push(tri));
    return out;
  });
}

function frameField(cells,depthCm,origin,terrain,sx,sy,grid) {
  const {columns:cols,rows,west,north,dx,dy}=terrain, areaScale=sx*sy;
  const signed=v=>v.gain*depthCm-v.threshold;
  const packed=[];
  let wetAreaM2=0, deepAreaM2=0, wetCellCount=0, maxDepthCm=0;
  for (const triangles of depthCm>0 ? cells : []) {
    let wet=false;
    for (const tri of triangles) {
      const depths=tri.map(signed), highest=Math.max(...depths);
      if (highest<wetCm) continue;
      const lowest=Math.min(...depths);
      const poly=lowest>=wetCm ? tri : clip(tri,v=>signed(v)-wetCm);
      if (poly.length<3) continue;
      if (highest>=deepCm) deepAreaM2+=areaOf(lowest>=deepCm ? tri : clip(tri,v=>signed(v)-deepCm))*areaScale;
      forTriangles(poly,(part,area)=>{
        wet=true; wetAreaM2+=area*areaScale; maxDepthCm=Math.max(maxDepthCm,highest);
        for (const v of part) packed.push(west+dx*v.x,north-dy*v.y,v.z,Math.max(wetCm,signed(v)));
      });
    }
    if (wet) wetCellCount++;
  }
  return {triangles:Float64Array.from(packed), wetAreaM2,deepAreaM2,wetCellCount,
    wetTriangleCount:packed.length/12,maxDepthCm,
    sample(point) {
      if (!validPoint(point)) return null;
      if (samePoint(point,origin)) return depthCm;
      const p=grid(point.lon,point.lat), cell=cellNumber(p,cols,rows);
      for (const tri of cells[cell] || []) {
        const w=weights(tri,p);
        if (w) {
          const d=w[0]*signed(tri[0])+w[1]*signed(tri[1])+w[2]*signed(tri[2]);
          return d<wetCm-epsilon ? 0 : Math.round(d*10)/10;
        }
      }
      return null;
    }
  };
}

/** Prepare once per registered geometry. Frames share their output when only the clock or weather changes. */
export function createDistrictDepthField(geometry,origin) {
  if (geometry?.site_id!==siteId || !validPoint(origin)) return null;
  const terrain=readTerrain(geometry.terrain);
  if (!terrain) return null;
  const grid=(lon,lat)=>({x:(lon-terrain.west)/terrain.dx,y:(terrain.north-lat)/terrain.dy});
  const sx=terrain.dx*metresPerDegree*Math.cos(origin.lat*Math.PI/180), sy=terrain.dy*metresPerDegree;
  const registered={lon:origin.lon,lat:origin.lat};
  const original=staticGrid(geometry,registered,grid,sx,sy);
  if (!original) return null;
  let priorExtent, signature='[]', cells=original, priorDepth=null, field=null;
  return { forFrame(frame) {
    const key=frame?.key;
    if (frame?.mode!=='fixture' || frame.location?.site_id!==siteId || key?.site_id!==siteId ||
        !samePoint(frame.location.point,registered) || typeof key.run_id!=='string' || !key.run_id.trim() ||
        typeof key.valid_at!=='string' || !Number.isFinite(Date.parse(key.valid_at)) || frame.quality!=='estimated' || frame.rangeCm!=null ||
        !Number.isFinite(frame.depthCm) || frame.depthCm<0) return null;
    if (frame.extent!==priorExtent) {
      const polygons=readAreas(frame.extent).areas.flatMap(a=>a.parts.map(p=>p.rings.map(r=>r.map(v=>[v.lon,v.lat]))));
      const next=JSON.stringify(polygons);
      if (next!==signature) { cells=withoutSourceAreas(original,polygons,terrain.columns,grid); signature=next; field=null; }
      priorExtent=frame.extent;
    }
    if (!field || priorDepth!==frame.depthCm) {
      field=frameField(cells,frame.depthCm,registered,terrain,sx,sy,grid); priorDepth=frame.depthCm;
    }
    return field;
  } };
}
