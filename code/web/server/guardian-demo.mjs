import { createHash, randomUUID } from 'node:crypto'
import { readWardDepthCm } from '../../simulator/guardian-depth-feed.mjs'
import guardianScenario from '../../simulator/examples/guardian/scenario.json' with { type: 'json' }
import { createCurrentWeather } from '../../backend/api/current-weather.js'
import { readGuardianFrame } from '../../backend/forecast/src/guardian.js'
import { openGuardianForecast } from './guardian-forecast.mjs'
import { advanceWeather, alarmLevel, demoEnd, phaseForRain, sampleEnvironment, setWeather, stages, stageTime, weatherControls, weatherFrame } from './guardian-weather.mjs'
import { wardLocation, wardSample, crossingDepthCm } from './ward-crossing.mjs'

const prefix = '/demo-api/v1'
const pairId = 'pair-01'
const sessionTtl = 4 * 60 * 60_000
const responseWindow = 5 * 60_000
const maxImageSize = 2_000_000
const accounts = [
  { id: 'guardian', label: '서울의 보호자', role: 'guardian' },
  { id: 'ward', label: '해운대의 어머니', role: 'ward' },
  { id: 'operator', label: '가상 환경 제어', role: 'operator' },
]
const scenarioId = (siteId, phase) => (siteId === 'haeundae-hotel' ? 'haeundae' : 'geoje') + '-care-' + phase
const toMetres = cm => cm === null ? null : Number((cm / 100).toFixed(8))
const iso = (millis) => new Date(millis).toISOString()
// ── 보호자 대피 카드용 보조 자료 ──────────────────────────────
// 출발 마감 계산과 대피 카드의 시간대별 막대에 쓰는 예상 흐름(cm). 첫 값은 등록 지점의 현재 depth_cm이고,
// 이후는 발표자가 정한 가상 시각·강수량으로 만드는 시연용 합성 모델이다(3D 프레임이 아님).
const forecastSteps = [0, 15, 30, 45, 60, 90, 120] // 분
/** 시간당 수심 상승(cm/h). 시간당 10mm 이하는 고이지 않고, 그 이상은 1mm마다 0.3cm/h, 최대 25cm/h까지 오른다. */
const riseRate = (rainMm) => Math.min(25, Math.max(0, rainMm - 10) * 0.3)
function forecastFrames(env, now, originDepthCm, patternReferenceCm) {
  const sim = clockMs(env, now)
  const start = patternReferenceCm == null ? Math.floor(sim / 300_000) * 300_000 : sim
  const rate = riseRate(env.rain_mm)
  return forecastSteps.map((minute) => {
    const rising = Math.min(minute, 90)
    const falling = Math.max(0, minute - 90)
    const cm = patternReferenceCm == null ? Math.max(0, originDepthCm + (rate * rising) / 60 - (rate * falling) / 60)
      : sampleEnvironment(env, start + minute * 60_000).water / 40 * patternReferenceCm
    return { valid_at: iso(start + minute * 60_000), quality: 'estimated', depth_cm: crossingDepthCm(Math.round(cm * 10) / 10), depth_range_cm: null, reason: null }
  })
}
// 단계별 지난 세 시간의 한 시간 강수량(mm). 지금 시간대는 발표자가 정한 강수량을 쓴다.
const pastRain = { outlook: [3, 5, 8], warning: [8, 15, 25], danger: [15, 30, 60], cleared: [30, 60, 20] }
function rainAt(env, now) {
  // 한 시간 단위 막대: 지난 3시간 관측, 지금 시간, 다음 2시간 예보. at은 그 시간이 끝나는 시각.
  const sim = clockMs(env, now)
  const hourEnd = env.patternMinute !== null ? sim : Math.ceil(sim / 3_600_000) * 3_600_000
  const values = env.patternMinute !== null ? [-3, -2, -1, 0, 1, 2].map(h => sampleEnvironment(env, sim + h * 3_600_000).rain)
    : [...pastRain[env.phase], env.rain_mm, Math.round(env.rain_mm * 0.8), Math.round(env.rain_mm * 0.5)]
  const series = values.map((mm, i) => ({ at: iso(hourEnd + (i - 3) * 3_600_000), mm, observed: i <= 3 }))
  return { cumulative_mm: series.filter((r) => r.observed).reduce((sum, r) => sum + r.mm, 0), series }
}
// 보호자가 보낸 대피 카드 안내를 화면이 그대로 쓸 수 있는 모양으로 정리한다. 형식이 틀리면 400.
const guidances = ['leave_early', 'go_upstairs', 'stay_upstairs']
function normalizeCard(card) {
  if (card === null) return null
  const bad = () => invalid('카드 내용을 확인해 주세요.')
  if (typeof card !== 'object' || Array.isArray(card)) throw bad()
  fields(card, ['guidance', 'departure_at', 'destination', 'destination_detail', 'companion', 'belongings', 'sent_by', 'recipient'])
  if (!guidances.includes(card.guidance)) throw bad()
  const text = (value, max, fallback = null) => {
    if (value === undefined || value === null) return fallback
    if (typeof value !== 'string' || value.length > max) throw bad()
    return value.trim() || fallback
  }
  const departure = text(card.departure_at, 40)
  if (departure !== null && !Number.isFinite(Date.parse(departure))) throw bad()
  const belongings = card.belongings ?? []
  if (!Array.isArray(belongings) || belongings.length > 10 || belongings.some((item) => typeof item !== 'string' || !item.trim() || item.length > 20)) throw bad()
  return {
    guidance: card.guidance, departure_at: departure,
    destination: text(card.destination, 40), destination_detail: text(card.destination_detail, 60),
    companion: text(card.companion, 40), belongings: belongings.map((item) => item.trim()),
    sent_by: text(card.sent_by, 20, '아들'), recipient: text(card.recipient, 20, '어머니'),
  }
}
// 지점별 가상 대피 장소. 실제 시설이 아니며 화면에 ‘가상’을 표시한다.
const shelters = {
  'haeundae-hotel': [
    { id: 'shelter-a', name: '가상 대피 장소 A', walk_min: 12, step_free: true },
    { id: 'shelter-b', name: '가상 대피 장소 B', walk_min: 18, step_free: false },
  ],
  'geoje-suwol': [{ id: 'shelter-c', name: '가상 대피 장소 C', walk_min: 10, step_free: true }],
}

