import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { operatorBounds, operatorRegistration } from '../operator-world-data.js';
import { checkMobileInset } from './mobile-inset.mjs';

const json = async path => JSON.parse(await readFile(new URL(path,import.meta.url),'utf8'));
const scenario = await json('../examples/guardian/scenario.json');
const pack = await json('../../web/public/operator-world/haeundae.json');
const home = scenario.sites[0].point, road = {lat:35.16066,lon:129.16751};
const area = {lat:35.16094,lon:129.16736}, hill = {lat:35.1660,lon:129.1742};
const sea = {lat:35.1515,lon:129.1600}, away = scenario.sites[1].point;
function state(name,revision) {
  const risk = structuredClone(scenario[name]), key = risk.frame_key;
  return {demo_id:key.demo_id, revision, environment_mode:'scenario', ward_location:scenario.sites.find(s => s.site_id === key.site_id),
    risk, environment:{site_id:key.site_id,data_mode:'fixture',simulated_at:key.valid_at ?? scenario.danger.frame_key.valid_at}};
}
const raw = state('danger',3);
const bundle = await build({entryPoints:[fileURLToPath(new URL('../family-scene.js',import.meta.url))],
  bundle:true,format:'iife',globalName:'Family',write:false});

async function pageFor(browser, forceFlat, serveAsset, creditsPlacement = 'inline') {
  const page = await browser.newPage({viewport:{width:390,height:720},hasTouch:true,reducedMotion:'reduce'});
  if (forceFlat) await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(kind,...args) {
      return kind.includes('webgl') ? null : real.call(this,kind,...args);
    };
  });
  await page.route('http://family.test/**', route => {
    return new URL(route.request().url()).pathname === '/operator-world/haeundae.json' ? serveAsset(route) :
      route.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width"><main style="width:350px;height:178px"></main>'});
  });
  await page.goto('http://family.test/');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(creditsPlacement => {
    window.readings = [];
    window.view = Family.mountFamilyScene(document.querySelector('main'), {active:false, creditsPlacement,
      onReading: r => window.readings.push(r)});
  },creditsPlacement);
  return page;
}

test('the published bounds and registration match the packaged render data', () => {
  assert.deepEqual(operatorBounds,pack.terrain.bounds);
  assert.deepEqual(operatorRegistration,home);
});

test('both low-detail family portraits move at 72 cm only while visible and motion is enabled', async t => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true,
    args:['--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  const page = await pageFor(browser,false,route => route.fulfill({json:pack}));
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(() => {
    // Count actual portrait renders independently of the city and retain its pixels for sampling.
    window.portraitFrames = 0;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, options) {
      return getContext.call(this,type,this.closest('.gp-model') && type === 'webgl2'
        ? {...options,preserveDrawingBuffer:true} : options);
    };
    const clear = WebGL2RenderingContext.prototype.clear;
    WebGL2RenderingContext.prototype.clear = function(mask) {
      if (this.canvas.closest('.gp-model')) window.portraitFrames++;
      return clear.call(this,mask);
    };
  });
  const scene = structuredClone(raw);
  scene.risk.depth_cm = 72;
  const card = page.locator('[data-guardian-person]');
  const pose = async milliseconds => card.evaluate(async (el,ms) => {
    const canvas = el.querySelector('canvas'), gl = canvas.getContext('webgl2');
    const rgba = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    const leans = [], images = new Set(), water = new Set(), frames = window.portraitFrames;
    const start = performance.now();
    do {
      gl.readPixels(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight,gl.RGBA,gl.UNSIGNED_BYTE,rgba);
      let hash = 0;
      for (let i=0; i<rgba.length; i+=4) hash = Math.imul(hash ^ rgba[i] ^ rgba[i+3],16777619);
      images.add(hash);
      leans.push(Number(el.dataset.rigLeanDeg));
      water.add(el.querySelector('.gp-water').style.height);
      await new Promise(resolve => setTimeout(resolve,210));
    } while (performance.now()-start < ms);
    return {min:Math.min(...leans), max:Math.max(...leans), images:images.size, water:water.size,
      frames:window.portraitFrames-frames, seconds:(performance.now()-start)/1000};
  }, milliseconds);
  const evidence = [];
  for (const avatar of ['adult-male','elderly-female']) {
    await page.evaluate(([s,avatar]) => { view.setState(s,{avatar}); view.setActive(true); },[scene,avatar]);
    await page.locator('[data-map="webgl"] [data-guardian-person][data-renderer="webgl"]').waitFor();
    assert.equal(await card.locator('.gp-reading').textContent(),'72 cm');
    const sample = await pose(5000);
    t.diagnostic(avatar+' '+JSON.stringify(sample));
    evidence.push(sample);
  }
  for (const sample of evidence) {
    assert.ok(sample.max - sample.min > 5, 'visible weight shifts at a constant depth');
    assert.ok(sample.images >= 5 && sample.water === 1, 'person pixels change while the waterline stays fixed');
    assert.ok(sample.frames >= 5 && sample.frames <= Math.ceil(sample.seconds*12)+1, 'low-detail frame budget');
  }
  async function checkStill() {
    await page.waitForFunction(() => document.querySelector('[data-guardian-person]')?.dataset.motion === 'hold');
    const sample = await pose(500);
    assert.equal(sample.frames,0);
    assert.equal(sample.images,1);
    assert.equal(sample.max,sample.min);
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  await checkStill();
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(() => document.querySelector('[data-guardian-person]').dataset.motion !== 'hold');
  await page.locator('main').evaluate(el => { el.style.transform = 'translateY(1200px)'; });
  await checkStill();
  await page.locator('main').evaluate(el => { el.style.transform = ''; });
  await page.waitForFunction(() => document.querySelector('[data-guardian-person]')?.dataset.rigLeanDeg < -10);
  await page.evaluate(() => view.setActive(false));
  assert.equal(await card.count(),0);
  await page.close();
});

