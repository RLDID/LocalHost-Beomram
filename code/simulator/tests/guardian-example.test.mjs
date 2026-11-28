import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createExampleServer } from '../examples/guardian/serve.mjs';
import { checkMobileInset } from './mobile-inset.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
let browser, output;

before(async () => {
  output = await mkdtemp(join(tmpdir(), 'beomram-guardian-test-'));
  await build({ absWorkingDir:root, entryPoints:['naver-flood-map.js', 'guardian-scene.js'],
    outdir:output, chunkNames:'guardian-chunks/[name]-[hash]', bundle:true, splitting:true, format:'esm' });
  browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'chrome',
    headless:true, args:['--enable-unsafe-swiftshader'] });
});
after(async () => {
  await browser?.close();
  if (output && dirname(resolve(output)) === resolve(tmpdir())) await rm(output, { recursive:true, force:true });
});

async function openServer(t, appId = '') {
  const server = await createExampleServer({ appId, distRoot:pathToFileURL(output + sep) });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => { server.close(ok); server.closeAllConnections(); }));
  return 'http://127.0.0.1:' + server.address().port;
}
async function newSession(t, mobile = false) {
  const context = await browser.newContext(mobile ? { viewport:{ width:390, height:740 },
    deviceScaleFactor:2, hasTouch:true, reducedMotion:'reduce' } : {});
  t.after(() => context.close());
  return context.newPage();
}
const waitLabel = (page, selector, value) => page.waitForFunction(
  ([selector, value]) => document.querySelector(selector)?.textContent === value, [selector, value]);

