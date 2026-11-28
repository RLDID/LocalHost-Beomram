import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCurrentWeather } from '../../backend/api/current-weather.js'
import { createGuardianDemo } from './guardian-demo.mjs'
import { openGuardianForecast } from './guardian-forecast.mjs'
import { openForecastStore, seedGuardianDemo } from '../../backend/forecast/src/index.js'
import guardianScenario from '../../simulator/examples/guardian/scenario.json' with { type: 'json' }

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7l8AAAAASUVORK5CYII='
const crossing = {lat: 35.1606053, lon: 129.1662462}
const crossingLabel = '호텔 앞 횡단보도'
const hotel = 'haeundae-hotel', geoje = 'geoje-suwol'

async function fixture(t, options = {}, startScenario = true) {
  let realMs = Date.now()
  const relay = createGuardianDemo({now: () => realMs, observations: createCurrentWeather({serviceKey: ''}), ...options})
  const server = createServer((req, res) => relay(req, res, () => { res.writeHead(404); res.end() }))
  server.once('close', relay.close)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)) })
  const base = 'http://127.0.0.1:' + server.address().port + '/demo-api/v1'
  async function request(cookie, method, path, body, extra = {}) {
    const headers = {...extra}
    if (cookie) headers.Cookie = cookie
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (method === 'POST' && path !== '/session' && !headers['Idempotency-Key']) headers['Idempotency-Key'] = randomUUID()
    const response = await fetch(base + path, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)})
    const content = response.headers.get('content-type') || ''
    const result = content.includes('application/json') ? await response.json() : Buffer.from(await response.arrayBuffer())
    return {status:response.status, body:result, headers:response.headers}
  }
  async function login(role) {
    const seen = await request(null, 'POST', '/session', {account_id:role})
    assert.equal(seen.status, 200)
    return seen.headers.get('set-cookie').split(';')[0]
  }
  const g = await login('guardian'), w = await login('ward'), op = await login('operator')
  if (startScenario) {
    const mode = await request(op, 'PUT', '/environment-mode', {environment_mode: 'scenario'})
    assert.equal(mode.status, 200)
  }
  const state = async (c) => (await request(c, 'GET', '/state')).body
  const card = async (c, key, command = randomUUID(), extras = {}) =>
    request(c, 'POST', '/cards', {frame_key:key, image_body:png, ...extras}, {'Idempotency-Key':command})
  return {base, request, login, state, card, g, w, op, advance: (ms) => { realMs += ms }}
}

test('operator reset starts a fresh family rehearsal, preserves logins and notifies every subscribed site', async (t) => {
  const f = await fixture(t)
  const previous = (await f.state(f.g)).demo_id
  const reset = (cookie) => f.request(cookie, 'POST', '/reset', {expected_demo_id: previous})
  assert.equal((await reset(null)).status, 401)
  for (const cookie of [f.g, f.w]) assert.equal((await reset(cookie)).status, 403)
  assert.equal((await f.request(f.op, 'POST', '/reset', {})).status, 400)
  assert.equal((await f.request(f.op, 'POST', '/reset', {expected_demo_id: previous}, {Origin:'https://other.test'})).status, 403)
  const sessions = await Promise.all([f.g, f.w, f.op].map(c => f.request(c, 'GET', '/session')))

  for (const site of [hotel, geoje]) {
    await f.request(f.op, 'PATCH', '/environment', {site_id:site, phase:'danger', speed:120, playing:true})
  }
  const before = await f.state(f.g)
  const oldCard = (await f.card(f.g, before.risk.frame_key)).body
  const notice = (await f.request(f.g, 'POST', '/notifications', {})).body
  await f.request(f.w, 'POST', '/notifications/' + notice.notification_id + '/receipt', {status:'confirmed'})
  await f.request(f.w, 'POST', '/check-ins/' + notice.check_in_id + '/reply', {answer:'help'})
  await f.request(f.g, 'POST', '/check-ins/' + notice.check_in_id + '/contacts', {kind:'call'})
  await f.request(f.g, 'PUT', '/ward-location', {site_id:geoje})
  const oldScene = (await f.request(f.op, 'GET', '/scene')).body
  const family = await f.state(f.g)
  assert.equal(family.contacts.length, 1)
  const oldSite = async site => (await f.request(f.op, 'GET', '/state?site_id=' + site)).body.revision
  const scopes = [[f.g, '', family.revision], [f.w, '', family.revision],
    [f.op, '&site_id=' + hotel, await oldSite(hotel)], [f.op, '&site_id=' + geoje, await oldSite(geoje)]]
  const controller = new AbortController()
  t.after(() => controller.abort())
  const streams = await Promise.all(scopes.map(async ([cookie, query, revision]) => {
    const stream = await fetch(f.base + '/events?after=' + revision + query, {
      headers: {Cookie:cookie}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    })
    return stream.body.pipeThrough(new TextDecoderStream()).getReader()
  }))
  const attempts = await Promise.all([reset(f.op), reset(f.op)])
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
  const next = attempts.find(r => r.status === 200).body.demo_id
  assert.notEqual(next, previous)
  assert.equal(attempts.find(r => r.status === 409).body.error.code, 'STALE_DEMO')
  await Promise.all(streams.map(async (reader, i) => {
    let text = ''
    while (!text.includes('event: state.changed\n') || !text.match(/data: (.+)\n\n/)) {
      const chunk = await reader.read()
      assert.equal(chunk.done, false)
      text += chunk.value
    }
    const event = JSON.parse(text.match(/data: (.+)\n\n/)[1])
    assert.equal(event.demo_id, next)
    assert.ok(event.revision > scopes[i][2])
  }))
  controller.abort()

  for (const [i, cookie] of [f.g, f.w, f.op].entries()) {
    const session = await f.request(cookie, 'GET', '/session')
    assert.deepEqual(session.body, {...sessions[i].body, demo_id:next})
  }
  for (const cookie of [f.g, f.w]) {
    const state = (await f.request(cookie, 'GET', '/state?view=family')).body
    assert.equal(state.ward_location.site_id, hotel)
    assert.equal(state.depth_cm, 0)
    assert.equal(state.environment.risk_alarm_id, null)
    for (const key of ['notifications','check_ins','contacts']) assert.deepEqual(state[key], [])
  }
  for (const site of [hotel, geoje]) {
    const env = (await f.request(f.op, 'GET', '/state?site_id=' + site)).body.environment
    assert.equal(env.phase, 'outlook')
    assert.equal(env.rain_mm, 10)
    assert.equal(env.playing, false)
    assert.equal(env.speed, 20)
    assert.equal(env.simulated_at, '2026-11-27T08:30:00.000Z')
  }
  assert.deepEqual((await f.state(f.g)).cards, [])
  assert.equal((await f.request(f.w, 'GET', '/cards/' + oldCard.card_id + '/image')).status, 404)
  const scene = (await f.request(f.op, 'GET', '/scene')).body
  assert.ok(scene.revision > oldScene.revision)
  assert.equal(scene.risk.frame_key.demo_id, next)
  for (const [cookie, method, path, body] of [
    [f.op, 'PATCH', '/environment', {site_id:hotel, phase:'danger'}],
    [f.g, 'PUT', '/ward-location', {site_id:geoje}],
    [f.g, 'POST', '/notifications', {}],
  ]) {
    const stale = await f.request(cookie, method, path, body, {'X-Demo-Id':previous})
    assert.equal(stale.body.error.code, 'STALE_DEMO')
  }
  assert.equal((await f.request(f.g, 'POST', '/notifications', {}, {'X-Demo-Id':next})).status, 201)
})

