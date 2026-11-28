import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const scenario = JSON.parse(await readFile(new URL('../examples/guardian/scenario.json', import.meta.url), 'utf8'));
function state(name, revision) {
  const risk = structuredClone(scenario[name]);
  const key = risk.frame_key;
  return { demo_id: key.demo_id, revision, environment_mode: 'scenario', ward_location: scenario.sites.find(site => site.site_id === key.site_id),
    environment: { site_id: key.site_id, data_mode: 'fixture', simulated_at: key.valid_at ?? scenario.danger.frame_key.valid_at }, risk };
}

test('GPS switches cancel a pending city load; the basic block and WebGL failure are explicitly labelled', async t => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('../operator-world.js', import.meta.url))],
    bundle: true, format: 'iife', globalName: 'Operator', write: false });
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requested = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const completed = Promise.withResolvers();
  let loads = 0;
  await page.route('http://demo.test/**', async route => {
    if (new URL(route.request().url()).pathname === '/operator-world/haeundae.json') {
      if (++loads === 1) {
        requested.resolve();
        await unblock.promise;
        try { await route.fulfill({ status: 404, body: '' }); }
        finally { completed.resolve(); }
        return;
      }
      // A missing file on SPA servers often returns index.html with HTTP 200.
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<main></main>' });
    } else await route.fulfill({ contentType: 'text/html', body: '<main style="width:660px;height:430px"></main>' });
  });
  // Simulate machines where both 3D contexts fail while Canvas2D still works.
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type.includes('webgl') ? null : get.call(this, type, ...args);
    };
  });
  await page.goto('http://demo.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => { window.scene = Operator.mountOperatorWorld({ map: document.querySelector('main') }); });
  const send = value => page.evaluate(input => window.scene.setState(input), value);
  await send(state('danger', 1));
  await requested.promise;
  await send(state('geoje', 2));
  assert.equal(await page.locator('[data-operator-geometry="unavailable"]').count(), 1);
  unblock.resolve(); await completed.promise;
  assert.equal(await page.getByRole('img', { name: /수심 자료 없음/ }).count(), 1);
  assert.equal(await page.getByRole('group',{name:'원천 수심 구간 선택'}).getByRole('button').count(), 0);
  const newer = state('danger', 3);
  await send(newer);
  await page.locator('[data-operator-geometry="block"][data-operator-renderer="flat"]').waitFor();
  assert.match(await page.getByRole('status', { name: '도시 지도 상태' }).innerText(), /상세 도시 자료 없음.*평면 지도/);
  assert.equal(await page.getByRole('img', { name: /40 cm/ }).count(), 1);
  const legend = page.getByLabel('침수 구역 범례');
  const choices=legend.getByRole('group',{name:'원천 수심 구간 선택'});
  assert.equal(await choices.count(),0);
  await legend.locator('summary').click();
  assert.equal(await choices.getByRole('button').count(), 2);
  await choices.getByRole('button').nth(1).click();
  assert.equal(await page.getByRole('button', { name: /^(확대|축소)$/ }).count(),0);
  await page.mouse.move(245,215); await page.mouse.wheel(0,-160);
  await page.getByRole('button', { name: '원위치', exact: true }).click();
  await send({...newer,revision:4,environment_mode:'current',
    current_weather:{status:'fresh',rain_1h_mm:12,observed_at:'2026-11-27T22:00:00+09:00'}});
  assert.equal(await choices.getByRole('button').count(),0);
  assert.equal(await page.getByRole('img', { name: /40 cm/ }).count(),0);
  assert.equal(await page.getByRole('img', { name: /수심 자료 없음/ }).count(),1);
  await send({...newer,revision:5});
  assert.equal(await choices.getByRole('button').count(),2);
  await page.evaluate(() => window.scene.dispose());
  assert.equal(await page.locator('main > *').count(), 0);
});

