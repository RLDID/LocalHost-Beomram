import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Box3, Vector3 } from 'three';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createGuardianModel } from '../guardian-person-3d.js';
import { articulationAt, motionCycle } from '../guardian-person-motion.js';

test('the 170 cm articulated model changes face and arms, keeps its soles down and restores its stance', () => {
  for (const low of [true, false]) {
    const model = createGuardianModel(low);
    const bounds = () => new Box3().setFromObject(model.root, true);
    const shoulder = model.root.getObjectByName('LeftShoulder');
    const brow = model.root.getObjectByName('LeftBrow');
    const pose = () => [shoulder.rotation.z, brow.rotation.z];
    const dry = pose();
    assert.equal(bounds().min.y, 0);
    assert.equal(bounds().max.y, 170);
    model.pose(1);
    const shallow = pose();
    model.pose(2);
    assert.ok(Math.abs(shoulder.rotation.z - shallow[0]) > 0.6);
    assert.ok(Math.abs(brow.rotation.z - shallow[1]) > 0.1);
    model.pose(3);
    assert.equal(bounds().min.y, 0);
    model.pose(0);
    assert.deepEqual(pose(), dry);
    model.dispose();
  }
});

test('the elder shifts weight at 40 cm with both shoes and the cane planted', () => {
  for (const low of [false, true]) {
    const model = createGuardianModel(low);
    const bone = name => model.root.getObjectByName(name);
    const position = name => bone(name).getWorldPosition(new Vector3());
    const planted = ['LeftShoe', 'RightShoe', 'WalkingStick'];
    const dry = planted.map(position);
    model.root.updateMatrixWorld(true);
    assert.equal(new Box3().setFromObject(bone('SilverBun'), true).max.y, 170);
    const counts = { draws: 0, triangles: 0 };
    model.root.traverse(part => {
      if (part.isMesh) { counts.draws++; counts.triangles += part.geometry.index.count / 3; }
    });
    assert.ok(counts.draws <= 20);
    assert.ok(counts.triangles < (low ? 7000 : 20000));
    let start = null;
    for (const shift of [-1, 1]) {
      model.pose(2, shift);
      assert.deepEqual(planted.map(position), dry);
      const grip = bone('WalkingStick').localToWorld(new Vector3(-4.9,82.45,0));
      const palm = bone('RightElbow').localToWorld(new Vector3(0,-24,0));
      assert.ok(palm.distanceTo(grip) < 0.01);
      const torso = position('Torso');
      if (start) assert.ok(torso.distanceTo(start) > 1);
      start = torso;
    }
    model.dispose();
  }
});

test('the 72 cm gesture visibly loads the planted stick and recovers between the 40 and 105 cm poses', () => {
  const model = createGuardianModel();
  const drive = (cm, phase) => {
    const { shift, glance } = motionCycle(phase);
    return { ...model.pose(articulationAt(cm), shift, glance) };
  };
  assert.ok(drive(10, 0.36).headPitch - drive(10, 0.98).headPitch > 20);
  const at40 = drive(40, 0.58), at72 = drive(72, 0.58);
  assert.ok(at72.lean < at40.lean - 9 && at72.hipX > at40.hipX + 6);
  assert.ok(drive(60, 0.58).hipX < at72.hipX && drive(60, 0.58).hipX > at40.hipX);
  const base = drive(72, 0.98);
  assert.ok(base.hipX < at72.hipX - 5 && base.lean > at72.lean + 8);
  const bone = name => model.root.getObjectByName(name);
  const origin = name => bone(name).getWorldPosition(new Vector3());
  const feet = ['LeftShoe', 'RightShoe', 'WalkingStick'];
  const fixed = feet.map(origin);
  for (const cm of [10, 40, 72, 105, 225]) {
    for (const phase of [0, 0.16, 0.38, 0.57, 0.8, 0.98]) {
      drive(cm, phase);
      assert.deepEqual(feet.map(origin), fixed);
      const palm = bone('RightElbow').localToWorld(new Vector3(0,-24,0));
      const grip = bone('WalkingStick').localToWorld(new Vector3(-4.9,82.45,0));
      assert.ok(palm.distanceTo(grip) < 0.01);
    }
  }
  assert.equal(drive(0, 0.57).lean, 0);
  model.dispose();
});

