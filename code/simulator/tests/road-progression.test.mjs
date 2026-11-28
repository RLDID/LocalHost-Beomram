import test from 'node:test';
import assert from 'node:assert/strict';
import {createRoadDomain} from '../road-progression.js';

const grid={minX:0,minZ:0,width:6,height:3,cell:1,inlet:[.5,1.5],
  sections:[{name:'road',road:true},{name:'entrance',road:false}],spans:[[6,4,1],[10,1,2],[0,1,1],[5,1,1]]};
const grade=(x,z)=>Math.floor(x)===2?1.2:0;
const step=(head,reach)=>({lower:head,upper:head,reach});
const run=(domain,current,previous)=>domain.frame({current,previous,scenarioId:'test',validAt:'2026-01-01T00:30:00Z',compareAt:'2026-01-01T00:00:00Z'});
test('one inlet reaches connected submerged pavement; a dry ridge, a wall and an isolated pocket remain dry',()=>{
  const d=createRoadDomain(grid,grade),f=run(d,step(1,20),step(-1,0));
  assert.equal(f.wetCells,3);
  assert.equal(f.sampleRoad(1.5,1.5,0).change,'new-road');
  assert.equal(f.sampleRoad(3.5,1.5,0).change,'dry');
  assert.deepEqual(f.sampleRoad(5.5,.5,0).depths,[0,0]);
  assert.equal(f.sampleRoad(4.5,.5,0),null);
  const peak=run(d,step(2,20),step(1,20));assert.equal(peak.sampleRoad(1.5,1.5,0).change,'rising');
  assert.equal(peak.sampleRoad(3.5,1.5,0).change,'new-road');
  assert.equal(peak.sampleRoad(4.5,1.5,0).change,'new-access');
  assert.equal(peak.newRoadCells,2);
  assert.deepEqual(run(d,step(1,20),step(-1,0)).data,f.data);
});
test('range comparisons require confirmed dry-to-wet change; absent previous and unknown current have distinct meanings',()=>{
  const d=createRoadDomain(grid,grade);
  const f=run(d,{lower:.5,upper:1.6,reach:20},step(1,20));const q=f.sampleRoad(3.5,1.5,0);
  assert.deepEqual(q.depths,[0,1.6]);assert.equal(q.change,'overlap');assert.equal(f.newRoadCells,0);
  assert.equal(run(d,step(.5,0),null).sampleRoad(.5,1.5,0).change,'no-comparison');
  assert.equal(run(d,null,step(1,20)).sampleRoad(.5,1.5,0).depths,null);
  assert.equal(run(d,step(.5,0),null).wetCells,1);
});
