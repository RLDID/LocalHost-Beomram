import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createDistrictDepthField } from '../district-depth-field.js';
import { createDistrictLayer } from '../operator-district-layer.js';
import { districtDepthBands } from '../operator-district-palette.js';
import { createTerrainSurface } from '../terrain-surface.js';

test('the district mesh agrees with sampled city depths, source holes, dry upland and sea on the rendered DEM', async t => {
  const read = path => readFile(new URL(path, import.meta.url), 'utf8').then(JSON.parse);
  const [geometry, example] = await Promise.all([
    read('../../web/public/operator-world/haeundae.json'), read('../../../data/examples/guardian-demo.json')
  ]);
  const raw = example.danger_frame;
  const location = example.site_presets.find(site => site.site_id === raw.frame_key.site_id);
  const origin = location.point;
  const frame = { mode: 'fixture', location, key: raw.frame_key, quality: raw.quality,
    depthCm: raw.depth_cm, rangeCm: null, extent: raw.extent };
  const engine = createDistrictDepthField(geometry, origin);
  const surface = createTerrainSurface({ grid: geometry.terrain, coast: geometry.coast, origin });
  const group = new THREE.Group(), layer = createDistrictLayer(group);
  t.after(() => { layer.dispose(); surface.dispose(); });
  const field = engine.forFrame(frame), mesh = group.children[0];
  layer.update(field, surface);
  assert.ok(mesh.visible && mesh.geometry.drawRange.count > 0);
  assert.equal(mesh.material.depthTest, true);
  assert.equal(mesh.material.depthWrite, false);
  assert.equal(mesh.material.forceSinglePass, true);
  assert.ok(mesh.renderOrder > 1.4 && mesh.renderOrder < 20);
  mesh.updateMatrixWorld(true);
  const pos = mesh.geometry.getAttribute('position'), depth = mesh.geometry.getAttribute('depthCm');
  for (const [lon, lat, kind] of [
    [129.16751,35.16066,'wet'], [129.16629,35.16054,'wet'], [129.16615,35.16163,'wet'],
    [129.1742,35.166,'dry'], [129.16,35.1515,'sea'], [129.16736,35.16094,'source']
  ]) {
    const { x, z } = surface.project(lon, lat);
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 1000, z), new THREE.Vector3(0,-1,0));
    const hit = ray.intersectObject(mesh, false)[0];
    const sampled = field.sample({ lon, lat });
    if (kind === 'wet') {
      assert.ok(hit && sampled > 0);
      const { a, b, c } = hit.face;
      const corners = [a, b, c].map(i => new THREE.Vector3().fromBufferAttribute(pos, i));
      const w = THREE.Triangle.getBarycoord(hit.point, ...corners, new THREE.Vector3());
      const cm = w.x * depth.getX(a) + w.y * depth.getX(b) + w.z * depth.getX(c);
      assert.ok(Math.abs(cm - sampled) < 0.1, `geometric ${cm} cm / field ${sampled} cm`);
      assert.ok(Math.abs(hit.point.y - (surface.groundYAtWorld(x,z) + cm / 100)) < 0.006);
    } else {
      assert.equal(hit, undefined, kind);
      assert.equal(sampled, kind === 'dry' ? 0 : null, kind);
    }
  }
  const version = pos.version;
  const same = engine.forFrame({ ...frame, time: '2026-11-27T15:00:00Z' });
  assert.equal(same, field);
  layer.update(same, surface);
  assert.equal(pos.version, version);
  layer.update(engine.forFrame({ ...frame, quality: 'unavailable' }), surface);
  assert.equal(mesh.visible, false);
  assert.equal(mesh.geometry.drawRange.count, 0);
  layer.dispose(); layer.update(field, surface);
  assert.equal(group.children.length, 0);
});

