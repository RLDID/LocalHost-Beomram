import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Box3, Vector3 } from 'three';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createAdultMaleModel } from '../guardian-person-adult.js';
import { articulationAt, motionCycle } from '../guardian-person-motion.js';

test('the adult bends his knees, arms and face with both soles fixed and no stick', () => {
  for (const low of [false, true]) {
    const model = createAdultMaleModel(low);
    const bone = name => model.root.getObjectByName(name);
    const feet = () => ['LeftShoe','RightShoe'].map(name => bone(name).getWorldPosition(new Vector3()));
    const dry = feet();
    assert.equal(bone('WalkingStick'), undefined);
    const box = object => new Box3().setFromObject(object, true);
    assert.deepEqual([box(model.root).min.y,box(model.root).max.y], [0,170]);
    assert.equal(box(bone('Head')).max.y - box(bone('Head')).min.y, 23);
    let draws = 0, tris = 0;
    model.root.traverse(part => {
      if (part.isMesh) { draws++; tris += part.geometry.index.count/3; }
    });
    assert.ok(draws <= 20 && tris < (low ? 7000 : 20000));
    function read(cm, phase = 0) {
      const { shift, glance } = motionCycle(phase);
      const rig = model.pose(articulationAt(cm, 'adult-male'), shift, glance);
      assert.deepEqual(feet(), dry);
      assert.equal(box(model.root).min.y, 0);
      return { ...rig, arm:bone('RightElbow').rotation.x, brow:bone('LeftBrow').rotation.z };
    }
    const rest = read(0);
    assert.ok(read(10, 0.3).headPitch - read(10).headPitch > 18);
    const medium = read(40, 0.55), high = read(72, 0.55);
    assert.ok(high.hipX > medium.hipX + 3 && high.lean < medium.lean - 5);
    assert.ok(high.hipX > read(72, 0.98).hipX + 5);
    assert.ok(read(170).arm < read(105).arm - 0.4);
    assert.ok(high.brow > rest.brow);
    assert.deepEqual(read(0), rest);
    model.dispose();
  }
});

