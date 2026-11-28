import * as THREE from 'three';
import { containsXZ } from './inundation.js';
import { detailBatch } from './city-rooftops.js';

const LIMIT = 165;
const MOBILE_LIMIT = 58;

/** Tree and bench placements illustrate the mapped parks and public walking routes; they are not an inventory. */
export function buildStreetscape(greenspace, project, gradeAt, obstacles, streetSites, shoreDistance) {
  const candidates = [...streetSites], occupied = new Set();
  for (const feature of greenspace?.features || []) {
    const geometry = feature.geometry;
    const shapes = geometry?.type === 'Polygon' ? [geometry.coordinates] : geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
    for (const polygon of shapes) {
      const rings = polygon.map(ring => ring.map(project));
      if (!rings[0]?.length) continue;
      const bounds = new THREE.Box2().setFromPoints(rings[0]);
      // Bound the sample area for unusually large polygons. Distant detail is below the target pixel size.
      const minX = Math.max(-700, bounds.min.x), maxX = Math.min(700, bounds.max.x);
      const minZ = Math.max(-700, bounds.min.y), maxZ = Math.min(700, bounds.max.y);
      for (let z=minZ+6, row=0; z<maxZ; z+=16, row++) for (let x=minX+5+(row%2)*7; x<maxX; x+=15) {
        if (containsXZ(x,z,rings)) candidates.push({ x, z, park:true, angle:0 });
      }
    }
  }
  // Trees close to the site and the first trees in parks and along the coastal promenade survive low mode.
  candidates.sort((a,b)=>(a.x*a.x+a.z*a.z)-(b.x*b.x+b.z*b.z));
  const sites = [];
  for (const candidate of candidates) {
    const {x,z} = candidate, p = new THREE.Vector2(x,z);
    const key = Math.round(x/8)+','+Math.round(z/8);
    if (occupied.has(key) || obstacles.some(b=>b.box.containsPoint(p) && containsXZ(x,z,b.rings))) continue;
    const ground = gradeAt(x,z);
    if (!Number.isFinite(ground)) continue;
    const shore=shoreDistance?.(x,z);
    occupied.add(key); sites.push({...candidate,y:ground,frontage:shore!=null && shore<126 && (candidate.walk||candidate.park)});
  }
  const used = new Set(sites.slice(0,24));
  function chooseEvenly(candidates, count) {
    const available=candidates.filter(site=>!used.has(site));
    if(!count || !available.length)return;
    const step=Math.max(1,available.length/count);
    for(let i=0; i<available.length && count>0; i+=step,count--) used.add(available[Math.floor(i)]);
  }
  const frontage=sites.filter(s=>s.frontage);
  chooseEvenly(frontage,24);
  chooseEvenly(sites,10);
  chooseEvenly(frontage,42);
  chooseEvenly(sites,LIMIT-used.size);
  if (!used.size) return null;
  const tree = detailBatch(), bench = detailBatch();
  const foliage = new THREE.IcosahedronGeometry(1,1), crownTop = new THREE.IcosahedronGeometry(1,0);
  const trunk = new THREE.CylinderGeometry(.135,.195,2.95,5).toNonIndexed();
  tree.addGeometry(trunk,0,1.48,0,1,1,1,0,0x78593e);
  tree.addGeometry(foliage,0,3.62,0,1.90,1.64,1.76,.42,0x47774a);
  tree.addGeometry(crownTop,.49,4.51,-.18,1.30,1.16,1.24,.89,0x82a758);
  tree.addGeometry(crownTop,-.62,4.12,.38,1.08,1.14,1.14,.24,0x608d51);
  foliage.dispose(); crownTop.dispose(); trunk.dispose();
  const group = new THREE.Group(), material = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.94});
  const trees = new THREE.InstancedMesh(tree.finish(),material,used.size), transform = new THREE.Object3D();
  let benchCount = 0;
  for (const [i,site] of [...used].entries()) {
    const k=.5+.5*Math.sin(site.x*2.07+site.z*1.17);
    transform.position.set(site.x,site.y,site.z);transform.rotation.y=k*3;
    transform.scale.setScalar(.81+k*.47);transform.updateMatrix();
    trees.setMatrixAt(i,transform.matrix);
    trees.setColorAt(i,new THREE.Color().setRGB(.76+.24*k,.80+.19*(1-k),.76+.20*Math.abs(2*k-1)));
    if (site.park || !site.bench || i%3 || benchCount>=18) continue;
    const x=site.x+1.8*Math.cos(site.angle), z=site.z+1.8*Math.sin(site.angle), y=gradeAt(x,z);
    if(!Number.isFinite(y) || obstacles.some(b=>b.box.containsPoint(new THREE.Vector2(x,z)) && containsXZ(x,z,b.rings))) continue;
    for(const offset of [-.60,.60]) bench.addBox(x+Math.cos(site.angle)*offset,y+.25,z+Math.sin(site.angle)*offset,.11,.50,.53,site.angle,0x425056);
    for(const side of [-.16,0,.16]) bench.addBox(x-Math.sin(site.angle)*side,y+.49,z+Math.cos(site.angle)*side,1.65,.12,.14,site.angle,0xa17a51);
    benchCount++;
  }
  group.add(trees);
  const benchGeometry = bench.finish();
  const benches = benchGeometry && new THREE.Mesh(benchGeometry,material);
  if (benches) group.add(benches);
  return {group,treeCount:used.size,benchCount,setQuality(quality){
    trees.count=quality==='low'?Math.min(MOBILE_LIMIT,used.size):used.size;
    if(benches)benches.visible=quality!=='low';
  }};
}
