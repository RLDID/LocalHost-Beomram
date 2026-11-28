import { readTerrain } from './guardian-overlay-geometry.js';

export const operatorSite = 'haeundae-hotel';
export const operatorGeometryPath = '/operator-world/haeundae.json';
// Registration and raster coverage of the distributed Haeundae dataset (west, south, east, north).
export const operatorRegistration = Object.freeze({ lat: 35.16094, lon: 129.16720 });
export const operatorBounds = Object.freeze([129.155, 35.150833333333, 129.18, 35.169166666667]);
export { operatorCredits } from './map-credits.js';

export function inOperatorBounds(point, bounds = operatorBounds) {
  return Boolean(point && bounds && point.lon >= bounds[0] && point.lat >= bounds[1] &&
    point.lon <= bounds[2] && point.lat <= bounds[3]);
}

function collection(data) {
  return data?.type === 'FeatureCollection' && Array.isArray(data.features) && data.features.length > 0;
}

export function validCityPack(data) {
  return data?.version === 1 && data.site_id === operatorSite && readTerrain(data.terrain) !== null &&
    ['buildings', 'roads', 'greenspace', 'coast'].every(key => collection(data[key]));
}

export async function loadOperatorGeometry(url, signal) {
  signal.throwIfAborted();
  const download = new AbortController();
  const stop = () => download.abort();
  const timeout = setTimeout(stop, 10000);
  signal.addEventListener('abort', stop, { once: true });
  try {
    const response = await fetch(url, { signal: download.signal, mode: 'same-origin', credentials: 'same-origin' });
    if (response.ok && !response.headers.get('content-type')?.includes('text/html')) {
      const data = await response.json();
      if (validCityPack(data)) return { geometry: data, source: 'city' };
    }
  } catch (error) {
    if (signal.aborted) throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
  signal.throwIfAborted();
  const [{ default: terrain }, { default: osm }] = await Promise.all([
    import('./examples/guardian/block-dem.json', { with: { type: 'json' } }),
    import('./examples/guardian/block-osm.json', { with: { type: 'json' } })
  ]);
  return { geometry: { site_id: operatorSite, terrain, buildings: osm.buildings, roads: osm.roads }, source: 'block' };
}
