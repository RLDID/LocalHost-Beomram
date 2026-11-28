import { collectKmaWeather } from './kma-weather.js'
import config from './config/haeundae-central-weather.json' with { type: 'json' }

const refreshMs = 5 * 60_000
const maxAgeMs = 2 * 60 * 60_000
const missing = {rain_1h_mm: null, observed_at: null, status: 'unavailable'}

/** Process-local observation cache, independent of the scenario clock and forecast DB. */
export function createCurrentWeather({serviceKey = process.env.KMA_FORECAST_SERVICE_KEY, collect = collectKmaWeather} = {}) {
  let latest = null
  let nextAttempt = -Infinity
  let pending = null

  function snapshot(at) {
    if (!latest || latest.time > at) return {...missing}
    const {amount, time} = latest
    return {rain_1h_mm: amount, observed_at: new Date(time).toISOString(),
      status: amount === null ? 'unavailable' : at - time > maxAgeMs ? 'stale' : 'fresh'}
  }

  async function collectLatest(at) {
    const batch = await collect({...config, serviceKey, now: new Date(at)})
    if (batch.status !== 'ok' || batch.operation !== config.operation) return
    for (const {record} of batch.records) {
      const time = Date.parse(record.valid_at)
      if (record.data_mode !== 'live' || record.source !== 'kma' || record.kind !== 'observation' ||
          record.area_id !== config.site.area_id || record.point?.lat !== config.site.point.lat ||
          record.point?.lon !== config.site.point.lon || record.interval_min !== 60 ||
          !Number.isFinite(time) || time > at || (latest && time < latest.time)) continue
      const amount = record.rain_mm
      latest = {time, amount: Number.isFinite(amount) && amount >= 0 ? amount : null}
    }
  }

  // A failed request keeps the last observation and its original timestamp.
  // Only the first caller starts a request. A slow provider never blocks mode switches.
  function refresh(at) {
    if (!serviceKey?.trim() || pending || at < nextAttempt) return null
    nextAttempt = at + refreshMs
    pending = collectLatest(at).catch(() => {}).finally(() => { pending = null })
    return pending
  }
  return {refresh, snapshot}
}