test('a pending old provider response cannot restore a card, spend again or erase new idempotency records', async t => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  let calls = 0
  const f = await fixture(t, {liveMms:true, sendMms:async () => {
    calls++
    started.resolve()
    return finish.promise
  }})
  const before = await f.state(f.g)
  const key = randomUUID()
  const pending = f.card(f.g, before.risk.frame_key, key)
  await started.promise
  assert.equal((await f.request(f.op, 'POST', '/reset', {expected_demo_id:before.demo_id})).status, 200)
  const send = () => f.request(f.g, 'POST', '/notifications', {}, {'Idempotency-Key':key})
  const fresh = await send()
  const revision = (await f.state(f.g)).revision
  finish.resolve({status:'accepted', batchId:'old-receipt'})
  assert.equal((await pending).body.error.code, 'STALE_DEMO')
  assert.equal((await send()).body.notification_id, fresh.body.notification_id)
  const state = await f.state(f.g)
  assert.equal(state.revision, revision)
  assert.deepEqual(state.cards, [])
  assert.equal(state.mms.remaining, 0)
  assert.equal((await f.card(f.g, state.risk.frame_key)).body.mms_status, 'limit_reached')
  assert.equal(calls, 1)
})

test('server sessions control family resources and operator writes; clocks and frames stay on the chosen site', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.request(null, 'GET', '/state?role=guardian')).status, 401)
  assert.equal((await f.request(null, 'GET', '/accounts')).body.accounts.length, 3)
  assert.equal((await f.request(f.w, 'PUT', '/ward-location', {site_id:geoje})).status, 403)
  assert.equal((await f.request(f.g, 'PATCH', '/environment', {site_id:hotel, phase:'danger'})).status, 403)
  assert.equal((await f.request(f.g, 'PUT', '/ward-location', {site_id:hotel, point:{lat:0,lon:0}})).status, 400)
  assert.equal((await f.request(f.g, 'PUT', '/ward-location', {site_id:hotel}, {Origin:'https://other.test'})).status, 403)
  const equivalent = await f.request(f.g, 'PUT', '/ward-location', {site_id:hotel})
  assert.equal(equivalent.status, 200)
  assert.deepEqual(equivalent.body, {site_id: hotel, point: crossing, label: crossingLabel})
  assert.equal((await f.request(f.g, 'PUT', '/ward-location?lat=0', {site_id:hotel})).status, 400)
  const op = await f.state(f.op)
  assert.equal(op.ward_location, undefined)
  assert.equal(op.mms, undefined)
  const old = await f.state(f.g)
  await f.request(f.op, 'PATCH', '/environment', {site_id:geoje, phase:'danger'})
  assert.equal((await f.state(f.g)).revision, old.revision)
  await f.request(f.op, 'PATCH', '/environment', {site_id:hotel, phase:'danger'})
  const risk = (await f.state(f.g)).risk
  assert.equal(risk.depth_m, .252)
  assert.equal((await f.card(f.g, old.risk.frame_key)).status, 409)
  assert.equal((await f.request(f.g, 'PUT', '/ward-location', {site_id:geoje})).body.error.code, 'FIXED_WARD_LOCATION')
  const ward = await f.state(f.w)
  assert.equal(ward.risk.depth_m, .252)
  assert.equal(ward.risk.frame_key.site_id, hotel)
  assert.equal(ward.mms, undefined)
  assert.deepEqual(ward.ward_location, equivalent.body)
  assert.deepEqual(ward.sites, [equivalent.body])
  const card = (await f.card(f.g, risk.frame_key)).body
  assert.deepEqual(card.metadata.point, crossing)
  assert.equal(card.metadata.site_label, crossingLabel)
  assert.equal(card.metadata.depth_m, .252)
})

test('operator scene and family cm share the published, time-matched SQLite frame', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-t09-'))
  const file = join(directory, 'forecast.sqlite')
  const publisher = openForecastStore(file)
  const reader = openGuardianForecast(file)
  t.after(() => { reader.close(); publisher.close(); rmSync(directory, {recursive: true, force: true}) })
  const f = await fixture(t, {forecastStore: reader})
  const scene = async () => (await f.request(f.op, 'GET', '/scene')).body
  const familyDepth = async () => (await f.request(f.w, 'GET', '/ward-depth')).body.depth_cm
  assert.equal((await f.request(null, 'GET', '/scene')).status, 401)
  for (const cookie of [f.g, f.w]) assert.equal((await f.request(cookie, 'GET', '/scene')).status, 403)
  assert.equal((await f.request(f.op, 'GET', '/scene?site_id=geoje-suwol')).status, 400)
  const missing = await scene()
  assert.equal(missing.risk.frame_key.run_id, null)
  assert.equal(await familyDepth(), null)
  seedGuardianDemo(publisher)
  const dry = await scene()
  assert.equal(await familyDepth(), 0)
  assert.equal(dry.risk.depth_m, 0)
  assert.ok(dry.revision > missing.revision)
  assert.ok(dry.risk.frame_key.frame_revision > missing.risk.frame_key.frame_revision)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger', simulated_at: '2026-11-27T08:49:59Z'})
  const before = await scene()
  assert.equal(before.risk.quality, 'unavailable')
  assert.equal(await familyDepth(), null)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, simulated_at: '2026-11-27T08:50:00Z'})
  const danger = await scene()
  assert.deepEqual(Object.keys(danger).sort(), ['demo_id','revision','ward_location','environment','risk','ward_sample','environment_mode','current_weather'].sort())
  assert.equal(danger.risk.frame_key.valid_at, '2026-11-27T08:50:00.000Z')
  assert.equal(danger.risk.depth_m, .4)
  assert.equal(danger.ward_sample.depth_cm, 25.2)
  assert.equal(await familyDepth(), 25.2)
  assert.equal(danger.risk.extent.features.length, 2)
  assert.ok(danger.risk.frame_key.frame_revision > before.risk.frame_key.frame_revision)
  await f.request(f.g, 'POST', '/check-ins', {})
  assert.equal((await scene()).revision, danger.revision)
  await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})
  assert.deepEqual(await scene(), danger)
})

test('guardian views read the public home fixture or the registered ward scene without accepting device coordinates', async t => {
  const f = await fixture(t)
  const scene = async view => (await f.request(f.g, 'GET', '/guardian-scene?view=' + view)).body
  const ward = '/guardian-scene?view=ward'
  assert.equal((await f.request(null, 'GET', ward)).status, 401)
  for (const cookie of [f.w, f.op]) assert.equal((await f.request(cookie, 'GET', ward)).status, 403)
  for (const suffix of ['', '?view=other', '?view=home&view=ward', '?view=ward&site_id=' + hotel, '?view=home&lat=35&lon=129']) {
    assert.equal((await f.request(f.g, 'GET', '/guardian-scene' + suffix)).status, 400)
  }
  const before = await scene('home')
  await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger'})
  const home = await scene('home')
  const family = await scene('ward')
  assert.equal(home.demo_id, family.demo_id)
  assert.equal(home.ward_location.site_id, hotel)
  assert.equal(home.risk.frame_key.site_id, hotel)
  assert.equal(home.risk.depth_m, 0.4)
  assert.ok(home.revision > before.revision)
  assert.deepEqual(family, (await f.request(f.op, 'GET', '/scene')).body)
  assert.deepEqual(home.ward_location, guardianScenario.sites[0])
  assert.equal(Object.hasOwn(home, 'ward_sample'), false)
  assert.deepEqual(family.ward_location, home.ward_location)
  assert.deepEqual(family.risk, home.risk)
  assert.deepEqual(family.ward_sample, {point: crossing, label: crossingLabel, source: 'district-model',
    quality: 'estimated', depth_cm: 25.2, depth_range_cm: null, reason: null})
  await f.request(f.op, 'POST', '/reset', {expected_demo_id: home.demo_id})
  const reset = await scene('home')
  assert.notEqual(reset.demo_id, home.demo_id)
  assert.equal(reset.risk.frame_key.demo_id, reset.demo_id)
  assert.equal(reset.risk.depth_m, 0)
})

