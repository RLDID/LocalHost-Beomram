import { mountFloodScene } from './flood-scene.js';
import { displayDepthReason, sameKey, samePoint } from './guardian-state.js';
import { containsXZ } from './inundation.js';
import { referenceHotelOsmId } from './city-rooftops.js';
import { registeredInspection, stepInspectionPoint } from './operator-inspection.js';
import { mountInspectionControls } from './operator-inspection-controls.js';
import { createDistrictDepthField } from './district-depth-field.js';
import { districtCoverage, mountDistrictLegend, sourceDetails } from './operator-district-legend.js';
import { sourceAreaTitle } from './guardian-overlay-geometry.js';
import { arrangeInsetControls } from './person-inset-layout.js';

const localClock = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const metres = n => Number(n.toFixed(2)) === n ? n.toFixed(2) : String(n);
const rangeLabel = ([lo,hi]) => `${metres(lo)}–${metres(hi)} m`;

function make(parent, tag, css='') {
  const node=parent.ownerDocument.createElement(tag);
  node.style.cssText=css; parent.append(node); return node;
}

function action(parent, name, text, run) {
  const button=make(parent,'button','min-height:34px;min-width:34px;cursor:pointer;border:1px solid #bdc9cc;border-radius:4px;background:#fff;color:#18313b;padding:3px 7px;font:600 12px/1.25 system-ui,sans-serif');
  button.type='button'; button.setAttribute('aria-label',name); button.textContent=text;
  button.addEventListener('click',run);
  return button;
}

// Match the two authored roofs to the source geometry before preparing the batches.
function styleLandmarks(collection, origin, siteId) {
  if (!Array.isArray(collection?.features)) return collection;
  const features=collection.features.map(feature=>{
    const props=feature.properties || {};
    // Facing the demo's east entrance, across the mapped access road.
    if (siteId === 'haeundae-hotel' && String(props.osm_id) === '1467804490') {
      return {...feature,properties:{...props,display_roof_style:'frontage-service-roof'}};
    }
    if (siteId === 'haeundae-hotel' && props.part_parent === 1467804490 && props.height_m >= 300) {
      return {...feature,properties:{...props,display_facade_style:'coastal-curtain-wall',
        display_facade_source:'POSCO E&C Haeundae LCT exterior'}};
    }
    const levels=Number(props.levels ?? props['building:levels']);
    if (!Number.isFinite(levels) || levels<10) return feature;
    const g=feature.geometry;
    const polygons=g?.type==='Polygon' ? [g.coordinates] : g?.type==='MultiPolygon' ? g.coordinates : [];
    const atPin=siteId === 'haeundae-hotel' ? String(props.osm_id)===referenceHotelOsmId :
      polygons.some(rings=>containsXZ(origin.lon,origin.lat,rings.map(r=>r.map(([x,y])=>({x,y})))));
    if (!atPin) return feature;
    return {...feature,properties:{
      ...props, display_facade_style: props.display_facade_style || 'dark-glass-podium',
      display_facade_source: props.display_facade_source || 'operator-visual-assumption',
      ...(siteId === 'haeundae-hotel' && {display_roof_style:'seaward-pool-deck'})
    }};
  });
  return {...collection,features};
}

