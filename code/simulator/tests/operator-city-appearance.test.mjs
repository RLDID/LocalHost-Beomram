import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { containsXZ } from '../inundation.js';
import { buildingFinish, facadeProfile, streetProfile } from '../city-materials.js';
import { addFrontageRoof, addPoolDeck, addServicePlant, coastFacing, detailBatch, referencePoolPlan, roofPlacement } from '../city-rooftops.js';
import { buildStreetscape } from '../city-streetscape.js';
import { createTerrainSurface } from '../terrain-surface.js';

const xy = ([x,y]) => new THREE.Vector2(x,y);
const rect = (left,top,right,bottom) => [[left,top],[right,top],[right,bottom],[left,bottom],[left,top]].map(xy);
const pointOf = (plan,u,v) => plan.p.clone().addScaledVector(plan.axis,u*plan.width).addScaledVector(plan.inward,v*plan.depth);

test('a seaward roof plan stays in a notched footprint, clear of its courtyard and opposite the landside edge',()=>{
  const outer=[[0,0],[30,0],[30,25],[19,25],[19,16],[11,16],[11,25],[0,25],[0,0]].map(xy);
  const rings=[outer,rect(4,9,7,12)], toward=xy([0,1]);
  const front=roofPlacement(rings,toward,12,5), rear=roofPlacement(rings,toward.clone().negate(),12,5);
  assert.ok(front && rear && front.p.y>rear.p.y+4);
  for(const plan of [front,rear]) for(let i=-20;i<=20;i++) for(let j=-8;j<=8;j++) {
    const p=pointOf(plan,i/40,j/16);
    assert.ok(containsXZ(p.x,p.y,rings));
  }
  assert.equal(roofPlacement([rect(0,0,.7,.8)],toward,12,5),null);
  const coast={features:[{properties:{kind:'coastline'},geometry:{type:'LineString',coordinates:[[-50,20],[50,20]]}}]};
  assert.ok(coastFacing(coast,xy).distanceTo(toward)<1e-8);
});

test('pool, coping, rail and plant share one coloured geometry above the physical roof elevation',()=>{
  const plan=roofPlacement([rect(-11,-9,11,9)],xy([0,1]),12,5);
  const batch=detailBatch(),roof=27.5;
  addPoolDeck(batch,plan,roof);
  addServicePlant(batch,roofPlacement([rect(30,0,49,15)],xy([1,0]),5,3),roof,true);
  const geometry=batch.finish(),pos=geometry.getAttribute('position'),color=geometry.getAttribute('color');
  const tints=new Set();
  for(let i=0;i<pos.count;i++){
    assert.ok(pos.getY(i)>=roof-.001);
    tints.add([color.getX(i),color.getY(i),color.getZ(i)].join(','));
  }
  assert.equal(pos.count,color.count);
  assert.ok(tints.size>=8 && pos.count/3<900);
  geometry.dispose();
});

test('a glazed tower only receives a pool with the explicit registered reference roof',()=>{
  const rings=[rect(-18,-12,18,12)], shore=xy([0,1]);
  const generic={display_facade_style:'dark-glass-podium'}, hotel={...generic,display_roof_style:'seaward-pool-deck'};
  assert.equal(referencePoolPlan(rings,generic,true,shore),null);
  assert.equal(referencePoolPlan(rings,hotel,false,shore),null);
  assert.ok(referencePoolPlan(rings,hotel,true,shore));
  const away=[rect(40,-12,76,12)];
  assert.ok(referencePoolPlan(away,{...hotel,osm_id:1136394620},false,shore));
  assert.equal(referencePoolPlan(away,{...generic,osm_id:1136394620},false,shore),null);
  assert.equal(referencePoolPlan(away,{...hotel,osm_id:'another-footprint'},false,shore),null);
});

test('the marked opposite roof uses roof area for service courts, retains its courtyard, and does not manufacture a building height or pool',()=>{
  const rings=[rect(-100,-70,100,70),rect(-9,-10,24,29)];
  const roof=6.035,batch=detailBatch(),result=addFrontageRoof(batch,rings,roof);
  assert.equal(result.footprintAreaM2,200*140-33*39);
  assert.equal(result.machineRooms,3);assert.equal(result.penthouses,3);assert.equal(result.condenserUnits,10);
  assert.equal(result.railSections,8);
  const geometry=batch.finish(),points=geometry.getAttribute('position');
  for(let i=0;i<points.count;i++) {
    assert.ok(containsXZ(points.getX(i),points.getZ(i),rings));
    assert.ok(points.getY(i)>=roof-.001 && points.getY(i)<roof+5.9);
  }
  assert.ok(points.count/3<4500);geometry.dispose();
  const small=addFrontageRoof(detailBatch(),[rect(-15,-9,15,9)],roof);
  assert.equal(small.machineRooms,1);assert.ok(small.condenserUnits<result.condenserUnits);
  assert.equal(addFrontageRoof(detailBatch(),[rect(-1,-2,1,2)],roof),null);
  assert.equal(referencePoolPlan(rings,{display_roof_style:'frontage-service-roof'},false,xy([0,1])),null);
});