test('family slot switches person and height in one WebGL context with a calibrated waterline', async t => {
  const browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true,
    args:['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const bundle = await build({entryPoints:[fileURLToPath(new URL('../guardian-person.js',import.meta.url))],
    bundle:true,format:'iife',globalName:'Person',write:false});
  const page = await browser.newPage({viewport:{width:390,height:720},deviceScaleFactor:2,reducedMotion:'reduce'});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent('<main style="width:95px;height:145px"></main>');
  await page.evaluate(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, options) {
      return get.call(this,type,type === 'webgl2' ? {...options,preserveDrawingBuffer:true} : options);
    };
  });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(() => {
    const host = document.querySelector('main');
    window.mount = quality => Person.mountGuardianPerson(host,{compact:true,minimal:true,quality});
    window.view = mount('high');
    window.show = values => view.render({location:{site_id:'home',label:'어머니 댁',point:null},time:null,
      mode:'fixture',quality:'estimated',depthCm:0,rangeCm:null,reason:null,...values});
    show({person:'adult-male',heightCm:80});
    window.inspect = () => {
      const card = host.querySelector('[data-guardian-person]'), canvas = card.querySelector('canvas');
      const rect = canvas.getBoundingClientRect(), gl = canvas.getContext('webgl2');
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, pixels = new Uint8Array(w*h*4);
      gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      let lo = h, hi = -1, left = w, right = -1, blue = 0;
      for (let i = 0; i < pixels.length; i+=4) {
        if (pixels[i+3] < 160) continue;
        const y = Math.floor(i/4/w), x = i/4 % w;
        lo=Math.min(lo,y); hi=Math.max(hi,y); left=Math.min(left,x); right=Math.max(right,x);
        if (pixels[i+2] > pixels[i] * 1.5 && pixels[i+1] > pixels[i] * 1.2) blue++;
      }
      const [start,end] = [...card.querySelectorAll('.gp-tick')].filter(el => el.textContent);
      const centre = el => { const r = el.getBoundingClientRect(); return r.y + r.height/2; };
      const cm = y => (centre(start)-y)/(centre(start)-centre(end))*Number(end.textContent);
      const water = card.querySelector('.gp-water'), line = water.getBoundingClientRect();
      return { footCm:cm(rect.bottom-(lo+0.5)*rect.height/h), crownCm:cm(rect.bottom-(hi+0.5)*rect.height/h),
        inBounds:left>0 && right<w-1 && hi<h-1, blue, topCm:cm(line.top), bottomCm:cm(line.bottom),
        color:water.style.getPropertyValue('--gp-line'), lowColor:water.style.getPropertyValue('--gp-lower-line'),
        avatar:card.dataset.avatar, height:card.dataset.heightCm, rig:card.dataset.pose,
        fits:card.scrollWidth<=card.clientWidth && card.scrollHeight<=card.clientHeight+1,
        bodyFraction:(hi-lo+1)/h*rect.height/card.getBoundingClientRect().height,
        context:canvas === window.firstCanvas && gl === window.firstGL };
    };
  });
  const card = page.locator('[data-guardian-person]');
  await page.locator('[data-renderer="webgl"]').waitFor();
  await page.evaluate(() => { window.firstCanvas = document.querySelector('canvas'); window.firstGL = firstCanvas.getContext('webgl2'); });
  const show = values => page.evaluate(values => { window.show(values); return window.inspect(); }, values);
  for (const [width,height] of [[95,145],[152,210]]) {
    await page.evaluate(([w,h]) => Object.assign(document.querySelector('main').style,{width:w+'px',height:h+'px'}),[width,height]);
    for (const [person,avatar] of [['adult-male','adult-male'],['grandmother','elderly-female']]) {
      for (const heightCm of [80,170,220]) {
        const dry = await show({person,heightCm});
        assert.equal(dry.avatar,avatar);
        assert.equal(dry.height,String(heightCm));
        assert.ok(dry.fits && dry.context && dry.inBounds);
        assert.ok(Math.abs(dry.crownCm-heightCm) < 2.5 && Math.abs(dry.footCm)<1.5);
        assert.ok(Math.abs(dry.topCm) < 0.2 && Math.abs(dry.bottomCm) < 0.2);
        if (person === 'adult-male') assert.ok(dry.blue>100);
        const wet = await show({person,heightCm,depthCm:40});
        assert.ok(wet.context && wet.inBounds && Math.abs(wet.topCm-40)<0.25);
        assert.equal(wet.color, '#226ab7');
      }
    }
  }
  const deep = await show({person:'adult-male',heightCm:80,depthCm:225});
  assert.ok(deep.topCm > deep.crownCm && Math.abs(deep.topCm-225)<0.25);
  assert.equal(deep.rig,'high-brace');
  const range = await show({person:'adult-male',heightCm:173.5,quality:'range_only',depthCm:null,rangeCm:[10,120]});
  assert.equal(range.height,'173.5');
  assert.ok(Math.abs(range.bottomCm-10)<0.25 && Math.abs(range.topCm-120)<0.25);
  assert.equal(range.color,'#153e82'); assert.equal(range.lowColor,'#87c9fa');
  assert.equal(range.rig,'range');
  assert.equal(await card.getAttribute('data-motion'),'hold');
  const male = await show({person:'adult-male',heightCm:170,depthCm:72});
  assert.equal(male.rig,'wide-stance');
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.waitForFunction(() => document.querySelector('[data-motion="shift"]')?.dataset.rigLeanDeg < -5);
  await page.waitForFunction(() => document.querySelector('[data-motion="recover"]'));
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.equal((await show({})).avatar,'elderly-female');
  for (const [surface, label] of [['ocean','바다'],['coast','해안 경계']]) {
    await page.evaluate(surface => show({quality:'unavailable',depthCm:null,inspectionSurface:surface}),surface);
    assert.equal(await card.locator('.gp-reading').innerText(),label);
    assert.equal(await card.locator('.gp-water').isVisible(),false);
    assert.equal(await card.locator('.gp-reading').getAttribute('aria-description'),'육상 침수심 비대상');
  }
  const crossing={quality:'unavailable',depthCm:null,referenceZero:true,mode:'live',
    location:{site_id:'haeundae-hotel',label:'호텔 앞 횡단보도'},reason:'현재 날씨에서는 침수 수심을 제공하지 않습니다.'};
  const reference=await show(crossing);
  assert.ok(reference.inBounds && reference.fits && reference.bodyFraction>.8);
  assert.equal(await card.getAttribute('data-quality'),'unavailable');
  assert.equal(await card.getAttribute('data-pose'),'unavailable');
  assert.ok(await card.getByRole('img',{name:/기준 0cm/}).isVisible());
  assert.equal(await card.locator('.gp-baseline .gp-reading').innerText(),'기준 0cm');
  assert.equal(await card.locator('.gp-water').isVisible(),false);
  assert.ok(await card.locator('.gp-summary').isHidden());
  assert.doesNotMatch(await card.innerText(),/횡단보도|현재 날씨/);
  assert.ok(await card.evaluate(el=>{
    const zeroTick=el.querySelector('.gp-tick').getBoundingClientRect();
    const floor=el.querySelector('.gp-baseline').getBoundingClientRect();
    return Math.abs(floor.bottom-(zeroTick.y+zeroTick.height/2))<1;
  }));
  for (const [quality,depthCm,rangeCm,text] of [['estimated',0,null,'0 cm'],['range_only',null,[10,40],'10–40 cm']]) {
    await show({...crossing,quality,depthCm,rangeCm});
    assert.equal(await card.locator('.gp-summary .gp-reading').innerText(),text);
    assert.ok(await card.locator('.gp-baseline').isHidden());
    assert.equal(await card.locator('.gp-water').evaluate(el=>el.hidden),false);
  }
  await page.evaluate(() => firstGL.getExtension('WEBGL_lose_context').loseContext());
  await page.locator('[data-renderer="fallback"]').waitFor();
  await page.evaluate(frame=>window.show(frame),crossing);
  assert.ok(await card.locator('.gp-baseline').isVisible());
  assert.ok(await card.locator('.gp-water').isHidden());
  await page.evaluate(() => show({person:'adult-male',heightCm:220,quality:'unavailable',depthCm:null,reason:'등록 지점 수심 미산출'}));
  assert.equal(await card.locator('.gp-summary').innerText(),'수심 자료 없음');
  assert.equal(await card.locator('.gp-silhouette .gp-adult').isVisible(),true);
  assert.equal(await card.locator('.gp-silhouette .gp-elder').isVisible(),false);
  assert.equal(await card.getAttribute('data-height-cm'),'220');
  const fallbackHeight=await card.evaluate(el=>{
    const [zero,step]=[...el.querySelectorAll('.gp-tick')].filter(tick=>tick.textContent);
    const centre=tick=>{const rect=tick.getBoundingClientRect();return rect.y+rect.height/2;};
    const cmPerPx=Number(step.textContent)/(centre(zero)-centre(step));
    const figure=el.querySelector('.gp-silhouette').getBoundingClientRect();
    return {footCm:(centre(zero)-figure.bottom)*cmPerPx,crownCm:(centre(zero)-figure.top)*cmPerPx};
  });
  assert.ok(Math.abs(fallbackHeight.footCm)<.2 && Math.abs(fallbackHeight.crownCm-220)<.5);
  await page.evaluate(() => show({person:'adult-male',heightCm:80,depthCm:10}));
  assert.equal(await card.locator('.gp-reading').innerText(),'10 cm');
  assert.ok(await card.locator('.gp-water').isVisible());
  await page.evaluate(() => { view.dispose(); window.view=mount('low'); show({person:'adult-male',heightCm:170,depthCm:72}); });
  await page.locator('[data-renderer="webgl"]').waitFor();
  // Reduced motion still applies when a new low-polygon renderer is mounted.
  assert.equal(await card.getAttribute('data-motion'),'hold');
  assert.equal(await card.locator('canvas').evaluate(el => el.width/el.clientWidth),1);
  await page.evaluate(() => view.dispose());
  assert.equal(await card.count(),0);
  assert.deepEqual(errors,[]);
});