/** A map-only local WebGL world. The caller owns the person view and all scene requests. */
export function mountOperatorCity(container, {geometry, origin, quality='auto', compact=false, frameSiteId=geometry?.site_id,
  districtEnabled=true, onUnavailable, onInspectPoint}={}) {
  if (!container?.ownerDocument || !geometry?.terrain || !Number.isFinite(origin?.lon) || !Number.isFinite(origin?.lat)) {
    throw new TypeError('등록 지점의 좌표와 로컬 지형이 필요합니다.');
  }
  const initialPosition=container.style.position;
  const positionHost=getComputedStyle(container).position==='static';
  if (positionHost) container.style.position='relative';
  const root=make(container,'div','position:absolute;inset:0;overflow:hidden;isolation:isolate;font:13px/1.4 system-ui,sans-serif;color:#182e37');
  root.dataset.operatorCity='webgl';
  root.dataset.mapLayout=compact?'compact':'operator';
  const viewport=make(root,'div','position:absolute;inset:0');
  const panel='background:rgba(251,253,255,.95);border:1px solid #acbeca;border-radius:6px;box-sizing:border-box;padding:4px 6px;';
  const chip=!compact && make(root,'div',panel+'position:absolute;left:8px;top:8px;max-width:calc(100% - var(--operator-inset-width,min(40%,225px)) - 18px);pointer-events:none');
  const pin=chip && make(chip,'strong','overflow-wrap:anywhere');
  if (pin) pin.setAttribute('role','img');
  const context=chip && make(chip,'small','padding-left:4px;color:#4a677a');
  const bottom=make(root,'div','position:absolute;left:6px;bottom:6px;right:6px;display:flex;align-items:flex-end;gap:6px;pointer-events:none');
  const legend=!compact && make(bottom,'section',panel+'pointer-events:auto;max-width:51%;max-height:35vh;overflow:auto');
  if (legend) legend.setAttribute('aria-label','침수 구역 범례');
  const disclosure=legend && sourceDetails(legend);
  const status=disclosure && make(disclosure,'strong','font-size:12px');
  const choices=disclosure && make(disclosure,'div','display:flex;flex-wrap:wrap;gap:4px');
  if (choices) { choices.setAttribute('role','group'); choices.setAttribute('aria-label','원천 수심 구간 선택'); }
  const detail=disclosure && make(disclosure,'output','font-size:12px');
  if (detail) detail.setAttribute('aria-live','polite');
  const nav=!compact && make(bottom,'nav',panel+'display:flex;align-items:center;flex-wrap:wrap;gap:3px;margin-left:auto;max-width:47%;pointer-events:auto');
  if (nav) nav.setAttribute('aria-label','3D 지도 시점');
  const inset = Boolean(container.closest('.operator-map-with-inset'));
  if (nav && inset) arrangeInsetControls(bottom,legend,nav);
  let world=null, disposed=false, lost=false, lastFrame=null, lastExtentJson=null, lastRain=null, lastLight=null;
  let bands=[], buttons=[], registration=null;
  const districtModel = districtEnabled ? createDistrictDepthField(geometry, origin) : null;
  const districtLegend = legend ? mountDistrictLegend(legend,disclosure) : null;
  let districtField = null;
  const zoom=!compact && make(nav,'span','font:600 11px system-ui,sans-serif;min-width:3em;text-align:center');
  function home() {
    const point=(compact ? world.getInspection()?.point : registration?.location.point) ?? origin;
    world.resetCamera({point});
  }
  function setViewpoint(preset) {
    if (!world || disposed || lost) return false;
    if (preset==='overview') { home(); return true; }
    const reading=compact && world.getInspection();
    const current=world.getSnapshot();
    const offset=reading && !reading.atRegistered ? current.markerWorld || [
      (reading.point.lon-origin.lon)*Math.cos(origin.lat*Math.PI/180)*Math.PI*6378137/180,
      0,(origin.lat-reading.point.lat)*Math.PI*6378137/180] : [0,0,0];
    const around=xyz=>xyz.map((value,index)=>value+offset[index]);
    switch (preset) {
      case 'near': return world.setViewpoint(around([-48,76,-54]),around([0,6,0]));
      case 'top': return world.setViewpoint(around([0,285,38]),around([0,0,0]));
      default: return false;
    }
  }
  if (!compact) action(nav,'원위치','원위치',home);
  const inspectionControls=compact?null:mountInspectionControls(nav,{
    infoHost:chip,
    onModeChange(active) { world?.setPointPicking(active); },
    onHome() { if (setInspectionPoint(null)) onInspectPoint?.(null); },
    onKey:movePerson
  });
  const events=new AbortController();

  function getInspection() {
    return disposed || lost ? null : registeredInspection(world.getInspection(),registration);
  }
  function setInspectionPoint(point) {
    if (disposed || lost || !lastFrame || !world.setInspectionPoint(point ?? registration?.location.point ?? null)) return false;
    inspectionControls?.render(getInspection());
    return true;
  }
  function publishInspection() {
    const reading=getInspection();
    inspectionControls.render(reading);
    onInspectPoint?.(reading?.atRegistered ? null : reading?.point ?? null);
  }
  function movePerson(event) {
    const point=stepInspectionPoint(world?.getInspection()?.point,event.key,event.shiftKey);
    if (point && setInspectionPoint(point)) publishInspection();
  }
  function canvasKeys(event) {
    if (!inspectionControls?.active || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key.startsWith('Arrow')) movePerson(event);
    else if (event.key==='Escape' || event.key==='Enter') inspectionControls.setMode(false);
    else return;
    event.preventDefault(); event.stopImmediatePropagation();
  }

  function onNavigation(state) {
    root.dataset.cameraZoom=state.zoom.toFixed(2);
    if (zoom) zoom.textContent=root.dataset.cameraZoom+'×';
    root.dataset.gesture=state.gesture;
  }
  function showSelection(id) {
    const selected=bands.find(b=>b.id===id);
    for (const {id:areaId,button} of buttons) button.setAttribute('aria-pressed',String(id===areaId));
    detail.textContent=selected ? `원천 구간 · ${selected.name} · 지면 위 ${rangeLabel(selected.rangeM)}${selected.rangeM[0]===0 && selected.rangeM[1]>0?' · 가능 범위':''}${selected.rendered?'':' · 해당 지형 자료 없음'}` : '';
  }
  function updateLegend(extent) {
    const info=world?.getAreas();
    bands=info?.areas || [];
    root.dataset.areaCount=String(bands.length);
    if (!legend) return;
    status.textContent=sourceAreaTitle(bands, extent);
    districtLegend.render(districtField);
    choices.replaceChildren();
    buttons=bands.map(area=>{
      const label=rangeLabel(area.rangeM);
      const button=action(choices,`${area.name} ${label}`,label,()=>showSelection(world.selectArea(area.id)));
      button.style.borderLeft=`6px solid ${area.color}`;
      return {id:area.id,button};
    });
    showSelection(null);
  }
  function removeHost() {
    events.abort(); inspectionControls?.dispose(); districtLegend?.dispose();
    root.remove();
    if (positionHost && container.style.position==='relative') container.style.position=initialPosition;
  }
  function contextLost(issue) {
    if (disposed || lost || issue.type!=='webgl') return;
    lost=true; root.dataset.operatorCity='unavailable';
    if (status) status.textContent='3D 지도를 표시할 수 없습니다.';
    onUnavailable?.(new Error(issue.message));
  }
  try {
    world=mountFloodScene(viewport,{origin,quality,view:'operator',viewCenterX:compact || inset ? .38 : .5,
      terrain:geometry.terrain,buildings:styleLandmarks(geometry.buildings,origin,geometry.site_id),
      roads:geometry.roads,greenspace:geometry.greenspace,groundAreas:geometry.groundAreas,coast:geometry.coast,onNavigationChange:onNavigation,
      onError:contextLost,...(!compact && {onAreaPick:showSelection,onPointPick(result) {
        if (result.outcome==='selected') publishInspection();
      }})});
    if (!compact) viewport.querySelector('canvas').addEventListener('keydown',canvasKeys,{capture:true,signal:events.signal});
    const snapshot=world.getSnapshot();
    if (!snapshot.terrain) throw new Error('등록 지점에서 지형 표고를 읽을 수 없습니다.');
    root.dataset.buildingCount=String(snapshot.buildingCount);
    root.dataset.detailedBuildingCount=String(snapshot.detailedBuildingCount);
    root.dataset.podiumCount=String(snapshot.facadeTypeCounts['dark-glass-podium'] || 0);
    root.dataset.roadCount=String(geometry.roads?.features?.length ?? 0);
    root.dataset.terrainLayers=snapshot.terrain.layers.join(',');
    for (const key of ['windowPatterns','roofEquipmentCount','poolCount','treeCount','benchCount']) {
      const value=snapshot.cityAppearance?.[key];
      if (Number.isFinite(value)) root.dataset[key]=String(value);
    }
    if (snapshot.cityAppearance?.frontageRoofOsmId) root.dataset.facingBuildingOsmId=String(snapshot.cityAppearance.frontageRoofOsmId);
  } catch (error) { world?.dispose(); removeHost(); throw error; }

  function render(frame, registered = null) {
    if (disposed || lost) return;
    const priorPoint=registration?.location.point ?? lastFrame?.location.point;
    registration=registered;
    const location=frame?.location;
    const matching=location && (!frameSiteId || frameSiteId===location.site_id) &&
      Math.abs(location.point.lon-origin.lon)<1e-7 && Math.abs(location.point.lat-origin.lat)<1e-7;
    viewport.hidden=!matching;
    if (nav) nav.style.display=matching?'flex':'none';
    if (!matching) {
      districtField=null;
      inspectionControls?.setMode(false); world.clear(); inspectionControls?.render(null);
      updateLegend(); lastFrame=null; lastExtentJson=lastRain=lastLight=null;
      if (pin) { pin.textContent=location?.label || '등록 지점 대기'; pin.setAttribute('aria-label',pin.textContent); }
      if (context) context.textContent=location?'지역 지도 자료 없음':'';
      root.dataset.mode=''; delete root.dataset.frameRevision; delete root.dataset.nightMix;
      return;
    }
    if (lastFrame && lastFrame.key.demo_id!==frame.key.demo_id) {
      inspectionControls?.setMode(false); world.setInspectionPoint(null);
    }
    const display=registration ?? frame;
    const depth=display.quality==='estimated' ? `${display.depthCm} cm` : display.quality==='range_only' ? `${display.rangeCm[0]}–${display.rangeCm[1]} cm` : '수심 자료 없음';
    if (pin) {
      pin.textContent=`${display.location.label} · ${depth}`; pin.setAttribute('aria-label',pin.textContent);
      const when=frame.time && Number.isFinite(Date.parse(frame.time)) ? `${localClock.format(new Date(frame.time))} KST` : '';
      context.textContent=frame.mode==='fixture'?'시연':'';
      pin.title=[when,displayDepthReason(display.reason)].filter(Boolean).join(' · ');
    }
    root.dataset.mode=frame.mode; root.dataset.frameRevision=String(frame.key.frame_revision);
    const extentJson=lastFrame && frame.extent===lastFrame.extent ? lastExtentJson : JSON.stringify(frame.extent);
    const current = frame.environmentMode === 'current';
    const usableWeather = !current || frame.weatherStatus === 'fresh';
    const light = usableWeather ? (current ? frame.time : frame.simulatedAt ?? frame.time) : null;
    const changed=!sameKey(frame.key,lastFrame?.key) || extentJson!==lastExtentJson || frame.mode!==lastFrame?.mode ||
      frame.environmentMode!==lastFrame?.environmentMode;
    if (changed) {
      districtField=districtModel?.forFrame(frame) ?? null;
      world.setFrame({runId:frame.key.run_id,point:location.point,dataMode:frame.mode,environmentMode:frame.environmentMode,
        districtField,frame:{valid_at:frame.key.valid_at,
        quality:frame.quality,depth_m:frame.depthCm===null?null:frame.depthCm/100,depth_range_m:frame.rangeCm?.map(n=>n/100) ?? null,
        reason:frame.reason,extent:frame.extent}});
      updateLegend(frame.extent);
    }
    const newHome=!lastFrame || lastFrame.key.demo_id!==frame.key.demo_id || !samePoint(priorPoint,display.location.point);
    if (newHome && (!compact || !lastFrame)) {
      world.setInspectionPoint(registration?.location.point ?? null);
      home();
    }
    if (changed || newHome) inspectionControls?.render(getInspection());
    if ((light || current) && (changed || light!==lastLight)) {
      world.setSceneTime(light);
      const nightMix=world.getSnapshot().lighting?.nightMix;
      if (Number.isFinite(nightMix)) root.dataset.nightMix=String(nightMix);
    }
    const rain=usableWeather && Number.isFinite(frame.rainMm) && frame.rainMm>=0 ? frame.rainMm : 0;
    if (changed || rain!==lastRain) world.setWeather(rain, {scenarioSky:!current});
    lastFrame=frame; lastExtentJson=extentJson; lastRain=rain; lastLight=light;
  }
  render(null);
  return {render,setViewpoint,setInspectionPoint,getInspection,
    getDistrictCoverage(){ return districtCoverage(districtField); },
    redraw(){ if (!disposed && !lost) world.redraw(); },
    getSnapshot(){ return {...world.getSnapshot(),areas:world.getAreas(),roadCount:geometry.roads?.features?.length ?? 0}; },
    dispose(){ if(disposed)return; disposed=true; world.dispose(); removeHost(); }
  };
}