test('material tags take priority over seeded district finishes and building colours are repeatable across LODs',()=>{
  assert.equal(buildingFinish({'building:material':'brick'},3,4,.56).name,'brick');
  assert.equal(buildingFinish({'building:material':'sandstone'},3,6,.39).name,'limestone');
  assert.equal(buildingFinish({display_roof_style:'frontage-service-roof'},3,2,.02).name,'frontage');
  const finish=buildingFinish({},0,14,.819);
  assert.equal(finish.name,'glass');assert.deepEqual(finish,buildingFinish({},0,14,.819));
  const colors=new Set(),classes=new Set();
  for(let i=0;i<100;i++){
    const p=facadeProfile({properties:{osm_id:1200+i}},3,4);
    const f=buildingFinish({},p.kind,4,p.seed);colors.add(f.wall);classes.add(f.name);
  }
  assert.deepEqual([...classes].sort(),['brick','limestone','plaster']);
  assert.ok(colors.size>=9);
});

test('facade patterns follow supplied use, massing and a stable building seed; streets use actual widths before fallbacks',()=>{
  const tower={properties:{osm_id:401}},home={properties:{osm_id:403}};
  const one=facadeProfile(tower,4,18),two=facadeProfile(home,1,12);
  assert.equal(one.name,'glazed-podium-guestrooms');assert.equal(two.name,'apartment-pairs');
  assert.ok(two.bayWidth>one.bayWidth && two.seed!==one.seed);
  assert.deepEqual(one,facadeProfile(structuredClone(tower),4,18));
  assert.equal(streetProfile({highway:'service'}).markings,false);
  assert.equal(streetProfile({highway:'primary',lanes:'4'}).width,12);
  assert.equal(streetProfile({highway:'residential',width:'7.4 m',lanes:2}).width,7.4);
  assert.equal(streetProfile({highway:'footway',width:'unknown'}).walk,true);
});

test('shore colours use clipped coastline distance without raising the ocean or changing sampled land heights',()=>{
  const left=0,mid=.0006,right=.0012,top=.0012,bottom=0;
  const poly=(kind,a,b)=>({properties:{kind},geometry:{type:'Polygon',coordinates:[[[a,top],[b,top],[b,bottom],[a,bottom],[a,top]]]}});
  const coast={features:[poly('land',left,mid),poly('beach',.0003,mid),poly('ocean',mid,right),
    {properties:{kind:'coastline'},geometry:{type:'LineString',coordinates:[[mid,top],[mid,bottom]]}}]};
  const surface=createTerrainSurface({grid:{bounds:[left,bottom,right,top],columns:5,rows:5,elevationsM:Array(25).fill(6)},coast,origin:{lon:0,lat:0}});
  assert.equal(surface.elevationAt(.00045,.0006),6);
  const {x,z}=surface.project(mid,.0006);
  assert.ok(surface.shoreDistanceAtWorld(x,z)<1e-6);
  for (const mesh of surface.group.children.filter(m=>m.name!=='land')) {
    const d=mesh.geometry.getAttribute('shoreDistance'),pos=mesh.geometry.getAttribute('position');
    assert.ok(Math.min(...d.array)<.001 && Math.max(...d.array)>20);
    if(mesh.name==='ocean') for(let i=0;i<pos.count;i++)assert.ok(Math.abs(pos.getY(i)+surface.group.position.y-surface.seaY)<.001);
  }
  surface.dispose();
});

test('street props are bounded and grounded, with buildings and missing terrain excluded and a smaller mobile batch',()=>{
  const sites=Array.from({length:380},(_,i)=>({x:(i%38)*10,z:Math.floor(i/38)*12,angle:0,walk:true,bench:true}));
  const footprint=rect(-5,-5,45,70);
  const furniture=buildStreetscape(null,xy,x=>x>320?null:2+x*.01,[{box:new THREE.Box2().setFromPoints(footprint),rings:[footprint]}],sites,(_x,z)=>z);
  const trees=furniture.group.children[0],matrix=new THREE.Matrix4(),p=new THREE.Vector3();
  assert.equal(trees.count,165);assert.ok(furniture.benchCount<=18 && furniture.group.children.length<=2);
  for(let i=0;i<trees.count;i++){
    trees.getMatrixAt(i,matrix);p.setFromMatrixPosition(matrix);
    assert.ok(p.x<=320 && !containsXZ(p.x,p.z,[footprint]));
    assert.ok(Math.abs(p.y-(2+p.x*.01))<.0001);
  }
  furniture.setQuality('low');assert.equal(trees.count,58);assert.equal(furniture.group.children[1].visible,false);
  furniture.setQuality('high');assert.equal(trees.count,165);
  for(const child of furniture.group.children) { child.geometry.dispose();child.material.dispose(); }
});
