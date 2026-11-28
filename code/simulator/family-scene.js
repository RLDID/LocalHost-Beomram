import { createFamilyMap } from './family-map.js';
import { showCrossingReferenceZero } from './crossing-reference.js';
import { createFamilyFeed, directFamilyFrame, familyProfile, initialReading, sameFamilyPoint } from './family-scene-input.js';
import { mountGuardianPerson } from './guardian-person.js';
import { fitInsetToMap, personInsetBox, personInsetWidth } from './person-inset-layout.js';
import { inOperatorBounds, operatorCredits } from './operator-world-data.js';

const viewpoints = new Map([['overview','전체'], ['near','가까이'], ['top','위에서']]);

function makeLayout(host, changePov, creditsPlacement) {
  const doc = host.ownerDocument;
  function make(parent, tag, css = '') {
    const el = doc.createElement(tag);
    if (css) el.style.cssText = css;
    parent.append(el);
    return el;
  }
  const root = make(host, 'section', 'position:relative;display:grid;grid-template-rows:minmax(0,1fr) auto;width:100%;height:100%;min-height:145px;isolation:isolate;box-sizing:border-box;color:#203d4d;background:#f5f8fa;font:13px/1.35 system-ui,sans-serif');
  root.dataset.familyScene = '';
  root.dataset.familyLayout = 'inset';
  root.setAttribute('aria-label','가족 위치와 수심');
  const mapPane = make(root, 'div', 'position:relative;min-height:0;overflow:hidden;border:1px solid #c8d5db;border-radius:9px;');
  const viewport = make(mapPane, 'div', 'position:absolute;inset:0;touch-action:none');
  viewport.dataset.familyViewport = '';
  const neutral = make(mapPane, 'div', `position:absolute;inset:0;align-content:center;text-align:center;padding:5px calc(${personInsetWidth} + var(--person-inset-gap,6px) + 4px) 5px 5px;color:#435e6a;background:#f2f6f8;overflow-wrap:anywhere`);
  const pointMark = make(neutral, 'span', 'width:10px;height:10px;margin:0 auto 7px;border:2px solid white;border-radius:50%;background:#275f79;box-shadow:0 0 0 2px #82a9b9');
  pointMark.setAttribute('aria-hidden','true');
  const place = make(neutral, 'strong', 'display:block');
  const coords = make(neutral, 'div', 'font-variant-numeric:tabular-nums;font-size:11px');
  const description = make(neutral, 'span', 'font-size:11px');
  const controls = make(mapPane, 'div', 'position:absolute;inset:0;z-index:2;pointer-events:none');
  const pov = make(controls, 'button', 'position:absolute;left:6px;bottom:5px;pointer-events:auto;min-height:30px;padding:2px 7px;color:#1e4054;background:#fff;border:1px solid #a6bcc6;border-radius:5px;font:600 12px system-ui,sans-serif');
  pov.type = 'button'; pov.setAttribute('aria-label','지도 시점 변경'); pov.addEventListener('click', changePov);
  const credits = creditsPlacement === 'page' ? null : make(root, 'footer', 'display:flex;flex-wrap:wrap;align-items:center;gap:1px 5px;padding:2px 5px;color:#36535d;font:10px/1.3 system-ui,sans-serif');
  if (credits) {
    credits.setAttribute('aria-label','지도 출처');
    for (const [label, href, attribution] of operatorCredits) {
      const link = make(credits, 'a', 'color:inherit');
      if (attribution) link.title = attribution;
      link.href = href; link.textContent = label; link.target = '_blank'; link.rel = 'noopener noreferrer';
    }
  }
  const person = make(mapPane, 'div', personInsetBox + 'border-radius:9px;box-shadow:0 2px 10px #233f4e38;overflow:hidden;pointer-events:none');
  person.dataset.familyInset = '';
  const releaseLayout = fitInsetToMap(root, mapPane);
  function showMap(mode, source, point, label) {
    root.dataset.map = mode;
    if (source) root.dataset.geometry = source; else delete root.dataset.geometry;
    const mapped = mode === 'webgl' || mode === 'flat';
    controls.style.display = mapped ? 'flex' : 'none';
    neutral.hidden = mapped || mode === 'inactive';
    pointMark.style.display = point ? 'block' : 'none';
    place.textContent = label || '현재 위치';
    coords.textContent = point ? point.lat.toFixed(5) + ', ' + point.lon.toFixed(5) : '';
    description.textContent = mode === 'loading' ? '지도 불러오는 중' : point ? '이 위치의 지형 자료 없음' : '위치 미확인';
    if (credits) credits.style.display = mapped ? 'flex' : 'none';
  }
  return { root, viewport, person, showMap, releaseLayout, viewpoint(name) {
    root.dataset.viewpoint = name;
    pov.textContent = viewpoints.get(name) + ' ▾';
    pov.title = '현재 시점 · ' + viewpoints.get(name);
  }};
}

const copyReading = r => r && { ...r, point:r.point && {...r.point}, rangeCm:r.rangeCm && [...r.rangeCm] };

