import assert from 'node:assert/strict'
import test from 'node:test'
import {createCurrentWeather} from './current-weather.js'
import config from './config/haeundae-central-weather.json' with {type: 'json'}

const at = Date.parse('2026-11-27T10:29Z')
const cycle = Date.parse('2026-11-27T10:00Z')
const absent = {rain_1h_mm: null, observed_at: null, status: 'unavailable'}
const record = (amount, time = cycle) => ({record: {
  data_mode: 'live', source: 'kma', kind: 'observation', interval_min: 60,
  area_id: config.site.area_id, point: config.site.point, valid_at: new Date(time).toISOString(), rain_mm: amount
}})
const ok = (...records) => ({status: 'ok', operation: 'getUltraSrtNcst', records})

test('only the fixed KMA observation is requested; concurrent reads share a request, zero ages by observation time', async () => {
  let resolve, calls = 0
  const source = createCurrentWeather({serviceKey: 'test', collect: async args => {
    calls++
    assert.deepEqual(args, {...config, serviceKey: 'test', now: new Date(at)})
    return new Promise(done => { resolve = done })
  }})
  const pending = source.refresh(at)
  assert.equal(source.refresh(at + 1000), null)
  assert.deepEqual(source.snapshot(at), absent)
  resolve(ok(record(0)))
  await pending
  assert.equal(source.refresh(at + 299999), null)
  assert.equal(calls, 1)
  const end = cycle + 2 * 3600000
  assert.deepEqual(source.snapshot(end), {rain_1h_mm: 0, observed_at: new Date(cycle).toISOString(), status: 'fresh'})
  assert.deepEqual(source.snapshot(end + 1), {rain_1h_mm: 0, observed_at: new Date(cycle).toISOString(), status: 'stale'})
})

test('missing key or collection is unavailable; regressions and failures never refresh an old observation', async () => {
  const noKey = createCurrentWeather({serviceKey: '', collect: assert.fail})
  assert.equal(noKey.refresh(at), null)
  assert.deepEqual(noKey.snapshot(at), absent)
  let batch = {status: 'no_data', records: []}
  const source = createCurrentWeather({serviceKey: 'test', collect: async () => {
    if (batch instanceof Error) throw batch
    return batch
  }})
  await source.refresh(at)
  assert.deepEqual(source.snapshot(at), absent)
  batch = ok(record(4), record(8,cycle - 3600000), record(32,at+3600000))
  await source.refresh(at+300000)
  const fresh = {rain_1h_mm: 4, observed_at: new Date(cycle).toISOString(), status: 'fresh'}
  assert.deepEqual(source.snapshot(at+300000), fresh)
  batch = new Error('upstream failure')
  await source.refresh(at+600000)
  assert.deepEqual(source.snapshot(at+600000), fresh)
  const t = cycle+3600000
  batch = ok(record(null,t), {record: {...record(12,t).record, kind: 'forecast'}},
    {record: {...record(13,t).record, area_id: 'another-area'}})
  await source.refresh(t+600000)
  assert.deepEqual(source.snapshot(t+600000), {...absent, observed_at: new Date(t).toISOString()})
})
