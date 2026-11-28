import { articulationAt, poseAt } from './guardian-person-motion.js';
import { depthColorCm } from './operator-district-palette.js';

const styles = `
[data-guardian-person]{display:block;box-sizing:border-box;min-width:0;background:#fff;color:#182e36;border:1px solid #cddada;border-radius:13px;overflow:hidden;font:normal 15px/1.4 system-ui,sans-serif;text-align:left;color-scheme:light}
[data-guardian-person] *{box-sizing:border-box}
.gp-summary{padding:6px 12px}
.gp-reading{font-variant-numeric:tabular-nums;font-weight:750;font-size:clamp(24px,6vw,34px);line-height:1.2;color:#0f434f;overflow-wrap:anywhere}
.gp-stage{--gp-rail:46px;position:relative;width:100%;height:clamp(230px,38dvh,370px);overflow:hidden;background:linear-gradient(155deg,#f4f6f1 0%,#e2ebe6 72%,#d8e4dd)}
.gp-model{position:absolute;inset:0 var(--gp-rail) 0 0}
.gp-model canvas{position:absolute;inset:0;display:block;height:100%;width:100%}
.gp-silhouette{position:absolute;bottom:10%;left:0;width:100%;height:var(--gp-figure-height);pointer-events:none}
[data-guardian-person][data-renderer="webgl"] .gp-silhouette,[data-guardian-person][data-avatar="adult-male"] .gp-elder,[data-guardian-person][data-avatar="elderly-female"] .gp-adult{display:none}
.gp-ground{position:absolute;inset:90% 0 0;background:linear-gradient(#c2d1c9,#d4ded7);border-top:1px solid #758c83}
.gp-model:before{content:"";position:absolute;bottom:8.5%;height:3%;width:33%;left:33.5%;border-radius:50%;background:#60706840}
.gp-ruler{position:absolute;inset:0 0 0 auto;width:var(--gp-rail);border-left:1px solid #849d99;background:#eef5f2d9;color:#304d51;pointer-events:none}
.gp-tick{position:absolute;left:0;display:flex;align-items:center;gap:3px;transform:translateY(50%);font:600 11px/1 system-ui,sans-serif;font-variant-numeric:tabular-nums}
.gp-tick:before{content:"";width:7px;height:1px;background:#647f7d}
.gp-tick:empty:before{width:4px;background:#889e9b}
.gp-water{position:absolute;left:0;right:var(--gp-rail);pointer-events:none;background:linear-gradient(0deg,color-mix(in srgb,var(--gp-line) 32%,transparent),color-mix(in srgb,var(--gp-line) 21%,transparent))}
.gp-water:before,.gp-water[data-kind="range_only"]:after{content:"";position:absolute;left:0;right:0;top:0;border-top:2px solid var(--gp-line);transform:translateY(-50%);filter:drop-shadow(0 .5px .3px #29465b70)}
.gp-water[data-kind="range_only"]{background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--gp-line) 23%,transparent) 0 4px,color-mix(in srgb,var(--gp-line) 9%,transparent) 4px 9px)}
.gp-water[data-kind="range_only"]:before,.gp-water[data-kind="range_only"]:after{border-top-style:dashed}
.gp-water[data-kind="range_only"]:after{top:100%;border-color:var(--gp-lower-line)}
.gp-ruler:after{content:"cm";position:absolute;top:2px;right:3px;font:600 9px/1 system-ui,sans-serif;color:#455e64}
[data-guardian-person] [hidden]{display:none!important}
[data-guardian-person][data-compact="true"]{container-type:inline-size}
[data-guardian-person][data-compact="true"] .gp-stage{--gp-rail:36px;height:clamp(150px,21dvh,195px)}
[data-guardian-person][data-compact="true"] .gp-summary{padding:3px 6px}
[data-guardian-person][data-compact="true"] .gp-reading{font-size:clamp(14px,11cqi,20px);line-height:1.2}
[data-guardian-person].gp-mini{container:gp-inset / size;display:grid;grid-template-rows:auto minmax(0,1fr);width:100%;height:100%;min-height:0;border-radius:9px}
@container gp-inset (max-height:155px){
  [data-guardian-person].gp-mini .gp-summary{display:flex;align-items:center;padding:0 4px}
  [data-guardian-person].gp-mini .gp-summary .gp-reading{font-size:14px;line-height:1.1}
  [data-guardian-person].gp-mini .gp-baseline .gp-reading{top:auto;bottom:2px}
}
@container gp-inset (max-width:100px){
  [data-guardian-person].gp-mini .gp-summary{padding:1px 3px}
  [data-guardian-person].gp-mini .gp-summary .gp-reading{font-size:13px;line-height:1.1}
}
[data-guardian-person].gp-mini .gp-stage{--gp-rail:24px;height:auto;min-height:0}
.gp-mini .gp-tick{font-size:9px;gap:1px}
.gp-mini .gp-tick:before{width:4px}
.gp-baseline{position:absolute;left:0;right:var(--gp-rail);bottom:10%;height:0;border-top:2px dashed #526961}
[data-guardian-person] .gp-baseline .gp-reading{position:absolute;top:0;left:4px;color:#293f36;font:700 clamp(10px,8cqi,13px)/1 system-ui,sans-serif;white-space:nowrap}
[data-guardian-person].gp-mini .gp-baseline .gp-reading{font-size:clamp(12px,8cqi,13px)}
[data-guardian-person].gp-mini[data-reference-zero="true"]{grid-template-rows:minmax(0,1fr)}
`;

