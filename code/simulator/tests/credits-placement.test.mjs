import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { operatorCredits } from '@beomram/flood-scene/map-credits';
import { operatorCredits as legacyCredits, operatorRegistration, operatorSite } from '../operator-world-data.js';

const bundle = await build({
  stdin: {
    contents: "export { mountFamilyScene } from './family-scene.js'; export { mountOperatorWorld } from './operator-world.js';",
    resolveDir: fileURLToPath(new URL('..', import.meta.url))
  },
  bundle:true, format:'iife', globalName:'Views', write:false
});
const geometry = await readFile(new URL('../../web/public/operator-world/haeundae.json', import.meta.url),'utf8');
const input = { demo_id:'credits', revision:1, environment_mode:'current',
  ward_location:{site_id:operatorSite, label:'등록 지점', point:operatorRegistration} };

test('page credits stay external through delayed geometry, flat fallback and reopening both map views', async t => {
  assert.equal(operatorCredits, legacyCredits);
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true,
    args:['--enable-unsafe-swiftshader']});
  t.after(() => browser.close());
  for (const renderer of ['webgl','flat']) {
    for (const placement of [undefined,'page']) {
      const page = await browser.newPage({reducedMotion:'reduce'});
      try {
        if (renderer === 'flat') await page.addInitScript(() => {
          const get = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function(kind,...args) {
            return kind.includes('webgl') ? null : get.call(this,kind,...args);
          };
        });
        const ready = Promise.withResolvers();
        await page.route('http://credits.test/**', async route => {
          if (new URL(route.request().url()).pathname === '/') return route.fulfill({contentType:'text/html',
            body:'<main style="width:600px;height:400px"></main><aside style="width:350px;height:180px"></aside>'});
          await ready.promise;
          if (renderer === 'flat') return route.fulfill({status:404,body:''});
          return route.fulfill({contentType:'application/json',body:geometry});
        });
        await page.goto('http://credits.test/');
        await page.addScriptTag({content:bundle.outputFiles[0].text});
        await page.evaluate(({placement,input}) => {
          const options = placement ? {creditsPlacement:placement} : {};
          window.operator = Views.mountOperatorWorld({map:document.querySelector('main'),...options});
          window.family = Views.mountFamilyScene(document.querySelector('aside'),options);
          operator.setState(input);
          family.setState(input);
        }, {placement,input});
        const family = page.locator('aside'), operator = page.locator('main');
        const readyViews = () => Promise.all([
          operator.locator('[data-operator-renderer="'+renderer+'"]').waitFor(),
          family.locator('[data-map="'+renderer+'"]').waitFor()
        ]);
        const credits = async () => {
          for (const host of [operator,family]) {
            const links = host.locator('a[href]');
            if (placement === 'page') assert.equal(await links.count(),0);
            else assert.deepEqual(await links.evaluateAll(nodes => nodes.map(node =>
              [node.textContent,node.href,...(node.title ? [node.title] : [])])),operatorCredits);
          }
        };
        for (const host of [operator,family]) assert.equal(await host.getByRole('link').count(),0);
        ready.resolve();
        await readyViews();
        await credits();
        if (placement === 'page') {
          const strip = operator.getByRole('status',{name:'도시 지도 상태'});
          if (renderer === 'flat') assert.match(await strip.innerText(), /평면 지도/);
          else assert.equal(await strip.evaluate(node => node.parentElement.getBoundingClientRect().height),0);
        } else for (const host of [operator,family]) assert.equal(await host.getByRole('link').count(),operatorCredits.length);
        await page.evaluate(site => { family.setActive(false); operator.selectLocation(site); }, operatorSite);
        for (const host of [operator,family]) assert.equal(await host.getByRole('link').count(),0);
        await page.evaluate(state => { family.setActive(true); operator.setState({...state,revision:2}); }, input);
        await readyViews();
        await credits();
        await page.evaluate(() => { family.dispose(); operator.dispose(); });
      } finally { await page.close(); }
    }
  }
});