test('a mobile portrait keeps the cm ruler and HTML value in sync through site changes and WebGL failure', async t => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: ['--enable-unsafe-swiftshader'], headless: true });
  t.after(() => browser.close());
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../guardian-person.js', import.meta.url))],
    bundle: true, format: 'iife', globalName: 'PersonModule', write: false
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 740 }, deviceScaleFactor: 2,
    isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><main style="width:320px"></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const before3d = await page.evaluate(() => {
    const card = document.querySelector('main');
    window.mount = options => { window.view = PersonModule.mountGuardianPerson(card, options); };
    window.frame = (quality, depthCm, rangeCm, label = '등록 지점', reason = null) => view.render({
      location: { site_id: label, label, point: { lat: 0, lon: 0 } }, time: '2026-11-27T08:50:00Z',
      mode: 'fixture', quality, depthCm, rangeCm, reason
    });
    mount({ quality: 'low' });
    frame('estimated', 0, null);
    return card.querySelector('.gp-summary').innerText;
  });
  assert.equal(before3d, '0 cm');
  const webgl = page.locator('[data-guardian-person][data-renderer="webgl"]');
  await webgl.waitFor();
  const card = await webgl.boundingBox(), stage = await webgl.locator('.gp-stage').boundingBox();
  assert.equal(card.width,320,'a mobile person-only card uses its full host width');
  assert.ok(stage.height >= 230,'the standalone card keeps its regular full-height figure');
  // Read the actual chart pixels against its calibrated major ticks, not a duplicate camera formula.
  const measured = await page.evaluate(() => {
    const water = document.querySelector('.gp-water');
    const calibration = () => {
      const [zero, next] = [...document.querySelectorAll('.gp-tick')].filter(el => el.textContent);
      const center = el => el.getBoundingClientRect().y + el.getBoundingClientRect().height / 2;
      return pixel => (center(zero) - pixel) / (center(zero) - center(next)) * Number(next.textContent);
    };
    const measure = () => {
      const cm = calibration();
      const rect = water.getBoundingClientRect();
      return [cm(rect.top), cm(rect.bottom), document.querySelector('.gp-reading').textContent];
    };
    const result = [measure()];
    for (const cm of [10, 40, 12.5]) { frame('estimated', cm, null); result.push(measure()); }
    frame('range_only', null, [40, 60]); result.push(measure());
    frame('estimated', 225, null); result.push(measure());
    return result;
  });
  const expected = [[0,0,'0 cm'], [10,0,'10 cm'], [40,0,'40 cm'], [12.5,0,'12.5 cm'],
    [60,40,'40–60 cm'], [225,0,'225 cm']];
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(measured[i][0] - expected[i][0]) < 0.2);
    assert.ok(Math.abs(measured[i][1] - expected[i][1]) < 0.2);
    assert.equal(measured[i][2], expected[i][2]);
  }
  await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext();
  });
  await page.locator('[data-renderer="fallback"]').waitFor();
  await page.evaluate(() => frame('unavailable', null, null, '다른 등록 지점', '예측 회차 미산출'));
  assert.equal(await page.locator('.gp-reading').textContent(), '수심 자료 없음');
  assert.equal(await page.locator('.gp-summary').innerText(), '수심 자료 없음');
  assert.equal(await page.locator('.gp-water').isHidden(), true);
  assert.ok(await page.locator('.gp-silhouette .gp-elder').isVisible());
  assert.ok(await page.locator('.gp-silhouette .gp-adult').isHidden());
  await page.evaluate(() => {
    view.dispose();
    view.dispose();
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...args) {
      if (type === 'webgl2') return null;
      return getContext.call(this, type, ...args);
    };
    document.querySelector('main').style.width = '155px';
    mount({ compact: true });
    frame('estimated', 40, null);
  });
  await page.locator('[data-renderer="fallback"]').waitFor();
  assert.equal(await page.locator('.gp-reading').textContent(), '40 cm');
  assert.ok(await page.locator('.gp-water').isVisible());
  await page.evaluate(() => view.render(null));
  assert.equal(await page.locator('.gp-water').isHidden(), true);
  await page.evaluate(() => view.dispose());
  assert.equal(await page.locator('[data-guardian-person]').count(), 0);
  assert.deepEqual(errors, []);
});