const formatNumber = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 15 });
function position(cm, view) {
  return 100 * (cm - view.bottom) / (view.top - view.bottom);
}

export function mountGuardianPerson(container, options = {}) {
  const doc = container.ownerDocument;
  function element(tag, parent, className) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  const card = element('section', container);
  card.dataset.guardianPerson = '';
  card.dataset.compact = String(Boolean(options.compact));
  if (options.minimal) card.className = 'gp-mini';
  card.setAttribute('aria-label', '등록 지점의 인물과 수심');
  element('style', card).textContent = styles;
  const summary = element('div', card, 'gp-summary');
  const reading = element('strong', summary, 'gp-reading');
  reading.setAttribute('aria-live', 'polite');
  reading.setAttribute('aria-atomic', 'true');
  const stage = element('div', card, 'gp-stage');
  stage.setAttribute('role', 'img');
  element('div', stage, 'gp-ground');
  const model = element('div', stage, 'gp-model');
  // The local silhouettes share the WebGL model's height scale and foot datum during loading or context loss.
  model.innerHTML = `<svg class="gp-silhouette" viewBox="0 0 64 170" preserveAspectRatio="xMidYMax meet" aria-hidden="true">
    <g class="gp-elder">
      <path fill="#5a6980" d="M18 83h27l-2 81H33l-3-54-4 54h-9z"/>
      <path fill="#d68067" d="M23 31q-9 2-11 13L5 78l8 3 9-28-5 40q16 5 30-1l-5-41 8 22 9-3-13-32-9-5z"/>
      <path d="M53 71q5-3 5 4l-4 94" fill="none" stroke="#986644" stroke-width="3"/>
      <ellipse cx="30" cy="18" rx="12" ry="15" fill="#edc1a1"/>
      <path fill="#9d9fab" d="M17 18Q14 2 28 1q16-5 17 15l-5 6-2-13q-9 9-21 9"/>
    </g>
    <g class="gp-adult">
      <path fill="#384d62" d="M17 81h30l-4 83H33l-2-58-4 58H17z"/>
      <path fill="#528194" d="M24 30L12 36 3 77l8 3 10-30-4 34h30l-3-34 10 30 8-3-12-42-13-5z"/>
      <ellipse cx="31" cy="16" rx="12" ry="15" fill="#e3b08d"/>
      <path fill="#343b42" d="M19 18Q15 0 30 0q15-1 14 17l-5-9q-9 6-18 4z"/>
    </g>
    <path d="M17 163h10v7H13q-1-5 4-7m16 0h10l5 4v3H33z" fill="#353f48"/>
  </svg>`;
  const canvas = element('canvas', model);
  const water = element('div', stage, 'gp-water');
  const baseline = element('div', stage, 'gp-baseline');
  const ruler = element('div', stage, 'gp-ruler');
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const lowDevice = window.matchMedia('(pointer: coarse)').matches ||
    navigator.hardwareConcurrency <= 4 || navigator.deviceMemory <= 4;
  const low = options.quality === 'low' || (options.quality !== 'high' && lowDevice);
  let frame = null, portrait = null, disposed = false, lastScale = '', visible = false;
  const defaultHeightCm = options.defaultHeightCm ?? 170;
  let person = 'grandmother', heightCm = defaultHeightCm;

  function status(value) {
    if (disposed) return;
    card.dataset.renderer = value;
    if (value !== 'webgl') {
      card.dataset.motion = value;
      delete card.dataset.rigHipXCm;
      delete card.dataset.rigLeanDeg;
      delete card.dataset.rigHeadPitchDeg;
    }
    canvas.hidden = value !== 'webgl';
  }
  function recordMotion(activity, rig, scale) {
    card.dataset.motion = activity;
    card.dataset.rigHipXCm = (rig.hipX * scale).toFixed(1);
    card.dataset.rigLeanDeg = rig.lean.toFixed(1);
    card.dataset.rigHeadPitchDeg = rig.headPitch.toFixed(1);
  }
  function updateRuler(view) {
    const key = [view.top, view.bottom, view.height].join('/');
    if (lastScale === key) return;
    lastScale = key;
    const span = view.top - view.bottom;
    const needed = 30 * span / view.height;
    const magnitude = 10 ** Math.floor(Math.log10(needed));
    const step = [1, 2, 2.5, 5, 10].find(value => value * magnitude >= needed) * magnitude;
    ruler.replaceChildren();
    // Leave room above the top tick for the physical unit, even on a 95 px card.
    const unitMargin = 15 * span / view.height;
    for (let i = 0; i * (step / 2) < view.top - unitMargin; i++) {
      const cm = i * (step / 2);
      const tick = element('span', ruler, 'gp-tick');
      tick.style.bottom = position(cm, view) + '%';
      if (i % 2 === 0) tick.textContent = formatNumber.format(cm);
    }
  }
  function draw(snap = false) {
    if (disposed) return;
    const measured = frame?.quality === 'estimated';
    const range = frame?.quality === 'range_only';
    const lo = range ? frame.rangeCm[0] : 0;
    const hi = measured ? frame.depthCm : range ? frame.rangeCm[1] : 0;
    const width = Math.max(1, model.clientWidth);
    const height = Math.max(1, model.clientHeight);
    // The camera and the HTML ruler share this orthographic cm range, including after resize.
    // The resting rig needs less room than the arms and cane in a moving pose.
    // On a small portrait, fit the body to its pose while keeping the ruler in physical cm.
    const stanceDepth = (measured ? hi : lo) * 170 / heightCm;
    const resting = options.compact && stanceDepth === 0;
    const reach = person === 'adult-male' ? (resting ? 64 : 125) : (resting ? 84 : 134);
    const fill = options.compact && heightCm >= hi ? .86 : .82;
    const span = Math.max(Math.max(heightCm, hi) / fill, reach * (heightCm / 170) * height / width);
    const view = { width, height, bottom: -span * 0.1, top: span * 0.9, heightCm, person };
    model.style.setProperty('--gp-figure-height', 100 * heightCm / span + '%');
    updateRuler(view);
    water.hidden = !(measured || range);
    water.dataset.kind = frame?.quality ?? '';
    if (!water.hidden) {
      water.style.setProperty('--gp-line', depthColorCm(hi));
      water.style.setProperty('--gp-lower-line', depthColorCm(lo));
      water.style.bottom = position(lo, view) + '%';
      water.style.height = ((hi - lo) / span * 100) + '%';
    } else {
      water.style.removeProperty('bottom');
      water.style.removeProperty('height');
      water.style.removeProperty('--gp-line');
      water.style.removeProperty('--gp-lower-line');
    }
    // Joint travel is authored on a 170 cm body. The chart itself stays in physical centimetres.
    card.dataset.pose = measured ? poseAt(stanceDepth, person) : range ? 'range' : frame ? 'unavailable' : 'pending';
    const allowMotion = visible && !doc.hidden && !motionQuery.matches && measured && hi > 0;
    portrait?.update(view, articulationAt(stanceDepth, person), snap || !allowMotion, allowMotion);
  }
  function render(next) {
    if (disposed) return;
    const changedSite = frame?.location.site_id !== next?.location.site_id;
    const nextPerson = next ? (next.person === 'adult-male' ? 'adult-male' : 'grandmother') : person;
    const nextHeight = next ? (Number.isFinite(next.heightCm) ? Math.min(220, Math.max(80, next.heightCm)) : defaultHeightCm) : heightCm;
    const changedFigure = person !== nextPerson || heightCm !== nextHeight;
    person = nextPerson;
    heightCm = nextHeight;
    frame = next;
    const surface = frame?.quality === 'unavailable' ? frame.inspectionSurface : null;
    const waterSite = surface === 'ocean' ? '바다' : surface === 'coast' ? '해안 경계' : null;
    const referenceZero = frame?.referenceZero === true && frame.quality === 'unavailable' && !waterSite;
    card.dataset.referenceZero = String(referenceZero);
    baseline.hidden = !referenceZero;
    summary.hidden = referenceZero;
    if (referenceZero && reading.parentNode !== baseline) baseline.append(reading);
    else if (!referenceZero && reading.parentNode !== summary) summary.append(reading);
    card.dataset.person = person;
    card.dataset.avatar = person === 'adult-male' ? 'adult-male' : 'elderly-female';
    card.dataset.heightCm = String(heightCm);
    card.dataset.quality = frame?.quality ?? 'pending';
    const place = frame?.inspection ? '탐색 지점' : '등록 지점';
    card.dataset.location = frame?.inspection ? 'explored' : 'registered';
    card.setAttribute('aria-label', place + '의 인물과 수심');
    if (frame?.mode === 'fixture') card.setAttribute('aria-description', '시연 수심');
    else card.removeAttribute('aria-description');
    const figureLabel = person === 'adult-male' ? '성인 남성' : '할머니';
    stage.setAttribute('aria-label', figureLabel + ' · 키 ' + heightCm + (referenceZero ? ' cm · 발밑 기준 0cm' : ' cm · 발밑 지면 0 cm'));
    if (waterSite) reading.setAttribute('aria-description', '육상 침수심 비대상');
    else reading.removeAttribute('aria-description');
    let text = waterSite ?? (frame ? '수심 자료 없음' : '수심 대기 중');
    if (referenceZero) text = '기준 0cm';
    else if (frame?.quality === 'estimated') text = formatNumber.format(frame.depthCm) + ' cm';
    else if (frame?.quality === 'range_only') text = frame.rangeCm.map(v => formatNumber.format(v)).join('–') + ' cm';
    if (reading.textContent !== text) reading.textContent = text;
    draw(changedSite || changedFigure);
  }
  const resize = new ResizeObserver(() => draw());
  resize.observe(model);
  const visibility = new IntersectionObserver(entries => {
    const entry = entries.at(-1);
    const inView = entry.isIntersecting && entry.intersectionRatio >= 0.01;
    if (visible === inView) return;
    visible = inView;
    draw(true);
  }, { threshold: 0.01 });
  visibility.observe(stage);
  const motionChanged = () => draw(true);
  motionQuery.addEventListener('change', motionChanged);
  doc.addEventListener('visibilitychange', motionChanged);
  status('loading');
  render(null);
  import('./guardian-person-3d.js').then(module => {
    if (disposed) return;
    portrait = module.createGuardianPortrait(canvas, low, status, recordMotion);
    draw(true);
    status('webgl');
  }).catch(() => {
    portrait?.dispose();
    portrait = null;
    status('fallback');
  });
  return {
    render,
    dispose() {
      if (disposed) return;
      disposed = true;
      resize.disconnect();
      visibility.disconnect();
      motionQuery.removeEventListener('change', motionChanged);
      doc.removeEventListener('visibilitychange', motionChanged);
      portrait?.dispose();
      card.remove();
    }
  };
}
