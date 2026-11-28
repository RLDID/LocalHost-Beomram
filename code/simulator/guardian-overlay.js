import { areaAt, readAreas, readSiteGeometry, sourceAreaTitle } from './guardian-overlay-geometry.js';
import { displayDepthReason } from './guardian-state.js';
import { paintGuardianMap } from './guardian-overlay-paint.js';
import { sourceDetails } from './operator-district-legend.js';

const metres = n => Number(n.toFixed(2)) === n ? n.toFixed(2) : String(n);
const rangeText = ([lo, hi]) => `${metres(lo)}–${metres(hi)} m`;

function element(doc, tag, style, parent) {
  const node = doc.createElement(tag);
  node.style.cssText = style;
  parent.append(node);
  return node;
}

/** Mount in a viewport-sized host. project(point) returns CSS pixels relative to that host. */
export function mountGuardianOverlay(container, { project, quality = 'auto', paintGroundOverlay, paintBaseMap=false, compact=false } = {}) {
  if (!container?.ownerDocument || typeof project !== 'function') throw new TypeError('지도 호스트와 투영 함수가 필요합니다.');
  const doc = container.ownerDocument, win = doc.defaultView;
  const initialPosition = container.style.position;
  const positioned = win.getComputedStyle(container).position === 'static';
  if (positioned) container.style.position = 'relative';
  const root = element(doc, 'div', 'position:absolute;inset:0;overflow:hidden;pointer-events:none;isolation:isolate;font:14px/1.35 system-ui,sans-serif;color:#202d36;', container);
  const canvas = element(doc, 'canvas', 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;', root);
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  const pin = element(doc, 'div', 'position:absolute;transform:translate(-50%,-50%);pointer-events:none;white-space:nowrap;', root);
  pin.setAttribute('role', 'img');
  element(doc, 'span', 'display:block;width:10px;height:10px;box-sizing:border-box;border-radius:50%;background:#172d3b;border:2px solid white;box-shadow:0 0 0 1px #172d3b;', pin);
  const pinLabel = element(doc, 'span', 'position:absolute;left:13px;top:-6px;padding:2px 7px;border-radius:3px;background:#182e3f;color:white;font-weight:650;', pin);
  const panel = compact ? null : element(doc, 'section', 'position:absolute;left:6px;bottom:var(--beomram-legend-bottom,6px);max-width:var(--beomram-legend-max-width,calc(100% - 12px));max-height:44%;overflow:auto;box-sizing:border-box;border:1px solid #b5c4ce;border-radius:6px;background:rgba(251,253,255,.96);padding:4px 6px;pointer-events:auto;', root);
  panel?.setAttribute('aria-label', '침수 구역 범례');
  panel?.addEventListener('pointerdown', event => event.stopPropagation());
  if (panel && paintBaseMap) panel.style.maxWidth='51%';
  const disclosure=panel && paintBaseMap ? sourceDetails(panel) : null;
  const source=disclosure || panel;
  const fixture = source && element(doc, 'small', 'color:#315671;margin-right:6px;', source);
  const status = source && element(doc, 'strong', 'font-size:13px;', source);
  const pinFallback = panel && element(doc, 'p', 'margin:3px 0 0;font-size:12px;', panel);
  const ranges = source && element(doc, 'div', 'display:flex;flex-wrap:wrap;gap:4px;', source);
  if (ranges && disclosure) { ranges.setAttribute('role','group'); ranges.setAttribute('aria-label','원천 수심 구간 선택'); }
  const detail = source && element(doc, 'output', 'display:block;font-size:12px;margin-top:2px;', source);
  detail?.setAttribute('aria-live', 'polite');
  if (compact) pinLabel.hidden=true;
  const besideInset = paintBaseMap && !compact && container.closest('.operator-map-with-inset');
  const low = quality === 'low' || (quality === 'auto' && (win.navigator.hardwareConcurrency <= 4 || win.navigator.deviceMemory <= 2));
  let site = null, frame = null, areas = [], selected = null, disposed = false;
  let buttons = [], paintedAreas = [], pinVisible=true;

  function xy(point) {
    // A web map may temporarily have no projection during SDK startup or teardown.
    try {
      const p = project({ lon: point.lon, lat: point.lat });
      return Number.isFinite(p?.x) && Number.isFinite(p?.y) ? p : null;
    } catch { return null; }
  }

  function redraw() {
    if (disposed) return;
    const { width, height } = root.getBoundingClientRect();
    const dpr = Math.min(low ? 1 : 2, win.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx?.clearRect(0, 0, w / dpr, h / dpr);
    paintedAreas = [];
    pin.hidden = true;
    if (pinFallback) pinFallback.hidden = !frame || !pinVisible;
    if (!frame || !width || !height) return;
    if (ctx) {
      const datum = (frame.mapFrame ?? frame).location.point;
      const drawn = paintGuardianMap(ctx, xy, site, areas, selected, datum, low, paintGroundOverlay,paintBaseMap);
      if (!drawn) return;
      paintedAreas = drawn;
    }
    const anchor = xy(frame.location.point);
    if (pinVisible && anchor && anchor.x >= 0 && anchor.y >= 0 && anchor.x <= width && anchor.y <= height) {
      pin.style.left = `${anchor.x}px`;
      pin.style.top = `${anchor.y}px`;
      pin.hidden = false;
      if (pinFallback) pinFallback.hidden = true;
      const flip = anchor.x + 10 + pinLabel.offsetWidth > width || (besideInset && anchor.x >= pinLabel.offsetWidth + 10);
      pinLabel.style.left = flip ? 'auto' : '13px';
      pinLabel.style.right = flip ? '13px' : 'auto';
    }
  }

  function select(area, groundM = null) {
    selected = area;
    for (const { node, entry } of buttons) node.setAttribute('aria-pressed', String(area === entry));
    let text = '';
    if (area) {
      text = `${area.name} · 지면 위 ${rangeText(area.rangeM)}`;
      if (area.rangeM[0] === 0 && area.rangeM[1] > 0) text += ' · 가능 범위';
      if (Number.isFinite(groundM)) text += ` · 지면 표고 ${groundM.toFixed(1)} m`;
      else if (area.parts.some(p => !p.groundRangeM)) text += ' · 표고 자료 없음, 평면 표시';
      else {
        const lo = Math.min(...area.parts.map(p => p.groundRangeM[0])).toFixed(1);
        const hi = Math.max(...area.parts.map(p => p.groundRangeM[1])).toFixed(1);
        text += ` · 구역 지면 표고 ${lo === hi ? lo : lo + '–' + hi} m`;
      }
    }
    if (detail) { detail.textContent = text; detail.hidden = !text; }
    redraw();
    return area ? { id: area.id, name: area.name, rangeM: [...area.rangeM], groundM } : null;
  }

  function refresh() {
    const extent = (frame?.mapFrame ?? frame)?.extent;
    const data = readAreas(extent, site?.terrain);
    areas = data.areas;
    if (!panel) { selected=null; redraw(); return; }
    fixture.hidden = frame?.mode !== 'fixture';
    fixture.textContent = fixture.hidden ? '' : '침수 상황 예시';
    status.textContent = !frame ? '지점 자료 대기' : paintGroundOverlay ? sourceAreaTitle(areas, extent) : data.status;
    ranges.replaceChildren();
    buttons = [];
    for (const entry of areas) {
      const node = element(doc, 'button', 'display:inline-flex;align-items:center;gap:4px;min-height:32px;border:1px solid #d3d7da;border-radius:4px;background:white;color:inherit;font:inherit;font-size:12px;cursor:pointer;', ranges);
      node.type = 'button';
      node.setAttribute('aria-label', `${entry.name} ${rangeText(entry.rangeM)}`);
      element(doc, 'span', `display:inline-block;width:12px;height:12px;border-radius:2px;background:${entry.color};`, node);
      node.append(doc.createTextNode(rangeText(entry.rangeM)));
      node.addEventListener('click', event => { event.stopPropagation(); select(entry); });
      buttons.push({ node, entry });
    }
    select(null);
  }

  function render(next) {
    if (disposed) return;
    frame = next || null;
    if (site?.siteId !== frame?.location.site_id) site = null;
    if (frame) {
      const depth = frame.quality === 'estimated' ? `${frame.depthCm} cm` : frame.quality === 'range_only' ? `${frame.rangeCm[0]}–${frame.rangeCm[1]} cm` : '수심 자료 없음';
      pinLabel.textContent = paintBaseMap && frame.mode==='fixture' ? depth+' · 시연' : depth;
      pin.setAttribute('aria-label', `${frame.location.label} · ${depth}`);
      if (pinFallback) pinFallback.textContent = [frame.location.label, depth, displayDepthReason(frame.reason)].filter(Boolean).join(' · ');
    }
    refresh();
  }

  function setGeometry(data) {
    if (disposed || (data && frame && data.site_id !== frame.location.site_id)) return false;
    site = readSiteGeometry(data,paintBaseMap);
    refresh();
    return true;
  }

  function selectPoint(point) {
    if (disposed || !Number.isFinite(point?.lon) || !Number.isFinite(point?.lat)) return null;
    const geographic = areaAt(areas, point);
    const tap = xy(point);
    let area = geographic;
    if (ctx && tap && paintedAreas.length) {
      ctx.save();
      ctx.resetTransform(); // Cached Path2D paths and the map tap are both in CSS pixels.
      const hit = paintedAreas.findLast(({ paths }) => paths.some(p => ctx.isPointInPath(p, tap.x, tap.y, 'evenodd')));
      ctx.restore();
      if (hit) area = hit.area;
    }
    // A raised face can be outside its geographic footprint on the flat SDK map.
    // Only report a sampled ground elevation when it belongs to the selected polygon.
    const groundM = area && area === geographic ? site?.terrain?.sample(point.lon, point.lat) ?? null : null;
    return select(area, groundM);
  }

  const observer = win.ResizeObserver && new win.ResizeObserver(redraw);
  if (observer) observer.observe(root);
  else win.addEventListener('resize', redraw);
  refresh();
  return {
    render, setGeometry, redraw, selectPoint, legendElement: panel, sourceDetailsElement:disclosure,
    showRegisteredPin(show) {
      if (pinVisible===show) return;
      pinVisible=show; redraw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (observer) observer.disconnect();
      else win.removeEventListener('resize', redraw);
      root.remove();
      if (positioned && container.style.position === 'relative') container.style.position = initialPosition;
      site = frame = selected = null;
      areas = buttons = paintedAreas = [];
    }
  };
}