test('the operator inset shows the whole elder at 150 and 214 CSS px, with motion only when enabled', async t => {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: ['--enable-unsafe-swiftshader'], headless: true });
  t.after(() => browser.close());
  const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL('../guardian-person.js', import.meta.url))],
    bundle: true, format: 'iife', globalName: 'PersonModule', write: false });
  const page = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  await page.setContent('<main style="width:150px"></main>');
  await page.evaluate(() => {
    // Inspect the actual WebGL pixels after a frame has been composited.
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, options) {
      return getContext.call(this, type, type === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options);
    };
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.evaluate(() => {
    const container = document.querySelector('main');
    window.scene = PersonModule.mountGuardianPerson(container, { compact: true, quality: 'high' });
    window.show = (depthCm, overrides = {}) => scene.render({ location: { site_id:'a', label:'등록 지점', point:{lat:0,lon:0} },
      time:'2026-11-27T08:50:00Z', mode:'fixture', quality:'estimated', depthCm, rangeCm:null, reason:null, ...overrides });
    show(40);
    window.pixels = () => {
      const canvas = container.querySelector('canvas'), gl = canvas.getContext('webgl2');
      const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
      const rgba = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      let minX = width, minY = height, maxX = -1, maxY = -1, hash = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3] < 180) continue;
        const x = i / 4 % width, y = Math.floor(i / 4 / width);
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        hash = Math.imul(hash ^ i ^ (rgba[i] << 8) ^ rgba[i + 1], 0x01000193);
      }
      return { minX, minY, maxX, maxY, width, height, hash, dpr: width / canvas.clientWidth };
    };
  });
  await page.locator('[data-renderer="webgl"]').waitFor();
  // ResizeObserver and the next paint must both see the new card width.
  for (const width of [150, 214]) {
    await page.evaluate(w => { document.querySelector('main').style.width = w + 'px'; }, width);
    await page.waitForFunction(() => {
      const canvas = document.querySelector('canvas');
      return canvas.width === canvas.clientWidth * devicePixelRatio;
    });
    for (const depth of [0, 10, 40]) {
      const shot = await page.evaluate(d => { show(d); return pixels(); }, depth);
      assert.ok(shot.minX > 1 && shot.maxX < shot.width - 2);
      assert.ok(Math.abs(shot.minY - shot.height * 0.1) <= 2);
      assert.ok(shot.maxY < shot.height - 2 && (shot.maxY - shot.minY) / shot.dpr > 112);
      assert.equal(await page.locator('.gp-reading').textContent(), depth + ' cm');
    }
    assert.ok(await page.locator('[data-guardian-person]').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  const still = await page.evaluate(() => pixels().hash);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(hash => pixels().hash !== hash, still);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(hash => pixels().hash === hash, still);
  const card = page.locator('[data-guardian-person]');
  await page.evaluate(() => show(72, { inspection:true, mode:'live',
    location:{site_id:'a',label:'탐색 지점 · 도로',point:{lat:0,lon:0}} }));
  assert.equal(await card.getAttribute('aria-label'), '탐색 지점의 인물과 수심');
  assert.equal(await card.getAttribute('data-location'), 'explored');
  assert.equal(await page.locator('.gp-summary').innerText(), '72 cm');
  assert.equal(await card.getAttribute('data-pose'), 'cane-support');
  assert.equal(await card.getAttribute('data-motion'), 'hold');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.waitForFunction(() => document.querySelector('[data-motion="support"]')?.dataset.rigLeanDeg < -10);
  await page.waitForFunction(() => document.querySelector('[data-motion="recover"]')?.dataset.rigHipXCm < 5.5);
  await page.evaluate(() => show(null, { quality:'range_only',rangeCm:[80,120] }));
  assert.equal(await page.locator('.gp-reading').textContent(), '80–120 cm');
  assert.equal(await card.getAttribute('data-pose'), 'range');
  assert.equal(await card.getAttribute('data-motion'), 'hold');
  assert.ok(await page.locator('.gp-water[data-kind="range_only"]').isVisible());
  await page.evaluate(() => show(null, { quality:'unavailable',reason:'지점 수심 미산출' }));
  assert.equal(await card.getAttribute('data-pose'), 'unavailable');
  assert.equal(await card.getAttribute('data-motion'), 'hold');
  assert.equal(await page.locator('.gp-water').isVisible(), false);
  assert.equal(await page.locator('.gp-summary').innerText(), '수심 자료 없음');
  for (const [surface, label] of [['ocean','바다'],['coast','해안 경계']]) {
    await page.evaluate(kind => show(null, {quality:'unavailable',inspection:true,inspectionSurface:kind}), surface);
    assert.equal(await page.locator('.gp-reading').textContent(), label);
    assert.equal(await page.locator('.gp-reading').getAttribute('aria-description'), '육상 침수심 비대상');
    assert.equal(await page.locator('.gp-water').isVisible(), false);
  }
  await page.evaluate(() => show(null, {quality:'unavailable',reason:'거제 합성 수심 미산출'}));
  assert.equal(await page.locator('.gp-reading').textContent(), '수심 자료 없음');
  assert.equal(await page.locator('.gp-reading').getAttribute('aria-description'), null);
  await page.evaluate(() => show(0));
  assert.equal(await card.getAttribute('data-location'), 'registered');
  assert.equal(await card.getAttribute('aria-label'), '등록 지점의 인물과 수심');
  assert.equal(await card.getAttribute('data-pose'), 'dry');
  assert.equal(await card.getAttribute('data-rig-lean-deg'), '0.0');
  await page.evaluate(() => scene.dispose());
});