/** Shared family map and physical-height portrait. The caller owns GPS, fetching and tab selection. */
export function mountFamilyScene(host, { active = true, quality = 'low', onReading, creditsPlacement = 'inline' } = {}) {
  if (!host?.ownerDocument) throw new TypeError('가족 장면 컨테이너가 필요합니다.');
  const doc = host.ownerDocument, feed = createFamilyFeed();
  let disposed = false, enabled = Boolean(active), running = false, portrait = null;
  let frame = null, profile = familyProfile(), target = null, direct = false, reading = null;
  let ticket = 0, sequence = 0, viewpoint = 'overview', lastReading = '';
  const ui = makeLayout(host, () => {
    const names = Array.from(viewpoints.keys());
    setViewpoint(names[(names.indexOf(viewpoint) + 1) % names.length]);
  }, creditsPlacement);
  const label = () => profile.locationLabel || (profile.samplePoint !== undefined ? '내 위치' : frame?.location.label);
  const map = createFamilyMap(ui.viewport, quality, {
    status: (mode, source) => ui.showMap(mode,source,target,label()),
    inspection: publish
  });
  function publish(hit) {
    if (!frame || disposed) return;
    const r = initialReading(frame, target, direct);
    if (target && !inOperatorBounds(target)) {
      r.kind = 'outside';
      if (r.source === 'unavailable') r.reason = '이 위치는 지형 자료 범위 밖입니다.';
    } else if (ui.root.dataset.map === 'loading' && r.source === 'unavailable') {
      r.reason = '이 위치의 지도 자료를 불러오는 중입니다.';
    }
    if (hit && sameFamilyPoint(hit.point,target)) {
      r.kind = hit.kind; r.groundM = hit.groundM;
      if (hit.kind === 'ocean' || hit.kind === 'coast') {
        r.source = 'unavailable'; r.quality = 'unavailable'; r.depthCm = r.rangeCm = null;
        r.reason = hit.kind === 'ocean' ? '바다 · 육상 침수심 비대상' : '해안 경계 · 육상 침수심 비대상';
      } else if (frame.environmentMode !== 'current' && r.source === 'unavailable' &&
          (!hit.atRegistered || sameFamilyPoint(frame.mapFrame?.location.point,target))) {
        r.source = hit.source; r.quality = hit.quality; r.depthCm = hit.depthCm;
        r.rangeCm = hit.rangeCm && [...hit.rangeCm]; r.reason = hit.reason;
      }
    }
    reading = r;
    ui.root.dataset.source = r.source;
    ui.root.dataset.quality = r.quality;
    const inspecting = profile.samplePoint !== undefined && !sameFamilyPoint(frame.location.point,target);
    portrait?.render({ ...frame, ...r, heightCm:profile.heightCm,
      referenceZero: profile.samplePoint === undefined && showCrossingReferenceZero(frame) && r.quality === 'unavailable',
      person:profile.avatar === 'adult-male' ? 'adult-male' : 'grandmother',
      inspection:inspecting, inspectionSurface:r.kind, location:{ ...frame.location, point:target, label:label() } });
    const signature = JSON.stringify(r);
    if (signature !== lastReading) {
      lastReading = signature;
      onReading?.(copyReading(r));
    }
  }
  function update() {
    ui.root.dataset.avatar = profile.avatar;
    ui.root.dataset.heightCm = String(profile.heightCm);
    if (!frame) return;
    target = profile.samplePoint === undefined ? frame.location.point : profile.samplePoint;
    if (running) {
      // Ready views publish synchronously. Clear a previous reading while a new map loads.
      map.update(frame.mapFrame ?? frame,target,direct);
      if (ui.root.dataset.map === 'loading') publish(null);
    } else publish(null);
  }
  function syncActive() {
    const next = enabled && !doc.hidden && !disposed;
    ui.root.dataset.active = String(next);
    if (running === next) return;
    running = next;
    if (next) {
      portrait = mountGuardianPerson(ui.person, {compact:true, minimal:true, quality});
      if (!frame) ui.showMap('unavailable',null,null,'');
      update();
    } else {
      map.suspend();
      portrait?.dispose(); portrait = null;
    }
  }
  function setViewpoint(next) {
    if (disposed || !viewpoints.has(next)) return false;
    viewpoint = next;
    ui.viewpoint(next);
    map.setViewpoint(next);
    return true;
  }
  const accepts = request => !disposed && (request === undefined || request === ticket);
  function accept(next, options, isDirect) {
    frame = next; profile = options; direct = isDirect; update(); return true;
  }
  ui.root.dataset.avatar = profile.avatar; ui.root.dataset.heightCm = String(profile.heightCm);
  ui.showMap('inactive',null,null,'');
  setViewpoint('overview');
  doc.addEventListener('visibilitychange', syncActive);
  syncActive();
  return {
    beginUpdate() { return ++ticket; },
    setState(state, options, request) {
      if (!accepts(request)) return false;
      const nextProfile = familyProfile(options);
      if (!nextProfile) return false;
      const next = feed.accept(state);
      if (next && request === undefined) ++ticket;
      return next ? accept(next,nextProfile,false) : false;
    },
    setPoint(input, request) {
      if (!accepts(request)) return false;
      const nextProfile = familyProfile(input);
      const next = nextProfile && directFamilyFrame(input,++sequence);
      if (!next) return false;
      if (request === undefined) ++ticket;
      nextProfile.samplePoint = undefined;
      return accept(next,nextProfile,true);
    },
    getReading() { return copyReading(reading); },
    setViewpoint,
    setActive(value) {
      if (disposed) return;
      enabled = Boolean(value); syncActive();
    },
    dispose() {
      if (disposed) return;
      disposed = true; ++ticket;
      doc.removeEventListener('visibilitychange', syncActive);
      syncActive(); feed.dispose();
      reading = frame = target = null;
      ui.releaseLayout();
      ui.root.remove();
    }
  };
}