class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}
const invalid = (msg = '입력값을 확인해 주세요.') => new ApiError(400, 'INVALID_INPUT', msg)
const missing = () => new ApiError(404, 'NOT_FOUND', '항목을 찾을 수 없습니다.')
const conflict = () => new ApiError(409, 'CONFLICT', '현재 상태에서는 이 동작을 할 수 없습니다.')
const allow = (session, ...roles) => {
  if (!roles.includes(session.role)) throw new ApiError(403, 'FORBIDDEN', '이 계정에는 권한이 없습니다.')
}
function fields(body, keys) {
  if (!body || Array.isArray(body) || typeof body !== 'object' ||
      Object.keys(body).some((key) => !keys.includes(key))) throw invalid()
}
function requestDigest(body) {
  const canonical = JSON.stringify(body, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
  })
  return createHash('sha256').update(canonical).digest('hex')
}
function output(res, status, data) {
  res.setHeader('Cache-Control', 'no-store')
  res.statusCode = status
  if (status === 204) { res.end(); return }
  res.setHeader('Content-Type', Buffer.isBuffer(data) ? 'image/png' : 'application/json; charset=utf-8')
  res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data))
}
async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'JSON 요청이 필요합니다.')
  }
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxImageSize * 1.4 + 8192) throw new ApiError(413, 'IMAGE_TOO_LARGE', '카드 용량이 큽니다.')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw invalid('JSON을 읽을 수 없습니다.') }
}
function parsePng(value) {
  const header = 'data:image/png;base64,'
  if (typeof value !== 'string' || !value.startsWith(header)) throw invalid('PNG 카드가 필요합니다.')
  const base64 = value.slice(header.length)
  if (!base64 || base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw invalid()
  const buf = Buffer.from(base64, 'base64')
  if (buf.length < 45 || buf.length > maxImageSize || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR' ||
      buf.toString('ascii', buf.length - 8, buf.length - 4) !== 'IEND') throw invalid('유효한 PNG 카드가 필요합니다.')
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20)
  if (!width || !height || width > 2048 || height > 2048) throw invalid('카드 크기를 확인해 주세요.')
  return buf
}
function assertSameOrigin(req) {
  const origin = req.headers.origin
  if (req.headers['sec-fetch-site'] === 'cross-site') throw new ApiError(403, 'FORBIDDEN', '다른 출처의 요청입니다.')
  if (!origin) return
  let trusted = false
  try { trusted = ['http:', 'https:'].includes(new URL(origin).protocol) && new URL(origin).host === req.headers.host }
  catch { /* malformed origin */ }
  if (!trusted) throw new ApiError(403, 'FORBIDDEN', '다른 출처의 요청입니다.')
}
function environmentAt(site, now) {
  const env = {
    site_id: site.site_id, simMs: stageTime('outlook'), realMs: now, speed: 20, playing: false,
    frameRevision: 1, revision: 1, alarmId: null, alertOverride: null,
    pattern: 'baseline', patternStart: stageTime('outlook'), patternMinute: null, patternWater: null,
  }
  setWeather(env, 'outlook', stages.outlook.rain, env.simMs, false)
  return env
}
function clockMs(environment, now) {
  const elapsed = environment.playing ? Math.max(0, now - environment.realMs) * environment.speed : 0
  return Math.min(demoEnd, environment.simMs + elapsed)
}
function publicEnvironment(env, now) {
  return {
    site_id: env.site_id, phase: env.phase, data_mode: 'fixture',
    weather_pattern: env.pattern, pattern_started_at: iso(env.patternStart),
    scenario_id: scenarioId(env.site_id, env.phase),
    simulated_at: iso(clockMs(env, now)), rain_mm: env.rain_mm, interval_min: 60,
    mock_alert_level: env.mock_alert_level, speed: env.speed, playing: env.playing,
  }
}
function riskAt(demoId, site, env, frame) {
  return {
    frame_key: {
      demo_id: demoId, site_id: site.site_id, scenario_id: scenarioId(site.site_id, env.phase),
      run_id: frame?.run_id ?? null,
      valid_at: frame?.valid_at ? iso(Date.parse(frame.valid_at)) : null, frame_revision: env.frameRevision,
    },
    point: site.point, data_mode: 'fixture', quality: frame?.quality ?? 'unavailable',
    depth_m: frame?.depth_m ?? null, depth_range_m: frame?.depth_range_m ?? null,
    extent: frame?.extent ?? null,
    reason: frame ? frame.reason : '이 지점과 시각의 침수 예측 자료가 없습니다.',
  }
}

