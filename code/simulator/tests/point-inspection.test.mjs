import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector2} from 'three';
import {rasterizeFlood} from '../inundation.js';
import {inspectFramePoint,pointDepthLabel} from '../point-inspection.js';
import {renderSize,portraitPixels} from '../render-size.js';

const project=([x,z])=>new Vector2(x,z);
const feature={properties:{depth_range_m:[.5,2]},geometry:{type:'Polygon',coordinates:[[[-4,-2],[4,-2],[4,2],[-4,2],[-4,-2]]]}};
const point={lon:0,lat:0},base={point,depthState:'estimated',depthM:1.5,depthRangeM:null,extentState:'available',dataMode:'fixture'};
const grade=x=>x<0?-.75:x>2?3:0;
const surface={describePoint(lon){return {kind:'land',groundY:grade(lon),elevationM:20+grade(lon),markerY:grade(lon)};}};
test('an inspection reads a fixed frame and returns exact-point relative depth, dry ground, interval or missing',()=>{
  const field=rasterizeFlood([feature],project,grade,new Vector2(0,0),base);
  const at=(lon,frame=base,f=field)=>inspectFramePoint(frame,{lon,lat:1},surface,project,f);
  assert.equal(at(-1).depthM,2.25);
  assert.equal(at(3).depthM,0);
  assert.equal(at(6).depthM,null);
  assert.equal(at(1,{...base,extentState:'unavailable'}).depthState,'unavailable');
  assert.equal(at(1,{...base,dataMode:'live'}).depthState,'unavailable');
  const range={...base,depthState:'range_only',depthRangeM:[.5,1],depthM:null};
  const ranged=rasterizeFlood([feature],project,grade,new Vector2(),range);
  assert.deepEqual(at(-1,range,ranged).depthRangeM,[1.25,1.75]);
  const ocean={describePoint:()=>({kind:'ocean',groundY:null,elevationM:null,markerY:-20})};
  assert.equal(inspectFramePoint(base,{lon:1,lat:1},ocean,project,field).depthState,'unavailable');
  assert.equal(pointDepthLabel(inspectFramePoint(base,null,surface,project,field)),'1.50');
  assert.equal(field.zones[0].high,1.5);
});
test('pixel budgets and clipped scissor use physical edges at fractional layout sizes',()=>{
  assert.deepEqual(renderSize(987.15,469.18,2,'high',false,8192),{width:1974,height:938,ratio:2});
  assert.equal(renderSize(366,405,3,'low',true,8192).ratio,1.5);
  assert.equal(renderSize(366,405,3,'low',false,8192).ratio,1);
  for (const [w,h] of [[6000,3400],[12000,100],[80,12000]]){
    const size=renderSize(w,h,3,'high',false,4096);
    assert.ok(size.width*size.height<=4200000 && size.width<=4096 && size.height<=4096);
  }
  const outer={left:20,top:5,bottom:105,width:200,height:100};
  assert.deepEqual(portraitPixels(outer,{left:170.3,right:230,top:0,bottom:55.2},400,200),{x:301,y:100,width:99,height:100});
  assert.equal(portraitPixels(outer,{left:240,right:260,top:0,bottom:23},400,200),null);
});