test('an operator can inspect a different person on the flat map, follow its frame, and reset the demo', async t => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('../operator-world.js', import.meta.url))],
    bundle: true, format: 'iife', globalName: 'Operator', write: false });
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true });
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      return kind.includes('webgl') ? null : get.call(this, kind, ...args);
    };
  });
  await page.route('http://demo.test/**', route => new URL(route.request().url()).pathname === '/'
    ? route.fulfill({ contentType: 'text/html', body: '<main style="width:800px;height:500px"></main><aside style="width:119px"></aside>' })
    : route.fulfill({ status: 404, body: '' }));
  await page.goto('http://demo.test/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const mount = () => page.evaluate(() => {
    window.scene = Operator.mountOperatorWorld({ map: document.querySelector('main'), person: document.querySelector('aside') });
  });
  const send = data => page.evaluate(value => scene.setState(value), data);
  const read = () => page.evaluate(() => scene.getPersonInspection());
  const card = page.locator('[data-guardian-person]');
  const adjust = page.getByRole('button', { name: '사람 위치 조정', exact: true });
  const home = page.getByRole('button', { name: '사람 원위치', exact: true });

  const danger = state('danger', 3);
  await mount();
  await send(danger);
  await page.locator('[data-operator-renderer="flat"]').waitFor();
  assert.equal((await read()).depthCm, 40);
  const reading = card.locator('.gp-reading');
  assert.equal(await card.locator('.gp-summary').innerText(), '40 cm');
  assert.ok(await reading.evaluate(node => {
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    const lines = range.getClientRects();
    const bounds = node.getBoundingClientRect();
    return lines.length === 1 && lines[0].left >= bounds.left - 1 && lines[0].right <= bounds.right + 1;
  }), 'the reading fits a 119px operator card on one line');
  const surface = page.locator('[data-operator-renderer="flat"] > [tabindex="0"]');
  const registeredPin = page.getByRole('img', {name:/해운대센트럴호텔 · 40 cm/});
  const relativeDot = page.getByRole('img', {name:'탐색 인물 위치'});
  const pinCentre = async locator => {
    const box = await locator.boundingBox();
    return {x:box.x + box.width / 2, y:box.y + box.height / 2};
  };
  await adjust.click();
  await adjust.press('ArrowRight');
  const cameraBefore = await registeredPin.boundingBox();
  const personBefore = (await read()).point;
  await surface.press('ArrowRight');
  assert.ok((await read()).point.lon > personBefore.lon, 'the focused map moves the person');
  assert.deepEqual(await registeredPin.boundingBox(), cameraBefore, 'the camera stays still during person adjustment');
  await surface.press('ArrowRight');
  const local = await read();
  assert.deepEqual(local.rangeCm, [80, 120]);
  assert.equal(local.depthCm, null);
  assert.ok(Number.isFinite(local.groundM));
  assert.equal(await card.getAttribute('aria-label'), '탐색 지점의 인물과 수심');
  assert.equal(await card.locator('.gp-reading').innerText(), '80–120 cm');
  assert.equal(await page.getByRole('img', { name: /해운대센트럴호텔 · 40 cm/ }).count(), 1);
  assert.equal(await relativeDot.isVisible(), true);
  const roadPin = await pinCentre(relativeDot);
  const viewport = await surface.boundingBox();
  const basePxPerMetre = Math.min(viewport.width / 180, viewport.height / 145);
  const observedZoom = (roadPin.x - (await pinCentre(registeredPin)).x) / (15 * basePxPerMetre);
  assert.ok(Math.abs(observedZoom - 4) < .01, 'the 15 m road is projected at 4× on the first operator frame');
  assert.equal(await adjust.getAttribute('aria-pressed'), 'true');
  await surface.press('Shift+ArrowUp');
  const modeled = await read();
  assert.equal(modeled.source, 'district-model');
  assert.equal(modeled.quality, 'estimated');
  assert.equal(await card.locator('.gp-reading').innerText(), modeled.depthCm + ' cm');
  await surface.press('Escape');
  assert.equal(await adjust.getAttribute('aria-pressed'), 'false');
  await surface.press('ArrowRight');
  assert.ok((await registeredPin.boundingBox()).x < cameraBefore.x - 20, 'the map can pan again after adjustment');
  await page.getByRole('button', {name:'원위치',exact:true}).click();
  await home.click();
  assert.deepEqual((await read()).point, danger.ward_location.point);
  assert.equal(await card.locator('.gp-reading').innerText(), '40 cm');

  // The road was independently located with the keyboard and has a different depth.
  const registered = await read();
  const base = await pinCentre(registeredPin);
  const assertStillRegistered = async () => {
    assert.deepEqual(await read(), registered);
    assert.deepEqual(await pinCentre(registeredPin), base);
    assert.equal(await relativeDot.isVisible(), false);
    assert.equal(await card.locator('.gp-reading').innerText(), '40 cm');
  };
  await page.mouse.click(roadPin.x, roadPin.y);
  await assertStillRegistered();
  await page.touchscreen.tap(roadPin.x, roadPin.y);
  await assertStillRegistered();

  await adjust.click();
  await page.touchscreen.tap(roadPin.x, roadPin.y);
  assert.deepEqual((await read()).rangeCm, [80, 120]);
  const selected = (await read()).point;
  await surface.press('Escape');
  const exploredPin = await pinCentre(relativeDot);
  await page.mouse.click(base.x, base.y);
  assert.deepEqual((await read()).point, selected);
  assert.deepEqual(await pinCentre(relativeDot), exploredPin);
  assert.equal(await card.locator('.gp-reading').innerText(), '80–120 cm');
  const dry = state('outlook', 4);
  dry.risk.frame_key.frame_revision = 4;
  assert.equal(await send(dry), true);
  assert.deepEqual((await read()).point, selected);
  assert.equal((await read()).source, 'district-model');
  assert.equal((await read()).depthCm, 0);
  assert.equal(await send(danger), false);
  assert.equal(await card.locator('.gp-reading').innerText(), '0 cm');
  assert.equal(await page.locator('[data-district-depth]').getAttribute('data-state'), 'dry');
  const next = structuredClone(danger);
  next.revision = next.risk.frame_key.frame_revision = 5;
  await send(next);
  assert.deepEqual((await read()).rangeCm, [80, 120]);
  assert.equal(await page.evaluate(value => scene.setExtent(value, null), next.risk.frame_key), true);
  assert.equal((await read()).source, 'district-model');
  assert.ok((await read()).depthCm > 0);
  const live = structuredClone(next);
  live.revision = live.risk.frame_key.frame_revision = 6;
  live.risk.data_mode = live.environment.data_mode = 'live';
  live.risk.extent = null;
  assert.equal(await send(live), true);
  assert.equal((await read()).quality, 'unavailable');
  assert.equal(await card.locator('.gp-water').isVisible(), false);
  assert.equal(await page.evaluate(() => scene.getDistrictCoverage()), null);
  assert.equal(await page.evaluate(() => scene.setPersonPoint({ lat: 91, lon: 0 })), false);

  await page.evaluate(() => scene.dispose());
  await mount();
  const reset = state('outlook', 1);
  reset.demo_id = reset.risk.frame_key.demo_id = 'new-demo';
  await send(reset);
  await page.locator('[data-operator-renderer="flat"]').waitFor();
  assert.equal((await read()).atRegistered, true);
  assert.equal(await card.getAttribute('data-location'), 'registered');
  assert.equal(await card.locator('.gp-reading').innerText(), '0 cm');
  const crossing = state('danger', 2);
  crossing.demo_id = crossing.risk.frame_key.demo_id = reset.demo_id;
  crossing.risk.frame_key.frame_revision = crossing.revision;
  const hotel = crossing.ward_location.point;
  const road = {lat:35.1606053, lon:129.1662462};
  crossing.ward_sample = {point:road, label:'호텔 앞 횡단보도', depth_cm:25.2, source:'district-model'};
  assert.equal(await send(crossing),true);
  const crossingPin = page.getByRole('img', {name:/호텔 앞 횡단보도 ·/});
  const assertCentred = async () => {
    const pin = await pinCentre(crossingPin), centre = await pinCentre(surface);
    assert.ok(Math.hypot(pin.x-centre.x, pin.y-centre.y) < 2, 'the registered crossing is centred');
  };
  await assertCentred();
  assert.equal((await read()).atRegistered,true);
  assert.deepEqual((await read()).point,road);
  assert.equal(await card.locator('.gp-reading').innerText(),'25.2 cm');
  assert.equal(await card.getAttribute('data-height-cm'), '155');
  assert.equal(await card.getAttribute('data-pose'), 'footing');
  assert.ok((await page.evaluate(() => scene.getDistrictCoverage())).wetAreaM2 > 0);
  assert.ok(await page.evaluate(point => scene.setPersonPoint(point),hotel));
  assert.equal((await read()).depthCm,40);
  assert.equal((await read()).atRegistered,false);
  assert.ok(!await relativeDot.isVisible(), 'the 4× view stays centred on the crossing when sampling the distant hotel');
  await assertCentred();
  await surface.press('ArrowRight');
  await surface.press('+');
  const explored = await pinCentre(crossingPin);
  await home.click();
  assert.deepEqual((await read()).point,road);
  assert.equal(await card.locator('.gp-summary').innerText(),'25.2 cm');
  crossing.revision = crossing.risk.frame_key.frame_revision = 3;
  crossing.risk.depth_cm = 72;
  crossing.ward_sample.depth_cm = 55.9;
  assert.equal(await send(crossing),true);
  assert.equal(await card.locator('.gp-reading').innerText(), '55.9 cm');
  assert.deepEqual(await pinCentre(crossingPin), explored, 'depth updates preserve pan and zoom');
  const zoomedWidth = await surface.evaluate(node => node.clientWidth);
  await surface.evaluate(node => {node.closest('main').style.width = '580px';});
  await page.waitForFunction(previous => document.querySelector('main canvas').width < previous, zoomedWidth);
  const resizedPin = await pinCentre(crossingPin), resizedMap = await pinCentre(surface);
  assert.ok(resizedPin.x < resizedMap.x - 10, 'resize preserves the explored camera centre');
  await page.getByRole('button', {name:'원위치',exact:true}).click();
  await assertCentred();
  assert.equal(await card.getAttribute('data-pose'), 'cane-support');
  crossing.revision = crossing.risk.frame_key.frame_revision = 4;
  Object.assign(crossing.ward_sample, {source:'source-area', quality:'range_only', depth_cm:null,
    depth_range_cm:[30,50], reason:'구역 수심 범위만 제공'});
  assert.equal(await send(crossing),true);
  assert.equal((await read()).depthCm,null);
  assert.deepEqual((await read()).rangeCm,[30,50]);
  assert.equal((await read()).reason,'구역 수심 범위만 제공');
  assert.equal(await card.locator('.gp-reading').innerText(),'30–50 cm');
  assert.ok(await card.locator('.gp-water[data-kind="range_only"]').isVisible());
  crossing.revision = crossing.risk.frame_key.frame_revision = 5;
  Object.assign(crossing.ward_sample, {source:'unavailable', quality:'unavailable',
    depth_range_cm:null, reason:'횡단보도 지점 수심 미산출'});
  assert.equal(await send(crossing),true);
  assert.equal((await read()).depthCm,null);
  assert.equal(await card.locator('.gp-water').isVisible(),false);
  assert.equal((await read()).reason,'횡단보도 지점 수심 미산출');
  assert.doesNotMatch(await card.innerText(),/횡단보도|미산출/);
  assert.equal(await card.locator('.gp-baseline .gp-reading').innerText(),'기준 0cm');
  await page.evaluate(() => scene.dispose());
  assert.equal(await page.locator('main > *, aside > *').count(), 0);
});

