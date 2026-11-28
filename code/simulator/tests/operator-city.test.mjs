import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createTerrainSurface } from '../terrain-surface.js';

const example = async name => JSON.parse(await readFile(new URL(`../examples/guardian/${name}.json`,import.meta.url),'utf8'));

test('operator bands conform to rendered ground, preserve polygon holes and clip outside the DEM', () => {
  const terrain = createTerrainSurface({ origin:{lon:.001,lat:.001}, grid:{bounds:[0,0,.002,.002],columns:3,rows:3,elevationsM:[30,25,25,30,8,2,0,2,1]} });
  const ring = (w,s,e,n) => [[w,s],[e,s],[e,n],[w,n],[w,s]];
  const patch = terrain.drapeLandPolygon([ring(-.0001,.00025,.00175,.00175),ring(.0007,.0007,.00125,.00125)]);
  assert.ok(patch?.index.count>12);
  const pos = patch.getAttribute('position');
  for (let i=0;i<pos.count;i++) {
    const ground=terrain.groundYAtWorld(pos.getX(i),pos.getZ(i));
    assert.ok(Number.isFinite(ground));
    assert.ok(Math.abs(pos.getY(i)-ground)<1e-4);
  }
  const mesh=new THREE.Mesh(patch,new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
  function hit(lon,lat) {
    const point=terrain.project(lon,lat);
    return new THREE.Raycaster(new THREE.Vector3(point.x,80,point.z),new THREE.Vector3(0,-1,0)).intersectObject(mesh).length>0;
  }
  assert.equal(hit(.0003,.0005),true);
  assert.equal(hit(.001,.001),false);
  assert.equal(hit(-.00005,.0015),false);
  mesh.material.dispose(); patch.dispose(); terrain.dispose();
});

test('operator city shows the 8843 world alone, picks DB zones and lets the camera move independently', async t => {
  const [sample,terrain,osm] = await Promise.all(['scenario','block-dem','block-osm'].map(example));
  const bundle = await build({entryPoints:[fileURLToPath(new URL('../operator-city.js',import.meta.url))],bundle:true,format:'iife',globalName:'Operator',write:false});
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:820,height:560},hasTouch:true});
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main style="position:relative;width:800px;height:525px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(({sample,terrain,osm})=>{
    const location=sample.sites[0], geometry={site_id:location.site_id,terrain,buildings:osm.buildings,roads:osm.roads};
    window.view=Operator.mountOperatorCity(document.querySelector('main'),{geometry,origin:location.point,quality:'high'});
    window.frameFor=(name)=>{
      const r=sample[name];
      return {key:r.frame_key, location:sample.sites.find(s=>s.site_id===r.frame_key.site_id),time:r.frame_key.valid_at,simulatedAt:r.frame_key.valid_at,
        rainMm:25,mode:'fixture',quality:r.quality,depthCm:r.depth_cm,rangeCm:r.depth_range_cm,reason:r.reason,extent:r.extent};
    };
    window.frame=frameFor('danger'); view.render(frame);
  },{sample,terrain,osm});
  const legend=page.getByRole('region',{name:'침수 구역 범례'});
  await page.waitForFunction(()=>view.getSnapshot().display?.width>700);
  assert.equal(await page.getByRole('img',{name:`${sample.sites[0].label} · 40 cm`,exact:true}).count(),1);
  assert.equal(await page.locator('[aria-label="독립 인물 수심 비교"]').count(),0);
  const read=()=>page.evaluate(()=>view.getSnapshot());
  const first=await read();
  assert.equal(first.navigation.zoom.toFixed(2),'4.00');
  assert.equal(first.background,'map'); assert.equal(first.buildingCount,5);
  assert.equal(first.facadeTypeCounts['dark-glass-podium'],1);
  assert.ok(first.detailedBuildingCount>0);
  assert.equal(first.roadCount,osm.roads.features.length); assert.equal(first.display.scissor,null);
  assert.deepEqual(first.areas.areas.map(a=>a.rangeM),[[.3,.5],[.8,1.2]]);
  assert.ok(first.areas.areas.every(a=>a.rendered && a.groundElevationM.every(Number.isFinite)));
  assert.notEqual(first.areas.areas[0].color,first.areas.areas[1].color);
  const ranges=legend.getByRole('group',{name:'원천 수심 구간 선택'});
  assert.equal(await ranges.count(),0);
  await legend.locator('summary').click();
  assert.equal(await ranges.getByRole('button').count(),2);
  await ranges.getByRole('button',{name:/0\.30–0\.50 m/}).click();
  assert.equal((await read()).areas.selected,'test-area-01');

  // Click the actual upper surface of the other region through the free camera.
  const center=sample.sites[0].point, relief=createTerrainSurface({grid:terrain,origin:center});
  const rect=sample.danger.extent.features[1].geometry.coordinates[0];
  const lon=(rect[0][0]+rect[2][0])/2, lat=(rect[0][1]+rect[2][1])/2;
  const p=relief.project(lon,lat), bounds=await page.locator('canvas').boundingBox();
  const cam=new THREE.PerspectiveCamera(43,bounds.width/bounds.height,.55,4800);
  cam.position.fromArray(first.camera.position); cam.lookAt(new THREE.Vector3(...first.camera.target)); cam.updateMatrixWorld();
  const screen=new THREE.Vector3(p.x,relief.groundYAt(lon,lat)+1.2,p.z).project(cam);
  relief.dispose();
  const x=bounds.x+(screen.x+1)*bounds.width/2, y=bounds.y+(1-screen.y)*bounds.height/2;
  const registered=await page.evaluate(()=>view.getInspection());
  for (const selectArea of [() => page.mouse.click(x,y), () => page.touchscreen.tap(x,y)]) {
    await ranges.getByRole('button',{name:/0\.30–0\.50 m/}).click();
    await selectArea();
    const after=await read();
    assert.equal(after.areas.selected,'test-area-02');
    assert.deepEqual(after.markerWorld,first.markerWorld);
    assert.deepEqual(await page.evaluate(()=>view.getInspection()),registered);
  }
  assert.match(await legend.locator('output').innerText(),/0\.80–1\.20 m/);

  assert.equal(await page.getByRole('button',{name:/^(확대|축소|회전|이동)$/}).count(),0);
  await page.mouse.move(245,215);
  await page.mouse.wheel(0,-160);
  await page.waitForFunction(z=>view.getSnapshot().navigation.zoom>z,first.navigation.zoom);
  const zoomed=await read(); assert.ok(zoomed.navigation.zoom>first.navigation.zoom);
  await page.mouse.move(245,215); await page.mouse.down({button:'right'});
  await page.mouse.move(288,228,{steps:5}); await page.mouse.up({button:'right'});
  await page.waitForFunction(target=>Math.abs(view.getSnapshot().camera.target[0]-target)>.2 || Math.abs(view.getSnapshot().camera.target[2])>.2,first.camera.target[0]);
  assert.deepEqual((await read()).markerWorld,first.markerWorld);
  await page.getByRole('button',{name:'원위치',exact:true}).click();
  const home=await read(); assert.deepEqual(home.camera,first.camera);
  await page.evaluate(()=>view.render({...frame,rainMm:80,simulatedAt:'2026-11-27T13:30:00Z',extent:structuredClone(frame.extent)}));
  const night=await read();
  assert.equal(night.fieldRevision,home.fieldRevision); assert.equal(night.weatherMm,80);
  assert.equal(night.validAt,home.validAt); assert.ok(night.lighting.nightMix>=home.lighting.nightMix);
  assert.deepEqual(night.camera,home.camera);
  await page.evaluate(()=>view.render({...frame,extent:{type:'FeatureCollection',features:[]}}));
  assert.equal(await legend.getByText('원천 수심 구간 없음').count(),1);
  await page.evaluate(()=>view.render(frameFor('warning')));
  assert.equal(await legend.getByText('원천 수심 구간 미제공').count(),1);
  assert.equal(await ranges.getByRole('button').count(),0);
  await page.evaluate(()=>view.render({...frame,mode:'live',rainMm:230}));
  assert.equal((await read()).weatherMm,230); // The particle budget is capped, not the source input.
  await page.evaluate(()=>{
    window.observed={...frame,environmentMode:'current',mode:'live',weatherStatus:'fresh',
      key:{...frame.key,run_id:null,valid_at:null},time:'2026-11-27T22:00:00+09:00',simulatedAt:null,rainMm:12,
      quality:'unavailable',reason:'현재 날씨',depthCm:null,rangeCm:null,extent:null};
    view.render(observed);
  });
  const current=await read();
  assert.equal(current.weatherMm,12);
  assert.equal(current.lighting.nightMix,1);
  assert.equal(current.lighting.scenarioSky,false);
  assert.equal(current.depthM,null);
  assert.deepEqual(current.areas.areas,[]);
  assert.equal(await ranges.getByRole('button').count(),0);
  await page.evaluate(()=>view.render({...observed,weatherStatus:'stale',time:null,rainMm:null}));
  const stale=await read();
  assert.equal(stale.weatherMm,0);
  assert.equal(stale.lighting.nightMix,0);
  assert.equal(stale.lighting.scenarioSky,false);
  await page.evaluate(()=>view.render({...observed,time:'2026-11-28T12:00:00+09:00',rainMm:0}));
  assert.equal((await read()).lighting.nightMix,0);
  await page.evaluate(()=>view.render(frame));
  const restored=await read();
  assert.equal(restored.weatherMm,25);
  assert.equal(restored.lighting.scenarioSky,true);
  assert.equal(restored.areas.areas.length,2);
  await page.evaluate(()=>{
    window.crossing={...frame,location:{...frame.location,label:'호텔 앞 횡단보도',point:{lat:35.1606053,lon:129.1662462}}};
    view.render(frame,crossing);
  });
  const crossingHome=await read();
  assert.equal(crossingHome.navigation.zoom.toFixed(2),'4.00');
  assert.equal(crossingHome.markerWorld[0],crossingHome.camera.target[0]);
  assert.equal(crossingHome.markerWorld[2],crossingHome.camera.target[2]);
  assert.deepEqual(crossingHome.referencePoint,first.referencePoint);
  await page.evaluate(()=>view.setViewpoint('near'));
  const manual=await read();
  assert.ok(manual.navigation.zoom > crossingHome.navigation.zoom, 'the near preset brings the map closer than its initial overview');
  await page.evaluate(()=>view.render({...frame,rainMm:60},crossing));
  assert.deepEqual((await read()).camera,manual.camera);
  await page.getByRole('button',{name:'원위치',exact:true}).click();
  assert.deepEqual((await read()).camera,crossingHome.camera);
  await page.evaluate(()=>view.render(frameFor('geoje')));
  assert.equal(await page.locator('canvas').isVisible(),false);
  assert.deepEqual((await read()).areas.areas,[]);
  await page.evaluate(()=>{view.dispose();view.dispose();});
  assert.equal(await page.locator('main > *').count(),0); assert.deepEqual(errors,[]);
});
