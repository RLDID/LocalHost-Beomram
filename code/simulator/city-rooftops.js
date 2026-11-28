import * as THREE from 'three';
import { containsXZ } from './inundation.js';

// Hotel guide, p. 2: https://kim.or.kr/UploadData/Editor/Conference/202206/0B40144D542841EA9E891C70D823C3E5.pdf
// The guide shows a seaward pool and deck. Their plan, furniture and dimensions below are illustrative.
const UP = new THREE.Vector2(0, 1);
export const referenceHotelOsmId = '1136394620';
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function fitsRoof(corners, rings) {
  if (!corners.every(p => containsXZ(p.x, p.y, rings))) return false;
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    // A courtyard or a concave notch can fit between four otherwise valid corners.
    if (containsXZ(a.x, a.y, [corners])) return false;
    for (let j = 0; j < 4; j++) {
      const c = corners[j], d = corners[(j + 1) % 4];
      if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return false;
    }
  }
  return true;
}

/** Find an inset rectangle in a real roof polygon, favouring the side facing the supplied direction. */
export function roofPlacement(rings, towards, wantedWidth, wantedDepth, target = null) {
  if (!rings?.[0]?.length) return null;
  const facing = towards?.lengthSq() ? towards.clone().normalize() : UP;
  const bounds = new THREE.Box2().setFromPoints(rings[0]);
  const span = bounds.getSize(new THREE.Vector2()), centre = bounds.getCenter(new THREE.Vector2());
  // Try the seaward tangent and the principal wall; an irregular roof may only fit one orientation.
  const axes = [new THREE.Vector2(facing.y, -facing.x)];
  let longest = new THREE.Vector2();
  for (let i = 1; i < rings[0].length; i++) {
    const edge = rings[0][i].clone().sub(rings[0][i - 1]);
    if (edge.lengthSq() > longest.lengthSq()) longest = edge;
  }
  if (longest.lengthSq() && Math.abs(longest.normalize().dot(axes[0])) < 0.99) axes.push(longest);
  for (const scale of [1, .78, .58, .42]) {
    const width = wantedWidth * scale, depth = wantedDepth * scale;
    if (width < 1 || depth < 1) break;
    let best = null, score = -Infinity;
    for (const axis of axes) {
      const inward = new THREE.Vector2(-axis.y, axis.x);
      for (let j = 1; j < 12; j++) for (let i = 1; i < 12; i++) {
        const p = new THREE.Vector2(bounds.min.x + span.x * i / 12, bounds.min.y + span.y * j / 12);
        const merit = target ? -p.distanceToSquared(target) : p.clone().sub(centre).dot(facing) - .04 * p.distanceTo(centre);
        if (merit <= score) continue;
        const corners = [[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v]) => p.clone()
          .addScaledVector(axis, u * (width / 2 + .45)).addScaledVector(inward, v * (depth / 2 + .45)));
        if (fitsRoof(corners, rings)) { best = { p, axis, inward, width, depth }; score = merit; }
      }
    }
    if (best) return best;
  }
  return null;
}

/** Nearest mapped coastline segment as seen from the registered site. */
export function coastFacing(coast, project) {
  let nearest = null, distance = Infinity;
  for (const feature of coast?.features || []) {
    if (feature.properties?.kind !== 'coastline') continue;
    const g = feature.geometry;
    const lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
    for (const line of lines) for (let i = 1; i < line.length; i++) {
      const a = project(line[i - 1]), v = project(line[i]).sub(a);
      const foot = a.clone().addScaledVector(v, THREE.MathUtils.clamp(-a.dot(v) / (v.lengthSq() || 1), 0, 1));
      if (foot.lengthSq() < distance) { nearest = foot; distance = foot.lengthSq(); }
    }
  }
  return nearest?.lengthSq() ? nearest.normalize() : UP.clone();
}

export function referencePoolPlan(rings, properties, overPin, towardCoast) {
  const mappedHotel=String(properties.osm_id)===referenceHotelOsmId;
  if ((!overPin && !mappedHotel) || properties.display_facade_style!=='dark-glass-podium' || properties.display_roof_style!=='seaward-pool-deck') return null;
  return roofPlacement(rings,towardCoast,15.8,7.8);
}