test('an untouched ward becomes overdue; image display, late reply, simulated contact and reminder are independent', async (t) => {
  let calls = 0
  const f = await fixture(t, {sendMms: () => { calls++; throw Error('unexpected sender') }})
  await f.request(f.op, 'PATCH', '/environment', {site_id:hotel, phase:'danger', speed:60, playing:true})
  const risk = (await f.state(f.g)).risk
  const result = await f.card(f.g, risk.frame_key)
  assert.equal(result.status, 201)
  const c = result.body
  assert.equal(c.mms_status, 'simulated')
  const imagePath = '/cards/' + c.card_id
  assert.equal((await f.request(f.op, 'GET', imagePath + '/image')).status, 403)
  assert.deepEqual((await f.request(f.w, 'GET', imagePath + '/image')).body, Buffer.from(png.split(',')[1], 'base64'))
  await f.request(f.w, 'POST', imagePath + '/receipt', {status:'opened'})
  const received = await f.request(f.w, 'POST', imagePath + '/receipt', {status:'delivered'})
  assert.equal(received.body.status, 'opened')
  const check = '/check-ins/' + c.check_in_id
  assert.equal((await f.request(f.g, 'POST', check + '/contacts', {kind:'report'})).status, 409)
  f.advance(5000)
  const state = await f.state(f.g)
  assert.equal(state.check_ins[0].status, 'overdue')
  assert.equal(state.check_ins[0].answer, null)
  assert.ok(state.cards[0].opened_at)
  assert.equal((await f.request(f.g, 'POST', check + '/reminders', {})).body.due_at, state.check_ins[0].due_at)
  const contact = await f.request(f.g, 'POST', check + '/contacts', {kind:'call'})
  assert.equal(contact.body.simulated, true)
  await f.request(f.w, 'POST', check + '/reply', {answer:'help'})
  assert.equal((await f.state(f.g)).check_ins[0].answer, 'help')
  assert.equal((await f.request(f.g, 'POST', check + '/reminders', {})).status, 409)
  assert.equal(calls, 0)
})

test('concurrent retries spend one reservation; unresolved status, relogin and a different key never re-dispatch', async (t) => {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  let sent = 0
  const f = await fixture(t, {liveMms:true, sendMms: async (args) => {
    sent++
    assert.ok(Buffer.isBuffer(args.imageBody))
    assert.deepEqual(Object.keys(args).sort(), ['clientRequestId','imageBody','message'])
    started.resolve()
    await finish.promise
    throw Error('unknown after timeout')
  }})
  const risk = (await f.state(f.g)).risk
  const key = randomUUID()
  assert.equal((await f.card(f.g, risk.frame_key, undefined, {recipient:'other'})).status, 400)
  assert.equal((await f.card(f.w, risk.frame_key)).status, 403)
  const a = f.card(f.g, risk.frame_key, key)
  await started.promise
  const b = f.card(f.g, risk.frame_key, key)
  assert.equal((await f.state(f.g)).mms.remaining, 0)
  const over = await f.card(f.g, risk.frame_key)
  assert.equal(over.body.mms_status, 'limit_reached')
  finish.resolve()
  const [r1,r2] = await Promise.all([a,b])
  assert.equal(r1.body.card_id, r2.body.card_id)
  assert.equal(r1.body.mms_status, 'unknown')
  await f.request(f.g, 'DELETE', '/session')
  assert.equal((await f.request(f.g, 'GET', '/state')).status, 401)
  const another = await f.login('guardian')
  assert.equal((await f.card(another, risk.frame_key, key)).body.card_id, r1.body.card_id)
  assert.equal((await f.card(another, risk.frame_key)).body.mms_status, 'limit_reached')
  assert.equal((await f.card(another, risk.frame_key, key, {image_body:'changed'})).status, 409)
  assert.equal(sent, 1)
})

test('provider acceptance carries a guardian-only receipt and does not mark the ward app as delivered', async (t) => {
  const f = await fixture(t, {liveMms:true, sendMms: async () => ({
    status:'accepted', batchId:'sample-batch', providerResponse:'private-provider-data',
  })})
  const {risk} = await f.state(f.g)
  const sent = await f.card(f.g, risk.frame_key)
  assert.equal(sent.body.mms_status, 'accepted')
  assert.equal(sent.body.mms_batch_id, 'sample-batch')
  assert.equal(sent.body.status, 'sent')
  assert.ok(!JSON.stringify(sent.body).includes('private-provider-data'))
  assert.equal((await f.state(f.g)).cards[0].mms_batch_id, 'sample-batch')
  assert.equal((await f.state(f.w)).cards[0].mms_batch_id, undefined)
})

test('both views follow the selected 3D point value in the source, even when a new value differs from area ranges', async (t) => {
  const scenario = structuredClone(guardianScenario)
  scenario.outlook.depth_cm = 17.6
  Object.assign(scenario.warning, {quality: 'range_only', depth_cm: null, depth_range_cm: [40, 60]})
  scenario.danger.point.lat += 0.01
  Object.assign(scenario.geoje, {quality: 'estimated', depth_cm: 7.25, reason: null})
  Object.assign(scenario.geoje.frame_key, {valid_at: scenario.danger.frame_key.valid_at, run_id: 'geoje-test'})
  const f = await fixture(t, {scenario})
  const readDepth = async () => (await f.request(f.w, 'GET', '/ward-depth')).body.depth_cm
  assert.equal(await readDepth(), 3.7)
  assert.equal((await f.request(f.g, 'GET', '/state?view=family')).body.depth_cm, 3.7)
  assert.equal((await f.state(f.g)).risk.depth_m, .037)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'warning'})
  assert.equal(await readDepth(), null)
  assert.equal((await f.state(f.g)).risk.depth_range_m, null)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger'})
  assert.equal(await readDepth(), null)
  await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})
  await f.request(f.op, 'PATCH', '/environment', {site_id: geoje, phase: 'danger'})
  assert.equal(await readDepth(), null)
})

test('a published extent at the crossing delivers only its range to the scene and card', async t => {
  const scenario = structuredClone(guardianScenario)
  const {lat, lon} = crossing
  const corner = .00005
  scenario.danger.extent.features = [{type: 'Feature', properties: {depth_range_m: [.35, .55]},
    geometry: {type: 'Polygon', coordinates: [[[lon-corner,lat-corner], [lon+corner,lat-corner],
      [lon+corner,lat+corner], [lon-corner,lat+corner], [lon-corner,lat-corner]]]}}]
  const f = await fixture(t, {scenario})
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger'})
  const scene = (await f.request(f.g, 'GET', '/guardian-scene?view=ward')).body
  assert.equal(scene.risk.depth_m, .4)
  assert.equal(scene.ward_sample.source, 'source-area')
  assert.deepEqual(scene.ward_sample.depth_range_cm, [35, 55])
  assert.equal(scene.ward_sample.depth_cm, null)
  assert.deepEqual((await f.request(f.w, 'GET', '/ward-depth')).body, {depth_cm: null})
  assert.deepEqual((await f.request(f.g, 'GET', '/care-guide')).body.frames, [])
  const {metadata} = (await f.card(f.g, scene.risk.frame_key)).body
  assert.equal(metadata.quality, 'range_only')
  assert.deepEqual(metadata.depth_range_m, [.35, .55])
  assert.equal(metadata.depth_m, null)
  assert.deepEqual(metadata.point, crossing)
})

test('two separate family sessions share the registered site’s rainfall preview and can return to a published preset', async (t) => {
  const f = await fixture(t)
  const view = '/state?view=family'
  for (const path of ['/ward-depth', view]) {
    assert.equal((await f.request(null, 'GET', path)).status, 401)
    assert.equal((await f.request(f.op, 'GET', path)).status, 403)
    const override = path.includes('?') ? '&' : '?'
    assert.equal((await f.request(f.w, 'GET', path + override + 'site_id=' + geoje)).status, 400)
  }
  const sameDepth = async (expected) => {
    for (const client of [f.g, f.w]) {
      const result = await f.request(client, 'GET', '/ward-depth')
      assert.equal(result.status, 200)
      assert.deepEqual(result.body, {depth_cm: expected})
      const state = (await f.request(client, 'GET', view)).body
      assert.equal(state.depth_cm, expected)
      assert.deepEqual(Object.keys(state).sort(), ['demo_id', 'role', 'revision', 'sites', 'ward_location',
        'pair_id', 'environment', 'depth_cm', 'check_ins', 'contacts', 'notifications', 'environment_mode', 'current_weather'].sort())
      for (const site of [state.ward_location, ...state.sites]) assert.deepEqual(Object.keys(site).sort(), ['label', 'site_id'])
    }
  }
  await sameDepth(0)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'warning'})
  await sameDepth(0)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, rain_mm: 200})
  await sameDepth(55.9)
  const preview = (await f.request(f.op, 'GET', '/scene')).body
  assert.match(preview.risk.frame_key.run_id, /-weather-preview$/)
  assert.equal(preview.risk.depth_m, 0.72)
  assert.deepEqual(preview.risk.extent.features[0].properties.depth_range_m, [0.54, 0.9])
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger'})
  await sameDepth(25.2)
  const legacy = (await f.state(f.g)).risk
  assert.deepEqual(legacy.extent, guardianScenario.danger.extent)
  assert.equal(legacy.depth_m, 0.252)
  assert.equal(legacy.frame_key.run_id, guardianScenario.danger.frame_key.run_id)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'cleared'})
  await sameDepth(0)
  await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})
  await sameDepth(0)
})

