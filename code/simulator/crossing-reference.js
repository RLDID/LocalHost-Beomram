import { samePoint } from './guardian-state.js';
import { operatorSite } from './operator-world-data.js';

// Fixed registered ward on OSM crossing 1395803698.
const crossing = { lat: 35.1606053, lon: 129.1662462 };

export function showCrossingReferenceZero(frame) {
  // Only a ward_sample yields a separate mapFrame. A home GPS or direct point can share the coordinates.
  return Boolean(frame?.mapFrame && frame.location.site_id === operatorSite && samePoint(frame.location.point, crossing) &&
    frame.quality === 'unavailable' && frame.depthCm === null && frame.rangeCm === null);
}
