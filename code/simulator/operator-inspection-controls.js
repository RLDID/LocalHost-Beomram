import { displayDepthReason } from './guardian-state.js';

/** Shared controls for the operator's local person pin in the WebGL and flat maps. */
export function mountInspectionControls(nav, { infoHost, onModeChange, onHome, onKey }) {
  const doc = nav.ownerDocument;
  const events = new AbortController();
  const options = { signal: events.signal };
  function button(label) {
    const node = doc.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.style.cssText = 'min-height:34px;padding:3px 7px;border:1px solid #adc0bf;border-radius:4px;background:#fff;color:#183a3f;cursor:pointer;font:600 12px/1.2 system-ui,sans-serif';
    nav.append(node);
    return node;
  }
  const toggle = button('사람 위치 조정');
  const home = button('사람 원위치');
  const info = doc.createElement('div');
  info.setAttribute('role', 'status');
  info.setAttribute('aria-label', '사람 위치 정보');
  info.style.cssText = 'margin-top:2px;color:#203c40;font:600 11px/1.35 system-ui,sans-serif;overflow-wrap:anywhere';
  const hint = doc.createElement('div');
  hint.style.cssText = 'margin-top:2px;color:#355b5f;font:11px/1.3 system-ui,sans-serif';
  hint.textContent = '지도 누르기 · 방향키 5m · Shift 25m · Esc 종료';
  toggle.setAttribute('aria-description', hint.textContent);
  infoHost.append(info, hint);
  let active = false;
  let reading = null;

  function update() {
    toggle.setAttribute('aria-pressed', String(active));
    toggle.style.background = active ? '#1d5055' : '#fff';
    toggle.style.color = active ? '#fff' : '#183a3f';
    toggle.disabled = !reading;
    hint.hidden = !active;
    home.hidden = !reading || reading.atRegistered && !active;
  }
  function setMode(enabled) {
    const next = Boolean(enabled && reading);
    if (next === active) return;
    active = next;
    update();
    onModeChange(active);
  }
  toggle.addEventListener('click', () => setMode(!active), options);
  function handleKey(event) {
    if (!active || event.altKey || event.ctrlKey || event.metaKey) return false;
    if (event.key === 'Escape' || event.key === 'Enter') {
      setMode(false);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      onKey(event);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  toggle.addEventListener('keydown', handleKey, options);
  home.addEventListener('click', () => {
    toggle.focus({ preventScroll: true });
    setMode(false);
    onHome();
  }, options);
  function render(value) {
    reading = value;
    if (!value) setMode(false);
    update();
    info.hidden = !value || value.atRegistered;
    const data = info.dataset;
    data.location = !value ? 'pending' : value.atRegistered ? 'registered' : 'explored';
    data.quality = value?.quality ?? 'unavailable';
    data.source = value?.source ?? 'unavailable';
    data.kind = value?.kind ?? 'unknown';
    for (const [key, v] of [['lat', value?.point.lat], ['lon', value?.point.lon], ['groundM', value?.groundM], ['areaId', value?.areaId]]) {
      if (v == null) delete data[key];
      else data[key] = String(v);
    }
    const parts = [];
    info.title = value ? [value.point.lat.toFixed(5) + ', ' + value.point.lon.toFixed(5),
      Number.isFinite(value.groundM) ? '모델 표고 ' + value.groundM.toFixed(1) + ' m' : '',displayDepthReason(value.reason)].filter(Boolean).join(' · ') : '';
    if (value && !value.atRegistered) {
      parts.push(value.source === 'source-area' ? (value.areaName || '구역 수심') : '탐색 지점');
      if (value.quality === 'range_only') parts.push(value.rangeCm.join('–') + ' cm');
      else if (value.quality === 'estimated') parts.push(value.depthCm + ' cm');
      else parts.push(({ocean:'바다 · 육상 수심 미산출',coast:'해안선 · 수심 미산출',outside:'지형 범위 밖 · 수심 미산출',unknown:'지면 자료 없음 · 수심 미산출'})[value.kind] || displayDepthReason(value.reason) || '수심 미산출');
    }
    const summary = parts.join(' · ');
    if (info.textContent !== summary) info.textContent = summary;
  }
  render(null);
  return {
    get active() { return active; },
    render, setMode, handleKey,
    dispose() { events.abort(); toggle.remove(); home.remove(); info.remove(); hint.remove(); }
  };
}