test('foreground notification retries, receipt and late check-in keep separate IDs, states and clocks', async (t) => {
  let sends = 0
  const f = await fixture(t, {liveMms: true, sendMms: async () => { sends++; return {status: 'accepted'} }})
  const view = async (cookie) => (await f.request(cookie, 'GET', '/state?view=family')).body
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'warning', speed: 60, playing: true})
  const check = (await f.request(f.g, 'POST', '/check-ins', {})).body
  assert.equal((await f.request(f.w, 'POST', '/notifications', {})).status, 403)
  assert.equal((await f.request(f.op, 'POST', '/notifications', {})).status, 403)
  assert.equal((await f.request(f.g, 'POST', '/notifications', {site_id: geoje})).status, 400)
  const send = () => f.request(f.g, 'POST', '/notifications', {}, {'Idempotency-Key': 'notification-retry'})
  const [first, retry] = await Promise.all([send(), send()])
  assert.equal(first.status, 201)
  assert.deepEqual(first.body, retry.body)
  const notification = first.body
  assert.equal(notification.status, 'sent')
  assert.equal(notification.delivered_at, null)
  assert.equal(notification.check_in_id, check.check_in_id)
  assert.deepEqual((await view(f.w)).notifications, [notification])
  const path = '/notifications/' + notification.notification_id + '/receipt'
  assert.equal((await f.request(f.g, 'POST', path, {status: 'opened'})).status, 403)
  assert.equal((await f.request(f.w, 'POST', '/notifications/absent/receipt', {status: 'opened'})).status, 404)
  f.advance(2000)
  const opened = (await f.request(f.w, 'POST', path, {status: 'opened'})).body
  assert.equal(Date.parse(opened.opened_at) - Date.parse(notification.sent_at), 120_000)
  assert.equal(Date.parse(opened.recorded_at) - Date.parse(notification.recorded_at), 2000)
  assert.equal(opened.delivered_at, opened.opened_at)
  assert.equal((await view(f.g)).check_ins[0].status, 'pending')
  f.advance(3000)
  assert.deepEqual((await f.request(f.w, 'POST', path, {status: 'delivered'})).body, opened)
  assert.equal((await view(f.g)).check_ins[0].status, 'overdue')
  assert.equal((await f.request(f.w, 'POST', '/check-ins/' + check.check_in_id + '/reply', {answer: 'help'})).status, 200)
  const answered = await view(f.g)
  assert.equal(answered.check_ins[0].answer, 'help')
  assert.deepEqual(answered.notifications, [opened])
  assert.deepEqual(answered.contacts, [])
  assert.equal(sends, 0)
})

test('a card reminder gets a fresh receipt once and retains the original check-in and deadline', async t => {
  const f = await fixture(t)
  const state = async () => (await f.request(f.w, 'GET', '/state?view=family')).body
  const check = (await f.request(f.g, 'POST', '/check-ins', {})).body
  const path = '/check-ins/' + check.check_in_id + '/reminders'
  await f.request(f.g, 'POST', path, {})
  assert.deepEqual((await state()).notifications, [])
  const first = (await f.request(f.g, 'POST', '/notifications', {card: {guidance: 'go_upstairs', companion: '이웃'}})).body
  const confirm = async id => (await f.request(f.w, 'POST', '/notifications/' + id + '/receipt', {status: 'confirmed'})).body
  const confirmed = await confirm(first.notification_id)
  const resend = () => f.request(f.g, 'POST', path, {}, {'Idempotency-Key': 'reminder-retry'})
  const [sent, retry] = await Promise.all([resend(), resend()])
  assert.equal(sent.status, 200)
  assert.deepEqual(retry.body, sent.body)
  const view = await state()
  assert.equal(view.check_ins.length, 1)
  assert.equal(view.check_ins[0].due_at, check.due_at)
  assert.equal(view.notifications.length, 2)
  const [original, reminder] = view.notifications
  assert.deepEqual(original, confirmed)
  assert.notEqual(reminder.notification_id, first.notification_id)
  assert.equal(reminder.check_in_id, check.check_in_id)
  assert.equal(reminder.status, 'sent')
  assert.equal(reminder.confirmed_at, null)
  assert.deepEqual(reminder.card, first.card)
  assert.equal((await confirm(reminder.notification_id)).status, 'confirmed')
  await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})
  assert.equal((await f.request(f.g, 'POST', path, {})).status, 200)
  assert.equal((await state()).notifications.length, 3)
})

test('rain, playback and a relative time step drive one frame and one alert episode per registered site', async (t) => {
  const f = await fixture(t)
  const change = async (values, site_id = hotel) => {
    const result = await f.request(f.op, 'PATCH', '/environment', {site_id, ...values})
    assert.equal(result.status, 200)
    return result.body
  }
  const family = async (cookie = f.g) => (await f.request(cookie, 'GET', '/state?view=family')).body
  const scene = async () => (await f.request(f.op, 'GET', '/scene')).body
  await change({rain_mm: 8})
  assert.equal((await family()).depth_cm, 0)
  assert.equal((await family()).environment.risk_alarm_id, null)
  await change({rain_mm: 50})
  const first = await family()
  const advisory = first.environment.risk_alarm_id
  assert.ok(advisory)
  assert.equal(first.environment.phase, 'warning')
  assert.equal(first.depth_cm, 0)
  assert.equal((await family(f.w)).environment.risk_alarm_id, advisory)
  const initial = await scene()
  assert.equal(initial.risk.frame_key.valid_at, first.environment.simulated_at)
  assert.deepEqual(initial.risk.extent.features[0].properties.depth_range_m, [0.09, 0.15])
  await change({rain_mm: 150}, geoje)
  await change({rain_mm: 50})
  assert.equal((await family()).environment.risk_alarm_id, advisory)
  await change({speed: 20, playing: true})
  f.advance(3000)
  const moving = await family()
  assert.equal(moving.environment.simulated_at, '2026-11-27T08:31:00.000Z')
  assert.equal(moving.environment.risk_alarm_id, advisory)
  assert.equal(moving.depth_cm, 3.7)
  assert.equal((await scene()).risk.frame_key.valid_at, moving.environment.simulated_at)
  await change({speed: 60})
  f.advance(1000)
  const paused = await change({playing: false})
  assert.equal(paused.simulated_at, '2026-11-27T08:32:00.000Z')
  f.advance(20_000)
  assert.equal((await family()).environment.simulated_at, paused.simulated_at)
  const stepped = await change({advance_minutes: 5})
  const danger = await family()
  assert.equal(stepped.simulated_at, '2026-11-27T08:37:00.000Z')
  assert.equal(danger.depth_cm, 25.2)
  assert.equal(danger.environment.phase, 'danger')
  assert.ok(danger.environment.risk_alarm_id)
  assert.notEqual(danger.environment.risk_alarm_id, advisory)
  assert.match((await scene()).risk.frame_key.run_id, /-weather-preview$/)
  await change({rain_mm: 8})
  await change({rain_mm: 50})
  assert.notEqual((await family()).environment.risk_alarm_id, advisory)
  await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})
  assert.equal((await scene()).ward_sample.depth_cm, 0)
  assert.equal((await family(f.w)).depth_cm, 0)
})

