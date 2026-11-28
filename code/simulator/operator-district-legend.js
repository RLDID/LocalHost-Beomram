import { districtDepthBands } from './operator-district-palette.js';

const areaFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });

export function districtCoverage(field) {
  if (!field) return null;
  const { wetAreaM2, deepAreaM2, wetCellCount, wetTriangleCount, maxDepthCm } = field;
  return { wetAreaM2, deepAreaM2, wetCellCount, wetTriangleCount, maxDepthCm };
}

export function sourceDetails(panel) {
  const disclosure=panel.ownerDocument.createElement('details');
  const summary=panel.ownerDocument.createElement('summary');
  summary.textContent='구역 상세';
  summary.style.cssText='cursor:pointer;padding:3px 0;color:#315169;font:600 11px/1.4 system-ui,sans-serif';
  disclosure.append(summary);
  panel.append(disclosure);
  return disclosure;
}

export function mountDistrictLegend(container, disclosure) {
  const doc = container.ownerDocument;
  const block = doc.createElement('div');
  block.dataset.districtDepth = '';
  block.setAttribute('aria-label', '동네 침수 범례');
  block.setAttribute('role', 'group');
  block.style.cssText = 'font:600 11px/1.4 system-ui,sans-serif;color:#294963';
  const coverage = doc.createElement('div');
  coverage.style.cssText='color:#456175;font:11px/1.4 system-ui,sans-serif';
  const scale = doc.createElement('div');
  scale.style.cssText = 'display:flex;flex-wrap:wrap;gap:2px 6px;align-items:center';
  scale.setAttribute('aria-label', '시연 수심 단계, 센티미터');
  scale.append('시연 수심(cm)');
  for (const [i, band] of districtDepthBands.entries()) {
    const item = doc.createElement('span');
    item.style.whiteSpace = 'nowrap';
    const swatch = doc.createElement('i');
    swatch.style.cssText = 'display:inline-block;width:10px;height:8px;margin-right:3px;border:1px solid #234e713b;background:' + band.color;
    const next = districtDepthBands[i+1];
    item.title=next ? band.minCm+' cm 이상 '+next.minCm+' cm 미만' : band.minCm+' cm 이상';
    item.append(swatch, String(band.minCm)+(next?'':'+'));
    scale.append(item);
  }
  block.append(scale);
  (disclosure || block).append(coverage);
  container.prepend(block);
  let previous;
  function render(field) {
    if (previous === field) return;
    previous = field;
    block.hidden = !field;
    coverage.hidden = !field;
    block.dataset.state = !field ? 'unavailable' : field.wetAreaM2 > 0 ? 'wet' : 'dry';
    for (const [name, value] of Object.entries(districtCoverage(field) || {})) block.dataset[name] = String(value);
    if (!field) {
      for (const name of ['wetAreaM2','deepAreaM2','wetCellCount','wetTriangleCount','maxDepthCm']) delete block.dataset[name];
      coverage.textContent = '';
      return;
    }
    coverage.textContent = '침수 면적 약 ' + areaFormat.format(field.wetAreaM2) + ' m² · 40 cm 이상 약 ' + areaFormat.format(field.deepAreaM2) + ' m²';
  }
  render(null);
  return { render, dispose() { coverage.remove(); block.remove(); } };
}
