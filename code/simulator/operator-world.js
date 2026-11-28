import { createGuardianFrames, samePoint } from './guardian-state.js';
import { showCrossingReferenceZero } from './crossing-reference.js';
import { mountGuardianPerson } from './guardian-person.js';
import { mountOperatorFlat } from './operator-world-flat.js';
import { fitInsetToMap, personInsetBox, personInsetWidth } from './person-inset-layout.js';
import { inOperatorBounds, loadOperatorGeometry, operatorCredits, operatorGeometryPath, operatorSite } from './operator-world-data.js';

/** Full-size operator map with camera controls and a movable inspection point. */
export function mountOperatorWorld({ map, person, quality = 'auto', compact = true, creditsPlacement = 'inline' }) {
  if (!map?.ownerDocument) throw new TypeError('운영자 지도 컨테이너가 필요합니다.');
  const doc = map.ownerDocument;
  const root = doc.createElement('div');
  root.style.cssText = 'display:grid;width:100%;height:100%;grid-template-rows:minmax(0,1fr) auto;overflow:hidden;background:#e0e8e9';
  const viewport = doc.createElement('div');
  viewport.style.cssText = 'position:relative;min-height:0;overflow:hidden;touch-action:none';
  const strip = doc.createElement('div');
  strip.style.cssText = 'display:flex;align-items:center;flex-wrap:wrap;gap:2px 5px;padding:2px 6px;background:#fafbf8;color:#344a4b;font:11px/1.35 system-ui,sans-serif';
  const notice = doc.createElement('span');
  notice.setAttribute('role', 'status');
  notice.setAttribute('aria-label', '도시 지도 상태');
  strip.append(notice);
  const credit = doc.createElement('span');
  if (creditsPlacement === 'page') {
    strip.style.paddingBlock = '0';
  } else {
    credit.style.marginInlineStart = 'auto';
    for (const [label, href, attribution] of operatorCredits) {
      if (credit.childNodes.length) credit.append(' · ');
      const link = doc.createElement('a');
      link.href = href; link.textContent = label; link.target = '_blank'; link.rel = 'noopener noreferrer';
      if (attribution) link.title = attribution;
      link.style.color = 'inherit'; credit.append(link);
    }
    strip.append(credit);
  }
  root.append(viewport, strip); map.append(root);
  const overlaySlot = person && person.parentElement === map.parentElement &&
    doc.defaultView.getComputedStyle(person).position === 'absolute';
  const portrait = person ? mountGuardianPerson(person, { compact: compact || overlaySlot, minimal: overlaySlot, quality, defaultHeightCm: 155 }) : null;
  let footerSize;
  const releaseLayout = overlaySlot ? fitInsetToMap(map, root, person) : null;
  if (overlaySlot) {
    root.classList.add('operator-map-with-inset');
    person.classList.add('operator-person-inset');
    const style = doc.createElement('style');
    style.textContent = `
      .operator-person-inset:has(> [data-guardian-person]) { ${personInsetBox}
        bottom:calc(var(--person-inset-gap,6px) + var(--operator-footer-height,0px));
        max-height:calc(100% - 2 * var(--person-inset-gap,6px) - var(--operator-footer-height,0px)); }
      .operator-person-inset > [data-guardian-person].gp-mini .gp-stage { height:auto; }
      .operator-map-with-inset { --operator-inset-width:${personInsetWidth}; }
    `;
    root.append(style);
    footerSize = new ResizeObserver(() => person.style.setProperty('--operator-footer-height', strip.offsetHeight + 'px'));
    footerSize.observe(strip);
  }
  let current = null, view = null, request = null, anchor = null, personPoint = null;

  function drawPortrait() {
    if (!current) { portrait?.render(null); return; }
    const reading = personPoint && view?.getInspection();
    if (!personPoint || (reading?.atRegistered && samePoint(personPoint, current.location.point))) {
      portrait?.render({ ...current, referenceZero: showCrossingReferenceZero(current) });
      return;
    }
    const label = reading?.source === 'district-model' ? '동네 탐색 지점' :
      reading?.areaName ? '원천 구역 · ' + reading.areaName : '지도 탐색 지점';
    portrait?.render({ ...current, inspection: true, inspectionSurface: reading?.kind,
      location: { ...current.location, point: personPoint, label },
      quality: reading?.quality ?? 'unavailable', depthCm: reading?.depthCm ?? null,
      rangeCm: reading?.rangeCm ?? null, reason: reading?.reason ?? null });
  }

  function onInspectPoint(point) {
    personPoint = point ? { lat: point.lat, lon: point.lon } : null;
    drawPortrait();
  }

  function renderView() {
    if (view && current) {
      view.render(current.mapFrame ?? current,current.mapFrame ? current : null);
      const target = personPoint ?? current.location.point;
      if ((current.mapFrame || personPoint) && !samePoint(view.getInspection()?.point,target)) view.setInspectionPoint(personPoint);
    }
    drawPortrait();
  }

  function release() {
    request?.abort();
    request = null;
    view?.dispose(); view = null;
    viewport.replaceChildren();
    anchor = personPoint = null;
  }

  function flat(geometry, message) {
    view?.dispose(); viewport.replaceChildren();
    view = mountOperatorFlat(viewport, { geometry, origin: (current.mapFrame ?? current).location.point, onInspectPoint });
    root.dataset.operatorRenderer = 'flat';
    notice.textContent = message;
    renderView();
  }

  async function open(frame) {
    const pending = new AbortController();
    request = pending;
    const { point } = frame.location;
    root.dataset.operatorGeometry = 'loading';
    root.dataset.operatorRenderer = 'loading';
    credit.hidden = true;
    notice.textContent = '도시 지형을 불러오는 중입니다.';
    if (frame.location.site_id !== operatorSite) {
      root.dataset.operatorGeometry = 'unavailable';
      flat(null, '이 등록 지점의 지형·건물 자료가 없습니다.');
      return;
    }
    const cityModule = import('./operator-city.js').catch(() => null);
    try {
      const [{ geometry, source }, engine] = await Promise.all([loadOperatorGeometry(operatorGeometryPath, pending.signal), cityModule]);
      if (pending.signal.aborted) return;
      if (!inOperatorBounds(point, geometry.terrain.bounds)) {
        root.dataset.operatorGeometry = 'unavailable';
        flat(null, '등록 지점이 지형 자료 범위 밖에 있습니다.');
        return;
      }
      root.dataset.operatorGeometry = source;
      credit.hidden = false;
      const reduced = source === 'block' ? '상세 도시 자료 없음 · 기본 한 블록 표시' : '';
      function useFlatMap() {
        if (!pending.signal.aborted) flat(geometry, [reduced, '입체 지도 표시 불가 · 평면 지도'].filter(Boolean).join(' / '));
      }
      if (!engine) { useFlatMap(); return; }
      try {
        view = engine.mountOperatorCity(viewport, { geometry, origin: point, quality, onUnavailable: useFlatMap, onInspectPoint });
        root.dataset.operatorRenderer = 'webgl';
        notice.textContent = reduced;
        renderView();
      } catch {
        useFlatMap();
      }
    } catch {
      if (pending.signal.aborted) return;
      root.dataset.operatorGeometry = 'unavailable';
      flat(null, '도시 공간자료를 불러오지 못했습니다.');
    }
  }

  function update(frame) {
    current = frame;
    if (!frame) {
      release(); root.dataset.operatorGeometry = 'none'; root.dataset.operatorRenderer = 'none';
      notice.textContent = '등록 지점 자료 대기'; credit.hidden = true;
      drawPortrait();
      return;
    }
    const reference = frame.mapFrame ?? frame;
    const { site_id: id, point: { lat, lon } } = reference.location;
    if (anchor?.id === id && anchor.lat === lat && anchor.lon === lon) {
      renderView();
      return;
    }
    release();
    anchor = { id, lat, lon };
    drawPortrait();
    void open(reference);
  }
  const frames = createGuardianFrames(update);
  update(null);
  return {
    beginUpdate: frames.beginUpdate, selectLocation: frames.selectLocation,
    setState: frames.setState, setExtent: frames.setExtent,
    setPersonPoint(point) {
      if (!view || !current || root.dataset.operatorGeometry === 'unavailable') return false;
      if (point !== null && (!Number.isFinite(point?.lat) || Math.abs(point.lat) > 90 ||
          !Number.isFinite(point?.lon) || Math.abs(point.lon) > 180)) return false;
      if (!view.setInspectionPoint(point)) return false;
      const reading = view.getInspection();
      if (!reading) return false;
      onInspectPoint(reading.atRegistered ? null : reading.point);
      return true;
    },
    getPersonInspection() {
      const value = view?.getInspection();
      return value ? { ...value, point: { ...value.point }, rangeCm: value.rangeCm ? [...value.rangeCm] : null } : null;
    },
    getDistrictCoverage() { return view?.getDistrictCoverage() ?? null; },
    redrawMap() { view?.redraw?.(); },
    dispose() {
      frames.dispose(); release();
      portrait?.dispose();
      if (overlaySlot) {
        releaseLayout();
        footerSize.disconnect();
        person.style.removeProperty('--operator-footer-height');
        person.classList.remove('operator-person-inset');
      }
      current = null; root.remove();
    }
  };
}
