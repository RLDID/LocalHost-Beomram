import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

test('a map without a portrait labels fixture data and removes its label on live, clear and dispose', async t => {
  const bundle = await build({ entryPoints:[fileURLToPath(new URL('../guardian-scene.js', import.meta.url))],
    bundle:true, format:'iife', globalName:'Guardian', write:false });
  const browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setContent('<main style="width:360px;height:300px"></main>');
  await page.addScriptTag({ content:bundle.outputFiles[0].text });
  await page.evaluate(() => {
    const point = { lat:1, lon:1 };
    const view = window.view = Guardian.mountGuardianScene({
      map:document.querySelector('main'), project:() => ({x:160,y:140})
    });
    let revision = 0;
    window.changeMode = mode => view.setState({
      demo_id:'map-only', revision:++revision, environment_mode:'scenario', ward_location:{ site_id:'site', label:'등록 지점', point },
      environment:{ site_id:'site', data_mode:mode, simulated_at:'2026-11-27T08:50:00Z' },
      risk:{ quality:'estimated', depth_cm:40, depth_range_cm:null,
        frame_key:{ demo_id:'map-only', site_id:'site', scenario_id:'scenario', run_id:'run', valid_at:'2026-11-27T08:50:00Z', frame_revision:revision },
        extent:{ type:'FeatureCollection', features:[] } }
    });
  });
  const label = page.getByText('침수 상황 예시', { exact:true });
  assert.equal(await page.locator('[data-guardian-person]').count(), 0);
  assert.equal(await label.isVisible(), false);
  assert.ok(await page.evaluate(() => changeMode('fixture')));
  assert.ok(await label.isVisible(), 'fixture must be visible on the map alone');
  assert.ok(await page.getByText('40 cm', { exact:true }).isVisible());
  assert.ok(await page.evaluate(() => changeMode('live')));
  assert.equal(await label.isVisible(), false);
  assert.ok(await page.getByText('40 cm', { exact:true }).isVisible());
  await page.evaluate(() => changeMode('fixture'));
  assert.ok(await label.isVisible());
  await page.evaluate(() => view.selectLocation('site')); // Clears the overlay until the next frame.
  assert.equal(await label.isVisible(), false);
  await page.evaluate(() => changeMode('fixture'));
  assert.ok(await label.isVisible());
  await page.evaluate(() => view.dispose());
  assert.equal(await label.count(), 0);
  assert.equal(await page.locator('main > *').count(), 0);
});
