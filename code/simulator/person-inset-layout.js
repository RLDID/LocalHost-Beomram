// Percentages are relative to the map slot, including when a phone rotates.
const gap = 'var(--person-inset-gap,6px)';
export const personInsetWidth = 'var(--person-inset-width,var(--map-inset-width,min(49%,208px)))';
const height = 'var(--person-inset-height,var(--map-inset-height,clamp(184px,80%,290px)))';
const available = `calc(100% - 2 * ${gap})`;
export const personInsetBox = `position:absolute;top:auto;left:auto;right:${gap};bottom:${gap};width:${personInsetWidth};height:${height};max-width:${available};max-height:${available};box-sizing:border-box;`;

// Measure the same outer map slot even when the operator portrait is a sibling.
// The inset stays inside the drawing area above any inline credits.
export function fitInsetToMap(map, ...slots) {
  const phoneViewport = map.ownerDocument.defaultView.matchMedia(
    '(pointer: coarse) and (max-width: 960px) and (max-height: 540px)'
  );
  function clear() {
    for (const slot of slots) {
      slot.style.removeProperty('--map-inset-width');
      slot.style.removeProperty('--map-inset-height');
    }
  }
  function fit() {
    const width = map.offsetWidth, height = map.offsetHeight;
    if (width > 700 && !phoneViewport.matches) { clear(); return; }
    for (const slot of slots) {
      slot.style.setProperty('--map-inset-width', width * .34 + 'px');
      slot.style.setProperty('--map-inset-height', height * .50 + 'px');
    }
  }
  const observer = new ResizeObserver(fit);
  observer.observe(map);
  phoneViewport.addEventListener('change', fit);
  fit();
  return () => {
    observer.disconnect();
    phoneViewport.removeEventListener('change', fit);
    clear();
  };
}

// The flat and WebGL maps share the remaining bottom edge with the person.
export function arrangeInsetControls(row, legend, controls) {
  row.style.cssText = `position:absolute;left:6px;bottom:6px;right:calc(${personInsetWidth} + ${gap} + 6px);display:flex;flex-wrap:wrap;align-items:flex-end;gap:4px;pointer-events:none`;
  for (const panel of [legend, controls]) {
    panel.style.position = 'static';
    panel.style.maxWidth = '100%';
    panel.style.pointerEvents = 'auto';
    row.append(panel);
  }
}
