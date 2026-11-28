import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { areaAt, areaColor, readAreas, readSiteGeometry, readTerrain } from '../guardian-overlay-geometry.js';
import { depthColorCm, districtDepthBands } from '../operator-district-palette.js';

const terrain = { bounds: [0, 0, .002, .002], columns: 3, rows: 3, elevationsM: [12, 14, null, 9, 11, 13, -1, 3, 7] };
const ring = (w, s, e, n) => [[w,s], [e,s], [e,n], [w,n], [w,s]];
const shallow = ring(.00025, .0004, .00065, .0008);
const deep = ring(.0011, .00055, .00145, .0009);
const polygon = (id, rings, properties) => ({ type: 'Feature', id, properties, geometry: { type: 'Polygon', coordinates: rings } });
const collection = (...features) => ({ type: 'FeatureCollection', features });
const extent = collection(polygon('shallow', [shallow], { depth_range_m: [.3, .5] }), polygon('deep', [deep], { depth_range_m: [.8, 1.2] }));
const geometry = {
  site_id: 'block', terrain,
  buildings: collection(polygon('building', [shallow], { levels: 3 }), polygon('unknown', [deep], {})),
  roads: collection({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[0,0], [.002,.002]] } })
};

test('terrain, roads and building foundations use the same NW-first DEM and retain missing elevations', () => {
  const dem = readTerrain(terrain);
  assert.equal(dem.sample(0, 0), -1);
  assert.equal(dem.sample(.0005, .0015), 11.5);
  assert.equal(dem.sample(.002, .002), null);
  assert.equal(dem.sample(-.001, .001), null);
  // The missing NE vertex is outside this valid triangle.
  assert.ok(Number.isFinite(dem.sample(.0012,.0015)));
  assert.equal(dem.sample(.0018,.0015), null);
  const site = readSiteGeometry(geometry);
  assert.equal(site.buildings[0].heightM, 9);
  assert.equal(site.buildings[0].source, 'levels × 3 m');
  assert.equal(site.buildings[1].heightM, null);
  assert.equal(site.roads[0][0].groundM, -1);
  assert.equal(site.roads[0].at(-1).groundM, null);
  for (const part of site.buildings) for (const point of part.rings.flat()) assert.equal(point.groundM, dem.sample(point.lon, point.lat));
});

test('local metre ranges and holes are independent of point depth, with distinct empty and missing extent', () => {
  const hole = ring(.00031, .00056, .00041, .00066);
  const zones = readAreas(collection(polygon('hole', [shallow, hole], {depth_range_m:[0,.5]}), ...extent.features.slice(1)), readTerrain(terrain));
  assert.equal(areaAt(zones.areas, {lon:.00036,lat:.00060}), null);
  assert.deepEqual(areaAt(zones.areas, {lon:.0005,lat:.00060}).rangeM, [0,.5]);
  assert.notEqual(zones.areas[0].color, zones.areas[1].color);
  assert.equal(zones.areas[1].color, areaColor(1.2));
  assert.ok(zones.areas[1].parts[0].groundRangeM[0] > zones.areas[0].parts[0].groundRangeM[0]);
  assert.equal(readAreas(null).status, '구역 자료 없음');
  assert.equal(readAreas(collection()).status, '예상 침수 구역 없음');
  assert.equal(readAreas(collection(polygon('invalid', [deep], {depth_range_m:[1,.3]}))).status, '구역별 수심 자료 없음');
});

test('district cm and source metre upper bounds use the same four progressively darker blues, with zero and missing distinct',()=>{
  const depths=[1,15,40,80];
  const swatches=depths.map((cm,i)=>{
    assert.equal(areaColor(cm/100),districtDepthBands[i].color);
    assert.equal(depthColorCm(cm),areaColor(cm/100));
    return [1,3,5].map(j=>parseInt(districtDepthBands[i].color.slice(j,j+2),16));
  });
  for(const [i,[r,g,b]] of swatches.entries()) {
    assert.ok(b>g && g>r);
    if(i>0)assert.ok(swatches[i].every((v,j)=>v<swatches[i-1][j]));
  }
  assert.notEqual(areaColor(0),areaColor(.01));
  assert.equal(areaColor(null),null);
});

