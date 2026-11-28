import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('compact WebGL and flat maps centre each viewpoint on the supplied GPS and leave the family point fixed on tap',async t=>{
  const example=async name=>JSON.parse(await readFile(new URL(`../examples/guardian/${name}.json`,import.meta.url),'utf8'));
  const [scenario,terrain,osm]=await Promise.all(['scenario','block-dem','block-osm'].map(example));
  const entry="export {mountOperatorCity} from './operator-city.js';export {mountOperatorFlat} from './operator-world-flat.js'";
  const bundle=await build({stdin:{contents:entry,resolveDir:fileURLToPath(new URL('../',import.meta.url))},
    bundle:true,format:'iife',globalName:'Maps',write:false});
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:390,height:720},hasTouch:true});
  const errors=[]; page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main style="position:relative;width:275px;height:176px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const currentGPS={lon:129.16736,lat:35.16094}; // Published 80–120 cm polygon.
  for (const engine of ['webgl','flat']) {
    await page.evaluate(({engine,scenario,terrain,osm,currentGPS})=>{
      const host=document.querySelector('main'), origin={lon:129.16682,lat:35.16103};
      const geometry={site_id:'haeundae-hotel',terrain,buildings:osm.buildings,roads:osm.roads};
      const mount=engine==='webgl'?Maps.mountOperatorCity:Maps.mountOperatorFlat;
      window.taps=0;
      window.view=mount(host,{geometry,origin,quality:'low',compact:true,frameSiteId:'family-gps',districtEnabled:false,onInspectPoint(){taps++;}});
      window.frame={location:{site_id:'family-gps',label:'등록한 위치',point:origin},key:{...scenario.danger.frame_key,site_id:'family-gps'},
        time:scenario.danger.frame_key.valid_at,mode:'fixture',quality:'estimated',depthCm:24,rangeCm:null,extent:scenario.danger.extent};
      view.render(frame);
      window.gps=currentGPS;
    },{engine,scenario,terrain,osm,currentGPS});
    await page.locator('main canvas').waitFor({state:'visible'});
    assert.equal(await page.locator('main').getByRole('button').count(),0);
    assert.equal(await page.getByLabel('침수 구역 범례').count(),0);
    assert.equal(await page.getByLabel('사람 위치 정보').count(),0);
    assert.equal(await page.evaluate(()=>view.getDistrictCoverage()),null);
    assert.equal(await page.evaluate(()=>view.getInspection().depthCm),24);
    assert.ok(await page.evaluate(()=>view.setInspectionPoint(gps)));
    assert.deepEqual(await page.evaluate(()=>view.getInspection().rangeCm),[80,120]);

    const views=[];
    for (const preset of ['overview','near','top']) {
      assert.equal(await page.evaluate(p=>view.setViewpoint(p),preset),true);
      if (engine==='webgl') await page.evaluate(()=>new Promise(requestAnimationFrame));
      const actual=await page.evaluate(engine=>{
        if (engine==='webgl') {
          const state=view.getSnapshot();
          return {x:state.camera.target[0]-state.markerWorld[0],z:state.camera.target[2]-state.markerWorld[2],
            screen:state.markerViewport,
            signature:state.camera.position.map(n=>Math.round(n*100)).join(',')};
        }
        const host=document.querySelector('main'), rect=host.getBoundingClientRect(), marker=host.querySelector('[aria-label="현재 위치"]').getBoundingClientRect();
        const canvas=host.querySelector('canvas'), px=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
        let sig=0;
        for (let i=0;i<px.length;i+=32) sig=(Math.imul(sig,31)+px[i]+px[i+1]+px[i+2])|0;
        return {x:marker.x+marker.width/2-rect.x-rect.width/2,z:marker.y+marker.height/2-rect.y-rect.height/2,signature:sig};
      },engine);
      assert.ok(Math.abs(actual.x)<.01 && Math.abs(actual.z)<.01,engine+' '+preset+' centres GPS');
      if (engine==='webgl') {
        assert.ok(Math.abs(actual.screen.x-.38)<.002, preset+' places the pin to the left of the inset');
        assert.ok(actual.screen.y>.25 && actual.screen.y<.75, preset+' keeps the ground pin on screen');
      }
      views.push(actual.signature);
    }
    assert.equal(new Set(views).size,3,'three distinct rendered viewpoints or flat map scales');
    if (engine === 'flat') {
      const distanceToNeighbour = () => page.evaluate(() => {
        const marker = document.querySelector('[aria-label="현재 위치"]');
        const x = () => marker.getBoundingClientRect().x;
        view.setInspectionPoint(gps);
        const start = x();
        view.setInspectionPoint({...gps,lon:gps.lon+.0001});
        const distance = x()-start;
        view.setInspectionPoint(gps);
        return distance;
      });
      await page.evaluate(() => view.setViewpoint('overview'));
      const original = await distanceToNeighbour();
      const cdp = await page.context().newCDPSession(page);
      const box = await page.locator('main').boundingBox();
      const cx = box.x + box.width/2, cy = box.y + box.height/2;
      const fingers = span => [{x:cx-span/2,y:cy,id:0},{x:cx+span/2,y:cy,id:1}];
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:fingers(60)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:fingers(90)});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await cdp.detach();
      assert.ok(Math.abs((await distanceToNeighbour())/original-1.5)<.02,'pinch can enlarge a 4× map to 6×');
      await page.evaluate(() => view.setViewpoint('overview'));
      assert.equal(await distanceToNeighbour(),original);
    }
    await page.touchscreen.tap(86,74);
    assert.deepEqual(await page.evaluate(()=>view.getInspection().point),currentGPS);
    assert.equal(await page.evaluate(()=>taps),0);
    assert.equal(await page.evaluate(()=>view.setViewpoint('invalid')),false);
    await page.evaluate(()=>view.render({...frame,location:{...frame.location,site_id:'other-site'}}));
    assert.equal(await page.evaluate(()=>view.getInspection()),null);
    await page.evaluate(()=>view.dispose());
    assert.equal(await page.locator('main > *').count(),0);
    assert.equal(await page.evaluate(()=>view.setViewpoint('near')),false);
  }
  assert.deepEqual(errors,[]);
});