test('family GPS samples the operator frame at its own pin on real WebGL and fallback maps', async t => {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true,args:['--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  for (const mode of ['webgl','flat']) await t.test(mode, async () => {
    let loads = 0;
    const page = await pageFor(browser,mode === 'flat', route => { ++loads; return route.fulfill({json:pack}); },'page');
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const set = (scene,options) => page.evaluate(([scene,options]) => view.setState(scene,options),[scene,options]);
    const read = () => page.evaluate(() => view.getReading());
    const card = page.locator('[data-guardian-person]'), embed = page.locator('[data-family-scene]');
    const pick = point => set(raw,{avatar:'adult-male',heightCm:175,samplePoint:point,locationLabel:'내 위치'});
    assert.equal(await pick(area),true);
    assert.equal(loads,0); assert.equal(await page.locator('canvas').count(),0);
    await page.evaluate(() => view.setActive(true));
    await page.locator('[data-map="'+mode+'"][data-geometry="city"]').waitFor();
    if (mode === 'webgl') {
      assert.equal(await embed.locator('[data-camera-zoom]').getAttribute('data-camera-zoom'),'4.00');
    }
    assert.deepEqual((await read()).rangeCm,[80,120]);
    assert.equal((await read()).depthCm,null);
    assert.equal(await card.locator('.gp-reading').textContent(),'80–120 cm');
    assert.equal(await card.getAttribute('data-avatar'),'adult-male');
    assert.equal(await card.getAttribute('data-height-cm'),'175');
    assert.equal(await page.getByRole('button',{name:'지도 시점 변경'}).isVisible(),true);
    for (const [width,height] of [[275,145],[320,300],[350,178],[390,218],[430,360]]) {
      // The desktop family page still constrains the actual map to phone width.
      await page.setViewportSize({width:width === 430 ? 1280 : 390,height:720});
      await page.locator('main').evaluate((el,[w,h])=>{ el.style.width=w+'px'; el.style.height=h+'px'; },[width,height]);
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      const size=await embed.evaluate(root=>{
        const rect = selector => root.querySelector(selector).getBoundingClientRect();
        const full=rect('[data-family-viewport]'), inset=rect('[data-family-inset]'), figure=rect('.gp-stage');
        const controls=[...root.querySelectorAll('button,a')].map(el=>el.getBoundingClientRect()).filter(box=>box.width>0 && box.height>0);
        const overlaps=(a,b)=>a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom;
        return {width:full.width, height:full.height, insetRight:full.right-inset.right,
          insetBottom:full.bottom-inset.bottom, figureHeight:figure.height,
          centreClear:full.left+full.width/2 < inset.left,
          overlaps:controls.some((a,i)=>overlaps(a,inset) || controls.slice(i+1).some(b=>overlaps(a,b)))};
      });
      assert.ok(Math.abs(size.width-width)<=2 && Math.abs(size.height-height)<=2,'map fills its slot');
      assert.ok(size.insetRight>=0 && size.insetRight<=6 && size.insetBottom>=0 && size.insetBottom<=6);
      assert.ok(size.centreClear, 'the portrait leaves the map centre visible');
      const phone = await checkMobileInset(page,'main','[data-family-inset]');
      assert.equal(phone.text, '80–120 cm');
      assert.ok(size.figureHeight>=phone.height*.5, 'the range and full figure share the inset '+JSON.stringify(size));
      t.diagnostic(`family ${mode} ${width}×${height}: ${phone.width.toFixed(1)}×${phone.height.toFixed(1)}px, ${(phone.areaFraction*100).toFixed(1)}%`);
      assert.equal(size.overlaps,false,'the viewpoint control and portrait are separate hit targets');
    }
    await page.getByRole('button',{name:'지도 시점 변경'}).click();
    assert.equal(await embed.getAttribute('data-viewpoint'),'near');
    await pick(road);
    const modeled = await read();
    assert.equal(modeled.source,'district-model'); assert.equal(modeled.depthCm,40.6);
    assert.equal(await card.locator('.gp-reading').textContent(),'40.6 cm');
    assert.deepEqual(modeled.point,road); assert.equal(modeled.validAt,raw.risk.frame_key.valid_at);
    await pick(hill);
    assert.equal((await read()).depthCm,0);
    assert.equal(await card.locator('.gp-reading').textContent(),'0 cm');
    await pick(sea);
    assert.equal((await read()).kind,'ocean'); assert.equal((await read()).depthCm,null);
    assert.equal(await card.locator('.gp-reading').textContent(),'바다');
    assert.equal(await card.locator('.gp-water').isHidden(),true);
    assert.ok(await set(raw,{avatar:'elderly-female'}));
    assert.equal((await read()).source,'registered');
    assert.equal(await card.locator('.gp-reading').textContent(),'40 cm');
    assert.equal(await card.getAttribute('data-avatar'),'elderly-female');
    await page.locator('main').evaluate(el=>{ el.style.width='275px'; });
    const summary=card.locator('.gp-summary');
    assert.equal(await summary.innerText(),'40 cm');
    assert.ok(await summary.evaluate(node=>{
      const range=document.createRange();
      const reading=node.querySelector('.gp-reading');
      range.selectNodeContents(reading);
      const lines=range.getClientRects(), bounds=node.getBoundingClientRect();
      return lines.length===1 && lines[0].left>=bounds.left-1 && lines[0].right<=bounds.right+1;
    }), 'the reading fits one line in the narrow inset');
    assert.equal(await set(state('warning',2)),false);
    assert.ok(await pick(away));
    assert.equal(await embed.getAttribute('data-map'),'point');
    assert.equal((await read()).kind,'outside'); assert.equal((await read()).source,'unavailable');
    assert.equal((await read()).depthCm,null);
    assert.ok(await pick(null));
    assert.equal(await embed.getAttribute('data-map'),'unavailable'); assert.equal((await read()).point,null);
    assert.equal(loads,1);
    const tickets = await page.evaluate(() => [view.beginUpdate(),view.beginUpdate()]);
    assert.equal(await page.evaluate(([s,t]) => view.setState(s,{},t),[raw,tickets[0]]),false);
    assert.ok(await page.evaluate(([s,t]) => view.setState(s,{},t),[raw,tickets[1]]));
    await page.locator('[data-map="'+mode+'"]').waitFor();
    await page.evaluate(() => view.setActive(false));
    assert.equal(await embed.getAttribute('data-active'),'false'); assert.equal(await page.locator('canvas').count(),0);
    await page.evaluate(() => view.setActive(true));
    await page.locator('[data-map="'+mode+'"]').waitFor();
    assert.equal((await read()).depthCm,40);
    assert.equal(await page.evaluate(() => { const r=view.getReading(); r.point.lat=0; return view.getReading().point.lat; }),home.lat);
    assert.equal(await page.evaluate(() => readings.at(-1).depthCm),40);
    // A foreign registered point supplies neither depth nor polygons for valid Haeundae GPS.
    const geoje = state('geoje',4);
    assert.ok(await set(geoje,{samplePoint:road,avatar:'adult-male'}));
    await page.locator('[data-map="'+mode+'"][data-geometry="city"]').waitFor();
    assert.equal((await read()).source,'unavailable');
    assert.equal((await read()).depthCm,null);
    assert.equal((await read()).kind,'land');
    assert.equal(await card.locator('.gp-water').isHidden(),true);
    assert.equal(await set(raw),false,'late response for the previous family tab');
    assert.ok(await set({...raw,revision:4},{samplePoint:area}));
    await page.locator('[data-map="'+mode+'"]').waitFor();
    assert.deepEqual((await read()).rangeCm,[80,120],'different tab may use the same relay revision');
    const crossing={ lat:35.1606053, lon:129.1662462 };
    const registered={...raw,revision:4,
      ward_sample:{label:'호텔 앞 횡단보도',point:crossing,depth_cm:25.2,source:'district-model'}};
    assert.ok(await set(registered));
    assert.equal((await read()).depthCm,25.2);
    assert.deepEqual((await read()).point,crossing);
    assert.equal(await card.locator('.gp-summary').innerText(),'25.2 cm');
    assert.ok(await set(registered,{samplePoint:home,locationLabel:'원천 기준점'}));
    assert.equal((await read()).depthCm,40,'hotel retains the weather frame used for the district');
    if (mode==='webgl') {
      await page.waitForSelector('[data-guardian-person][data-renderer="webgl"]');
      const contexts=await page.evaluateHandle(() => [...document.querySelectorAll('canvas')]
        .map(canvas=>canvas.getContext('webgl2')).filter(Boolean));
      assert.equal(await contexts.evaluate(items=>items.length),2);
      await page.evaluate(()=>view.setActive(false));
      assert.ok(await contexts.evaluate(items=>items.every(gl=>gl.isContextLost())));
      await contexts.dispose();
    }
    assert.deepEqual(errors,[]);
    await page.evaluate(() => view.dispose());
    assert.equal(await page.locator('main > *').count(),0);
    await page.close();
  });
});