test('the operator flat map paints mapped land, sand and tidal sea separately from blue floodwater and leaves the SDK overlay clear',async t=>{
  const bundle=await build({entryPoints:[fileURLToPath(new URL('../guardian-overlay.js',import.meta.url))],bundle:true,format:'iife',globalName:'GuardianMap',write:false});
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL || 'chrome',headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:650,height:250}});
  await page.setContent('<main style="width:300px;height:200px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const coast=collection(
    polygon('land',[ring(0,0,.0018,.002)],{kind:'land'}),
    polygon('beach',[ring(.0013,0,.0018,.002)],{kind:'beach'}),
    polygon('sea',[ring(.0018,0,.003,.002)],{kind:'ocean'})
  );
  const plaza=ring(.00085,.00135,.00125,.00185), courtyard=ring(.00102,.00155,.00112,.00172);
  const floor={site_id:'coast',terrain:{bounds:[0,0,.003,.002],columns:4,rows:3,elevationsM:Array(12).fill(2)},coast,
    groundAreas:collection(polygon('mapped-plaza',[plaza,courtyard],{kind:'plaza'}))};
  const band=collection(polygon('possible',[ring(.0004,.0008,.0008,.0012)],{depth_range_m:[0,.5]}));
  for(const paintBaseMap of [true,false]) {
    const result=await page.evaluate(({floor,band,paintBaseMap})=>{
      const host=document.querySelector('main');
      const map=GuardianMap.mountGuardianOverlay(host,{project:p=>({x:p.lon*100000,y:200-p.lat*100000}),quality:'low',paintBaseMap});
      const frame={location:{site_id:'coast',point:{lon:.0006,lat:.001},label:'관측점'},mode:'fixture',quality:'estimated',depthCm:0,extent:{type:'FeatureCollection',features:[]}};
      map.setGeometry(floor);map.render(frame);
      const ctx=host.querySelector('canvas').getContext('2d'),px=(x,y)=>[...ctx.getImageData(x,y,1,1).data];
      const ground=px(60,100),sand=px(155,60),sea=px(230,60),plaza=px(92,40),hole=px(106,36);
      map.render({...frame,quality:'range_only',depthCm:null,rangeCm:[0,50],extent:band});
      const wet=px(60,100),openOcean=px(230,60),picked=map.selectPoint({lon:.0006,lat:.001});
      map.render({...frame,quality:'unavailable',depthCm:null,extent:null});
      const after=px(60,100);
      map.dispose();
      return {ground,sand,sea,plaza,hole,wet,openOcean,after,range:picked.rangeM};
    },{floor,band,paintBaseMap});
    if(paintBaseMap) {
      assert.deepEqual(result.ground,[233,227,212,255]);assert.deepEqual(result.sand,[234,208,155,255]);
      assert.deepEqual(result.plaza,[220,189,161,255]);
      assert.deepEqual(result.hole,result.ground);
      assert.ok(result.sea[1]>result.sea[2] && result.sea[2]>result.sea[0] && result.sea[3]===255);
    }else{
      assert.deepEqual([result.ground,result.sand,result.sea,result.plaza,result.hole],Array(5).fill([0,0,0,0]));
    }
    assert.deepEqual(result.sea,result.openOcean);assert.deepEqual(result.ground,result.after);
    assert.deepEqual(result.range,[0,.5]);assert.ok(result.wet[2]>result.wet[1] && result.wet[1]>result.wet[0]);
  }
});