test('the preset timeline reaches the three published frames and stops at the clock limit', async (t) => {
  const f = await fixture(t)
  const patch = async (values) => (await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, ...values})).body
  const scene = async () => (await f.request(f.op, 'GET', '/scene')).body
  await patch({advance_minutes: 15})
  assert.equal((await scene()).risk.depth_m, 0.1)
  await patch({advance_minutes: 5})
  assert.equal((await scene()).risk.depth_m, 0.4)
  await patch({advance_minutes: 15})
  const clear = await scene()
  assert.equal(clear.environment.phase, 'cleared')
  assert.equal(clear.environment.simulated_at, '2026-11-27T09:05:00.000Z')
  assert.equal(clear.risk.depth_m, 0)
  assert.match(clear.risk.frame_key.run_id, /-drained-weather-preview$/)
  await patch({speed: 240, playing: true})
  f.advance(3_600_000)
  assert.equal((await scene()).environment.playing, false)
  assert.equal((await patch({speed: 20})).simulated_at, '2026-11-30T08:30:00.000Z')
})

test('operator weather courses use one clock and preserve accumulated water on both phones through drainage and a second storm', async t => {
  const f = await fixture(t)
  const change = async (values) => {
    const response = await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, ...values})
    assert.equal(response.status, 200)
    return response.body
  }
  const state = async () => {
    const op = (await f.request(f.op, 'GET', '/scene')).body
    const guardian = (await f.request(f.g, 'GET', '/state?view=family')).body
    const ward = (await f.request(f.w, 'GET', '/state?view=family')).body
    const expected = op.ward_sample.depth_cm
    assert.equal(guardian.depth_cm, expected)
    assert.equal(ward.depth_cm, expected)
    assert.equal(ward.environment.risk_alarm_id, guardian.environment.risk_alarm_id)
    assert.equal(guardian.environment.simulated_at, op.environment.simulated_at)
    return {cm: expected, alarm: ward.environment.risk_alarm_id, env: op.environment}
  }
  const {weather_controls: controls} = (await f.state(f.op))
  assert.equal(controls.patterns.length, 7)
  assert.equal(Date.parse(controls.clock_end) - Date.parse(controls.clock_start), 72 * 3_600_000)
  assert.equal(controls.rain_max_mm, 300)
  for (const fields of [{weather_pattern: 'bogus'}, {weather_pattern: 'short-burst', rain_mm: 10},
    {advance_minutes: 1441}, {rain_mm: 301}]) {
    assert.equal((await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, ...fields})).status, 400)
  }
  assert.equal((await f.request(f.w, 'PATCH', '/environment', {site_id: hotel, weather_pattern:'short-burst'})).status, 403)
  await change({weather_pattern: 'short-burst'})
  await change({advance_minutes: 120})
  const peak = await state()
  assert.equal(peak.cm, 39.6)
  assert.equal(peak.env.rain_mm, 104)
  const guide = (await f.request(f.g, 'GET', '/care-guide')).body
  await change({advance_minutes: 30})
  const delayed = await state()
  assert.equal(delayed.env.rain_mm, 20)
  assert.equal(delayed.cm, 54)
  assert.equal(guide.frames.find(frame => frame.valid_at === delayed.env.simulated_at).depth_cm, delayed.cm)
  await change({advance_minutes: 30})
  const draining = await state()
  assert.equal(draining.env.rain_mm, 0)
  assert.equal(draining.cm, 31.9)
  assert.ok(draining.alarm)
  await change({advance_minutes: 360})
  assert.equal((await state()).cm, 0)
  assert.equal((await state()).alarm, null)
  await change({weather_pattern: 'second-wave'})
  await change({advance_minutes: 60})
  const first = await state()
  assert.ok(first.alarm)
  await change({advance_minutes: 420}) // skips the intervening dry interval, as a presenter can
  const second = await state()
  assert.ok(second.cm > first.cm)
  assert.ok(second.alarm)
  assert.notEqual(second.alarm, first.alarm)
  await change({weather_pattern: 'sustained-rain', speed: 1200, playing: true})
  f.advance(6000)
  const start = await state()
  assert.equal(start.env.rain_mm, 60)
  await change({advance_minutes: 240, playing: false})
  const saturated = await state()
  assert.equal(saturated.env.rain_mm, 60)
  assert.ok(saturated.cm > start.cm)
  await change({advance_minutes: 1440})
  assert.equal((await state()).cm, 0)
  await change({rain_mm: 300})
  assert.equal((await state()).cm, 94.4)
  assert.equal((await state()).env.weather_pattern, 'manual')
  await change({phase: 'warning'})
  assert.equal((await state()).cm, 0)
})

test('station rainfall samples affect the registered hotel without transferring station coordinates or observed water levels', async t => {
  const f = await fixture(t)
  const op = (await f.state(f.op)).weather_controls
  const patch = async values => (await f.request(f.op, 'PATCH', '/environment', {site_id:hotel, ...values})).body
  for (const [id, hour1, hour2] of [['chaba-2016-ulsan', 98.3, 62.8], ['heavy-rain-2024-geoje', 55.4, 51.5]]) {
    assert.match(op.patterns.find(p => p.id === id).source.url, /^https:\/\/www.weather.go.kr\//)
    assert.equal((await patch({weather_pattern: id})).rain_mm, hour1)
    assert.equal((await patch({advance_minutes: 60})).rain_mm, hour2)
    const scene = (await f.request(f.op,'GET','/scene')).body
    assert.equal(scene.ward_location.site_id, hotel)
    assert.equal(scene.risk.data_mode, 'fixture')
    assert.ok(scene.risk.depth_m > 0)
    assert.ok(scene.risk.frame_key.run_id.endsWith(id + '-weather-preview'))
    assert.equal((await patch({advance_minutes: 60})).rain_mm, 0)
    assert.equal((await patch({weather_pattern: id})).rain_mm, hour1)
  }
})

test('a separately issued weather alert reaches both phones, persists during playback and shares flood-risk episodes', async (t) => {
  const f = await fixture(t)
  const patch = async (values) => assert.equal((await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, ...values})).status, 200)
  const family = async (cookie = f.g) => (await f.request(cookie, 'GET', '/state?view=family')).body
  await patch({mock_alert_level: 'advisory'})
  const light = await family()
  assert.equal(light.environment.phase, 'outlook')
  assert.equal(light.environment.mock_alert_level, 'advisory')
  assert.equal(light.depth_cm, 0)
  const advisoryId = light.environment.risk_alarm_id
  assert.ok(advisoryId)
  assert.equal((await family(f.w)).environment.risk_alarm_id, advisoryId)
  await patch({mock_alert_level: 'advisory'})
  assert.equal((await family()).environment.risk_alarm_id, advisoryId)
  await patch({mock_alert_level: 'warning', speed: 20, playing: true})
  const warningId = (await family()).environment.risk_alarm_id
  assert.ok(warningId)
  assert.notEqual(warningId, advisoryId)
  f.advance(45_000) // 15 simulated minutes, outlook -> warning
  const during = await family(f.w)
  assert.equal(during.environment.phase, 'warning')
  assert.equal(during.environment.mock_alert_level, 'warning')
  assert.equal(during.environment.risk_alarm_id, warningId)
  await patch({mock_alert_level: 'none'})
  assert.equal((await family()).environment.risk_alarm_id, warningId) // The phase still carries an advisory.
  await patch({rain_mm: 8})
  assert.equal((await family()).environment.risk_alarm_id, null)
  await patch({mock_alert_level: 'warning'})
  const nextId = (await family()).environment.risk_alarm_id
  assert.ok(nextId)
  assert.notEqual(nextId, warningId)
  await patch({advance_minutes: 35})
  const afterWeather = (await family()).environment
  assert.equal(afterWeather.phase, 'cleared')
  assert.equal(afterWeather.mock_alert_level, 'warning')
  assert.equal(afterWeather.risk_alarm_id, nextId)
  await patch({phase: 'cleared'})
  assert.equal((await family()).environment.risk_alarm_id, null)
  await patch({mock_alert_level: 'advisory'})
  assert.ok((await family(f.w)).environment.risk_alarm_id)
})