test('the operator and two independent mobile family sessions read one current registered depth', async t => {
  const origin = await openServer(t);
  const owner = await newSession(t);
  const phones = await Promise.all([newSession(t,true), newSession(t,true)]);
  const familyPaths = new Set(), sdkRequests = [], errors = [];
  for (const page of [owner, ...phones]) page.on('pageerror', e => errors.push(e.message));
  owner.on('request', req => { if (new URL(req.url()).hostname === 'oapi.map.naver.com') sdkRequests.push(req.url()); });
  for (const phone of phones) phone.on('request', req => familyPaths.add(new URL(req.url()).pathname));
  await Promise.all([owner.goto(origin), ...phones.map(p => p.goto(origin + '/examples/guardian/family.html'))]);
  await owner.locator('[data-map-state=config]').waitFor();
  const assertReading = async (ownerValue, scalar) => {
    await waitLabel(owner, '.gp-reading', ownerValue);
    const familyValue = scalar === null ? '수심 미산출' : scalar + ' cm';
    await Promise.all(phones.map(p => waitLabel(p, '#depth', familyValue)));
    assert.deepEqual(await (await fetch(origin + '/example-api/ward-depth')).json(), { depth_cm:scalar });
  };
  await assertReading('0 cm', 0);
  await owner.locator('[data-renderer=webgl]').waitFor();
  await owner.evaluate(() => { window.firstPerson = document.querySelector('#person > section'); });
  await owner.locator('#play').click();
  await assertReading('10 cm', 10);
  assert.equal(await owner.locator('#stage').inputValue(), 'warning');
  await assertReading('40 cm', 40);
  assert.equal(await owner.locator('#stage').inputValue(), 'danger');
  assert.ok(await owner.evaluate(() => window.firstPerson === document.querySelector('#person > section')));
  const legend = owner.getByRole('region', { name:'침수 구역 범례' });
  assert.equal(await legend.getByRole('button').count(), 2);
  await owner.selectOption('#stage', 'fraction');
  await assertReading('12.5 cm', 12.5);
  await phones[0].reload();
  await waitLabel(phones[0], '#depth', '12.5 cm');
  await owner.selectOption('#stage', 'range');
  await assertReading('40–60 cm', null);
  assert.ok(await owner.locator('.gp-water[data-kind=range_only]').isVisible());
  await owner.selectOption('#stage', 'geoje');
  await assertReading('수심 자료 없음', null);
  assert.equal(await owner.locator('.gp-water:visible').count(), 0);
  assert.equal(await owner.locator('.gp-summary').innerText(), '수심 자료 없음');
  assert.equal(await legend.getByRole('button').count(), 0);
  assert.match(await legend.textContent(), /구역 자료 없음/);
  assert.deepEqual(sdkRequests, []);
  assert.deepEqual([...familyPaths].sort(), [
    '/example-api/ward-depth', '/examples/guardian/example.css',
    '/examples/guardian/family.html', '/examples/guardian/family.js'
  ]);
  for (const phone of phones) {
    assert.equal(await phone.locator('canvas,meta[name=beomram-naver-map-id]').count(), 0);
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await owner.route('**/guardian-chunks/guardian-person-3d-*.js', route => route.abort());
  await owner.reload();
  await owner.locator('[data-renderer=fallback]').waitFor();
  await owner.selectOption('#stage', 'danger');
  await assertReading('40 cm', 40);
  assert.deepEqual(errors, []);
});

test('map adapter clears its portrait on a current response with no risk and rejects late scenario replies', async t => {
  const origin = await openServer(t);
  const page = await newSession(t);
  const { state } = await (await fetch(origin + '/example-api/stage/danger', { method:'POST' })).json();
  await page.route(origin + '/adapter', route => route.fulfill({ contentType:'text/html',
    body:'<main style="width:320px;height:220px"></main><aside></aside>' }));
  await page.goto(origin + '/adapter');
  await page.evaluate(async state => {
    const { mountNaverFloodMap } = await import('/dist/naver-flood-map.js');
    const view = window.adapter = mountNaverFloodMap({container:document.querySelector('main'),
      person:document.querySelector('aside')});
    view.setFrame(state);
  }, state);
  await waitLabel(page, '.gp-reading', '40 cm');
  const accepted = await page.evaluate(state => {
    const old = adapter.beginUpdate(), current = adapter.beginUpdate();
    return [
      adapter.setFrame({demo_id:state.demo_id, revision:state.revision + 1, ward_location:state.ward_location,
        environment_mode:'current', risk:null}, current),
      adapter.setFrame(state, old)
    ];
  }, state);
  assert.deepEqual(accepted, [true, false]);
  assert.ok(await page.locator('.gp-water').isHidden());
  assert.equal(await page.getByRole('region', {name:'침수 구역 범례'}).getByRole('button').count(), 0);
  assert.ok(await page.evaluate(state => adapter.setFrame({...state, revision:state.revision + 2}, adapter.beginUpdate()), state));
  await waitLabel(page, '.gp-reading', '40 cm');
  await page.evaluate(() => adapter.dispose());
});

// Only the transport and official SDK interface are doubled. No live key or tiles are used.
function installProvider(callback, callbackBeforeExports = false) {
  if (callbackBeforeExports) window[callback]();
  const probe = window.mapProbe = { projections:0, maps:[], detaches:0 };
  class LatLng {
    constructor(lat, lon) { this.latitude = lat; this.longitude = lon; }
    lat() { return this.latitude; }
    lng() { return this.longitude; }
  }
  class Size {
    constructor(width, height) { this.width = width; this.height = height; }
  }
  class Point {
    constructor(x, y) { this.x = x; this.y = y; }
  }
  class ProviderMap {
    constructor(base, options) {
      this.type = options.mapTypeId;
      this.zoom = options.zoom;
      this.center = options.center;
      this.size = new Size(base.clientWidth, base.clientHeight);
      this.events = new Map();
      this.centerChanges = 0;
      probe.maps.push(this);
      const pane = document.createElement('div');
      pane.style.cssText = 'position:absolute;inset:0;z-index:9000;background:white;';
      base.append(pane);
      pane.addEventListener('click', event => this.emit('click', {coord:this.center, pointerEvent:event}));
    }
    getSize() { return this.size; }
    setSize(size) { this.size = size; this.overlay?.draw(); }
    getCenter() { return this.center; }
    setCenter(center) { this.centerChanges++; this.center = center; this.overlay?.draw(); }
    setZoom(zoom) { this.zoom = zoom; this.overlay?.draw(); }
    getProjection() {
      const pixels = 200000 * 2 ** (this.zoom - 18);
      return {
        fromCoordToOffset:coord => {
          probe.projections++;
          return new Point(coord.lng() * pixels, -coord.lat() * pixels);
        },
        fromOffsetToCoord:p => new LatLng(-p.y / pixels, p.x / pixels)
      };
    }
    emit(name, value) { this.events.get(name)?.(value); }
    destroy() { this.destroyed = true; }
  }
  class OverlayView {
    setMap(map) {
      if (this.map) { this.map.overlay = null; this.onRemove(); probe.detaches++; }
      this.map = map;
      if (map) { map.overlay = this; this.onAdd(); this.draw(); }
    }
  }
  window.naver = { maps:{ Map:ProviderMap, MapTypeId:{ NORMAL:'NAVER_NORMAL' }, LatLng, Size, Point, OverlayView,
    Event:{ addListener(map, name, handler) { map.events.set(name, handler); return {map,name}; },
      removeListener({map,name}) { map.events.delete(name); } } } };
  if (!callbackBeforeExports) window[callback]();
}

test('official SDK request, NORMAL map, projection, terrain taps, resize, site change and late auth failure', async t => {
  const appId = 'sdk-interface-test';
  const origin = await openServer(t, appId);
  const page = await newSession(t);
  const requests = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { window.navermap_authFailure = () => { window.previousAuthCalled = true; }; });
  await page.route('https://oapi.map.naver.com/openapi/v3/maps.js?**', route => {
    const url = new URL(route.request().url());
    requests.push(url);
    return route.fulfill({ contentType:'text/javascript',
      body:'(' + installProvider.toString() + ')(' + JSON.stringify(url.searchParams.get('callback')) + ')' });
  });
  await page.goto(origin);
  await page.locator('[data-map-state=tiles]').waitFor();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get('ncpKeyId'), appId);
  assert.ok(requests[0].searchParams.get('callback'));
  const registered = (await (await fetch(origin + '/example-api/scene')).json()).state.ward_location.point;
  const initial = await page.evaluate(() => {
    const map = mapProbe.maps[0];
    return [map.type, map.zoom, map.center.lat(), map.center.lng(), mapProbe.maps.length];
  });
  assert.deepEqual(initial, ['NAVER_NORMAL', 20, registered.lat, registered.lon, 1]);
  await page.evaluate(() => mapProbe.maps[0].emit('tilesloaded'));
  await page.locator('[data-map-state=ready]').waitFor();
  await page.selectOption('#stage', 'danger');
  await waitLabel(page, '.gp-reading', '40 cm');
  await page.locator('.map-credit:visible').waitFor();
  const point = await page.evaluate(async () => {
    const { state } = await (await fetch('/example-api/scene')).json();
    const ring = state.risk.extent.features[1].geometry.coordinates[0].slice(0,-1);
    return { lon:ring.reduce((s,p) => s+p[0],0)/ring.length, lat:ring.reduce((s,p) => s+p[1],0)/ring.length };
  });
  const legend = page.getByRole('region', { name:'침수 구역 범례' });
  await legend.getByRole('button', { name:/0.30–0.50 m/ }).click();
  assert.match(await legend.locator('output').textContent(), /0.30–0.50 m/);
  const mapBounds = await page.locator('#map').boundingBox();
  const clickX = mapBounds.x + mapBounds.width / 2 + (point.lon - registered.lon) * 200000 * 4;
  const clickY = mapBounds.y + mapBounds.height / 2 - (point.lat - registered.lat) * 200000 * 4;
  await page.mouse.click(clickX, clickY);
  assert.match(await legend.locator('output').textContent(), /0.80–1.20 m.*지면 표고/);
  assert.ok(await page.evaluate(() => mapProbe.projections > 121));
  assert.equal(await page.evaluate(() => mapProbe.maps[0].centerChanges), 0);
  const pin = page.locator('#map [aria-label$="· 40 cm"]');
  const before = await pin.evaluate(el => el.getBoundingClientRect().x);
  await page.evaluate(() => {
    const map = mapProbe.maps[0], c = map.getCenter();
    map.setCenter(new naver.maps.LatLng(c.lat(), c.lng() + .0002));
  });
  const after = await pin.evaluate(el => el.getBoundingClientRect().x);
  assert.ok(Math.abs(before - after - 40 * 4) < 1, 'a 40 px reference displacement is rendered at 4×');
  const panned = await page.evaluate(() => {
    const map = mapProbe.maps[0];
    map.setZoom(19);
    return map.getCenter().lng();
  });
  await page.selectOption('#stage', 'warning');
  await waitLabel(page, '.gp-reading', '10 cm');
  await page.setViewportSize({ width:460, height:740 });
  await page.waitForFunction(() => Math.abs(mapProbe.maps[0].size.width - document.querySelector('#map').clientWidth) < 1);
  const exampleInset = await checkMobileInset(page,'.map-box','#person');
  assert.equal(exampleInset.text,'10 cm');
  const legendBox = await legend.boundingBox(), personBox = await page.locator('#person').boundingBox();
  assert.ok(legendBox.x + legendBox.width <= personBox.x, 'the mobile legend leaves the portrait unobstructed');
  t.diagnostic(`SDK example ${exampleInset.mapWidth.toFixed(1)}×${exampleInset.mapHeight}: ${(exampleInset.areaFraction*100).toFixed(1)}% inset`);
  assert.deepEqual(await page.evaluate(() => [mapProbe.maps[0].zoom, mapProbe.maps[0].getCenter().lng()]), [19, panned]);
  await page.getByRole('button', {name:'지도 원위치'}).click();
  assert.deepEqual(await page.evaluate(() => [mapProbe.maps[0].zoom, mapProbe.maps[0].getCenter().lng()]), [20, registered.lon]);
  await page.selectOption('#stage', 'geoje');
  await waitLabel(page, '.gp-reading', '수심 자료 없음');
  const geoje = (await (await fetch(origin + '/example-api/scene')).json()).state.ward_location.point;
  assert.deepEqual(await page.evaluate(() => {
    const c = mapProbe.maps[0].getCenter(); return {lat:c.lat(), lon:c.lng()};
  }), geoje);
  assert.equal(await legend.getByRole('button').count(), 0);
  await page.selectOption('#stage', 'danger');
  await waitLabel(page, '.gp-reading', '40 cm');
  await page.evaluate(() => window.navermap_authFailure());
  await page.locator('[data-map-state=auth]').waitFor();
  assert.ok(await page.evaluate(() => window.previousAuthCalled));
  assert.equal(await pin.isVisible(), false);
  assert.ok(await legend.getByText(/해운대.*40 cm/).isVisible());
  assert.equal(await page.locator('.gp-reading').textContent(), '40 cm');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  assert.deepEqual(await page.evaluate(() => [mapProbe.maps[0].destroyed, mapProbe.maps[0].events.size,
    mapProbe.detaches, document.querySelector('#map').childElementCount]), [true,0,1,0]);
  assert.deepEqual(errors, []);
});

