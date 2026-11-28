import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { PerspectiveCamera, Vector3 } from 'three';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createOperatorInspection, stepInspectionPoint } from '../operator-inspection.js';
import { createTerrainSurface } from '../terrain-surface.js';

const ring = (w, s, e, n) => [[w,s],[e,s],[e,n],[w,n],[w,s]];
const area = (id, range, ...rings) => ({ type: 'Feature', id, properties: { depth_range_m: range },
  geometry: { type: 'Polygon', coordinates: rings } });
const collection = (...features) => ({ type:'FeatureCollection', features });
const grid = {bounds:[0,0,.01,.01],columns:2,rows:2,elevationsM:[10,10,10,10]};
const point = (lon, lat = .004) => ({lon,lat});
const atHome = {location:{point:point(.001)}, quality:'estimated', depthCm:40, rangeCm:null, reason:null};

test('a moved person reads only the matching polygon, current ground and current frame', () => {
  const inspect = createOperatorInspection({terrain:grid});
  const frame = {...atHome, extent:collection(
    area('wide',[.29,.5],ring(.001,.001,.005,.009),ring(.002,.003,.003,.005)),
    area('overlap',[.8,1.2],ring(.0036,.003,.0044,.005)))};
  const registered = inspect(frame, null);
  assert.deepEqual([registered.atRegistered,registered.depthCm,registered.groundM], [true,40,10]);
  assert.deepEqual(inspect(frame,point(.0015)).rangeCm,[29,50]);
  const overlap=inspect(frame,point(.004));
  assert.deepEqual([overlap.areaId,overlap.rangeCm,overlap.depthCm],['overlap',[80,120],null]);
  assert.equal(inspect(frame,point(.0025)).quality,'unavailable'); // Polygon hole
  assert.equal(inspect(frame,point(.007)).depthCm,null); // In the DEM, outside both polygons
  assert.equal(inspect({...frame,extent:null},point(.004)).quality,'unavailable');
  assert.equal(inspect({...frame,depthCm:0},null).depthCm,0);
  assert.equal(inspect({...frame,depthCm:0,extent:collection()},point(.004)).depthCm,null);
  assert.equal(inspect(frame,point(.004),{kind:'land',elevationM:4.25}).groundM,4.25);
  assert.deepEqual(inspect({...frame,extent:collection(area('dry',[0,0],ring(0,0,.01,.01)))},point(.004)).rangeCm,[0,0]);
  assert.equal(inspect(frame,point(NaN)),null);
  assert.equal(atHome.depthCm,40);
});

test('flat inspection separates shoreline, ocean, beach, missing terrain and outside the DEM', () => {
  const polygon=(kind, coordinates)=>({properties:{kind},geometry:{type:'Polygon',coordinates:[coordinates]}});
  const coast=collection(polygon('land',ring(0,0,.006,.01)), polygon('beach',ring(.004,0,.006,.01)),
    polygon('ocean',ring(.006,0,.01,.01)), {properties:{kind:'coastline'},geometry:{type:'LineString',coordinates:[[.006,0],[.006,.01]]}});
  const inspect=createOperatorInspection({terrain:grid,coast});
  const frame={...atHome,extent:collection(area('bay',[.8,1.2],ring(0,0,.01,.01)))};
  assert.deepEqual([.003,.005,.006,.008,.02].map(x=>inspect(frame,point(x)).kind),['land','beach','coast','ocean','outside']);
  for (const x of [.006,.008,.02]) {
    const r=inspect(frame,point(x));
    assert.equal(r.groundM,null); assert.equal(r.quality,'unavailable'); assert.equal(r.rangeCm,null);
  }
  const missing=createOperatorInspection({terrain:{...grid,elevationsM:[null,null,null,null]}});
  assert.equal(missing(frame,point(.004)).kind,'unknown');
  assert.ok(stepInspectionPoint(point(.005),'ArrowUp').lat>.004);
  const short=stepInspectionPoint(point(.005),'ArrowRight').lon-.005;
  assert.ok(Math.abs((stepInspectionPoint(point(.005),'ArrowRight',true).lon-.005)/short-5)<1e-10);
});

