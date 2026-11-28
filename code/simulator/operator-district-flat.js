import { districtDepthBands, districtBandIndex, validWetTriangle } from './operator-district-palette.js';

const metreDegree = Math.PI * 6378137 / 180;

// Clip in (east, south, depth) space. The cut is at the same interpolated depth as the WebGL shader.
function clipDepth(points, limit, above) {
  const result = [];
  let a = points.at(-1);
  for (const b of points) {
    const insideA = above ? a[2] >= limit : a[2] <= limit;
    const insideB = above ? b[2] >= limit : b[2] <= limit;
    if (insideA !== insideB) {
      const t = (limit - a[2]) / (b[2] - a[2]);
      result.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, limit]);
    }
    if (insideB) result.push(b);
    a = b;
  }
  return result;
}

/** Cache world-metre paths per field; panning, zoom and DPR only transform them at paint time. */
export function createDistrictFlatLayer() {
  let field = null, anchor = null, eastScale = 0, paths = [], disposed = false;
  function clear() {
    field = anchor = null; paths = [];
  }
  function setPath(index, points) {
    if (points.length < 3) return;
    const path = paths[index] ?? (paths[index] = new Path2D());
    path.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) path.lineTo(points[i][0], points[i][1]);
    path.closePath();
  }
  function update(next) {
    if (disposed || next === field) return;
    clear();
    field = next;
    const input = next?.triangles;
    if (!input?.length || input.length % 12) return;
    for (let i = 0; i < input.length; i += 12) {
      if (!validWetTriangle(input, i)) continue;
      if (!anchor) {
        anchor = { lon: input[i], lat: input[i + 1] };
        eastScale = metreDegree * Math.cos(anchor.lat * Math.PI / 180);
      }
      const points = [];
      for (let j = i; j < i + 12; j += 4) {
        points.push([(input[j] - anchor.lon) * eastScale, (anchor.lat - input[j + 1]) * metreDegree, input[j + 3]]);
      }
      const first = districtBandIndex(Math.min(points[0][2], points[1][2], points[2][2]));
      const last = districtBandIndex(Math.max(points[0][2], points[1][2], points[2][2]));
      if (first === last) { setPath(first, points); continue; }
      for (let band = first; band <= last; band++) {
        let polygon = band === first ? points : clipDepth(points, districtDepthBands[band].minCm, true);
        if (band < last) polygon = clipDepth(polygon, districtDepthBands[band + 1].minCm, false);
        setPath(band, polygon);
      }
    }
  }
  function paint(ctx, project) {
    if (!ctx || !anchor || !paths.length || disposed || eastScale < 0.001) return;
    const o = project(anchor);
    const east = project({ lon: anchor.lon + 1 / eastScale, lat: anchor.lat });
    const south = project({ lon: anchor.lon, lat: anchor.lat - 1 / metreDegree });
    if (![o, east, south].every(p => Number.isFinite(p?.x) && Number.isFinite(p?.y))) return;
    ctx.save();
    // Compose with the host canvas's CSS-pixel → drawing-buffer (DPR) transform.
    ctx.transform(east.x - o.x, east.y - o.y, south.x - o.x, south.y - o.y, o.x, o.y);
    const alpha = ctx.globalAlpha;
    paths.forEach((path, i) => {
      ctx.fillStyle = districtDepthBands[i].color;
      ctx.globalAlpha = alpha * districtDepthBands[i].opacity;
      ctx.fill(path);
    });
    ctx.restore();
  }
  return { update, paint, clear, dispose() { disposed = true; clear(); } };
}