// One vertex-colour mesh can carry wood, coping, glazing, rails and plant without objects per room.
const box = new THREE.BoxGeometry().toNonIndexed();
export function detailBatch() {
  const xyz = [], normals = [], colors = [];
  const matrix = new THREE.Matrix4(), normalMatrix = new THREE.Matrix3(), vertex = new THREE.Vector3(), tint = new THREE.Color();
  function addGeometry(geometry, x, y, z, sx, sy, sz, angle, hex) {
    matrix.makeRotationY(-angle).scale(new THREE.Vector3(sx, sy, sz)).setPosition(x, y, z);
    normalMatrix.getNormalMatrix(matrix);
    tint.setHex(hex);
    const pos = geometry.getAttribute('position'), normal = geometry.getAttribute('normal');
    for (let i = 0; i < pos.count; i++) {
      vertex.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      xyz.push(vertex.x, vertex.y, vertex.z);
      vertex.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
      normals.push(vertex.x, vertex.y, vertex.z); colors.push(tint.r, tint.g, tint.b);
    }
  }
  function addBox(x, y, z, sx, sy, sz, angle, hex) { addGeometry(box, x, y, z, sx, sy, sz, angle, hex); }
  function finish() {
    if (!xyz.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return geometry;
  }
  return { addGeometry, addBox, finish };
}

function roofPart(batch, plan, roof) {
  const { p, axis, inward } = plan;
  const angle = Math.atan2(axis.y, axis.x);
  return (u, v, y, width, depth, height, tint) => batch.addBox(
    p.x + axis.x * u + inward.x * v, roof + y, p.y + axis.y * u + inward.y * v,
    width, height, depth, angle, tint);
}

export function addPoolDeck(batch, plan, roof) {
  const part = roofPart(batch, plan, roof), w = plan.width, d = plan.depth;
  part(0, 0, .18, w, d, .36, 0xaa825f);
  for (let v = -d * .45; v < d * .48; v += .41) part(0, v, .375, w * .98, .028, .018, 0x665043);
  part(0, -d * .115, .48, w * .88, d * .53, .22, 0xe1d6c3);
  part(0, -d * .115, .60, w * .83, d * .44, .045, 0x23adc0);
  for (const u of [-.34, -.10, .16, .39]) {
    part(w*u, d*.34, .50, w*.085, d*.20, .16, 0xeee3ce);
    part(w*u, d*.41, .64, w*.085, d*.052, .32, 0xc9b599);
  }
  for (const side of [-1, 1]) {
    part(0, side*d*.48, 1.0, w, .055, .075, 0xb6bfc1);
    for (const u of [-.48, -.24, 0, .24, .48]) part(w*u, side*d*.48, .68, .055, .055, .64, 0x647981);
  }
}

export function addServicePlant(batch, plan, roof, tall) {
  const part = roofPart(batch, plan, roof), w = plan.width, d = plan.depth, h = tall ? 1.65 : .88;
  part(0, 0, h/2, w, d, h, tall ? 0x7f8b8c : 0x9caab0);
  part(0, 0, h+.08, w*1.04, d*1.04, .16, 0xc4cbc4);
  for (const u of [-.26,.26]) {
    part(w*u, 0, h+.19, w*.29, d*.65, .08, 0x46535a);
    for (const v of [-.21,0,.21]) part(w*u, d*v, h+.24, w*.27, .065, .05, 0x8a9997);
  }
}

// The marked footprint comes from OSM. The roof layout below is an architectural approximation.
const fanDisc=new THREE.CylinderGeometry(1,1,1,12).toNonIndexed();

function perimeterGuard(batch,rings,roof) {
  let sections=0;
  for(const ring of rings) for(let i=1;i<ring.length;i++) {
    const a=ring[i-1], b=ring[i], edge=b.clone().sub(a), length=edge.length();
    if(length<2.2)continue;
    const along=edge.divideScalar(length), inward=new THREE.Vector2(-along.y,along.x);
    const mid=a.clone().lerp(b,.5);
    if(!containsXZ(mid.x+inward.x*.45,mid.y+inward.y*.45,rings))inward.negate();
    mid.addScaledVector(inward,.46);
    const run=length-.66;
    const ends=[-.5,.5].map(t=>mid.clone().addScaledVector(along,run*t));
    if(![mid,...ends].every(p=>containsXZ(p.x,p.y,rings)))continue;
    const angle=Math.atan2(along.y,along.x);
    batch.addBox(mid.x,roof+.27,mid.y,run,.54,.52,angle,0xb1a691);
    batch.addBox(mid.x,roof+1.10,mid.y,run,.11,.12,angle,0x6b7979);
    const posts=Math.max(1,Math.ceil(run/6));
    for(let j=0;j<=posts;j++) {
      const p=ends[0].clone().lerp(ends[1],j/posts);
      batch.addBox(p.x,roof+.80,p.y,.11,.62,.12,angle,0x697578);
    }
    sections++;
  }
  return sections;
}

function serviceCourt(batch,plan,roof,primary) {
  const part=roofPart(batch,plan,roof),w=plan.width,d=plan.depth;
  const h=primary?3.9:2.65,angle=Math.atan2(plan.axis.y,plan.axis.x);
  part(0,0,.13,w,d,.26,0x917e62);
  // A raised plant room, projecting cap/screen, separate access penthouse and grouped condensers.
  part(-w*.13,-d*.16,.26+h/2,w*.62,d*.53,h,0xa2947b);
  part(-w*.13,-d*.16,h+.32,w*.65,d*.56,.26,0xd4c3a3);
  part(-w*.23,-d*.19,h+.81,w*.27,d*.29,.76,0x819296);
  part(-w*.23,-d*.19,h+1.25,w*.29,d*.32,.14,0xbac6bc);
  for(const face of [-1,1]) {
    const v=(-.16+face*.27)*d;
    part(-w*.11,v,.26+h*.55,w*.43,.14,h*.45,0x506166);
    for(let i=0;i<4;i++)part(-w*.11,v+face*.09,.26+h*(.37+.105*i),w*.42,.13,.09,0x98a29a);
  }
  part(w*.34,-d*.12,1.82,w*.19,d*.55,3.12,0xb39576);
  part(w*.34,-d*.12,3.46,w*.22,d*.57,.22,0xd0bda1);
  const units=primary?4:3, unitW=w*(primary?.165:.21), unitD=d*.25;
  for(let i=0;i<units;i++) {
    const u=(i-(units-1)/2)*w*(primary?.213:.26),v=d*.31;
    part(u,v,.43,unitW*1.04,unitD*1.06,.34,0x657579);
    part(u,v,1.05,unitW,unitD,1.08,0xb6c5c4);
    for(const side of [-1,1]) {
      const x=u+unitW*.245*side,radius=Math.min(unitW*.185,unitD*.33);
      const world=plan.p.clone().addScaledVector(plan.axis,x).addScaledVector(plan.inward,v);
      batch.addGeometry(fanDisc,world.x,roof+1.68,world.y,radius,.18,radius,angle,0x435456);
      part(x,v,1.79,radius*1.50,.11,.08,0x9ea9a6);
      part(x,v,1.79,.12,radius*1.50,.08,0x9ea9a6);
    }
  }
  return units;
}

export function addFrontageRoof(batch,rings,roof) {
  const area=Math.abs(THREE.ShapeUtils.area(rings[0]))-rings.slice(1).reduce((sum,h)=>sum+Math.abs(THREE.ShapeUtils.area(h)),0);
  if(area<75)return null;
  const centre=new THREE.Box2().setFromPoints(rings[0]).getCenter(new THREE.Vector2());
  const facing=centre.lengthSq()?centre.clone().negate().normalize():new THREE.Vector2(-1,0);
  const result={railSections:perimeterGuard(batch,rings,roof),machineRooms:0,penthouses:0,condenserUnits:0,footprintAreaM2:Math.round(area)};
  const occupied=[...rings], width=THREE.MathUtils.clamp(Math.sqrt(area)*.28,8.6,39);
  const directions=[facing];
  if(area>2600)directions.push(facing.clone().rotateAround(new THREE.Vector2(),1.85));
  if(area>11000)directions.push(facing.clone().rotateAround(new THREE.Vector2(),-1.9));
  for(const [index,direction] of directions.entries()) {
    const span=width*(index===0?1:.78);
    // Put the primary court inside the side facing the site, with the other courts further around the roof.
    const frontage=index===0?centre.clone().multiplyScalar(.60):null;
    const plan=roofPlacement(occupied,direction,span,span*.52,frontage);
    if(!plan || plan.width<8)continue;
    result.condenserUnits+=serviceCourt(batch,plan,roof,index===0);
    result.machineRooms++;result.penthouses++;
    occupied.push([[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v])=>plan.p.clone()
      .addScaledVector(plan.axis,u*(plan.width*.5+.65)).addScaledVector(plan.inward,v*(plan.depth*.5+.65))));
  }
  return result.machineRooms || result.railSections ? result : null;
}