test('equal depth ranges follow distinct DEM plateaus and can be picked at both their rendered and map positions', async t => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('../guardian-overlay.js', import.meta.url))], bundle:true, format:'iife', globalName:'GuardianMap', write:false });
  const browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:400,height:340}, deviceScaleFactor:2 });
  await page.setContent('<main style="width:360px;height:300px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const plateau = {
    site_id:'plateau', terrain:{bounds:[0,0,.003,.002],columns:4,rows:2,elevationsM:[0,0,80,80,0,0,80,80]},
    buildings:collection(polygon('tower',[ring(.0023,.00030,.00265,.00048)],{height_m:12})),
    roads:collection({geometry:{type:'LineString', coordinates:[[.0023,.0017],[.00265,.0017]]}})
  };
  const zones = collection(
    polygon('west',[ring(.00025,.0009,.00065,.0011)],{depth_range_m:[.3,.5]}),
    polygon('east',[ring(.00225,.0009,.00265,.0011)],{depth_range_m:[.3,.5]})
  );
  for (const quality of ['high','low']) {
    const observed = await page.evaluate(({plateau,zones,quality}) => {
      const container = document.querySelector('main');
      const project = ({lon,lat}) => ({x:25+lon*100000, y:262-lat*100000});
      const view = GuardianMap.mountGuardianOverlay(container,{project,quality});
      view.render({location:{site_id:'plateau',label:'기준',point:{lon:.00045,lat:.001}},quality:'estimated',depthCm:40,extent:zones});
      view.setGeometry(plateau);
      const canvas = container.querySelector('canvas'), ctx = canvas.getContext('2d');
      const pixel = (x,y) => {
        const dpr = canvas.width / container.clientWidth;
        return Array.from(ctx.getImageData(x*dpr,y*dpr,1,1).data);
      };
      const blueWater = (x,y) => {const [r,g,b] = pixel(x,y); return b>r+25 && b>g+14;};
      const source = view.selectPoint({lon:.00245,lat:.001});  // y=162 in the flat map
      const visible = view.selectPoint({lon:.00245,lat:.00136}); // y=126 after 80 m of relief
      const result = {
        west:blueWater(70,162), eastGround:blueWater(270,162), eastRaised:blueWater(270,126),
        sourceId:source?.id, visibleId:visible?.id, pinY:parseFloat(container.querySelector('[aria-label="기준 · 40 cm"]').style.top),
        raisedRoad:pixel(270,56)[3], flatRoad:pixel(270,92)[3],
        raisedRoof:pixel(270,180)[3], flatRoof:pixel(270,223)[3]
      };
      view.dispose();
      return result;
    },{plateau,zones,quality});
    assert.equal(observed.west,true);
    assert.equal(observed.sourceId,'east');
    assert.equal(observed.pinY,162);
    if (quality === 'high') {
      assert.equal(observed.eastGround,false);
      assert.equal(observed.eastRaised,true);
      assert.equal(observed.visibleId,'east');
      assert.ok(observed.raisedRoad>observed.flatRoad+60);
      assert.ok(observed.raisedRoof>observed.flatRoof+60);
    } else {
      assert.equal(observed.eastGround,true);
      assert.equal(observed.eastRaised,false);
      assert.equal(observed.visibleId,undefined);
      assert.ok(observed.flatRoad>observed.raisedRoad+60);
      assert.ok(observed.flatRoof>observed.raisedRoof+60);
    }
  }
});

