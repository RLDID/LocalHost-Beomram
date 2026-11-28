import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { checkMobileInset } from './mobile-inset.mjs';

test('operator controls and depth fit the requested phone portrait and full desktop inset', async t => {
  const { sites, danger: risk } = JSON.parse(await readFile(new URL('../examples/guardian/scenario.json',import.meta.url)));
  const state = { demo_id:risk.frame_key.demo_id, revision:1, environment_mode:'scenario',
    ward_location:sites[0], risk, environment:{ site_id:sites[0].site_id, data_mode:'fixture',
      simulated_at:risk.frame_key.valid_at, rain_mm:120 } };
  const bundle = await build({entryPoints:[fileURLToPath(new URL('../operator-world.js',import.meta.url))],
    bundle:true, format:'iife', globalName:'Operator', write:false});
  const geometry = await readFile(new URL('../../web/public/operator-world/haeundae.json',import.meta.url));
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',args:['--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  for (const renderer of ['webgl','flat']) await t.test(renderer, async () => {
    const page = await browser.newPage({reducedMotion:'reduce'});
    const device = await page.context().newCDPSession(page);
    await page.addInitScript(mode => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type,options) {
        if (type.includes('webgl') && mode === 'flat') return null;
        // Measure the pixels after the browser composites the completed frame.
        return get.call(this,type,type === 'webgl2' ? {...options,preserveDrawingBuffer:true} : options);
      };
    },renderer);
    await page.route('http://demo.test/', route =>
      route.fulfill({contentType:'text/html',body:'<style>*{box-sizing:border-box}body{margin:0}#slot{position:relative;height:100dvh}main{position:absolute;inset:0}aside{position:absolute;top:6px;right:6px;width:119px}</style><section id="slot"><main></main><aside></aside></section>'}));
    await page.route('http://demo.test/operator-world/haeundae.json', route =>
      route.fulfill({contentType:'application/json',body:geometry}));
    await page.goto('http://demo.test/');
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.evaluate(s => {
      const view = Operator.mountOperatorWorld({map:document.querySelector('main'),person:document.querySelector('aside'),quality:'low',creditsPlacement:'page'});
      view.setState(s);
    },state);
    await page.locator(`[data-operator-renderer="${renderer}"]`).waitFor();
    const details = page.locator('summary');
    const screens = [
      [320,300,true], [375,360,true], [430,360,true], [820,360,true],
      [1366,768,true], [1000,600,false]
    ];
    for (const [width,height,touch] of screens) {
      await device.send('Emulation.setTouchEmulationEnabled',{enabled:touch});
      await page.setViewportSize({width,height});
      if (!await details.evaluate(node => node.parentElement.open)) await details.click();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const layout = await page.evaluate(() => {
        const viewport = document.querySelector('[data-operator-renderer]').firstElementChild.getBoundingClientRect();
        const inset = document.querySelector('aside').getBoundingClientRect();
        const figure = document.querySelector('.gp-stage').getBoundingClientRect();
        const canvas = document.querySelector('.gp-model canvas');
        let bodyHeight;
        if (canvas.hidden) {
          bodyHeight = document.querySelector('.gp-silhouette').getBoundingClientRect().height;
        } else {
          const gl = canvas.getContext('webgl2'), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w*h*4);
          gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          let bottom = h, top = -1;
          for (let i = 3; i < pixels.length; i += 4) {
            if (pixels[i] < 160) continue;
            const y = Math.floor(i/4/w);
            bottom = Math.min(bottom,y);
            top = Math.max(top,y);
          }
          bodyHeight = (top-bottom+1)*canvas.getBoundingClientRect().height/h;
        }
        const overlaps = [...document.querySelectorAll('main button, main summary, main a, main [aria-label="침수 구역 범례"], main [role="img"]')]
          .filter(node => {
            const r = node.getBoundingClientRect();
            return r.width && r.height && r.left < inset.right && r.right > inset.left && r.top < inset.bottom && r.bottom > inset.top;
          }).map(node => node.getAttribute('aria-label') || node.textContent);
        return {width:inset.width, height:inset.height, top:inset.top-viewport.top, right:viewport.right-inset.right,
          bottom:viewport.bottom-inset.bottom, mapWidth:viewport.width,
          coarse:matchMedia('(pointer: coarse)').matches, stage:figure.height, bodyHeight, overlaps};
      });
      assert.equal(layout.coarse,touch,`${width}×${height} pointer emulation`);
      assert.ok(Math.abs(layout.mapWidth-width)<1,'the map fills the emulated screen');
      assert.deepEqual(layout.overlaps,[],renderer + ' ' + width);
      assert.ok(layout.top>=0 && Math.abs(layout.bottom-6)<1 && Math.abs(layout.right-6)<1,JSON.stringify(layout));
      if (width <= 430 || width === 820) {
        const phone = await checkMobileInset(page,'#slot','aside');
        assert.equal(phone.text, '40 cm');
        assert.ok(layout.bodyHeight >= .65 * layout.stage, JSON.stringify(layout));
        t.diagnostic(`${renderer} ${width}×${height}: ${phone.width.toFixed(1)}×${phone.height.toFixed(1)}px, ${(phone.areaFraction*100).toFixed(1)}% inset`);
      } else {
        assert.ok(Math.abs(layout.width-208)<1 && Math.abs(layout.height-290)<1, JSON.stringify(layout));
        assert.ok(layout.stage>=.84*layout.height && layout.bodyHeight>=110, JSON.stringify(layout));
        t.diagnostic(`${renderer} ${width}×${height} coarse=${layout.coarse}: ${layout.width}×${layout.height}px inset`);
      }
      assert.ok(layout.bodyHeight > 0 && layout.bodyHeight <= layout.stage, JSON.stringify(layout));
    }
    await page.close();
  });
});