test('another environment cannot move a family check-in, notification or receipt clock', async (t) => {
  const f = await fixture(t)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger'})
  const atHotel = (await f.request(f.g, 'POST', '/notifications', {})).body
  assert.equal((await f.request(f.g, 'PUT', '/ward-location', {site_id: geoje})).status, 409)
  await f.request(f.op, 'PATCH', '/environment', {site_id: geoje, advance_minutes: 60})
  const repeated = (await f.request(f.g, 'POST', '/notifications', {})).body
  assert.equal(atHotel.check_in_id, repeated.check_in_id)
  assert.equal(repeated.site_id, hotel)
  const receipt = (await f.request(f.w, 'POST', '/notifications/' + atHotel.notification_id + '/receipt', {status: 'opened'})).body
  assert.equal(receipt.opened_at, atHotel.sent_at)
  assert.equal(receipt.opened_at, repeated.sent_at)
  const state = (await f.request(f.w, 'GET', '/state?view=family')).body
  assert.equal(state.depth_cm, 25.2)
  assert.deepEqual(state.check_ins.map((check) => check.site_id), [hotel])
})

test('evacuation card guide: optional card, confirmed check separate from the check-in, rain/clock-driven forecast', async (t) => {
  const f = await fixture(t)
  const guide = async (c) => (await f.request(c, 'GET', '/care-guide')).body
  assert.equal((await f.request(f.op, 'GET', '/care-guide')).status, 403)
  assert.equal((await f.request(f.g, 'GET', '/care-guide?site_id=' + geoje)).status, 400)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'warning'})
  const base = await guide(f.g)
  const firstOver = (frames) => frames.find((x) => x.depth_cm >= 20)?.valid_at
  assert.equal(base.frames[0].depth_cm, 0)
  assert.equal(firstOver(base.frames), undefined)
  assert.ok(base.series.length > 0 && base.shelters.length > 0)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, rain_mm: 100})
  assert.equal(firstOver((await guide(f.w)).frames), '2026-11-27T09:00:00.000Z')
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, simulated_at: '2026-11-27T09:20:00Z'})
  const cleared = await guide(f.g)
  assert.equal(cleared.simulated_at, '2026-11-27T09:20:00.000Z')
  assert.deepEqual(cleared.frames.map(f => f.depth_cm), [0, 0, 0, 0, 0, 0, 0])

  const sent = await f.request(f.g, 'POST', '/notifications', {card: {guidance: 'stay_upstairs'}})
  assert.equal(sent.status, 201)
  // 빠진 항목은 화면이 쓸 수 있는 기본값으로 정리해 저장한다.
  assert.deepEqual(sent.body.card, {guidance: 'stay_upstairs', departure_at: null, destination: null,
    destination_detail: null, companion: null, belongings: [], sent_by: '아들', recipient: '어머니'})
  for (const card of [[1], {}, {guidance: 'run'}, {guidance: 'leave_early', belongings: 'x'},
    {guidance: 'leave_early', departure_at: 'soon'}, {guidance: 'leave_early', extra: 1}]) {
    assert.equal((await f.request(f.g, 'POST', '/notifications', {card})).status, 400)
  }
  const path = '/notifications/' + sent.body.notification_id + '/receipt'
  const confirmed = (await f.request(f.w, 'POST', path, {status: 'confirmed'})).body
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.opened_at, confirmed.confirmed_at)
  assert.equal(confirmed.delivered_at, confirmed.confirmed_at)
  assert.equal((await f.request(f.w, 'POST', path, {status: 'delivered'})).body.status, 'confirmed')
  const family = (await f.request(f.g, 'GET', '/state?view=family')).body
  assert.equal(family.check_ins.find((c) => c.check_in_id === sent.body.check_in_id).answer, null)
  assert.equal((await f.request(f.w, 'POST', '/cards/x/receipt', {status: 'confirmed'})).status, 404)
})

test('family records clear by themselves when the alert period ends, keeping logins, weather and demo round', async (t) => {
  const f = await fixture(t)
  const family = async (c) => (await f.request(c, 'GET', '/state?view=family')).body
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'danger'})
  assert.equal((await f.request(f.g, 'POST', '/notifications', {card: {guidance: 'stay_upstairs'}})).status, 201)
  const before = await family(f.w)
  assert.equal(before.notifications.length, 1)
  assert.equal(before.check_ins.length, 1)

  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'cleared'})
  for (const cookie of [f.g, f.w]) {
    const after = await family(cookie)
    assert.equal(after.demo_id, before.demo_id)
    assert.equal(after.environment.phase, 'cleared')
    assert.deepEqual([after.notifications, after.check_ins, after.contacts], [[], [], []])
  }

  // 해제 뒤에 보낸 해제 안내는 남고, 다음 특보가 와도 지우지 않는다.
  assert.equal((await f.request(f.g, 'POST', '/notifications', {card: null})).status, 201)
  await f.request(f.op, 'PATCH', '/environment', {site_id: hotel, phase: 'warning'})
  assert.equal((await family(f.g)).notifications.length, 1)
  // 등록하지 않은 지점의 특보가 끝나도 가족 기록은 그대로다.
  await f.request(f.op, 'PATCH', '/environment', {site_id: geoje, phase: 'danger'})
  await f.request(f.op, 'PATCH', '/environment', {site_id: geoje, phase: 'cleared'})
  assert.equal((await family(f.w)).notifications.length, 1)
})

test('current is the default across roles and scenes; only the operator can enable T09 or resume its clock', async t => {
  const f = await fixture(t, {}, false)
  const missingWeather = {rain_1h_mm:null, observed_at:null, status:'unavailable'}
  const mode = (cookie, value) => f.request(cookie, 'PUT', '/environment-mode', {environment_mode:value})
  const scene = async () => (await f.request(f.op, 'GET', '/scene')).body
  const family = async () => (await f.request(f.g, 'GET', '/state?view=family')).body
  for (const cookie of [f.g, f.w, f.op]) {
    const state = await f.state(cookie)
    assert.equal(state.environment_mode, 'current')
    assert.deepEqual(state.current_weather, missingWeather)
    assert.equal(state.environment.data_mode, 'live')
  }
  assert.equal((await mode(null,'scenario')).status, 401)
  for (const cookie of [f.g,f.w]) assert.equal((await mode(cookie,'scenario')).status, 403)
  assert.equal((await mode(f.op,'other')).status, 400)
  assert.equal((await f.request(f.op,'PUT','/environment-mode',{environment_mode:'scenario', site_id:geoje})).status, 400)
  assert.equal((await f.request(f.op,'PUT','/environment-mode',{environment_mode:'scenario'}, {Origin:'https://foreign.test'})).status, 403)
  assert.equal((await f.request(f.op,'PUT','/environment-mode',{environment_mode:'scenario'}, {'X-Demo-Id':'old'})).status, 409)
  for (const query of ['home','ward']) {
    const view = (await f.request(f.g, 'GET','/guardian-scene?view='+query)).body
    assert.equal(view.environment_mode,'current')
    assert.deepEqual(view.current_weather, missingWeather)
    assert.equal(view.risk.frame_key.run_id,null)
    assert.equal(view.risk.extent,null)
    assert.equal(view.risk.depth_m,null)
    assert.equal(view.environment.rain_mm,null)
    assert.equal(view.environment.simulated_at,null)
    if (query === 'ward') assert.equal(view.ward_sample.depth_cm,null)
  }
  assert.equal((await f.request(f.op,'PATCH','/environment',{site_id:hotel, rain_mm:100})).status,409)
  assert.equal((await mode(f.op,'scenario')).body.environment_mode, 'scenario')
  await f.request(f.op,'PATCH','/environment',{site_id:hotel, phase:'danger', playing:true})
  const inScenario = await scene()
  assert.equal(inScenario.ward_sample.depth_cm,25.2)
  const card = (await f.card(f.g,inScenario.risk.frame_key)).body
  await f.request(f.g,'POST','/notifications',{})
  const previous = await family()
  assert.ok(previous.environment.risk_alarm_id)
  assert.equal(previous.notifications.length,1)
  await mode(f.op,'current')
  f.advance(90000)
  const current = await family()
  assert.equal(current.depth_cm,null)
  assert.equal(current.environment.risk_alarm_id,null)
  assert.equal(current.environment.mock_alert_level,'none')
  assert.deepEqual(current.notifications,[])
  assert.deepEqual(current.check_ins,[])
  const full = await f.state(f.g)
  assert.equal(full.risk.data_mode,'live')
  assert.deepEqual(full.cards,[])
  const geojeState = (await f.request(f.op, 'GET','/state?site_id='+geoje)).body
  assert.equal(geojeState.environment.site_id,hotel)
  for (const [cookie,method,path,body] of [[f.g,'POST','/cards',{}],[f.w,'GET','/cards/'+card.card_id+'/image'],
    [f.op,'POST','/reset',{expected_demo_id:previous.demo_id}]]) {
    assert.equal((await f.request(cookie,method,path,body)).body.error.code, 'SCENARIO_REQUIRED')
  }
  const guide = (await f.request(f.w,'GET','/care-guide')).body
  assert.deepEqual(guide.frames,[])
  assert.deepEqual(guide.series,[])
  assert.deepEqual((await f.request(f.w,'GET','/ward-depth')).body, {depth_cm:null})
  const rev = (await scene()).revision
  await mode(f.op,'current')
  assert.equal((await scene()).revision,rev)
  await mode(f.op,'scenario')
  const resumed = await family()
  assert.equal(resumed.environment.simulated_at,previous.environment.simulated_at)
  assert.equal(resumed.notifications[0].notification_id,previous.notifications[0].notification_id)
  assert.equal(resumed.depth_cm,25.2)
  assert.ok((await scene()).risk.frame_key.frame_revision > inScenario.risk.frame_key.frame_revision)
})

