import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {groundPaintLayers,streetSurface} from '../city-ground.js';

const pack=JSON.parse(readFileSync(new URL('../../web/public/operator-world/haeundae.json',import.meta.url),'utf8'));

test('the city pack retains the three published tower heights and their shared mapped podium',()=>{
  const parts=pack.buildings.features.filter(f=>f.properties.part_parent===1467804490);
  const towers=parts.filter(f=>f.properties.height_m>=300);
  assert.deepEqual(towers.map(f=>[f.properties.osm_id,f.properties.height_m]).sort((a,b)=>a[0]-b[0]),
    [[780727742,411.6],[789212890,339.1],[842313393,333.1]]);
  assert.equal(towers.find(f=>f.properties.osm_id===842313393).properties.osm_height_m,331);
  assert.ok(towers.every(f=>f.properties.podium_m>0 && f.geometry.type==='Polygon'));
  assert.ok(pack.buildings.features.some(f=>f.properties.osm_id===1467804490 && !f.properties.part_parent));
});

test('the offline terrain pack paints general cover before mapped pavement and preserves distinct pedestrian ways',()=>{
  const layers=groundPaintLayers(pack.groundAreas).map(layer=>layer.kind);
  assert.ok(layers.includes('cover-tree') && layers.includes('parking') && layers.includes('plaza'));
  assert.ok(layers.indexOf('cover-built')<layers.indexOf('block-open'));
  assert.ok(layers.indexOf('cover-tree')<layers.indexOf('parking'));
  const types=new Set(pack.roads.features.map(f=>streetSurface(f.properties)));
  for (const kind of ['walk','crossing','alley','paved','underground']) assert.ok(types.has(kind),kind);
  assert.equal(streetSurface({highway:'footway',footway:'crossing',tunnel:'yes'}),'underground');
  assert.equal(streetSurface(null),'road');
});