// Explicit simulator samples are still supported by isolated demos/tests.
function scenarioReader(scenario) {
  const frames = Object.values(scenario).filter(entry => entry.frame_key)
  return (site, scenarioId) => {
    const frame = frames.find(({frame_key, point}) => frame_key.site_id === site.site_id &&
      frame_key.scenario_id === scenarioId && point?.lat === site.point.lat && point?.lon === site.point.lon)
    if (!frame) return null
    const cm = readWardDepthCm(frame)
    const range = frame.quality === 'range_only' ? frame.depth_range_cm : null
    const hasRange = Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
      range[0] >= 0 && range[0] <= range[1]
    const available = cm !== null || hasRange
    return {
      run_id: available ? frame.frame_key.run_id : null, valid_at: available ? frame.frame_key.valid_at : null,
      depth_m: cm === null ? null : cm / 100, depth_range_m: hasRange ? range.map(v => v / 100) : null,
      quality: available ? frame.quality : 'unavailable', extent: frame.extent ?? null,
      reason: available ? null : frame.reason ?? '이 지점과 시각의 침수 예측 자료가 없습니다.',
    }
  }
}
function matchedKey(received, expected) {
  if (!received || typeof received !== 'object' || Array.isArray(received)) return false
  const keys = Object.keys(expected)
  return Object.keys(received).length === keys.length && keys.every((key) => received[key] === expected[key])
}
function applyChanges(env, body, now) {
  fields(body, ['site_id', 'phase', 'simulated_at', 'advance_minutes', 'rain_mm', 'interval_min', 'mock_alert_level', 'speed', 'playing', 'scenario_id', 'weather_pattern'])
  if (Object.keys(body).length < 2) throw invalid()
  const current = clockMs(env, now)
  const relative = body.advance_minutes
  if (relative !== undefined && (!Number.isInteger(relative) || relative < 1 || relative > weatherControls.max_advance_minutes || body.simulated_at !== undefined)) throw invalid()
  const hasRain = Object.hasOwn(body, 'rain_mm')
  const selected = body.weather_pattern
  if (selected !== undefined && (!weatherControls.patterns.some(p => p.id === selected) ||
      body.phase !== undefined || hasRain || body.scenario_id !== undefined)) throw invalid()
  const phase = body.phase ?? (hasRain ? phaseForRain(body.rain_mm) : env.phase)
  if (!Object.hasOwn(stages, phase)) throw invalid()
  const appliedTime = body.simulated_at !== undefined ? Date.parse(body.simulated_at) : relative !== undefined
    ? Math.min(demoEnd, current + relative * 60_000)
    : body.phase ? Math.max(current, stageTime(phase)) : current
  const rain = hasRain ? body.rain_mm : stages[phase].rain
  const alert = body.mock_alert_level
  const speed = body.speed ?? env.speed, playing = body.playing ?? env.playing
  if (!Number.isFinite(appliedTime) || appliedTime < current || appliedTime > demoEnd ||
      !Number.isFinite(rain) || rain < 0 || rain > weatherControls.rain_max_mm ||
      (alert !== undefined && (!['none','advisory','warning'].includes(alert) || (body.phase === 'cleared' && alert !== 'none'))) ||
      !weatherControls.speeds.includes(speed) || typeof playing !== 'boolean' ||
      (body.interval_min !== undefined && body.interval_min !== 60)) throw invalid()
  const scenario = scenarioId(env.site_id, phase)
  if (body.scenario_id !== undefined && body.scenario_id !== scenario) throw invalid()
  // An explicitly issued alert survives rain and clock edits; picking a preset resets it.
  if (body.phase || selected) env.alertOverride = null
  if (alert !== undefined) env.alertOverride = alert
  if (selected || body.phase || hasRain) {
    Object.assign(env, {pattern: selected ?? (hasRain ? 'manual' : 'baseline'), patternStart: appliedTime,
      patternMinute: null, patternWater: null})
    if (!selected || selected === 'baseline') setWeather(env, selected ? 'outlook' : phase,
      selected ? stages.outlook.rain : rain, appliedTime, hasRain)
    else advanceWeather(env, appliedTime)
  } else advanceWeather(env, appliedTime)
  if (alert !== undefined) env.mock_alert_level = alert
  Object.assign(env, { simMs: appliedTime, realMs: now, speed, playing: playing && appliedTime < demoEnd })
}

/**
 * Same-origin Vite middleware. All accounts and state belong to one temporary demo.
 * @param {{sendMms?: (payload: {imageBody: Buffer, message: string, clientRequestId: string}) => Promise<{status: string, batchId?: string}>, liveMms?: boolean, maxLiveSends?: number, now?: () => number, scenario?: typeof guardianScenario, forecastStore?: ReturnType<typeof openGuardianForecast>, observations?: ReturnType<typeof createCurrentWeather>, cookieName?: string}} [options]
 */
