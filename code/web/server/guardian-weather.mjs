import { patterns, patternSample } from './guardian-weather-patterns.mjs'

// Timings and amounts belong to the synthetic rehearsal starting on 27 November (UTC).
export const stages = {
  outlook: { time: '08:30', rain: 10, alert: 'none', next: 'warning' },
  warning: { time: '08:45', rain: 45, alert: 'advisory', next: 'danger' },
  danger: { time: '08:50', rain: 120, alert: 'warning', next: 'cleared' },
  cleared: { time: '09:05', rain: 0, alert: 'none', next: null },
}
export const stageTime = (phase) => Date.parse('2026-11-27T' + stages[phase].time + ':00Z')
export const demoEnd = stageTime('outlook') + 3 * 86_400_000
export const weatherControls = {
  patterns, speeds: [1, 20, 60, 120, 240, 600, 1200], rain_max_mm: 300, max_advance_minutes: 1440,
  clock_start: new Date(stageTime('outlook')).toISOString(), clock_end: new Date(demoEnd).toISOString(),
}
export const phaseForRain = (mm) => mm >= stages.danger.rain ? 'danger' : mm >= stages.warning.rain ? 'warning' : 'outlook'

export function alarmLevel(env) {
  if (env.phase === 'danger' || env.mock_alert_level === 'warning') return 2
  if (env.phase === 'warning' || env.mock_alert_level === 'advisory') return 1
  return 0
}

export function setWeather(env, phase, rain, at, manualRain) {
  const stage = stages[phase]
  Object.assign(env, {
    phase, rain_mm: rain, mock_alert_level: env.alertOverride ?? stage.alert, manualRain,
    weatherStart: at, initialRain: rain,
    weatherEnd: stage.next ? at + stageTime(stage.next) - stageTime(phase) : Infinity,
  })
}

// Quantise the display to simulated minutes, so all roles can select the same frame.
export function advanceWeather(env, at) {
  const sample = sampleEnvironment(env, at)
  if (sample) {
    env.patternMinute = sample.minute
    env.patternWater = sample.water
    env.patternAlarmEpoch = sample.alarmEpoch
    env.phase = sample.phase
    env.rain_mm = sample.rain
    env.mock_alert_level = env.alertOverride ?? stages[sample.phase].alert
    return
  }
  while (at >= env.weatherEnd && stages[env.phase].next) {
    const phase = stages[env.phase].next
    const start = env.weatherEnd
    setWeather(env, phase, stages[phase].rain, start, start !== stageTime(phase))
  }
  const next = stages[env.phase].next
  if (!next || next === 'cleared') return
  const minutes = Math.floor(Math.max(0, at - env.weatherStart) / 60_000)
  const fraction = minutes * 60_000 / (env.weatherEnd - env.weatherStart)
  env.rain_mm = Math.round(10 * (env.initialRain + (stages[next].rain - env.initialRain) * fraction)) / 10
}

export function sampleEnvironment(env, at) {
  return patternSample(env.pattern, (at - env.patternStart) / 60_000)
}

function derivedFrame(sample, depth, at, id) {
  const template = sample.extent
  let extent = depth === 0 ? {type: 'FeatureCollection', features: []} : null
  if (depth > 0 && template && sample.depth_m > 0) {
    const scaled = (m) => Math.round(m * depth / sample.depth_m * 1000) / 1000
    extent = {...template, features: template.features.map((feature) => ({
      ...feature, properties: {...feature.properties, depth_range_m: feature.properties.depth_range_m.map(scaled)},
    }))}
  }
  return {
    run_id: sample.run_id + id + '-weather-preview', valid_at: new Date(at).toISOString(),
    quality: 'estimated', depth_m: depth, depth_range_m: null, extent, reason: null,
  }
}

// Rain edits and intermediate minutes preview locally published fixture samples. Raw DB
// responses remain available through /api/v1; a derived depth has its own run and time.
export function weatherFrame(site, env, at, readSample) {
  const phase = env.phase
  const sample = (p) => readSample(site, p, stageTime(p))
  if (env.patternMinute !== null) {
    const reference = sample('danger')
    if (reference?.quality !== 'estimated' || !(reference.depth_m > 0) || !reference.run_id) return null
    const depth = Math.round(reference.depth_m * env.patternWater / 40 * 1000) / 1000
    return derivedFrame(reference, depth, env.patternStart + env.patternMinute * 60_000, '-' + env.pattern)
  }
  if (phase === 'cleared') {
    const published = readSample(site, phase, at)
    if (site.site_id !== 'haeundae-hotel' || published?.quality !== 'unavailable' || !published.run_id) return published
    const dry = sample('outlook')
    if (dry?.quality === 'estimated' && dry.depth_m === 0 && dry.run_id === published.run_id) {
      return derivedFrame(dry, 0, env.weatherStart, '-drained')
    }
    return published
  }
  if (!env.manualRain && env.rain_mm === stages[phase].rain) {
    return readSample(site, phase, at)
  }
  const mm = env.rain_mm
  const high = mm <= stages.warning.rain ? 'warning' : 'danger'
  const low = high === 'warning' ? 'outlook' : 'warning'
  const first = sample(low)
  const last = sample(high)
  const pointSample = (frame) => frame?.quality === 'estimated' && Number.isFinite(frame.depth_m) && frame.depth_m >= 0
  if (!pointSample(first) || !pointSample(last) || !first.run_id || first.run_id !== last.run_id) return null
  const fraction = Math.max(0, (mm - stages[low].rain) / (stages[high].rain - stages[low].rain))
  const depth = Math.max(0, Math.round((first.depth_m + (last.depth_m - first.depth_m) * fraction) * 1000) / 1000)
  const sampleTime = env.weatherStart + Math.floor(Math.max(0, at - env.weatherStart) / 60_000) * 60_000
  return derivedFrame(last, depth, sampleTime, '')
}
