import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { checkMobileInset } from './mobile-inset.mjs';

const fixture = JSON.parse(await readFile(new URL('../examples/guardian/scenario.json', import.meta.url)));
const ward = { point:{lat:35.1606053,lon:129.1662462}, label:'호텔 앞 횡단보도',
  source:'district-model', quality:'estimated', depth_cm:25.2, depth_range_cm:null };

test('operator and family public views clear old water and restore the same scenario on one page', async t => {
  const risk = fixture.danger;
  const scenario = {
    demo_id:risk.frame_key.demo_id, revision:5, environment_mode:'scenario',
    ward_location:fixture.sites[0], ward_sample:ward, risk,
    environment:{site_id:risk.frame_key.site_id, data_mode:'fixture', simulated_at:risk.frame_key.valid_at, rain_mm:120}
  };
  const fresh = {rain_1h_mm:12, observed_at:'2026-11-27T22:00:00+09:00', status:'fresh'};
  const observed = {...scenario, revision:6, environment_mode:'current', current_weather:fresh};
  const stale = {...observed, current_weather:{...fresh,status:'stale'},
    environment:{...scenario.environment,data_mode:'live',simulated_at:null,rain_mm:null}};
  const restored = {...scenario, revision:7};

  const bundle = await build({stdin:{contents:
    "export { mountOperatorWorld } from './operator-world.js'; export { mountFamilyScene } from './family-scene.js';",
    resolveDir:fileURLToPath(new URL('../', import.meta.url))}, bundle:true, format:'esm', write:false});
  const geometry = await readFile(new URL('../../web/public/operator-world/haeundae.json', import.meta.url));
  const pageHtml = '<style>body{margin:0}#operator{position:relative;width:100%;max-width:600px;height:360px}' +
    'main{position:absolute;inset:0}aside{position:absolute;right:6px;top:6px;width:119px;pointer-events:none}</style>' +
    '<div id="operator"><main></main><aside></aside></div>' +
    '<section id="family" style="height:200px;width:360px"></section><script type="module">' +
    'import { mountOperatorWorld, mountFamilyScene } from "/views.js";' +
    'window.city = mountOperatorWorld({map: document.querySelector("main"), person: document.querySelector("aside"), quality:"low"});' +
    'window.family = mountFamilyScene(document.querySelector("#family"));' +
    '</script>';
  const pages = new Map([['/',['text/html',pageHtml]], ['/views.js',['text/javascript',bundle.outputFiles[0].contents]],
    ['/operator-world/haeundae.json',['application/json',geometry]]]);
  const server = createServer((req,res) => {
    const file = pages.get(req.url);
    if (!file) { res.writeHead(404).end(); return; }
    res.writeHead(200,{'Content-Type':file[0] + '; charset=utf-8'}).end(file[1]);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',args:['--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:430,height:844},reducedMotion:'reduce'});
  await page.goto('http://127.0.0.1:' + server.address().port);
  const send = state => page.evaluate(value => [city.setState(value), family.setState(value)], state);
  const portraitValues = () => page.locator('.gp-reading').allTextContents();
  assert.deepEqual(await send({...observed,revision:4}), [true,true]);
  await page.locator('[data-operator-renderer="webgl"]').waitFor();
  await page.locator('[data-family-scene][data-map="webgl"]').waitFor();
  const maps = page.locator('[data-operator-city="webgl"]');
  const zooms = () => maps.evaluateAll(nodes => nodes.map(node => Number(node.dataset.cameraZoom)));
  const initialZooms = await zooms();
  assert.deepEqual(initialZooms, [4,4]);
  assert.deepEqual(await send(scenario), [true,true]);
  assert.deepEqual(await zooms(), initialZooms);
  assert.deepEqual(await portraitValues(), ['25.2 cm','25.2 cm']);
  assert.ok(await page.evaluate(() => city.getDistrictCoverage().wetAreaM2 > 0));
  for (const map of await maps.all()) await map.locator('canvas').first().press('=');
  const manualZooms = await zooms();
  assert.ok(manualZooms.every((zoom, i) => zoom > initialZooms[i]));
  await page.evaluate(async () => {
    document.querySelector('#operator').style.width = '320px';
    document.querySelector('#family').style.width = '320px';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.deepEqual(await zooms(), manualZooms, 'resize preserves the operator and family camera distances');
  await page.evaluate(() => { window.prior = [city.beginUpdate(),family.beginUpdate()]; });
  const moved = {lat:35.1606590,lon:129.1675116};
  assert.ok(await page.evaluate(point => city.setPersonPoint(point),moved));
  assert.deepEqual(await page.evaluate(value => [
    city.setState(value,city.beginUpdate()), family.setState(value,{},family.beginUpdate())
  ], observed), [true,true]);
  assert.deepEqual(await page.evaluate(value => [
    city.setState(value,prior[0]), family.setState(value,{},prior[1]), city.setExtent(value.risk.frame_key,value.risk.extent)
  ], scenario), [false,false,false]);
  assert.deepEqual(await portraitValues(), ['수심 자료 없음','기준 0cm']);
  assert.equal(await page.locator('.gp-baseline:visible').count(),1);
  assert.equal(await page.locator('.gp-water:visible').count(),0);
  const [pointReading, familyReading, coverage] = await page.evaluate(() =>
    [city.getPersonInspection(),family.getReading(),city.getDistrictCoverage()]);
  assert.deepEqual(pointReading.point,moved);
  assert.deepEqual(familyReading.point,ward.point);
  for (const read of [pointReading,familyReading]) {
    assert.equal(read.depthCm,null); assert.equal(read.rangeCm,null); assert.equal(read.source,'unavailable');
  }
  assert.equal(coverage,null);
  assert.ok(await page.evaluate(() => city.setPersonPoint(null)));
  assert.deepEqual(await portraitValues(), ['기준 0cm','기준 0cm']);
  const inset = await page.locator('aside').boundingBox();
  const chipRight = await page.locator('main strong[role="img"]').evaluate(pin =>
    pin.parentElement.getBoundingClientRect().right);
  assert.ok(inset.x >= chipRight, 'the compact operator inset leaves the registration chip visible');
  for (const [map,person] of [['#operator','aside'],['#family','[data-family-inset]']]) {
    const baseline = await checkMobileInset(page,map,person);
    assert.equal(baseline.text,'기준 0cm');
  }
  for (const card of await page.locator('[data-guardian-person]').all()) {
    assert.doesNotMatch(await card.innerText(), /횡단보도|수심 자료 없음|현재 날씨에서는/);
    assert.equal(await card.getAttribute('data-quality'),'unavailable');
  }
  assert.equal(await page.evaluate(() => city.getPersonInspection().depthCm),null);
  const cityRoot = page.locator('main [data-operator-city="webgl"]');
  assert.equal(await cityRoot.getAttribute('data-area-count'),'0');
  assert.equal(await cityRoot.getAttribute('data-night-mix'),'1');
  assert.deepEqual(await send(stale),[true,true]);
  assert.equal(await cityRoot.getAttribute('data-night-mix'),'0');
  assert.deepEqual(await send(restored), [true,true]);
  assert.deepEqual(await zooms(), manualZooms, 'frame updates leave both manually zoomed cameras alone');
  await page.getByRole('button',{name:'원위치', exact:true}).click();
  assert.ok(await page.evaluate(() => family.setViewpoint('overview')));
  assert.deepEqual(await zooms(), initialZooms);
  assert.equal(await page.evaluate(() => city.setPersonPoint(null)),true);
  assert.deepEqual(await portraitValues(), ['25.2 cm','25.2 cm']);
  assert.equal(await page.locator('.gp-baseline:visible').count(),0);
  assert.equal(await page.locator('.gp-water:visible').count(),2);
  assert.equal(await cityRoot.getAttribute('data-area-count'),'2');
  assert.ok(await page.evaluate(() => city.getDistrictCoverage().wetAreaM2 > 0));
  // A partial current response clears a family GPS reading even on a new site stream.
  const noMode = {demo_id:scenario.demo_id,revision:8,ward_location:scenario.ward_location};
  assert.equal(await page.evaluate(([state,gps]) => family.setState(state,{samplePoint:gps}),[noMode,moved]),true);
  assert.equal(await page.evaluate(() => family.getReading().depthCm),null);
  assert.equal(await page.evaluate(value => family.setState({...value,revision:8}),restored),false);
  assert.equal(await page.evaluate(() => family.getReading().source),'unavailable');
  await page.evaluate(() => { city.dispose(); family.dispose(); });
});