test('explicit check-ins use the current clock and reach the other family session without a weather alert', async t => {
  const f = await fixture(t, {}, false)
  const view = async cookie => (await f.request(cookie, 'GET', '/state?view=family')).body
  const initial = await view(f.w)
  const controller = new AbortController()
  t.after(() => controller.abort())
  const stream = await fetch(f.base + '/events?after=' + initial.revision, {
    headers: { Cookie: f.w }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
  })
  const events = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  async function nextRevision() {
    let message = ''
    while (!message.includes('event: state.changed')) message += (await events.read()).value
    return JSON.parse(message.match(/data: (.+)/)[1]).revision
  }
  for (const denied of [f.op, f.w]) {
    assert.equal((await f.request(denied, 'POST', '/check-ins', {})).status, 403)
  }
  const send = () => f.request(f.g, 'POST', '/check-ins', {}, {'Idempotency-Key': 'ask-once'})
  const [request, retry] = await Promise.all([send(), send()])
  assert.equal(request.status, 201)
  assert.deepEqual(retry.body, request.body)
  const check = request.body
  assert.equal(check.requested_by_guardian, true)
  assert.equal(check.simulated_at, check.recorded_at)
  assert.equal(Date.parse(check.due_at) - Date.parse(check.recorded_at), 300000)
  assert.ok(await nextRevision() > initial.revision)
  const received = await view(f.w)
  assert.deepEqual(received.check_ins, [check])
  assert.deepEqual(received.notifications, [])
  assert.equal(received.environment.risk_alarm_id, null)
  assert.equal((await f.request(f.g, 'POST', '/check-ins', {})).status, 200)
  const path = '/check-ins/' + check.check_in_id + '/reply'
  assert.equal((await f.request(f.g, 'POST', path, {answer:'help'})).status, 403)
  f.advance(300001)
  assert.equal((await view(f.w)).check_ins[0].status, 'overdue')
  const reply = await f.request(f.w, 'POST', path, {answer:'help'})
  assert.equal(reply.status, 200)
  assert.equal(reply.body.answered_at, reply.body.recorded_at)
  assert.ok(Date.parse(reply.body.answered_at) > Date.parse(check.due_at))
  const updated = await view(f.g)
  assert.deepEqual(updated.check_ins, [reply.body])
  assert.equal(updated.check_ins[0].answer, 'help')
  assert.equal((await f.request(f.w, 'POST', path, {answer:'okay'})).status, 409)
  assert.deepEqual(updated.notifications, [])
})

test('current weather cards reach the ward, require explicit confirmation and can be resent without issuing a warning', async t => {
  let externalSends = 0
  const f = await fixture(t, {liveMms:true, sendMms:async () => { externalSends++ }}, false)
  const view = async cookie => (await f.request(cookie, 'GET', '/state?view=family')).body
  const initial = await view(f.w)
  const controller = new AbortController()
  t.after(() => controller.abort())
  const listen = async (cookie, revision) => {
    const response = await fetch(f.base + '/events?after=' + revision, {
      headers:{Cookie:cookie}, signal:AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    })
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    return async () => {
      let message = ''
      while (!/data: (.+)\n\n/.test(message)) {
        const chunk = await reader.read()
        assert.equal(chunk.done, false)
        message += chunk.value
      }
      const event = JSON.parse(message.match(/data: (.+)/)[1])
      assert.equal(event.environment_mode, 'current')
      return event.revision
    }
  }
  const wardEvent = await listen(f.w, initial.revision)
  assert.equal((await f.request(f.w, 'POST', '/notifications', {})).status, 403)
  assert.equal((await f.request(f.g, 'POST', '/notifications', {card:{guidance:'stay_upstairs'}})).status, 400)
  const send = () => f.request(f.g, 'POST', '/notifications', {card:null}, {'Idempotency-Key':'weather-card'})
  const [created, retry] = await Promise.all([send(), send()])
  assert.equal(created.status, 201)
  assert.deepEqual(created.body, retry.body)
  assert.ok(await wardEvent() > initial.revision)
  const notice = created.body
  const received = await view(f.w)
  assert.deepEqual(received.notifications, [notice])
  assert.equal(notice.sent_at, notice.recorded_at)
  assert.equal(notice.card, null)
  assert.equal(notice.status, 'sent')
  assert.equal(received.depth_cm, null)
  assert.equal(received.environment.risk_alarm_id, null)
  assert.equal(received.environment.mock_alert_level, 'none')
  const path = '/notifications/' + notice.notification_id + '/receipt'
  const receipt = status => f.request(f.w, 'POST', path, {status})
  assert.equal((await f.request(f.g, 'POST', path, {status:'confirmed'})).status, 403)
  f.advance(1000)
  const delivered = (await receipt('delivered')).body
  assert.equal(delivered.delivered_at, delivered.recorded_at)
  assert.equal(delivered.opened_at, null)
  assert.equal(delivered.confirmed_at, null)
  f.advance(1000)
  const opened = (await receipt('opened')).body
  assert.equal(opened.opened_at, opened.recorded_at)
  assert.equal(opened.confirmed_at, null)
  const beforeConfirmation = await view(f.g)
  const guardianEvent = await listen(f.g, beforeConfirmation.revision)
  f.advance(1000)
  const confirmed = (await receipt('confirmed')).body
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(confirmed.confirmed_at, confirmed.recorded_at)
  assert.equal(confirmed.delivered_at, delivered.delivered_at)
  assert.equal(confirmed.opened_at, opened.opened_at)
  assert.ok(await guardianEvent() > beforeConfirmation.revision)
  const resend = () => f.request(f.g, 'POST', '/check-ins/' + notice.check_in_id + '/reminders', {}, {'Idempotency-Key':'resend-weather-card'})
  await Promise.all([resend(), resend()])
  const updated = await view(f.w)
  assert.equal(updated.check_ins[0].answer, null)
  assert.equal(updated.check_ins[0].reminder_count, 1)
  assert.equal(updated.notifications.length, 2)
  assert.deepEqual(updated.notifications[0], confirmed)
  assert.notEqual(updated.notifications[1].notification_id, notice.notification_id)
  assert.equal(updated.notifications[1].status, 'sent')
  assert.equal(updated.notifications[1].card, null)
  assert.equal(externalSends, 0)
})

