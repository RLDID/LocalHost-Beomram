import { mountGuardianOverlay } from './guardian-overlay.js';
import { createOperatorInspection, registeredInspection, stepInspectionPoint } from './operator-inspection.js';
import { mountInspectionControls } from './operator-inspection-controls.js';
import { createDistrictDepthField } from './district-depth-field.js';
import { createDistrictFlatLayer } from './operator-district-flat.js';
import { mountDistrictLegend, districtCoverage } from './operator-district-legend.js';
import { arrangeInsetControls } from './person-inset-layout.js';
import { initialMapZoom } from './map-zoom.js';

// Keep the registered point, area picking and a movable map when WebGL is unavailable.
export function mountOperatorFlat(host, { geometry, origin, compact=false, frameSiteId=geometry?.site_id, districtEnabled=true, onInspectPoint }) {
  const doc = host.ownerDocument;
  const originalTouchAction=host.style.touchAction;
  const initialTabIndex=host.getAttribute('tabindex');
  host.tabIndex=0;
  host.style.touchAction='none';
  let zoom = initialMapZoom, centre = { ...origin }, homePoint = origin, drag = null, pinch=null, disposed=false;
  // Ground dimensions at 1×, before applying the same home magnification as the 3D camera.
  const baseWidthM = compact ? 400 : 180, baseHeightM = compact ? 300 : 145;
  const touches=new Map();
  const metresPerDegree = Math.PI * 6378137 / 180;
  const east = metresPerDegree * Math.cos(origin.lat * Math.PI / 180);
  const inset = Boolean(host.closest('.operator-map-with-inset, [data-family-viewport]'));
  const viewCenterX = inset ? .38 : .5;
  const scale = () => Math.max(.001, Math.min(host.clientWidth / baseWidthM, host.clientHeight / baseHeightM) * zoom);
  const clampZoom = value => Math.max(.4, Math.min(initialMapZoom * 4, value));
  function project(p) {
    return { x: host.clientWidth * viewCenterX + (p.lon - centre.lon) * east * scale(),
      y: host.clientHeight / 2 - (p.lat - centre.lat) * metresPerDegree * scale() };
  }
  const model = geometry && districtEnabled ? createDistrictDepthField(geometry, origin) : null;
  const layer = createDistrictFlatLayer();
  const overlay = mountGuardianOverlay(host, { project, quality: 'low', compact,paintGroundOverlay: layer.paint,paintBaseMap:true });
  const districtLegend = compact ? null : mountDistrictLegend(overlay.legendElement,overlay.sourceDetailsElement);
  if (geometry) overlay.setGeometry(frameSiteId && frameSiteId!==geometry.site_id ? {...geometry,site_id:frameSiteId} : geometry);
  const inspect = createOperatorInspection(geometry);
  let frame = null, registration = null, selectedPoint = null, reading = null, districtField = null;
  const marker = doc.createElement('span');
  marker.setAttribute('role', 'img');
  marker.setAttribute('aria-label', compact?'현재 위치':'탐색 인물 위치');
  marker.style.cssText = 'position:absolute;width:14px;height:14px;border-radius:50%;background:#16656b;border:3px solid white;box-shadow:0 0 0 2px #144549;transform:translate(-50%,-50%);pointer-events:none';
  const infoHost = doc.createElement('div');
  infoHost.style.cssText = 'position:absolute;top:8px;left:8px;box-sizing:border-box;max-width:min(55%,calc(100% - var(--operator-inset-width,0px) - 18px));padding:3px 7px;background:#fbfcf6ef;border-radius:4px;pointer-events:none';
  host.append(marker);
  if (!compact) host.append(infoHost);
  const controls = doc.createElement('div');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', '지도 탐색');
  controls.style.cssText = 'position:absolute;bottom:8px;right:8px;display:flex;flex-wrap:wrap;justify-content:flex-end;max-width:47%;gap:3px';
  function placeMarker() {
    marker.hidden = !selectedPoint;
    if (!selectedPoint) return;
    const { x, y } = project(selectedPoint);
    marker.hidden = x < 0 || y < 0 || x > host.clientWidth || y > host.clientHeight;
    marker.style.left = x + 'px'; marker.style.top = y + 'px';
  }
  function redraw() { overlay.redraw(); placeMarker(); }
  function changeZoom(factor) {
    zoom = clampZoom(zoom * factor);
    redraw();
  }
  function setViewpoint(preset) {
    const scales={overview:initialMapZoom,near:initialMapZoom*2.3,top:initialMapZoom*.55};
    if (disposed || !Object.hasOwn(scales,preset)) return false;
    centre = {...(compact && selectedPoint ? selectedPoint : homePoint)};
    zoom = scales[preset];
    redraw(); return true;
  }
  if (!compact) {
    const button = doc.createElement('button');
    button.type = 'button'; button.textContent = '⌖'; button.setAttribute('aria-label', '원위치');
    button.style.cssText = 'min-width:34px;height:34px;border:1px solid #9bacaf;border-radius:5px;background:white;color:#213940;cursor:pointer';
    button.addEventListener('click', () => setViewpoint('overview'));
    controls.append(button);
  }
  function setInspectionPoint(point) {
    if (disposed) return false;
    reading = frame ? registeredInspection(inspect(frame, point ?? registration?.location.point, undefined, districtField), registration) : null;
    selectedPoint = reading && !reading.atRegistered ? reading.point : null;
    picker?.render(geometry ? reading : null);
    if (compact) overlay.showRegisteredPin(!selectedPoint);
    else infoHost.hidden=!selectedPoint && !picker?.active;
    placeMarker();
    return Boolean(reading);
  }
  function choose(point) {
    setInspectionPoint(point);
    onInspectPoint?.(selectedPoint);
  }
  const picker = compact?null:mountInspectionControls(controls, {
    infoHost,
    onModeChange(active) { host.style.cursor = active ? 'crosshair' : ''; infoHost.hidden=!active && !selectedPoint; },
    onHome() { choose(null); },
    onKey(event) { choose(stepInspectionPoint(selectedPoint ?? registration?.location.point ?? origin, event.key, event.shiftKey)); }
  });
  const observer = new ResizeObserver(placeMarker);
  observer.observe(host);
  placeMarker();
  const insetControls = !compact && inset ? doc.createElement('div') : null;
  if (insetControls) {
    host.append(insetControls);
    arrangeInsetControls(insetControls,overlay.legendElement,controls);
  } else if (!compact) host.append(controls);
  const events = new AbortController();
  const options = { signal: events.signal };
  function overUI(event) {
    return controls.contains(event.target) || event.target.closest?.('[aria-label="침수 구역 범례"]');
  }
  function unproject(clientX,clientY) {
    const rect=host.getBoundingClientRect();
    return {lon:centre.lon+(clientX-rect.left-host.clientWidth*viewCenterX)/(east*scale()),
      lat:centre.lat-(clientY-rect.top-host.clientHeight/2)/(metresPerDegree*scale())};
  }
  function pointerSpan() {
    const [a,b]=touches.values();
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))};
  }
  function limitCentre() {
    if (!geometry) return;
    const [west,south,eastBound,north]=geometry.terrain.bounds;
    centre.lon=Math.min(eastBound,Math.max(west,centre.lon)); centre.lat=Math.min(north,Math.max(south,centre.lat));
  }
  host.addEventListener('keydown', event => {
    if (event.target !== host || event.altKey || event.ctrlKey || event.metaKey) return;
    if (picker?.handleKey(event)) return;
    if (event.key === '+' || event.key === '=' || event.key === '-') {
      changeZoom(event.key === '-' ? .8 : 1.25);
    } else if (event.key.startsWith('Arrow')) {
      const step = 32 / scale();
      const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
      const dy = Number(event.key === 'ArrowUp') - Number(event.key === 'ArrowDown');
      centre = {lon:centre.lon + dx * step / east, lat:centre.lat + dy * step / metresPerDegree};
      limitCentre(); redraw();
    } else return;
    event.preventDefault();
  }, options);
  host.addEventListener('wheel', event => {
    if (overUI(event)) return;
    event.preventDefault();
    changeZoom(event.deltaY < 0 ? 1.15 : 1 / 1.15);
  }, { ...options, passive: false });
  host.addEventListener('pointerdown', event => {
    if (event.button !== 0 || overUI(event)) return;
    if (event.pointerType==='touch') {
      touches.set(event.pointerId,{x:event.clientX,y:event.clientY}); host.setPointerCapture(event.pointerId);
      if (touches.size>=2) {
        drag=null; const span=pointerSpan();
        pinch={zoom,distance:span.distance,anchor:unproject(span.x,span.y)}; return;
      }
    } else if (!event.isPrimary) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, centre, moved: false };
    host.setPointerCapture(event.pointerId);
  }, options);
  host.addEventListener('pointermove', event => {
    if (touches.has(event.pointerId)) touches.set(event.pointerId,{x:event.clientX,y:event.clientY});
    if (pinch && touches.size>=2) {
      const span=pointerSpan();
      zoom=clampZoom(pinch.zoom*span.distance/pinch.distance);
      const at=unproject(span.x,span.y);
      centre={lon:centre.lon+pinch.anchor.lon-at.lon,lat:centre.lat+pinch.anchor.lat-at.lat};
      limitCentre(); redraw(); return;
    }
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    centre = { lon: drag.centre.lon - dx / (east * scale()), lat: drag.centre.lat + dy / (metresPerDegree * scale()) };
    limitCentre();
    redraw();
  }, options);
  host.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    if (!compact && !drag.moved) {
      const point=unproject(event.clientX,event.clientY);
      if (!picker.active) overlay.selectPoint(point);
      else if (geometry && frame) choose(point);
    }
    drag = null;
  }, options);
  function releasePointer(event) {
    touches.delete(event.pointerId);
    if (touches.size<2) pinch=null;
    if (drag?.id===event.pointerId) drag=null;
  }
  for (const name of ['pointerup','pointercancel','lostpointercapture']) host.addEventListener(name,releasePointer,options);
  return { render(next, registered = null) {
    if (disposed) return;
    registration = registered;
    const target=next?.location;
    frame=target && (!frameSiteId || frameSiteId===target.site_id)
      && Math.abs(target.point.lon-origin.lon)<1e-7 && Math.abs(target.point.lat-origin.lat)<1e-7 ? next : null;
    const nextHome = registration?.location.point ?? origin;
    if (frame && (nextHome.lat !== homePoint.lat || nextHome.lon !== homePoint.lon)) {
      homePoint = { ...nextHome };
      if (!compact) {
        centre = { ...homePoint };
        zoom = initialMapZoom;
      }
    }
    districtField = frame ? model?.forFrame(frame) ?? null : null;
    layer.update(districtField);
    districtLegend?.render(districtField);
    overlay.render(registration && frame ? registration : frame);
    setInspectionPoint(selectedPoint);
  }, redraw, setViewpoint, setInspectionPoint, getInspection() { return disposed?null:reading; },
  getDistrictCoverage() { return districtCoverage(districtField); }, dispose() {
    if (disposed) return; disposed=true;
    events.abort(); observer.disconnect(); picker?.dispose(); controls.remove(); insetControls?.remove();
    infoHost.remove(); marker.remove(); host.style.cursor = ''; districtLegend?.dispose(); layer.dispose(); overlay.dispose();
    if (host.style.touchAction==='none') host.style.touchAction=originalTouchAction;
    if (initialTabIndex === null) host.removeAttribute('tabindex'); else host.setAttribute('tabindex',initialTabIndex);
  } };
}
