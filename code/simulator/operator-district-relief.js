import * as THREE from 'three';

const cross = (a,b,p) => (b.x-a.x)*(p.z-a.z) - (b.z-a.z)*(p.x-a.x);
const epsilon = 1e-7;

function cut(poly, a, b, orientation) {
  let inside = 0;
  for (const p of poly) if (orientation * cross(a,b,p) >= -epsilon) inside++;
  if (!inside) return [];
  if (inside === poly.length) return poly;
  const result = [];
  let p = poly.at(-1), d = orientation * cross(a,b,p);
  for (const q of poly) {
    const e = orientation * cross(a,b,q);
    if ((d >= -epsilon) !== (e >= -epsilon)) {
      const t = Math.max(0, Math.min(1, d / (d-e)));
      result.push({ x:p.x+(q.x-p.x)*t, z:p.z+(q.z-p.z)*t, cm:p.cm+(q.cm-p.cm)*t });
    }
    if (e >= -epsilon) result.push(q);
    p=q; d=e;
  }
  return result;
}

// The displayed coast mesh can have several land facets inside a nominal DEM triangle.
// Cut each wet triangle on those facets to preserve small depths at crests and hollows.
export function prepareDistrictRelief(surface) {
  const land = surface.group?.children.find(mesh => mesh.name === 'land');
  const attr = land?.geometry.getAttribute('position');
  const indices = land?.geometry.index?.array;
  if (!attr || !indices) return (tri, emit) => {
    const floors = tri.map(p => surface.groundYAtWorld(p.x,p.z));
    if (floors.every(Number.isFinite)) emit(tri[0],floors[0],tri[1],floors[1],tri[2],floors[2]);
  };
  surface.group.updateMatrix(); land.updateMatrix();
  const matrix = new THREE.Matrix4().multiplyMatrices(surface.group.matrix, land.matrix);
  const points = Array.from({length:attr.count}, (_,i) => new THREE.Vector3().fromBufferAttribute(attr,i).applyMatrix4(matrix));
  const bounds = new THREE.Box3().setFromPoints(points);
  const side = Math.max(0.1, Math.sqrt((bounds.max.x-bounds.min.x)*(bounds.max.z-bounds.min.z)*6/indices.length));
  const col = x => Math.floor((x-bounds.min.x)/side), row = z => Math.floor((z-bounds.min.z)/side);
  const columns = col(bounds.max.x)+1, rows = row(bounds.max.z)+1;
  const bins = new Map();
  for (let i=0; i<indices.length; i+=3) {
    const a=points[indices[i]], b=points[indices[i+1]], c=points[indices[i+2]], area=cross(a,b,c);
    if (Math.abs(area)<epsilon) continue;
    const face = { a,b,c, orientation: Math.sign(area), seen:0,
      dx: ((b.y-a.y)*(c.z-a.z)-(c.y-a.y)*(b.z-a.z))/area,
      dz: ((b.x-a.x)*(c.y-a.y)-(c.x-a.x)*(b.y-a.y))/area,
      left: Math.min(a.x,b.x,c.x), right:Math.max(a.x,b.x,c.x),
      top:Math.min(a.z,b.z,c.z), bottom:Math.max(a.z,b.z,c.z) };
    for (let y=row(face.top);y<=row(face.bottom);y++) for (let x=col(face.left);x<=col(face.right);x++) {
      const id=y*columns+x;
      if (!bins.has(id)) bins.set(id,[]);
      bins.get(id).push(face);
    }
  }
  let serial=0;
  const floor = (f,p) => f.a.y + (p.x-f.a.x)*f.dx + (p.z-f.a.z)*f.dz;
  return (tri, emit) => {
    const [a,b,c]=tri, left=Math.min(a.x,b.x,c.x), right=Math.max(a.x,b.x,c.x);
    const top=Math.min(a.z,b.z,c.z), bottom=Math.max(a.z,b.z,c.z);
    const x0=Math.max(0,col(left)), x1=Math.min(columns-1,col(right));
    const y0=Math.max(0,row(top)), y1=Math.min(rows-1,row(bottom));
    serial++;
    for (let y=y0;y<=y1;y++) for (let x=x0;x<=x1;x++) {
      const candidates = bins.get(y*columns+x);
      if (!candidates) continue;
      for (const f of candidates) {
        if (f.seen===serial) continue;
        f.seen=serial;
        if (f.right<left || f.left>right || f.bottom<top || f.top>bottom) continue;
        let poly=cut(tri,f.a,f.b,f.orientation);
        poly=cut(poly,f.b,f.c,f.orientation);
        poly=cut(poly,f.c,f.a,f.orientation);
        for (let n=2;n<poly.length;n++) {
          const v=poly[0], w=poly[n-1], u=poly[n];
          if (Math.abs(cross(v,w,u))>epsilon) emit(v,floor(f,v),w,floor(f,w),u,floor(f,u));
        }
        if (poly===tri) return;
      }
    }
  };
}
