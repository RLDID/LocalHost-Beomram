import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createDistrictDepthField} from '../../../simulator/district-depth-field.js'
import {createOperatorInspection} from '../../../simulator/operator-inspection.js'
import {wardLocation, wardSample} from '../ward-crossing.mjs'

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

// Run alongside the server tests when the simulator or the city pack changes.
test('fixed crossing is an OSM road vertex and its server reading matches the rendered DEM triangle', () => {
  const pack = read('../../public/operator-world/haeundae.json')
  const scenario = read('../../../simulator/examples/guardian/scenario.json')
  const location = scenario.sites[0]
  const point = wardLocation.point
  const road = pack.roads.features.find(feature => feature.properties.osm_id === 1395803698)
  assert.equal(road.properties.footway, 'crossing')
  assert.ok(road.geometry.coordinates.some(([lon, lat]) => lat === point.lat && lon === point.lon))
  const field = createDistrictDepthField(pack, location.point)
  const inspect = createOperatorInspection(pack)
  const depths = [0, 10, 12, 14, 14.3, 14.4, 17.6, 40, 47, 55, 70, 72, 100, 112]
  for (const depthCm of depths) {
    const frame = {mode: 'fixture', key: scenario.danger.frame_key, location, extent: scenario.danger.extent,
      quality: 'estimated', depthCm, rangeCm: null}
    const reference = inspect(frame, point, undefined, field.forFrame(frame))
    assert.equal(reference.source, 'district-model')
    const sample = wardSample({frame_key: frame.key, point: location.point, extent: frame.extent,
      data_mode: 'fixture', quality: 'estimated', depth_m: depthCm / 100})
    assert.equal(sample.source, reference.source)
    assert.equal(sample.depth_cm, reference.depthCm, 'anchor cm ' + depthCm)
  }
})
