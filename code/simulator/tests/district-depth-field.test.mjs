import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDistrictDepthField } from '../district-depth-field.js';
import { areaAt, readAreas } from '../guardian-overlay-geometry.js';

const load = path => JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'));
const pack = load('../../web/public/operator-world/haeundae.json');
const scenario = load('../examples/guardian/scenario.json');
const location = scenario.sites[0], home = location.point;
const baseline = {mode:'fixture',location,key:scenario.danger.frame_key,quality:'estimated',depthCm:40,rangeCm:null,extent:scenario.danger.extent};
const serviceRoad={lat:35.16066,lon:129.16751}, nextBlock={lat:35.16054,lon:129.16629};
const fartherBlock={lat:35.16163,lon:129.16615}, hill={lat:35.1660,lon:129.1742};
const sea={lat:35.1515,lon:129.1600};

test('actual district expands over lower roads and recedes identically when the registered depth falls', () => {
  const engine=createDistrictDepthField(pack,home);
  const at=d=>engine.forFrame({...baseline,depthCm:d});
  let previous=null;
  // Sample every native cell centre, including the coast and high ground.
  const [west,south,east,north]=pack.terrain.bounds, {rows,columns}=pack.terrain;
  const locations=[];
  for (let y=0; y<rows-1; y++) for (let x=0; x<columns-1; x++) locations.push({
    lon:west+(x+.5)*(east-west)/(columns-1),lat:north-(y+.5)*(north-south)/(rows-1)
  });
  for (const depth of [0,4,10,24,40,72,112]) {
    const field=at(depth);
    assert.equal(field.sample(home),depth);
    assert.equal(field.sample(hill),0);
    assert.equal(field.sample(sea),null);
    assert.equal(field.wetTriangleCount,field.triangles.length/12);
    const samples=locations.map(p=>field.sample(p));
    if (previous) {
      assert.ok(field.wetAreaM2>previous.field.wetAreaM2);
      assert.ok(field.wetCellCount>previous.field.wetCellCount);
      assert.ok(field.deepAreaM2>=previous.field.deepAreaM2);
      assert.ok(samples.every((v,i)=>v===null ? previous.samples[i]===null : previous.samples[i]!==null && v>=previous.samples[i]));
    } else { assert.equal(field.wetAreaM2,0); assert.equal(field.triangles.length,0); }
    previous={field,samples};
  }
  const high=at(72), lower=at(40);
  assert.ok(lower.sample(serviceRoad)>lower.sample(nextBlock));
  assert.ok(lower.sample(nextBlock)>lower.sample(fartherBlock));
  assert.ok(lower.sample(fartherBlock)>0);
  assert.ok(at(10).sample(nextBlock)===0 && at(10).sample(serviceRoad)>0);
  assert.ok(high.wetAreaM2>2*lower.wetAreaM2 && high.deepAreaM2>lower.deepAreaM2);
  assert.deepEqual(at(40).triangles,lower.triangles);
  const again=at(72);
  assert.deepEqual(again.triangles,high.triangles);
  assert.equal(again.wetAreaM2,high.wetAreaM2);
});

test('picking reconstructs the rendered district depth and never paints over DB source ranges', () => {
  const engine=createDistrictDepthField(pack,home), field=engine.forFrame(baseline);
  const areas=readAreas(baseline.extent).areas;
  const point={lon:129.16736,lat:35.16094}; // Centre of supplied 80–120 cm polygon.
  assert.equal(field.sample(point),null);
  const flat=field.triangles;
  for (let i=0; i<flat.length; i+=12) {
    const p={lon:(flat[i]+flat[i+4]+flat[i+8])/3,lat:(flat[i+1]+flat[i+5]+flat[i+9])/3};
    const depth=(flat[i+3]+flat[i+7]+flat[i+11])/3;
    assert.equal(areaAt(areas,p),null);
    assert.ok(Number.isFinite(flat[i+2]) && depth>=.5-1e-8);
    assert.ok(Math.abs(field.sample(p)-depth)<=.050001);
  }
  const without=engine.forFrame({...baseline,extent:null});
  assert.ok(without.sample(point)>0);
  assert.equal(field.sample(point),null); // Retaining an old frame does not mutate it.
});

test('clock, rain type and reissued source geometry do not recreate a field; wrong or missing sources cannot generate one', () => {
  const engine=createDistrictDepthField(pack,home), initial=engine.forFrame(baseline);
  const extent=structuredClone(baseline.extent);
  extent.features[0].id='renamed'; extent.features[0].properties.depth_range_m=[.2,.9];
  const next={...baseline,extent,key:{...baseline.key,valid_at:'2026-11-29T08:50:00Z',frame_revision:99},rainMm:300,weatherKind:'snow'};
  assert.equal(engine.forFrame(next),initial);
  assert.equal(engine.forFrame({...next,depthCm:41})===initial,false);
  for (const bad of [{mode:'live'},{quality:'unavailable',depthCm:null},{quality:'range_only',depthCm:null,rangeCm:[30,90]},
    {depthCm:NaN},{depthCm:-1},{rangeCm:[3,6]},
    {key:{...baseline.key,run_id:null}},{key:{...baseline.key,valid_at:null}},{key:{...baseline.key,site_id:'geoje-suwol'}},
    {location:scenario.sites[1]},{location:{...location,point:serviceRoad}}]) assert.equal(engine.forFrame({...baseline,...bad}),null);
  assert.equal(createDistrictDepthField({...pack,site_id:'geoje-suwol'},home),null);
  assert.equal(createDistrictDepthField(pack,sea),null);
});

test('terrain gaps, source holes and explicit sea/coast cutouts share the same lookup and mesh mask', () => {
  const ring=(w,s,e,n)=>[[w,s],[e,s],[e,n],[w,n],[w,s]];
  const fc=features=>({type:'FeatureCollection',features});
  const polygon=(properties,...coords)=>({type:'Feature',properties,geometry:{type:'Polygon',coordinates:coords}});
  const registered={lon:.00055,lat:.00151};
  const small={site_id:location.site_id, terrain:{columns:7,rows:7,bounds:[0,0,.003,.003],elevationsM:Array(49).fill(2)},
    coast:fc([polygon({kind:'land'},ring(0,0,.0025,.003)),polygon({kind:'ocean'},ring(.0025,0,.003,.003)),
      {type:'Feature',properties:{kind:'coastline'},geometry:{type:'LineString',coordinates:[[.0025,0],[.0025,.003]]}}])};
  small.terrain.elevationsM[8]=null; // A missing land vertex at .0005, .0025
  const extent=fc([polygon({depth_range_m:[.8,1.2]},ring(.001,.001,.002,.002),ring(.0013,.0013,.0016,.0016))]);
  const engine=createDistrictDepthField(small,registered);
  const field=engine.forFrame({...baseline,location:{...location,point:registered},extent,depthCm:80});
  assert.equal(field.sample({lon:.0012,lat:.0012}),null);
  assert.ok(field.sample({lon:.00145,lat:.00145})>0);
  assert.equal(field.sample({lon:.0005,lat:.0025}),null);
  assert.equal(field.sample({lon:.0025,lat:.0015}),null);
  assert.equal(field.sample({lon:.0027,lat:.0015}),null);
  assert.equal(field.sample({lon:-.002,lat:.0015}),null);
  assert.equal(field.sample(registered),80);
});