export function createGuardianDemo({ sendMms, liveMms = false, maxLiveSends = 1, now = Date.now, scenario, forecastStore, observations = createCurrentWeather(), cookieName = process.env.GUARDIAN_COOKIE_NAME ?? 'beomram_demo' } = {}) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(cookieName)) throw new Error('Invalid GUARDIAN_COOKIE_NAME')
  if (!Number.isSafeInteger(maxLiveSends) || maxLiveSends < 0) throw new Error('Invalid maxLiveSends')
  if (liveMms && typeof sendMms !== 'function') throw new Error('Live MMS requires a sender')
  let demoId = randomUUID()
  const { sites } = scenario ?? guardianScenario
  const getSite = (id) => sites.find((site) => site.site_id === id)
  const ownedStore = !scenario && !forecastStore ? openGuardianForecast(process.env.FORECAST_DB_PATH) : null
  const store = forecastStore ?? ownedStore
  const readSource = scenario ? scenarioReader(scenario) : (site, scenario_id, at) => {
    const frame = readGuardianFrame(store, {site_id: site.site_id, at, scenario_id})
    return frame.point.lat === site.point.lat && frame.point.lon === site.point.lon ? frame : null
  }
  const readSample = (site, phase, at) => readSource(site, scenarioId(site.site_id, phase), iso(at))
  const environments = new Map(sites.map((s) => [s.site_id, environmentAt(s, now())]))
  const sessions = new Map(), requests = new Map(), images = new Map(), batchReceipts = new Map(), subscribers = new Set()
  const checkIns = {current: [], scenario: []}
  const notifications = {current: [], scenario: []}
  const cards = [], contacts = []
  const worldSite = getSite(wardLocation.site_id)
  let familyRevision = 1, sceneRevision = 1, liveReservations = 0
  let mode = 'current'
  let currentWeather = observations.snapshot(now())
  const modeFields = () => ({environment_mode: mode, current_weather: currentWeather})
  const requireScenario = () => {
    if (mode !== 'scenario') throw new ApiError(409, 'SCENARIO_REQUIRED', '가상 시나리오에서 사용할 수 있습니다.')
  }
  const currentEnv = () => environments.get(worldSite.site_id)
  const familyClock = (at) => mode === 'current' ? at : clockMs(currentEnv(), at)
  const familyTime = () => iso(clockMs(currentEnv(), now()))
  function siteRisk(site = worldSite, at = now()) {
    const env = environments.get(site.site_id)
    const frame = weatherFrame(site, env, clockMs(env, at), readSample)
    const risk = riskAt(demoId, site, env, frame)
    // A selected DB frame can become valid while the clock plays, without a PATCH.
    if (env.lastKey?.frame_revision === env.frameRevision && !matchedKey(env.lastKey, risk.frame_key)) {
      risk.frame_key.frame_revision = ++env.frameRevision
      notify(site.site_id)
      if (site === worldSite) { sceneRevision++; notify('family') }
    }
    env.lastKey = risk.frame_key
    return risk
  }
  function exposedEnvironment(env, at) {
    if (mode === 'scenario') return publicEnvironment(env, at)
    const fresh = currentWeather.status === 'fresh'
    return {site_id: worldSite.site_id, phase: null, data_mode: 'live', scenario_id: 'haeundae-current-weather',
      simulated_at: fresh ? currentWeather.observed_at : null, rain_mm: fresh ? currentWeather.rain_1h_mm : null,
      interval_min: 60, mock_alert_level: 'none', weather_pattern: null, pattern_started_at: null, playing: false, speed: 0}
  }
  function exposedRisk(at) {
    if (mode === 'scenario') return siteRisk(worldSite, at)
    return {frame_key: {demo_id: demoId, site_id: worldSite.site_id, scenario_id: 'haeundae-current-weather',
      run_id: null, valid_at: null, frame_revision: currentEnv().frameRevision}, point: worldSite.point,
      data_mode: 'live', quality: 'unavailable', depth_m: null, depth_range_m: null, extent: null,
      reason: '현재 강수 관측으로 침수 수심을 산출하지 않습니다.'}
  }
  function sceneView(view) {
    // Home uses the public map fixture. Device GPS is sampled only in the browser.
    const at = now()
    const env = currentEnv()
    const risk = exposedRisk(at)
    return {...modeFields(), demo_id: demoId, revision: view === 'home' ? env.revision : sceneRevision,
      ward_location: worldSite, environment: exposedEnvironment(env, at), risk,
      ...(view === 'home' ? {} : {ward_sample: wardSample(risk)})}
  }
  const scopeRevision = (scope) => scope === 'family' ? familyRevision : environments.get(scope).revision
  function notify(scope) {
    if (scope === 'family') familyRevision++
    else environments.get(scope).revision++
    for (const stream of subscribers) {
      if (stream.scope === scope) stream.emit()
    }
  }
  function notifyAll() {
    sceneRevision++
    notify('family')
    for (const site of sites) notify(site.site_id)
  }
  function syncObservation() {
    const next = observations.snapshot(now())
    if (next.status === currentWeather.status && next.rain_1h_mm === currentWeather.rain_1h_mm &&
        next.observed_at === currentWeather.observed_at) return
    currentWeather = next
    if (mode === 'current') currentEnv().frameRevision++
    notifyAll()
  }
  function changeMode(next) {
    if (next !== 'current' && next !== 'scenario') throw invalid()
    if (next !== mode) {
      const at = now()
      for (const env of environments.values()) {
        if (mode === 'scenario') env.simMs = clockMs(env, at)
        env.realMs = at
        env.frameRevision++
      }
      mode = next
      notifyAll()
    }
    return modeFields()
  }
  function requireDemo(id) {
    if (id !== demoId) throw new ApiError(409, 'STALE_DEMO', '시연 회차가 바뀌었습니다. 현재 화면을 다시 확인해 주세요.')
  }
  function clearFamilyRecords() {
    for (const records of [checkIns.scenario, cards, contacts, notifications.scenario]) records.length = 0
    images.clear()
    batchReceipts.clear()
  }
  function resetDemo(expectedId) {
    if (typeof expectedId !== 'string' || !expectedId) throw invalid()
    requireDemo(expectedId)
    const at = now()
    demoId = randomUUID()
    for (const site of sites) {
      const fresh = environmentAt(site, at)
      fresh.revision = environments.get(site.site_id).revision
      environments.set(site.site_id, fresh)
    }
    clearFamilyRecords()
    checkIns.current.length = 0
    notifications.current.length = 0
    requests.clear()
    // Session lifetimes and the provider's real-send budget span rehearsal rounds.
    sceneRevision++
    notify('family')
    for (const site of sites) notify(site.site_id)
    return {demo_id: demoId}
  }
  function updateEnvironment(env, at, command) {
    const oldPhase = env.phase, oldRain = env.rain_mm, oldAlert = env.mock_alert_level
    const oldPattern = env.pattern, oldMinute = env.patternMinute, oldStart = env.patternStart, oldEpoch = env.patternAlarmEpoch
    const wasPlaying = env.playing, wasManual = env.manualRain
    const previousLevel = alarmLevel(env)
    if (command) applyChanges(env, command, at)
    else {
      if (!env.playing) return
      const simulated = clockMs(env, at)
      advanceWeather(env, simulated)
      if (simulated === demoEnd) Object.assign(env, {simMs: demoEnd, realMs: at, playing: false})
    }
    const changed = env.phase !== oldPhase || env.rain_mm !== oldRain || env.mock_alert_level !== oldAlert || env.manualRain !== wasManual ||
      env.pattern !== oldPattern || env.patternMinute !== oldMinute || env.patternStart !== oldStart
    const level = alarmLevel(env)
    if (level === 0) env.alarmId = null
    else if (level > previousLevel || (env.patternMinute !== null && !env.alertOverride &&
        (oldEpoch !== env.patternAlarmEpoch || oldPattern !== env.pattern || oldStart !== env.patternStart))) env.alarmId = randomUUID()
    if (changed) env.frameRevision++
    // 특보·침수 위험 단계가 끝나면(해제·호우 예고로 내려가면) 가족의 카드·알림·안부 기록을 비운다.
    // 로그인·날씨·시계는 그대로 두고, 다음 위험 상황은 두 기기 모두 빈 화면에서 다시 시작한다.
    if (env === currentEnv() && ['warning', 'danger'].includes(oldPhase) && ['cleared', 'outlook'].includes(env.phase)) {
      clearFamilyRecords()
    }
    if (command || changed || wasPlaying !== env.playing) {
      notify(env.site_id)
      if (env === currentEnv()) { sceneRevision++; notify('family') }
    }
  }
  function tick() {
    const at = now()
    syncObservation()
    if (mode === 'current') {
      observations.refresh(at)?.then(syncObservation)
    } else {
      for (const env of environments.values()) updateEnvironment(env, at)
    }
    expireCheckIns()
  }
  function expireCheckIns() {
    let touched = false
    const at = now()
    const time = familyClock(at)
    for (const check of checkIns[mode]) {
      if (check.status === 'pending' && time >= Date.parse(check.due_at)) {
        check.status = 'overdue'
        check.recorded_at = iso(at)
        touched = true
      }
    }
    if (touched) notify('family')
  }
  function publicSession(session) {
    const { role, account_id, label } = session
    return { role, account_id, label, demo_id: demoId, expires_at: iso(session.expires), ...(role === 'operator' ? {} : {pair_id: pairId}) }
  }
  function makeState(session, scope) {
    const env = scope === 'family' ? currentEnv() : environments.get(scope)
    const at = now()
    const risk = scope === 'family' ? exposedRisk(at) : null
    const state = { ...modeFields(), demo_id: demoId, role: session.role, revision: scopeRevision(scope), sites,
      environment: exposedEnvironment(env, at) }
    if (scope !== 'family') return {...state, weather_controls: weatherControls}
    const sample = wardSample(risk)
    Object.assign(state, {pair_id: pairId, sites: [wardLocation], ward_location: wardLocation,
      risk: {...risk, point: sample.point, quality: sample.quality, depth_m: toMetres(sample.depth_cm),
        depth_range_m: sample.depth_range_cm?.map(toMetres) ?? null, reason: sample.reason},
      check_ins: checkIns[mode], cards: mode === 'scenario' ? cards : [],
      contacts: mode === 'scenario' ? contacts : []})
    if (session.role === 'guardian') {
      state.cards = state.cards.map(guardianCard)
      state.mms = {
        mode: liveMms ? 'live' : 'mock', remaining: liveMms ? maxLiveSends - liveReservations : null,
      }
    }
    return state
  }
  function familyView(session) {
    const at = now()
    const env = currentEnv()
    const briefSite = ({site_id, label}) => ({site_id, label})
    const scenarioActive = mode === 'scenario'
    const environment = exposedEnvironment(env, at)
    const depth = wardSample(exposedRisk(at)).depth_cm
    return {
      ...modeFields(), demo_id: demoId, role: session.role, revision: familyRevision, pair_id: pairId,
      sites: [briefSite(wardLocation)], ward_location: briefSite(wardLocation),
      environment: {phase: environment.phase, simulated_at: environment.simulated_at,
        mock_alert_level: environment.mock_alert_level, risk_alarm_id: scenarioActive ? env.alarmId : null},
      depth_cm: depth, check_ins: checkIns[mode], contacts: scenarioActive ? contacts : [],
      notifications: notifications[mode],
    }
  }
  /** 대피 카드·강수 현황·출발 마감 화면용 보조 자료. 가족 상태(familyView)와 분리해 3D 프레임·좌표는 넣지 않는다. */
  function careGuide() {
    if (mode === 'current') {
      const env = exposedEnvironment(currentEnv(), now())
      return {revision: familyRevision, site_id: worldSite.site_id, simulated_at: env.simulated_at,
        rain_mm: env.rain_mm, interval_min: 60, mock_alert_level: 'none', frames: [], cumulative_mm: null,
        series: env.rain_mm === null ? [] : [{at: env.simulated_at, mm: env.rain_mm, observed: true}], shelters: []}
    }
    const at = now()
    const env = currentEnv()
    const risk = siteRisk(worldSite, at)
    const depth = wardSample(risk).depth_cm
    const reference = depth !== null && env.patternMinute !== null ? readSample(worldSite, 'danger', stageTime('danger')) : null
    return {
      revision: familyRevision, site_id: worldSite.site_id, simulated_at: iso(clockMs(env, at)),
      rain_mm: env.rain_mm, interval_min: 60, mock_alert_level: env.mock_alert_level,
      frames: depth === null ? [] : forecastFrames(env, at, readWardDepthCm(risk), reference?.depth_m == null ? null : reference.depth_m * 100),
      ...rainAt(env, at),
      shelters: shelters[worldSite.site_id] ?? [],
    }
  }
  function guardianCard(card) { return {...card, mms_batch_id: batchReceipts.get(card.card_id) ?? null} }
  function openCheckIn(requestedByGuardian = false) {
    const records = checkIns[mode]
    const existing = records.findLast((item) => item.site_id === worldSite.site_id && item.status !== 'answered'
      && (!requestedByGuardian || item.requested_by_guardian))
    if (existing) return { check: existing, created: false }
    const at = now()
    const time = familyClock(at)
    const check = {
      check_in_id: randomUUID(), site_id: worldSite.site_id, status: 'pending', answer: null,
      requested_by_guardian: requestedByGuardian,
      simulated_at: iso(time), due_at: iso(time + responseWindow), answered_at: null,
      recorded_at: iso(at), reminder_count: 0,
    }
    records.push(check)
    return { check, created: true }
  }
  async function makeCard(body) {
    fields(body, ['image_body', 'frame_key'])
    const risk = siteRisk()
    if (!matchedKey(body.frame_key, risk.frame_key)) throw new ApiError(409, 'STALE_FRAME', '현재 지점과 시각의 카드를 다시 확인해 주세요.')
    const sample = wardSample(risk)
    const png = parsePng(body.image_body)
    if (cards.length >= 64) throw new ApiError(409, 'CARD_LIMIT', '이번 시연의 카드 보관 한도에 도달했습니다.')
    const {check} = openCheckIn()
    const cardId = randomUUID()
    const dispatch = liveMms && liveReservations < maxLiveSends
    if (dispatch) liveReservations++
    const card = {
      card_id: cardId, check_in_id: check.check_in_id, status: 'sent', image_url: prefix + '/cards/' + cardId + '/image',
      mms_status: liveMms ? (dispatch ? 'pending' : 'limit_reached') : 'simulated',
      sent_at: familyTime(), delivered_at: null, opened_at: null, recorded_at: iso(now()),
      metadata: {frame_key: risk.frame_key, data_mode: 'fixture', point: sample.point,
        depth_m: toMetres(sample.depth_cm), quality: sample.quality, site_label: sample.label,
        ...(sample.depth_range_cm ? {depth_range_m: sample.depth_range_cm.map(toMetres)} : {})},
    }
    images.set(cardId, png)
    cards.push(card)
    notify('family')
    if (dispatch) {
      let result
      try {
        result = await sendMms({ imageBody: png, message: '[범람 시연] 기상 안내 카드를 확인해 주세요.', clientRequestId: cardId })
      } catch { /* The provider may have accepted a timed-out request. */ }
      requireDemo(card.metadata.frame_key.demo_id)
      card.mms_status = ['accepted','failed','unknown','simulated'].includes(result?.status) ? result.status : 'unknown'
      if (typeof result?.batchId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(result.batchId)) {
        batchReceipts.set(cardId, result.batchId)
      }
      card.recorded_at = iso(now())
      notify('family')
    }
    return [201, guardianCard(card)]
  }
  function enqueueNotification(check, card) {
    const at = now()
    const notification = {
      notification_id: randomUUID(), site_id: check.site_id, check_in_id: check.check_in_id,
      status: 'sent', sent_at: iso(familyClock(at)),
      delivered_at: null, opened_at: null, confirmed_at: null, recorded_at: iso(at), card,
    }
    notifications[mode].push(notification)
    return notification
  }
  async function familyAction(session, path, body) {
    if (path === '/cards') { allow(session, 'guardian'); return makeCard(body) }
    if (path === '/notifications') {
      allow(session, 'guardian')
      // 현재 날씨는 관측만 제공한다. 모의 대피 지침을 현재 날씨 카드로 전송할 수 없다.
      fields(body, ['card'])
      if (mode === 'current' && body.card != null) throw invalid()
      const card = normalizeCard(body.card ?? null)
      const {check} = openCheckIn()
      const notification = enqueueNotification(check, card)
      notify('family')
      return [201, notification]
    }
    if (path === '/check-ins') {
      allow(session, 'guardian')
      fields(body, [])
      const {check, created} = openCheckIn(true)
      if (created) notify('family')
      return [created ? 201 : 200, check]
    }
    const receipt = /^\/(cards|notifications)\/([^/]+)\/receipt$/.exec(path)
    if (receipt) {
      allow(session, 'ward')
      const isNotification = receipt[1] === 'notifications'
      const item = isNotification ? notifications[mode].find((n) => n.notification_id === receipt[2]) :
        cards.find((c) => c.card_id === receipt[2])
      if (!item) throw missing()
      fields(body, ['status'])
      // confirmed: 피보호자의 '확인했어요' 체크(알림 전용). 안부 답변은 바꾸지 않는다.
      const confirming = isNotification && body.status === 'confirmed'
      if (body.status !== 'delivered' && body.status !== 'opened' && !confirming) throw invalid()
      if (!item.delivered_at || (body.status !== 'delivered' && !item.opened_at) || (confirming && !item.confirmed_at)) {
        const at = now()
        const simulated = iso(familyClock(at))
        item.delivered_at ??= simulated
        if (body.status !== 'delivered') item.opened_at ??= simulated
        if (confirming) item.confirmed_at = simulated
        item.status = item.confirmed_at ? 'confirmed' : item.opened_at ? 'opened' : 'delivered'
        item.recorded_at = iso(at)
        notify('family')
      }
      return [200, item]
    }
    const action = /^\/check-ins\/([^/]+)\/(reply|reminders|contacts)$/.exec(path)
    if (!action) throw missing()
    allow(session, action[2] === 'reply' ? 'ward' : 'guardian')
    const check = checkIns[mode].find((item) => item.check_in_id === action[1])
    if (!check) throw missing()
    const simulated = iso(familyClock(now()))
    if (action[2] === 'reply') {
      fields(body, ['answer'])
      if (!['okay', 'help'].includes(body.answer)) throw invalid()
      if (check.status === 'answered') {
        if (check.answer !== body.answer) throw conflict()
        return [200, check]
      }
      Object.assign(check, {status: 'answered', answer: body.answer, answered_at: simulated, recorded_at: iso(now())})
    } else if (action[2] === 'reminders') {
      fields(body, [])
      if (check.status === 'answered' || check.site_id !== worldSite.site_id) throw conflict()
      const previous = notifications[mode].findLast((item) => item.check_in_id === check.check_in_id)
      if (mode === 'current' && !previous) throw conflict()
      if (previous) enqueueNotification(check, previous.card)
      check.reminder_count++
      check.recorded_at = iso(now())
    } else {
      fields(body, ['kind'])
      if (!['call','report'].includes(body.kind)) throw invalid()
      if (check.status !== 'overdue' && check.answer !== 'help') throw conflict()
      const contact = {contact_id: randomUUID(), check_in_id: check.check_in_id, kind: body.kind,
        simulated: true, simulated_at: simulated, recorded_at: iso(now())}
      contacts.push(contact)
      notify('family')
      return [201, contact]
    }
    notify('family')
    return [200, check]
  }
  function revoke(token) {
    sessions.delete(token)
    for (const stream of subscribers) if (stream.token === token) stream.end()
  }
  function subscribe(res, scope, token, after) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
    res.write(': connected\n\n')
    const stream = {
      token, scope, end: () => res.end(),
      emit() {
        if (!sessions.has(token) || sessions.get(token).expires <= now()) { res.end(); return }
        const revision = scopeRevision(scope)
        res.write('id: ' + revision + '\nevent: state.changed\ndata: ' + JSON.stringify({revision, demo_id: demoId, environment_mode: mode}) + '\n\n')
      },
    }
    subscribers.add(stream)
    if (after !== String(scopeRevision(scope))) stream.emit()
    const heartbeat = setInterval(() => {
      if (!sessions.has(token) || sessions.get(token).expires <= now()) { revoke(token); return }
      tick()
      res.write(': heartbeat\n\n')
    }, 1000)
    heartbeat.unref()
    res.on('close', () => { clearInterval(heartbeat); subscribers.delete(stream) })
  }
  async function guardianDemo(req, res, next) {
    if (!req.url?.startsWith(prefix + '/')) { next(); return }
    const method = req.method
    try {
      const url = new URL(req.url, 'http://localhost')
      const path = url.pathname.slice(prefix.length)
      assertSameOrigin(req)
      const token = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1)
      if (method === 'GET' && path === '/accounts') { output(res, 200, {accounts}); return }
      if (method === 'POST' && path === '/session') {
        const body = await readBody(req)
        fields(body, ['account_id'])
        const account = accounts.find((item) => item.id === body.account_id)
        if (!account) throw new ApiError(401, 'UNAUTHENTICATED', '시연 계정을 선택해 주세요.')
        if (token) revoke(token)
        for (const [id, expired] of sessions) if (expired.expires <= now()) revoke(id)
        const newToken = randomUUID()
        const session = {role: account.role, label: account.label, account_id: account.id, expires: now() + sessionTtl}
        sessions.set(newToken, session)
        let cookie = cookieName + '=' + newToken + '; HttpOnly; SameSite=Strict; Path=' + prefix + '; Max-Age=' + sessionTtl / 1000
        if (req.socket.encrypted) cookie += '; Secure'
        res.setHeader('Set-Cookie', cookie)
        output(res, 200, publicSession(session)); return
      }
      const session = sessions.get(token)
      if (!session || session.expires <= now()) {
        if (session) revoke(token)
        throw new ApiError(401, 'UNAUTHENTICATED', '시연 계정을 선택해 주세요.')
      }
      if (path === '/session' && method === 'GET') { output(res, 200, publicSession(session)); return }
      if (path === '/session' && method === 'DELETE') {
        revoke(token)
        res.setHeader('Set-Cookie', cookieName + '=; Max-Age=0; HttpOnly; SameSite=Strict; Path=' + prefix)
        output(res, 204); return
      }
      tick()
      if (method === 'GET' && path === '/scene') {
        allow(session, 'operator')
        if (url.search) throw invalid()
        output(res, 200, sceneView('ward')); return
      }
      if (method === 'GET' && path === '/guardian-scene') {
        allow(session, 'guardian')
        const view = url.searchParams.get('view')
        if (url.searchParams.size !== 1 || !['home', 'ward'].includes(view)) throw invalid()
        output(res, 200, sceneView(view)); return
      }
      if (method === 'GET' && path === '/ward-depth') {
        allow(session, 'guardian', 'ward')
        if (url.search) throw invalid()
        output(res, 200, {depth_cm: wardSample(exposedRisk(now())).depth_cm}); return
      }
      if (method === 'GET' && path === '/care-guide') {
        allow(session, 'guardian', 'ward')
        if (url.search) throw invalid()
        output(res, 200, careGuide()); return
      }
      if (method === 'GET' && path === '/state' && url.searchParams.has('view')) {
        allow(session, 'guardian', 'ward')
        if (url.searchParams.size !== 1 || url.searchParams.get('view') !== 'family') throw invalid()
        output(res, 200, familyView(session)); return
      }
      if (method === 'GET' && (path === '/state' || path === '/events')) {
        const selected = url.searchParams.get('site_id')
        if (selected && (session.role !== 'operator' || !getSite(selected))) throw invalid()
        const scope = session.role === 'operator' ? selected || sites[0].site_id : 'family'
        if (path === '/events') { subscribe(res, scope, token, req.headers['last-event-id'] ?? url.searchParams.get('after')); return }
        output(res, 200, makeState(session, scope)); return
      }
      const image = /^\/cards\/([^/]+)\/image$/.exec(path)
      if (method === 'GET' && image) {
        allow(session, 'guardian', 'ward')
        requireScenario()
        const img = images.get(image[1])
        if (!img) throw missing()
        output(res, 200, img); return
      }
      const resetting = method === 'POST' && path === '/reset'
      const editingWeather = method === 'PATCH' && path === '/environment'
      const movingFamily = method === 'PUT' && path === '/ward-location'
      const settingMode = method === 'PUT' && path === '/environment-mode'
      if (resetting || editingWeather || settingMode) allow(session, 'operator')
      else if (movingFamily) allow(session, 'guardian')
      else if (method === 'POST') allow(session, 'guardian', 'ward')
      else throw missing()
      const commandDemoId = req.headers['x-demo-id'] ?? demoId
      const commandMode = mode
      const body = await readBody(req)
      if (!sessions.has(token) || session.expires <= now()) throw new ApiError(401, 'UNAUTHENTICATED', '시연 계정을 선택해 주세요.')
      requireDemo(commandDemoId)
      if (settingMode) {
        if (url.search) throw invalid()
        fields(body, ['environment_mode'])
        output(res, 200, changeMode(body.environment_mode)); return
      }
      const familyMessage = method === 'POST' && (path === '/check-ins' || path === '/notifications' ||
        /^\/check-ins\/[^/]+\/(reply|reminders)$/.test(path) || /^\/notifications\/[^/]+\/receipt$/.test(path))
      if (familyMessage && url.search) throw invalid()
      if (!movingFamily && !familyMessage) requireScenario()
      if (resetting) {
        if (url.search) throw invalid()
        fields(body, ['expected_demo_id'])
        output(res, 200, resetDemo(body.expected_demo_id)); return
      }
      if (editingWeather) {
        const env = environments.get(body?.site_id)
        if (!env) throw invalid()
        updateEnvironment(env, now(), body)
        expireCheckIns()
        output(res, 200, publicEnvironment(env, now())); return
      }
      if (movingFamily) {
        if (url.search) throw invalid()
        fields(body, ['site_id'])
        const site = getSite(body.site_id)
        if (!site) throw invalid()
        if (site !== worldSite) throw new ApiError(409, 'FIXED_WARD_LOCATION', '가족의 시연 지점은 호텔 앞 횡단보도로 고정되어 있습니다.')
        output(res, 200, wardLocation); return
      }
      if ((path === '/notifications' || path.startsWith('/notifications/')) && url.search) throw invalid()
      const key = req.headers['idempotency-key']
      if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)) throw invalid('Idempotency-Key가 필요합니다.')
      const fingerprint = requestDigest(body)
      const scope = session.account_id + ':' + key
      const expectedMode = req.headers['x-environment-mode'] ?? commandMode
      if (mode !== commandMode || mode !== expectedMode) throw conflict()
      let request = requests.get(scope)
      if (request && (request.mode !== mode || request.path !== path || request.fingerprint !== fingerprint)) throw conflict()
      if (!request) {
        const promise = familyAction(session, path, body).then(([status, data]) => [status, structuredClone(data)])
        request = {path, mode, fingerprint, promise}
        requests.set(scope, request)
      }
      const [status, data] = await request.promise.catch((err) => {
        if (requests.get(scope) === request) requests.delete(scope)
        throw err
      })
      requireDemo(commandDemoId)
      if (mode !== commandMode) throw conflict()
      output(res, status, data)
      return
    } catch (err) {
      const known = err instanceof ApiError
      output(res, known ? err.status : 500, {error: {
        code: known ? err.code : 'INTERNAL_ERROR', message: known ? err.message : '요청을 처리할 수 없습니다.',
      }})
    }
  }
  return Object.assign(guardianDemo, {close: () => ownedStore?.close()})
}
