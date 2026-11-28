// Display depth in cm. A source range uses its supplied upper bound; the district uses its local depth.
export const districtDepthBands = [
  { minCm: 0.5, color: '#87c9fa', opacity: 0.48 },
  { minCm: 15,  color: '#459ce2', opacity: 0.57 },
  { minCm: 40,  color: '#226ab7', opacity: 0.67 },
  { minCm: 80,  color: '#153e82', opacity: 0.76 }
];

export function districtBandIndex(cm) {
  for (let i = districtDepthBands.length - 1; i >= 1; i--) {
    if (cm >= districtDepthBands[i].minCm) return i;
  }
  return 0;
}

export function depthColorCm(cm) {
  if (!Number.isFinite(cm) || cm < 0) return null;
  return cm === 0 ? '#878e94' : districtDepthBands[districtBandIndex(cm)].color;
}

// Unrolled uniform access also works on lower-end GPUs. Both WebGL water renderers use these thresholds.
export function depthBandShader(target, uniform, depthCm) {
  return [`${target} = ${uniform}[0];`, ...districtDepthBands.slice(1).map((b,i) =>
    `if (${depthCm} >= ${b.minCm.toFixed(1)}) ${target} = ${uniform}[${i+1}];`)].join('\n');
}

// Each corner is longitude, latitude, nominal DEM elevation (m), synthetic water depth (cm).
export function validWetTriangle(vertices, start) {
  for (let i = start; i < start + 12; i += 4) {
    if (!Number.isFinite(vertices[i]) || !Number.isFinite(vertices[i + 1]) ||
        !Number.isFinite(vertices[i + 2]) || !Number.isFinite(vertices[i + 3]) ||
        vertices[i + 3] < districtDepthBands[0].minCm - 1e-7) return false;
  }
  return true;
}
