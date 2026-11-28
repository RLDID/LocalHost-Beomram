import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector2 } from 'three';
import { rasterizeFlood } from '../inundation.js';

const rect=(x,z,r,b)=>[[x,z],[r,z],[r,b],[x,b],[x,z]];
const ext=[{properties:{depth_range_m:[.5,2]},geometry:{type:'Polygon',coordinates:[rect(-5,-5,5,5),rect(1,2,2,3)]}}];
const project=([x,z])=>new Vector2(x,z);
const sample=(field,x,z)=>{
  const col=Math.floor((x-field.minX)/field.cell), row=Math.floor((z-field.minZ)/field.cell);
  return Array.from(field.data.slice((row*field.width+col)*4,(row*field.width+col+1)*4));
};
test('walls, roads and water receive a common head, excluding sea, higher terrain and footprint holes',()=>{
  const grade=x=>x < -3 ? null : x>3 ? 2.3 : 0;
  const field=rasterizeFlood(ext,project,grade,new Vector2(0,0),{depthState:'estimated',depthM:1.5});
  assert.ok(field.wetCells>0 && field.highDryCells>0 && field.offLandCells>0);
  assert.deepEqual(sample(field,0,0),[1.5,1.5,0,1]);
  for(const [x,z] of [[-4,0],[4,0],[1.5,2.5]]) assert.equal(sample(field,x,z)[3],0);
  const range=rasterizeFlood(ext,project,grade,new Vector2(0,0),{depthState:'range_only',depthRangeM:[.25,.75]});
  assert.deepEqual(sample(range,0,0),[.25,.75,0,1]);
  const dryPoint=rasterizeFlood(ext,project,grade,new Vector2(0,0),{depthState:'estimated',depthM:0});
  assert.ok(dryPoint.wetCells>0); assert.equal(sample(dryPoint,0,0)[3],0);
  const unknown=rasterizeFlood(ext,project,grade,new Vector2(0,0),{depthState:'unavailable'});
  assert.deepEqual(sample(unknown,0,0),[.5,2,0,1]);
  assert.equal(rasterizeFlood([],project,grade,new Vector2(),{}),null);
  assert.equal(rasterizeFlood(ext,project,grade,new Vector2(-4,0),{}),null);
});