test('map tap, keyboard and home move the marker on the DEM and follow current area data', async t => {
  const example=async key=>JSON.parse(await readFile(new URL(`../examples/guardian/${key}.json`,import.meta.url),'utf8'));
  const [scenario,terrain,osm]=await Promise.all(['scenario','block-dem','block-osm'].map(example));
  const bundle=await build({entryPoints:[fileURLToPath(new URL('../operator-city.js',import.meta.url))],bundle:true,format:'iife',globalName:'Operator',write:false});
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:900,height:620},hasTouch:true});
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<main style="position:relative;width:860px;height:570px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(({scenario,terrain,osm})=>{
    const location=scenario.sites[0], geometry={site_id:location.site_id,terrain,buildings:osm.buildings,roads:osm.roads};
    window.picks=[];
    window.mapView=Operator.mountOperatorCity(document.querySelector('main'),{geometry,origin:location.point,quality:'high',onInspectPoint:p=>picks.push(p)});
    window.frameFor=name=>{
      const r=scenario[name];
      return {location, key:r.frame_key,time:r.frame_key.valid_at,mode:r.data_mode,quality:r.quality,
        depthCm:r.depth_cm,rangeCm:r.depth_range_cm,reason:r.reason,extent:r.extent};
    };
    mapView.render(frameFor('danger'));
  },{scenario,terrain,osm});
  const info=page.getByRole('status',{name:'사람 위치 정보'}), mode=page.getByRole('button',{name:'사람 위치 조정'});
  const read=()=>page.evaluate(()=>({inspection:mapView.getInspection(),snapshot:mapView.getSnapshot(),count:picks.length}));
  await page.waitForFunction(()=>mapView.getSnapshot().display?.width>800);
  const before=await read();
  assert.equal(before.inspection.depthCm,40);
  await mode.click();
  assert.equal(await mode.getAttribute('aria-pressed'),'true');
  await page.mouse.move(275,195); await page.mouse.down(); await page.mouse.move(315,205,{steps:3});
  await page.mouse.move(275,195,{steps:3}); await page.mouse.up();
  assert.equal((await read()).count,0);

  // The same visible upper band surface that a user sees, even through roofs.
  const relief=createTerrainSurface({grid:terrain,origin:scenario.sites[0].point});
  const corners=scenario.danger.extent.features[1].geometry.coordinates[0];
  const [lon,lat]=corners[0].map((v,index)=>(v+corners[2][index])/2);
  const local=relief.project(lon,lat), rect=await page.locator('canvas').boundingBox();
  const camera=new PerspectiveCamera(43,rect.width/rect.height,.55,4800);
  camera.position.fromArray(before.snapshot.camera.position); camera.lookAt(new Vector3(...before.snapshot.camera.target)); camera.updateMatrixWorld();
  const screen=new Vector3(local.x,relief.groundYAt(lon,lat)+1.2,local.z).project(camera);
  const tapX=rect.x+(screen.x+1)*rect.width/2, tapY=rect.y+(1-screen.y)*rect.height/2;
  await page.mouse.click(tapX,tapY);
  const moved=await read();
  assert.equal(moved.count,1); assert.deepEqual(moved.inspection.rangeCm,[80,120]); assert.equal(moved.inspection.depthCm,null);
  assert.equal(await info.getAttribute('data-area-id'),'test-area-02');
  assert.equal(await info.getAttribute('data-quality'),'range_only');
  assert.equal(await page.getByRole('img',{name:`${scenario.sites[0].label} · 40 cm`,exact:true}).count(),1);
  assert.deepEqual(moved.snapshot.referencePoint,before.snapshot.referencePoint); assert.deepEqual(moved.snapshot.camera,before.snapshot.camera);
  const selected=moved.inspection.point;
  const here=relief.project(selected.lon,selected.lat);
  assert.ok(Math.abs(moved.snapshot.markerWorld[0]-here.x)<.001);
  assert.ok(Math.abs(moved.snapshot.markerWorld[1]-relief.groundYAt(selected.lon,selected.lat))<.001);
  assert.ok(Math.abs(moved.snapshot.markerWorld[2]-here.z)<.001);
  relief.dispose();
  await page.touchscreen.tap(tapX,tapY);
  const touched=await read(); assert.equal(touched.count,2); assert.deepEqual(touched.inspection.rangeCm,[80,120]);
  await page.evaluate(()=>mapView.render(frameFor('warning')));
  const next=await read();
  assert.equal(next.count,2); assert.equal(next.inspection.source,'district-model');
  assert.equal(next.inspection.quality,'estimated'); assert.ok(next.inspection.depthCm>=0);
  assert.deepEqual(next.inspection.point,touched.inspection.point); assert.deepEqual(next.snapshot.markerWorld,touched.snapshot.markerWorld);
  await mode.focus(); await page.keyboard.press('Shift+ArrowRight');
  assert.equal((await read()).count,3); assert.ok((await read()).inspection.point.lon>selected.lon);
  await page.keyboard.press('Escape');
  assert.equal(await mode.getAttribute('aria-pressed'),'false');
  await page.getByRole('button',{name:'사람 원위치',exact:true}).click();
  assert.equal((await read()).inspection.depthCm,10); assert.equal((await read()).inspection.atRegistered,true);
  assert.equal(await page.evaluate(()=>picks.at(-1)),null);
  await page.evaluate(p=>mapView.setInspectionPoint(p),selected);
  await page.evaluate(()=>{const f=frameFor('danger');mapView.render({...f,key:{...f.key,demo_id:'next-session'}});});
  assert.equal((await read()).inspection.atRegistered,true);
  assert.equal(await page.evaluate(()=>mapView.setInspectionPoint({lon:129.2,lat:35.15})),true);
  const outside=await read();
  assert.equal(outside.inspection.kind,'outside'); assert.equal(outside.inspection.depthCm,null);
  assert.equal(outside.snapshot.markerWorld,null);
  await page.evaluate(()=>mapView.dispose()); assert.equal(await page.locator('main > *').count(),0);
  assert.deepEqual(errors,[]);
});