test('a blocked SDK script renders an error and preserves the registered scalar', async t => {
  const origin = await openServer(t, 'sdk-interface-test');
  const page = await newSession(t);
  await page.route('https://oapi.map.naver.com/openapi/v3/maps.js?**', route => route.abort());
  await page.goto(origin);
  await page.locator('[data-map-state=sdk]').waitFor();
  await waitLabel(page, '.gp-reading', '0 cm');
  assert.deepEqual(await (await fetch(origin + '/example-api/ward-depth')).json(), { depth_cm:0 });
});

test('an SDK callback before class export still projects the newly registered site after a switch', async t => {
  const origin = await openServer(t, 'sdk-interface-test');
  const page = await newSession(t);
  let intercepted;
  const request = new Promise(resolve => { intercepted = resolve; });
  await page.route('https://oapi.map.naver.com/openapi/v3/maps.js?**', route => { intercepted(route); });
  await page.goto(origin, { waitUntil:'domcontentloaded' });
  const route = await request;
  await waitLabel(page, '.gp-reading', '0 cm');
  await page.selectOption('#stage', 'geoje');
  await waitLabel(page, '.gp-reading', '수심 자료 없음');
  const state = (await (await fetch(origin + '/example-api/scene')).json()).state;
  const callback = new URL(route.request().url()).searchParams.get('callback');
  await route.fulfill({ contentType:'text/javascript',
    body:'(' + installProvider.toString() + ')(' + JSON.stringify(callback) + ',true)' });
  await page.locator('[data-map-state=tiles]').waitFor({ timeout:4000 });
  assert.deepEqual(await page.evaluate(() => {
    const m = mapProbe.maps[0];
    return [mapProbe.maps.length, m.center.lat(), m.center.lng(), m.centerChanges];
  }), [1, state.ward_location.point.lat, state.ward_location.point.lon, 0]);
  assert.equal(await page.locator('.map-credit:visible').count(), 0);
  assert.equal(await page.getByRole('region', { name:'침수 구역 범례' }).getByRole('button').count(), 0);
});