test('WebGL and the keyless 2D map paint identical wet/color boundaries at DPR 2 and keep roofs in front', async t => {
  const imports = `export * as three from 'three';
    export {createDistrictLayer} from './operator-district-layer.js';
    export {createDistrictFlatLayer} from './operator-district-flat.js';
    export {createTerrainSurface} from './terrain-surface.js';`;
  const bundle = await build({ stdin:{ contents: imports, resolveDir:fileURLToPath(new URL('../', import.meta.url)) },
    format:'iife', globalName:'District', bundle:true, write:false });
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', headless: true,
    args:['--enable-unsafe-swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 500 }, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const report = await page.evaluate(() => {
    const { three:T, createDistrictLayer, createDistrictFlatLayer } = District;
    const metreDegree = Math.PI * 6378137 / 180;
    const pixel = (x,z) => ({ x:64+x*4, y:64+z*4 });
    const project = p => pixel(p.lon*metreDegree, -p.lat*metreDegree);
    const surface = { project:(lon,lat) => ({ x:lon*metreDegree, z:-lat*metreDegree }),
      groundYAtWorld:(x,z) => 1.3+x*.015-z*.02 };
    const vertices = [];
    function add(x,z) { vertices.push(x/metreDegree,-z/metreDegree,101.3+x*.015-z*.02,5+(x+12)*4); }
    for (const [x0,x1] of [[-12,-2],[2,12]]) {
      for (const [x,z] of [[x0,-10],[x1,-10],[x0,10],[x0,10],[x1,-10],[x1,10]]) add(x,z);
    }
    const field={ triangles:Float64Array.from(vertices) };
    const renderer=new T.WebGLRenderer({ alpha:false, preserveDrawingBuffer:true });
    renderer.setPixelRatio(2); renderer.setSize(128,128); renderer.setClearColor(0xffffff);
    const main=document.querySelector('main'); main.append(renderer.domElement);
    const scene=new T.Scene(), camera=new T.OrthographicCamera(-16,16,16,-16,.1,120);
    camera.position.y=52; camera.up.set(0,0,-1); camera.lookAt(0,0,0);
    const layer=createDistrictLayer(scene); layer.update(field,surface);
    const roofColor='#65727b';
    const roof=new T.Mesh(new T.BoxGeometry(4,8,4),new T.MeshBasicMaterial({ color:roofColor,toneMapped:false }));
    roof.position.set(7,4,5); scene.add(roof);
    renderer.render(scene,camera);
    const calls=renderer.info.render.calls, gpu=renderer.getContext();
    const flatCanvas=document.createElement('canvas');
    flatCanvas.width=flatCanvas.height=256; main.append(flatCanvas);
    const ctx=flatCanvas.getContext('2d',{willReadFrequently:true});
    ctx.setTransform(2,0,0,2,0,0);
    const flat=createDistrictFlatLayer(); flat.update(field);
    const paths=[], fill=ctx.fill.bind(ctx);
    ctx.fill=function(path){ paths.push(path); fill(path); };
    const redraw = (dx=0) => {
      ctx.fillStyle='#fff'; ctx.fillRect(0,0,128,128);
      flat.paint(ctx,p=>{ const xy=project(p); return { x:xy.x+dx,y:xy.y }; });
      ctx.fillStyle=roofColor; ctx.fillRect(84+dx,76,16,16);
    };
    redraw(); const firstPaths=[...paths]; paths.length=0;
    flat.update(field); redraw();
    const reused=firstPaths.length===paths.length && firstPaths.every((p,i)=>p===paths[i]);
    function read(x,z) {
      const p=pixel(x,z), gx=Math.floor(p.x*2), gy=Math.floor(p.y*2);
      const rgba=new Uint8Array(4);
      gpu.readPixels(gx,255-gy,1,1,gpu.RGBA,gpu.UNSIGNED_BYTE,rgba);
      return { webgl:[...rgba].slice(0,3), flat:[...ctx.getImageData(gx,gy,1,1).data].slice(0,3) };
    }
    const samples=[[-10.5,0],[-7,0],[-2.6,0],[9,0],[0,0],[14,0],[7,5]].map(([x,z])=>read(x,z));
    redraw(8);
    const moved=Array.from(ctx.getImageData(2*(64+9*4+8),128,1,1).data).slice(0,3);
    flat.clear(); redraw();
    const cleared=Array.from(ctx.getImageData(2*(64+9*4),128,1,1).data).slice(0,3);
    flat.dispose(); layer.dispose(); roof.geometry.dispose(); roof.material.dispose();

    // At a city-wide oblique view the sand's polygon offset used to hide a shallow flood.
    const edge=100/metreDegree;
    const beach=District.createTerrainSurface({origin:{lon:0,lat:0},
      grid:{bounds:[-edge,-edge,edge,edge],columns:2,rows:2,elevationsM:[0,0,0,0]},
      coast:{features:[{properties:{kind:'beach'},geometry:{type:'Polygon',
        coordinates:[[[-edge,-edge],[edge,-edge],[edge,edge],[-edge,edge],[-edge,-edge]]]}}]}});
    const coast=new T.Scene(), view=new T.PerspectiveCamera(43,1,.55,4800);
    view.position.set(0,275,-450); view.lookAt(0,0,0);
    coast.add(beach.group,new T.AmbientLight(0xffffff,2));
    const shoreWater=createDistrictLayer(coast);
    function centrePixel() {
      renderer.render(coast,view);
      const rgb=new Uint8Array(4);
      gpu.readPixels(128,128,1,1,gpu.RGBA,gpu.UNSIGNED_BYTE,rgb);
      return [...rgb].slice(0,3);
    }
    const sand=centrePixel(), shallow=[];
    for(const [x,z] of [[-30,-30],[30,-30],[-30,30],[-30,30],[30,-30],[30,30]])
      shallow.push(x/metreDegree,-z/metreDegree,0,40);
    shoreWater.update({triangles:Float64Array.from(shallow)},beach);
    const floodedSand=centrePixel();
    shoreWater.dispose(); beach.dispose(); renderer.dispose();
    return { samples, reused, paths:firstPaths.length, calls, moved, cleared, sand, floodedSand };
  });
  assert.deepEqual(errors, []);
  const expected = districtDepthBands.map(({ color, opacity }) =>
    [1,3,5].map(offset => Math.round(parseInt(color.slice(offset,offset+2),16)*opacity + 255*(1-opacity))));
  expected.push([255,255,255], [255,255,255], [101,114,123]);
  for (let i=0;i<expected.length;i++) {
    for (const mode of ['webgl','flat']) {
      const rgb=report.samples[i][mode];
      assert.ok(rgb.every((n,j)=>Math.abs(n-expected[i][j])<=2), `${mode} ${i}: ${rgb} vs ${expected[i]}`);
    }
  }
  assert.equal(report.calls,2); // district + opaque building
  assert.equal(report.paths,4); assert.equal(report.reused,true);
  assert.deepEqual(report.moved,report.samples[3].flat); assert.deepEqual(report.cleared,[255,255,255]);
  assert.ok(report.sand[0]>report.sand[2]+20 && report.floodedSand[2]>report.floodedSand[0]+20,
    `dry sand ${report.sand} vs 40 cm inundation ${report.floodedSand}`);
});