test('current and scenario cards keep distinct inboxes, receipts and idempotency across mode transitions', async t => {
  const f = await fixture(t, {}, false)
  const view = async () => (await f.request(f.w, 'GET', '/state?view=family')).body
  const mode = next => f.request(f.op, 'PUT', '/environment-mode', {environment_mode:next})
  const send = (key, expectedMode) => f.request(f.g, 'POST', '/notifications', {}, {
    'Idempotency-Key':key, 'X-Environment-Mode':expectedMode,
  })
  const current = (await send('current-card','current')).body
  const receipt = card => f.request(f.w, 'POST', '/notifications/' + card.notification_id + '/receipt', {status:'confirmed'})
  await mode('scenario')
  assert.deepEqual((await view()).notifications, [])
  assert.equal((await send('stale-screen','current')).status, 409)
  assert.equal((await send('current-card','scenario')).status, 409)
  assert.equal((await receipt(current)).status, 404)
  const scenario = (await send('scenario-card','scenario')).body
  assert.deepEqual((await view()).notifications, [scenario])
  await mode('current')
  assert.deepEqual((await view()).notifications, [current])
  assert.equal((await receipt(scenario)).status, 404)
  assert.equal((await f.request(f.g, 'POST', '/check-ins/'+scenario.check_in_id+'/reminders', {})).status, 404)
  assert.equal((await receipt(current)).body.status, 'confirmed')
  await mode('scenario')
  const beforeReset = await view()
  assert.deepEqual(beforeReset.notifications, [scenario])
  assert.equal((await f.request(f.op, 'POST', '/reset', {expected_demo_id:beforeReset.demo_id})).status, 200)
  assert.deepEqual((await view()).notifications, [])
  await mode('current')
  assert.deepEqual((await view()).notifications, [])
  assert.equal((await send('current-card','current')).status, 201)
})

test('manual questions and card-only check-ins remain distinct across modes and reset', async t => {
  const f = await fixture(t, {}, false)
  const view = async () => (await f.request(f.w, 'GET', '/state?view=family')).body
  const change = next => f.request(f.op, 'PUT', '/environment-mode', {environment_mode:next})
  const ask = key => f.request(f.g, 'POST', '/check-ins', {}, {'Idempotency-Key':key})
  const current = (await ask('before-switch')).body
  await change('scenario')
  assert.deepEqual((await view()).check_ins, [])
  assert.equal((await ask('before-switch')).status, 409)
  const reply = check => f.request(f.w, 'POST', '/check-ins/'+check.check_in_id+'/reply', {answer:'okay'})
  assert.equal((await reply(current)).status, 404)
  const card = (await f.request(f.g, 'POST', '/notifications', {})).body
  assert.equal((await view()).check_ins.filter(row => row.requested_by_guardian).length, 0)
  const manual = (await ask('scenario-question')).body
  assert.notEqual(manual.check_in_id, card.check_in_id)
  assert.equal((await ask('duplicate')).body.check_in_id, manual.check_in_id)
  await change('current')
  assert.equal((await reply(manual)).status, 404)
  assert.deepEqual((await view()).check_ins, [current])
  assert.equal((await reply(current)).body.answer, 'okay')
  await change('scenario')
  assert.equal((await view()).check_ins.find(row => row.requested_by_guardian).status, 'pending')
  await f.request(f.op, 'POST', '/reset', {expected_demo_id: (await view()).demo_id})
  assert.deepEqual((await view()).check_ins, [])
  await change('current')
  assert.deepEqual((await view()).check_ins, [])
  assert.equal((await ask('before-switch')).status, 201)
})

test('preview cookie login, reads and logout ignore the production cookie sharing this host', async t => {
  const saved = process.env.GUARDIAN_COOKIE_NAME
  process.env.GUARDIAN_COOKIE_NAME = 'beomram_demo_preview'
  t.after(() => { if (saved === undefined) delete process.env.GUARDIAN_COOKIE_NAME; else process.env.GUARDIAN_COOKIE_NAME = saved })
  const f = await fixture(t, {}, false)
  assert.match(f.op,/^beomram_demo_preview=/)
  const production = f.op.replace('beomram_demo_preview=', 'beomram_demo=')
  assert.equal((await f.request(production,'GET','/state')).status,401)
  assert.equal((await f.request(production+'; '+f.op,'GET','/state')).status,200)
  const out = await f.request(f.op,'DELETE','/session')
  assert.match(out.headers.get('set-cookie'),/^beomram_demo_preview=; Max-Age=0;/)
  assert.equal((await f.request(f.op,'GET','/state')).status,401)
})

test('observations and mode transitions invalidate both family sessions and each operator site via SSE', async t => {
  let finish, observedAt
  const observations = createCurrentWeather({serviceKey:'test', collect: async ({site, now}) => {
    observedAt = now.toISOString()
    return new Promise(resolve => { finish = () => resolve({status:'ok', operation:'getUltraSrtNcst',
      records:[{record:{data_mode:'live', source:'kma', kind:'observation', interval_min:60, area_id:site.area_id,
        point:site.point, valid_at:observedAt, rain_mm:12.5}}]}) })
  }})
  const f = await fixture(t, {observations}, false)
  const clients = [[f.g,''],[f.w,''],[f.op,'&site_id='+hotel],[f.op,'&site_id='+geoje]]
  const controller = new AbortController()
  t.after(() => controller.abort())
  const streams = await Promise.all(clients.map(async ([cookie,query]) => {
    const state = (await f.request(cookie,'GET','/state' + query.replace('&','?'))).body
    const response = await fetch(f.base+'/events?after='+state.revision+query, {headers:{Cookie:cookie},
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(5000)])})
    assert.equal(response.status,200)
    return response.body.pipeThrough(new TextDecoderStream()).getReader()
  }))
  async function event(reader) {
    let message=''
    while (!/data: (.+)\n\n/.test(message)) {
      const chunk=await reader.read()
      assert.equal(chunk.done,false)
      message+=chunk.value
    }
    return JSON.parse(message.match(/data: (.+)\n\n/)[1])
  }
  finish()
  const first = await Promise.all(streams.map(event))
  assert.ok(first.every(e => e.environment_mode === 'current'))
  const view = async () => (await f.request(f.g,'GET','/guardian-scene?view=ward')).body
  const fresh = await view()
  assert.deepEqual(fresh.current_weather,{rain_1h_mm:12.5,observed_at:observedAt,status:'fresh'})
  assert.equal(fresh.environment.simulated_at,observedAt)
  assert.equal(fresh.environment.rain_mm,12.5)
  assert.equal(fresh.risk.depth_m,null)
  assert.equal(fresh.ward_sample.depth_cm,null)
  assert.equal((await f.request(f.op,'GET','/state?site_id='+geoje)).body.environment.site_id,hotel)
  await f.request(f.op,'PUT','/environment-mode',{environment_mode:'scenario'})
  const scenario = await Promise.all(streams.map(event))
  assert.ok(scenario.every((e,i) => e.environment_mode === 'scenario' && e.revision>first[i].revision))
  await f.request(f.op,'PUT','/environment-mode',{environment_mode:'current'})
  const current = await Promise.all(streams.map(event))
  assert.ok(current.every((e,i) => e.environment_mode === 'current' && e.revision>scenario[i].revision))
  f.advance(2*3600000+1)
  const stale = await view()
  assert.deepEqual(stale.current_weather,{rain_1h_mm:12.5,observed_at:fresh.current_weather.observed_at,status:'stale'})
  assert.equal(stale.environment.rain_mm,null)
  assert.equal(stale.environment.simulated_at,null)
  assert.ok(stale.risk.frame_key.frame_revision>fresh.risk.frame_key.frame_revision)
  assert.ok((await Promise.all(streams.map(event))).every((e,i) => e.revision>current[i].revision))
  controller.abort()
})