test('Chrome draws and selects both blue areas over buildings, follows the map projection and clears a switched site', async t => {
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('../guardian-overlay.js', import.meta.url))], bundle:true, format:'iife', globalName:'GuardianMap', write:false });
  const browser = await chromium.launch({ channel:process.env.BROWSER_CHANNEL || 'chrome', headless:true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:400,height:360}, deviceScaleFactor:2 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setContent('<main style="width:360px;height:320px"></main>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(({extent,geometry}) => {
    window.offset = 0;
    window.scale = 100000;
    const project = ({lat,lon}) => {
      if (window.projectionState === 'throw') throw Error('Map SDK not ready');
      if (window.projectionState === 'null') return null;
      return {x:40+lon*scale+offset,y:260-lat*scale};
    };
    window.mapView = GuardianMap.mountGuardianOverlay(document.querySelector('main'), {project,quality:'high'});
    window.frame = {location:{site_id:'block',label:'시험 지점',point:{lat:.001,lon:.001}},quality:'estimated',depthCm:40,extent};
    window.geometry = geometry;
    mapView.setGeometry(geometry);
    mapView.render(frame);
    window.pixel = (x,y) => Array.from(document.querySelector('canvas').getContext('2d').getImageData(x*2,y*2,1,1).data);
  }, {extent,geometry});
  const buttons = page.getByRole('region', {name:'침수 구역 범례'}).getByRole('button');
  assert.equal(await buttons.count(),2);
  await buttons.first().click();
  assert.match(await page.locator('output').innerText(), /구역 1.*0\.30–0\.50 m/);
  const a = await page.evaluate(() => ({ first:pixel(85,200), second:pixel(168,188), picked:mapView.selectPoint({lon:.00128,lat:.00072}) }));
  assert.ok(a.first[2] > a.first[1]+20 && a.second[2] > a.second[1]+20);
  assert.ok(a.second[0] < a.first[0]);
  assert.ok(a.picked.groundM > 0);
  assert.deepEqual(a.picked.rangeM,[.8,1.2]);
  assert.match(await page.locator('output').innerText(), /구역 2.*0\.80–1\.20 m.*지면 표고/);
  for (const failure of ['throw', 'null']) {
    await page.evaluate(mode => {window.projectionState=mode;mapView.redraw();}, failure);
    assert.deepEqual(await page.evaluate(() => pixel(168,188)),[0,0,0,0]);
    assert.equal(await page.getByText('40 cm',{exact:true}).isVisible(),false);
    assert.equal(await page.getByText('시험 지점 · 40 cm',{exact:true}).isVisible(),true);
    assert.equal(await buttons.count(),2);
    await page.evaluate(() => {window.projectionState='ready';mapView.redraw();});
    assert.equal(await page.getByText('40 cm',{exact:true}).isVisible(),true);
    const restored = await page.evaluate(() => pixel(168,188));
    assert.ok(restored.every((channel, i) => Math.abs(channel - a.second[i]) <= 2));
  }
  await page.evaluate(() => {mapView.render({...frame,depthCm:0});offset=64;scale=125000;mapView.redraw();});
  assert.equal(await page.getByText('0 cm',{exact:true}).count(),1);
  const relocated = await page.evaluate(() => ({moved:pixel(264,170),old:pixel(85,200)}));
  assert.ok(relocated.moved[2] > relocated.moved[1]+20);
  assert.ok(relocated.old[2] <= relocated.old[1]+20);
  await page.evaluate(() => mapView.render({...frame,extent:{type:'FeatureCollection',features:[]}}));
  assert.equal(await page.getByText('예상 침수 구역 없음',{exact:true}).count(),1);
  const discarded = await page.evaluate(() => {
    mapView.render({...frame,location:{...frame.location,site_id:'other'},quality:'unavailable',depthCm:null,extent:null});
    return {accepted:mapView.setGeometry(geometry),picked:mapView.selectPoint({lon:.00128,lat:.00072}),pixel:pixel(264,170)};
  });
  assert.deepEqual(discarded,{accepted:false,picked:null,pixel:[0,0,0,0]});
  assert.equal(await page.getByText('구역 자료 없음',{exact:true}).count(),1);
  assert.equal(await buttons.count(),0);
  assert.equal(await page.getByText('수심 자료 없음',{exact:true}).count(),1);
  await page.evaluate(() => {mapView.dispose();mapView.dispose();});
  assert.equal(await page.locator('main > *').count(),0);
  assert.deepEqual(errors,[]);
});