test('the compact flat map projects ground distances at 4× on mount and home, and retains manual zoom on frame changes', async t => {
  const bundle = await build({entryPoints:[fileURLToPath(new URL('../operator-world-flat.js',import.meta.url))],
    bundle:true, format:'iife', globalName:'Flat', write:false});
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:680}});
  await page.setContent('<main style="position:relative;width:350px;height:178px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const road = {lat:35.1606053, lon:129.1662462};
  const result = await page.evaluate(({site,road}) => {
    const host = document.querySelector('main');
    const view = Flat.mountOperatorFlat(host,{geometry:null,origin:site.point,compact:true});
    const current={location:site,key:{site_id:site.site_id},mode:'live',quality:'unavailable',
      depthCm:null,rangeCm:null,extent:null};
    view.render(current);
    const marker = host.querySelector('[aria-label="현재 위치"]');
    function offset(point) {
      view.setInspectionPoint(point);
      const rect=marker.getBoundingClientRect(), map=host.getBoundingClientRect();
      if (marker.hidden) throw new Error('The selected GPS marker is hidden');
      return {x:rect.left+rect.width/2-map.left-map.width/2, y:rect.top+rect.height/2-map.top-map.height/2};
    }
    const metresPerLon = Math.PI * 6378137 / 180 * Math.cos(site.point.lat * Math.PI / 180);
    const eastOf = point => ({...point,lon:point.lon+10/metresPerLon});
    const east = eastOf(road), mounted = offset(eastOf(site.point));
    view.setInspectionPoint(road);
    view.setViewpoint('overview');
    const centre = offset(road), initial = offset(east);
    host.dispatchEvent(new WheelEvent('wheel',{deltaY:-100}));
    const manual = offset(east);
    view.render({...current,mode:'fixture',quality:'estimated',depthCm:40,rainMm:120});
    const updated = offset(east);
    view.setInspectionPoint(road);
    view.setViewpoint('overview');
    host.style.width = '280px'; host.style.height = '152px';
    const resized = offset(east);
    view.setInspectionPoint(road);
    view.setViewpoint('near');
    const near = offset(east);
    view.setInspectionPoint(road);
    view.setViewpoint('overview');
    const restored = offset(east);
    view.dispose();
    return {centre,mounted,initial,manual,updated,resized,near,restored};
  }, {site:scenario.sites[0],road});
  assert.ok(Math.hypot(result.centre.x,result.centre.y)<1);
  // Measure a known 10 m displacement against the 400 x 300 m ground frame at 1×.
  for (const [dx,width,height] of [[result.mounted.x,350,178],[result.initial.x,350,178],[result.resized.x,280,152]]) {
    const magnification=dx / (10*Math.min(width/400,height/300));
    assert.ok(Math.abs(magnification-4)<.01, 'measured initial/home magnification: ' + magnification);
  }
  t.diagnostic(`compact 10 m east in CSS pixels at 350×178 = ${result.initial.x}, 280×152 = ${result.resized.x}`);
  assert.ok(result.manual.x > result.initial.x*1.14);
  assert.deepEqual(result.updated,result.manual);
  assert.ok(result.near.x>result.resized.x*2);
  assert.deepEqual(result.restored,result.resized);
});
