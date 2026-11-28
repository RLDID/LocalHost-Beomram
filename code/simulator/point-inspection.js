import { containsXZ } from './inundation.js';

// A point inspection samples an existing, geographically fixed scenario. It never builds a flood field.
export function inspectFramePoint(base, inspected, surface, project, field) {
  const point=inspected || base.point;
  const atSource=Math.abs(point.lon-base.point.lon)<1e-9 && Math.abs(point.lat-base.point.lat)<1e-9;
  const site=surface?.describePoint(point.lon,point.lat) || {kind:'unknown',groundY:null,elevationM:null,markerY:null};
  const info={...site,atSource,source:atSource?'frame-point':'unavailable'};
  const result={...base,point:{...point},pointInfo:info};
  if (atSource && !base.roadSeries) return result;
  Object.assign(result,{depthState:'unavailable',depthM:null,depthRangeM:null,reason:null});
  function missing(reason) { result.reason=reason;return result; }
  function depth(m,source) {result.depthState='estimated';result.depthM=m;info.source=source;return result;}
  if(site.kind==='outside') return missing('지형 자료 범위 밖입니다.');
  if(site.kind==='ocean') return missing('바다에는 육상 침수심을 적용하지 않습니다.');
  if(site.kind==='coast') return missing('해안선 경계에는 육상 침수심을 산출하지 않습니다.');
  if(!Number.isFinite(site.groundY)) return missing('이 지점의 지면 표고가 없습니다.');
  if(base.roadSeries) {
    const local=project([point.lon,point.lat]);
    const road=field?.sampleRoad?.(local.x,local.y,site.groundY);
    info.road=road || null;
    if(!field?.known) return missing('이 시각의 도로 침수 자료가 없습니다.');
    if(!road) return missing('한 블록 도로 계산 범위 밖입니다.');
    if(!road.depths) return missing('이 시각의 선택 지점 수심이 미산출입니다.');
    const [lower,upper]=road.depths;
    if(lower===upper)return depth(upper,upper===0?'synthetic-dry':'synthetic-head');
    result.depthState='range_only';result.depthRangeM=[lower,upper];info.source='synthetic-band';return result;
  }
  if(base.dataMode!=='fixture' || base.extentState==='unavailable') return missing('이 프레임에는 선택 지점의 침수 자료가 없습니다.');
  const p=project([point.lon,point.lat]);
  const zoneIndex=field?.zones.findIndex(zone=>containsXZ(p.x,p.y,zone.rings)) ?? -1;
  if(zoneIndex<0) {
    return missing('시연 수심 계산 구역 밖입니다.');
  }
  const zone=field.zones[zoneIndex], floor=site.groundY;
  if(floor>=zone.high) return depth(0,'synthetic-dry');
  const col=Math.floor((p.x-field.minX)/field.cell), row=Math.floor((p.y-field.minZ)/field.cell);
  const index=4*(row*field.width+col);
  if(col<0 || row<0 || col>=field.width || row>=field.height || field.data[index+3]!==zoneIndex+1)
    return missing('침수 경계 셀에서 지점 수위를 확정할 수 없습니다.');
  const lo=Math.max(0,zone.low-floor), hi=Math.max(0,zone.high-floor);
  if(zone.high===zone.low) return depth(hi,'synthetic-head');
  result.depthState='range_only';result.depthRangeM=[lo,hi];info.source='synthetic-band';return result;
}

export function pointDepthLabel(view) {
  if(view?.depthState==='unavailable' || !view) return '미산출';
  const fromFrame=view.pointInfo?.atSource!==false;
  if(view.depthState==='range_only') {
    const [lo,hi]=view.depthRangeM;
    return (fromFrame?'':'약 ')+lo.toFixed(2)+'–'+hi.toFixed(2);
  }
  if(fromFrame || view.depthM===0) return view.depthM.toFixed(2);
  return view.depthM<.005 ? '<0.01' : '약 '+view.depthM.toFixed(2);
}

// Track the whole gesture, including a drag returning to its start and multi-touch pinch.
export function onPointTap(element, complete) {
  const ids=new Set(); let start=null;
  function down(e){
    ids.add(e.pointerId);
    if(ids.size>1 || e.button!==0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {start=null;return;}
    start={id:e.pointerId,x:e.clientX,y:e.clientY,limit:e.pointerType==='touch'?9:5};
    element.setPointerCapture?.(e.pointerId);
  }
  function move(e){if(start?.id===e.pointerId && Math.hypot(e.clientX-start.x,e.clientY-start.y)>start.limit)start=null;}
  function up(e){move(e);const tap=start?.id===e.pointerId && ids.size===1;start=null;ids.delete(e.pointerId);if(tap)complete(e);}
  function cancel(e){ids.delete(e.pointerId);start=null;}
  const events=[['pointerdown',down],['pointermove',move],['pointerup',up],['pointercancel',cancel],['lostpointercapture',cancel]];
  for(const [name,fn] of events)element.addEventListener(name,fn);
  return ()=>{for(const [name,fn] of events)element.removeEventListener(name,fn);ids.clear();start=null;};
}
