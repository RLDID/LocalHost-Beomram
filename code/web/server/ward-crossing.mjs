import { areaAt, readAreas } from '../../simulator/guardian-overlay-geometry.js'
import { readWardDepthCm } from '../../simulator/guardian-depth-feed.mjs'
import { operatorRegistration, operatorSite } from '../../simulator/operator-world-data.js'

// A vertex of OSM footway/crossing 1395803698 in operator-world/haeundae.json.
export const wardLocation = Object.freeze({site_id: operatorSite, label: '호텔 앞 횡단보도',
  point: Object.freeze({lat: 35.1606053, lon: 129.1662462})})

// Barycentric interpolation of the district-depth-field triangle at this fixed vertex.
// The interpolated gain and threshold are constant for this terrain and road point.
// Keep the server independent of Three.js and mesh generation on every weather tick.
const gain = 0.9606871121296454
const thresholdCm = 13.240618407417976
export function crossingDepthCm(originCm) {
  if (!Number.isFinite(originCm) || originCm < 0) return null
  const depth = gain * originCm - thresholdCm
  return depth < 0.5 - 1e-9 ? 0 : Math.round(depth * 10) / 10
}

export function wardSample(risk) {
  const {point, label} = wardLocation
  const sample = {point, label, source: 'unavailable', quality: 'unavailable', depth_cm: null,
    depth_range_cm: null, reason: risk.reason ?? '이 시각의 횡단보도 수심 자료가 없습니다.'}
  const key = risk.frame_key
  if (risk.data_mode !== 'fixture' || key.site_id !== wardLocation.site_id || !key.run_id || !key.valid_at ||
      risk.point?.lat !== operatorRegistration.lat || risk.point?.lon !== operatorRegistration.lon) return sample
  const area = areaAt(readAreas(risk.extent).areas, point)
  if (area) return {...sample, source: 'source-area', quality: 'range_only',
    depth_range_cm: area.rangeM.map(m => readWardDepthCm({quality: 'estimated', depth_m: m})), reason: null}
  const depth = crossingDepthCm(readWardDepthCm(risk))
  return depth === null ? sample : {...sample, source: 'district-model', quality: 'estimated', depth_cm: depth, reason: null}
}
