import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { checkMobileInset } from './mobile-inset.mjs';

test('the standalone 3D view handles frame changes, missing depth and teardown in Chrome', async t => {
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    headless: true,
    args: ['--enable-unsafe-swiftshader']
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 840, height: 520 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../flood-scene.js', import.meta.url))],
    bundle: true, format: 'iife', globalName: 'FloodModule', write: false
  });
  await page.setContent('<main style="height:440px;position:relative"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const mounted = await page.evaluate(() => {
    const published = [];
    window.scene = FloodModule.mountFloodScene(document.querySelector('main'), {
      onNavigationChange: state => published.push(state.zoom)
    });
    const opening = scene.getSnapshot();
    const point = { lat: 0, lon: 0 };
    const extent = { type: 'FeatureCollection', features: [{
      type: 'Feature', properties: { depth_range_m: [0.1, 0.5] }, geometry: {
        type: 'Polygon', coordinates: [[[0,0],[0.0001,0],[0.0001,0.0001],[0,0]]]
      }
    }] };
    window.pushFrame = (quality, depth, range, mode = 'fixture') => scene.setFrame({
      runId: 'example', point, dataMode: mode, frame: {
        valid_at: '2026-01-01T00:00:00Z', quality, depth_m: depth,
        depth_range_m: range, reason: quality === 'unavailable' ? 'Not supplied' : null, extent
      }
    });
    pushFrame('estimated', 0, null);
    return {opening:opening.camera, firstFrame:scene.getSnapshot().camera, published};
  });
  await page.waitForFunction(() => scene.getStats().insetRendered === true);
  const cameras = await page.evaluate(() => {
    const {portraitCamera} = scene.getSnapshot();
    scene.resetCamera({zoom:1});
    const atOne = scene.getSnapshot();
    scene.setZoom(6);
    const manual = scene.getSnapshot();
    scene.setWeather(65);
    pushFrame('estimated',0.4,null);
    const refreshed = scene.getSnapshot();
    scene.resetCamera({point:{lat:0.0002,lon:0.0002}});
    const atPoint = scene.getSnapshot();
    scene.resetCamera();
    pushFrame('estimated',0,null);
    return {portraitCamera,atOne,manual,refreshed,atPoint,home:scene.getSnapshot()};
  });
  const distance = ({position,target}) => Math.hypot(...position.map((n,i) => n-target[i]));
  const reference = distance(cameras.atOne.camera);
  const near = (actual,expected) => assert.ok(Math.abs(actual-expected)<1e-8, `${actual} versus ${expected}`);
  near(reference,Math.hypot(320,365-9,480));
  near(cameras.atOne.navigation.zoom,1);
  assert.ok(mounted.published.length);
  for (const zoom of mounted.published) near(zoom,4);
  for (const camera of [mounted.opening,mounted.firstFrame,cameras.atPoint.camera,cameras.home.camera]) {
    near(reference/distance(camera),4);
  }
  assert.deepEqual(mounted.firstFrame,mounted.opening);
  assert.notDeepEqual(cameras.atPoint.camera.target,cameras.home.camera.target);
  assert.deepEqual(cameras.home.camera,mounted.opening);
  near(reference/distance(cameras.manual.camera),6);
  assert.deepEqual(cameras.refreshed.camera,cameras.manual.camera);
  assert.deepEqual(cameras.refreshed.portraitCamera,cameras.portraitCamera);
  assert.equal(cameras.refreshed.depthM,0.4);
  t.diagnostic(`standalone map orbit distance: 1× ${reference.toFixed(2)} m, 4× ${distance(mounted.opening).toFixed(2)} m, 6× ${distance(cameras.manual.camera).toFixed(2)} m`);
  for (const width of [320, 430, 1200]) {
    await page.setViewportSize({width, height:600});
    await page.evaluate(width => {
      document.body.style.margin = '0';
      document.querySelector('main').style.height = width === 430 ? '360px' : '440px';
    },width);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const box = await page.evaluate(() => {
      const map = document.querySelector('main').getBoundingClientRect();
      const inset = document.querySelector('[aria-label="독립 인물 수심 비교"]').getBoundingClientRect();
      const stage = document.querySelector('output').nextElementSibling.getBoundingClientRect();
      scene.redraw();
      return {right:map.right-inset.right,bottom:map.bottom-inset.bottom,
        width:inset.width,height:inset.height,stageHeight:stage.height,
        pinX:map.x + map.width * scene.getSnapshot().markerViewport.x,left:inset.left};
    });
    assert.equal(box.right, 6);
    assert.equal(box.bottom, 6);
    if (width <= 430) {
      const inset = await checkMobileInset(page,'main','[aria-label="독립 인물 수심 비교"]');
      assert.equal(inset.text,'0 cm');
      assert.ok(box.stageHeight >= box.height*.65, JSON.stringify(box));
      t.diagnostic(`standalone map ${inset.mapWidth}×${inset.mapHeight}: ${inset.width.toFixed(1)}×${inset.height.toFixed(1)}px, ${(inset.areaFraction*100).toFixed(1)}%`);
    } else {
      assert.ok(box.width >= 200 && box.height >= 270 && box.stageHeight > 240, JSON.stringify(box));
    }
    assert.ok(box.pinX < box.left);
  }
  const example = JSON.parse(await readFile(new URL('../../../data/examples/forecast.json', import.meta.url), 'utf8'));
  const result = await page.evaluate(forecast => {
    const dry = scene.getSnapshot();
    const label=()=>document.querySelector('output').textContent;
    const dryLabel=label();
    pushFrame('range_only', null, [0.2,0.5]);
    const range = scene.getSnapshot();
    const rangeLabel=label();
    pushFrame('unavailable', null, null);
    const missing = scene.getSnapshot();
    const missingLabel = document.querySelector('output').textContent;
    scene.setWeather(80.5);
    pushFrame('estimated', 0.4, null, 'live');
    scene.setWeather(120);
    const live = scene.getSnapshot();
    const liveLabel=label();
    pushFrame('estimated', 0.252, null);
    const decimalLabel=label();
    scene.clear();
    const cleared = scene.getSnapshot();
    const clearedLabel=label();
    const examples = forecast.frames.map(frame => {
      scene.setFrame({ runId: forecast.run_id, point: forecast.point, dataMode: forecast.data_mode, frame });
      return scene.getSnapshot();
    });
    scene.dispose();
    scene.dispose();
    return { dry, dryLabel, range, rangeLabel, missing, missingLabel, live, liveLabel, decimalLabel,
      cleared, clearedLabel, examples, canvases: document.querySelectorAll('canvas').length };
  }, example);
  for (const [i, sample] of result.examples.entries()) {
    assert.equal(sample.runId, example.run_id);
    assert.deepEqual(sample.point, example.point);
    assert.equal(sample.validAt, example.frames[i].valid_at);
    assert.equal(sample.depthM, example.frames[i].depth_m);
    assert.equal(sample.extentFeatureCount, example.frames[i].extent.features.length);
  }
  assert.equal(result.dry.depthM, 0);
  assert.equal(result.dry.personHeightM, 1.7);
  assert.deepEqual(result.range.depthRangeM, [0.2,0.5]);
  assert.equal(result.missing.extentFeatureCount, 1);
  assert.equal(result.missing.depthM, null);
  assert.equal(result.missing.reason, 'Not supplied');
  assert.deepEqual([result.dryLabel,result.rangeLabel,result.missingLabel,result.liveLabel,result.decimalLabel,result.clearedLabel],
    ['0 cm','20–50 cm','수심 자료 없음','40 cm','25.2 cm','수심 자료 없음']);
  assert.equal(result.live.dataMode, 'live');
  assert.equal(result.live.weatherMm, 0);
  assert.equal(result.cleared.extentFeatureCount, 0);
  assert.equal(result.cleared.runId, null);
  assert.equal(result.canvases, 0);
  const custom = await page.evaluate(() => {
    const host = document.querySelector('main'), slot = document.createElement('aside');
    slot.style.cssText = 'position:absolute;left:17px;top:24px;width:130px;height:180px';
    slot.textContent = '외부 슬롯';
    host.append(slot);
    const view = FloodModule.mountFloodScene(host, {insetElement:slot, quality:'low'});
    view.redraw();
    const { display } = view.getSnapshot();
    view.dispose();
    return {rect:display.scissor, label:slot.textContent, attached:slot.parentElement === host};
  });
  assert.deepEqual(custom, {rect:{x:17,y:236,width:130,height:180},label:'외부 슬롯',attached:true});
  assert.deepEqual(errors, []);
});