test('a delayed map load cannot restore a retired model, GPS, or framing over point-only input', async t => {
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
  t.after(() => browser.close());
  const requested = Promise.withResolvers(), unblock = Promise.withResolvers(), done = Promise.withResolvers();
  const page = await pageFor(browser,true,async route => {
    requested.resolve(); await unblock.promise;
    try { await route.fulfill({status:404,body:''}); } finally { done.resolve(); }
  });
  await page.evaluate(s => { view.setState(s,{avatar:'adult-male',samplePoint:{lat:35.16066,lon:129.16751}}); view.setActive(true); },raw);
  await requested.promise;
  assert.equal((await page.evaluate(() => view.getReading())).depthCm,null);
  const put = (p,cm,extra={}) => page.evaluate(([p,cm,extra]) => view.setPoint({
    location:{point:p,label:'가족 등록지'},avatar:'elderly-female',depthCm:cm,...extra}),[p,cm,extra]);
  assert.ok(await put(away,0));
  unblock.resolve(); await done.promise;
  const embed=page.locator('[data-family-scene]'), reading=embed.locator('.gp-reading');
  assert.equal(await embed.getAttribute('data-map'),'point');
  assert.equal(await embed.getAttribute('data-avatar'),'elderly-female');
  assert.equal(await reading.textContent(),'0 cm');
  assert.equal(await page.evaluate(() => view.getReading().source),'provided');
  assert.equal(await page.evaluate(() => view.getReading().runId),null);
  assert.ok(await put(away,null,{depthRangeCm:[18,33]}));
  assert.equal(await reading.textContent(),'18–33 cm');
  assert.ok(await put(away,null,{reason:'지점 미산출'}));
  assert.equal(await reading.textContent(),'수심 자료 없음');
  assert.equal(await page.evaluate(() => view.getReading().reason),'지점 미산출');
  assert.doesNotMatch(await embed.locator('[data-guardian-person]').innerText(),/지점 미산출/);
  assert.ok(await put(null,40));
  assert.equal(await reading.textContent(),'수심 자료 없음');
  assert.equal(await page.evaluate(() => view.getReading().source),'unavailable');
  assert.equal(await put({lat:95,lon:0},100),false);
  assert.equal(await put(away,80,{heightCm:250}),false);
  await page.evaluate(() => view.dispose());
  assert.equal(await page.evaluate(s => view.setState(s),raw),false);
  await page.close();
});
