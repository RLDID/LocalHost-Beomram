import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium, devices, expect } from '@playwright/test'
import { preview } from 'vite'

// The phone flow uses only in-app notifications. Always use mock billing for the test server.
process.env.IMSEND_MODE = 'mock'
const server = await preview({
  preview: { host: '127.0.0.1', port: 0, open: false },
  logLevel: 'silent',
})
let browser
try {
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  async function hotelLookup(route) {
    const response = await fetch(origin + '/api/v1/' + route + '?lat=35.16094&lon=129.16720')
    assert.equal(response.status, 200, route)
    assert.match(response.headers.get('content-type') ?? '', /application\/json/, route)
    const body = await response.json()
    assert.equal(body.data_mode, 'fixture', route)
    return body
  }
  const [forecast, alerts] = await Promise.all([hotelLookup('flood-forecast'), hotelLookup('alerts')])
  assert.ok(Array.isArray(alerts.alerts), 'public alerts contract')
  assert.equal(forecast.status, 'ok')
  const dangerFrame = forecast.frames.find((frame) => frame.depth_m === 0.4)
  assert.ok(dangerFrame, 'published hotel forecast includes the 0.40 m danger frame')
  const hotel = { lat: 35.16094, lon: 129.1672 }
  assert.equal(forecast.point.lat, hotel.lat)
  assert.equal(forecast.point.lon, hotel.lon)
  const crossing = { lat: 35.1606053, lon: 129.1662462 }
  const crossingLabel = '호텔 앞 횡단보도'
  const wardLocationCalls = []
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    args: ['--enable-unsafe-swiftshader'],
  })
  const unexpectedFamilyRequests = []
  const externalMapRequests = []
  const cityData = []
  const guardianViews = new Set()
  const tones = new WeakMap()
  async function openRole(role, device, title) {
    const page = await browser.newPage({
      ...devices[device],
      ...(role === 'operator' && { viewport: { width: 1366, height: 768 }, hasTouch: true }),
      ...(role === 'guardian' && {
        permissions: ['geolocation'],
        geolocation: { latitude: 37.5, longitude: 127, accuracy: 30 },
      }),
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
    })
    if (role === 'ward') {
      await page.exposeFunction('recordWardLocationCall', method => wardLocationCalls.push(method))
      await page.addInitScript(() => {
        for (const method of ['getCurrentPosition', 'watchPosition']) {
          const original = Geolocation.prototype[method]
          Geolocation.prototype[method] = function (...args) {
            void window.recordWardLocationCall(method)
            return original.apply(this, args)
          }
        }
      })
    }
    if (role !== 'operator') {
      tones.set(page, [])
      // Observe the real Web Audio start, including after navigating back into a saved session.
      await page.exposeFunction('recordFamilySound', (frequency, at, sweep) => {
        tones.get(page).push({ frequency, at, sweep })
      })
      await page.addInitScript(() => {
        const ramps = new WeakMap()
        const linearRamp = AudioParam.prototype.linearRampToValueAtTime
        AudioParam.prototype.linearRampToValueAtTime = function (value, when) {
          const result = linearRamp.call(this, value, when)
          if (!ramps.has(this)) ramps.set(this, [])
          ramps.get(this).push(value)
          return result
        }
        const start = OscillatorNode.prototype.start
        OscillatorNode.prototype.start = function (...args) {
          const result = start.apply(this, args)
          if (this.context.state === 'running') {
            const initialHz = this.frequency.value
            const at = performance.now()
            queueMicrotask(() => window.recordFamilySound(initialHz, at, ramps.get(this.frequency) ?? []))
          }
          return result
        }
      })
    }
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (/(^|\.)(naver\.com|pstatic\.net|ntruss\.com)$/.test(url.hostname)) {
        externalMapRequests.push(url.hostname)
      }
      if (role === 'operator') return
      const guardianScene = url.pathname === '/demo-api/v1/guardian-scene'
      const wardWorld = role === 'ward' && (
        guardianScene || url.pathname.startsWith('/operator-world/') ||
        /\/assets\/(?:family-scene|operator-city|operator-world|guardian-person|three\.core)[.-]/i.test(url.pathname)
      )
      if (
        url.pathname.startsWith('/demo-api/v1/cards') ||
        wardWorld ||
        url.pathname === '/demo-api/v1/scene' ||
        (url.pathname === '/demo-api/v1/state' && url.searchParams.get('view') !== 'family') ||
        /\/assets\/(?:App-|DemoScreen-|FloodMap-|FloodScenePanel-|maplibre)/i.test(url.pathname)
      ) {
        unexpectedFamilyRequests.push(role + ' ' + url.pathname + url.search)
      }
    })
    if (role === 'guardian') {
      page.on('response', (response) => {
        const url = new URL(response.url())
        if (response.ok() && url.pathname === '/demo-api/v1/guardian-scene') {
          guardianViews.add(url.searchParams.get('view'))
        }
      })
    }
    if (role === 'operator') {
      page.on('response', (response) => {
        if (new URL(response.url()).pathname === '/operator-world/haeundae.json') cityData.push(response)
      })
    }
    await page.goto(origin + '/guardian-demo')
    const account = page.getByRole('combobox', { name: '시연 계정' })
    await account.click()
    await account.selectOption(role)
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    return page
  }
  const [guardian, ward, operator] = await Promise.all([
    openRole('guardian', 'Pixel 7', '내 위치 지도'),
    openRole('ward', 'iPhone 13', '우리 가족 소식'),
    openRole('operator', 'Desktop Chrome', '현재 날씨'),
  ])
  const captureDir = process.env.GUARDIAN_PHONE_SCREENSHOTS
  async function captureScreen(page, filename) {
    if (!captureDir) return
    await mkdir(captureDir, { recursive: true })
    await page.screenshot({ path: path.join(captureDir, filename + '.png') })
  }
  const cardDialog = (page) => page.getByRole('dialog', { name: '받은 가족 카드' })
  const wardCard = ward.getByRole('region', { name: '받은 가족 카드 안내' })
  const phones = [guardian, ward]
  const cardTone = 820
  const riskTone = 540
  const cardReminderInterval = 1600
  const toneStarts = (page, frequency) => tones.get(page).filter((tone) => tone.frequency === frequency)
  const countTone = (page, frequency) => toneStarts(page, frequency).length
  function expectSirenSweep(event) {
    const hz = [event.frequency, ...event.sweep]
    assert.ok(hz.some((v, i) => i > 0 && v > hz[i - 1]) && hz.some((v, i) => i > 0 && v < hz[i - 1]),
      'playing siren schedules both rising and falling frequency ramps')
  }
  const riskSoundCounts = () => new Map(phones.map((page) => [page, countTone(page, riskTone)]))
  const alarm = (page) => page.getByRole('alert', { name: '등록 지점 위험 알림' })
  const readFamily = async (page) => {
    const response = await page.request.get(origin + '/demo-api/v1/state?view=family')
    assert.equal(response.status(), 200)
    return response.json()
  }
  const latestNotice = async () => (await readFamily(guardian)).notifications.at(-1)
  const openDetail = async (page) => {
    if (!await cardDialog(page).isVisible()) {
      await page.getByRole('button', { name: '받은 카드 보기', exact: true }).click()
    }
    await expect(cardDialog(page)).toBeVisible()
  }
  const closeDetail = async (page) => {
    await cardDialog(page).getByRole('button', { name: /닫기/ }).click()
    await expect(cardDialog(page)).toBeHidden()
  }
  async function expectCardOnly() {
    for (const page of phones) {
      await expect(page.getByRole('button', { name: /안부 확인|안부 묻기|괜찮아요|도와주세요/ })).toHaveCount(0)
      await expect(page.getByRole('region', { name: /안부 확인|안부 묻기/ })).toHaveCount(0)
      await expect(page.getByRole('heading', { name: /안부 확인|안부 묻기|괜찮으세요\?/ })).toHaveCount(0)
    }
  }
  async function expectCardDeliveryAtWidths(mode) {
    const originalViewports = phones.map((page) => page.viewportSize())
    const send = guardian.getByRole('button', { name: /^(?:현재 날씨 카드|어머니에게 .+) 보내기$/ })
    for (const width of [390, 1073]) {
      await Promise.all(phones.map((page, i) => page.setViewportSize({ ...originalViewports[i], width })))
      await guardian.getByRole('button', { name: '홈', exact: true }).click()
      await expect(send).toHaveCount(0)
      await expect(guardian.getByRole('heading', { name: /카드 보내기/ })).toHaveCount(0)
      await expect(guardian.getByRole('button', { name: '같은 카드 다시 보내기' })).toHaveCount(0)
      await expectCardOnly()
      await guardian.getByRole('button', { name: '가족', exact: true }).click()
      await expectCardOnly()
      const before = countTone(ward, cardTone)
      await send.click()
      await guardian.getByRole('button', { name: '이대로 보내기', exact: true }).click()
      const dialog = cardDialog(ward)
      await expect(dialog.getByRole('article', { name: mode === 'current' ? '현재 날씨 안내 카드' : '대피 카드' })).toBeVisible()
      if (mode === 'current') await expect(dialog.getByText(/가상 시연|침수 상황 예시/)).toHaveCount(0)
      else await expect(dialog.getByRole('img', { name: /침수 상황 예시.*cm$/ })).toBeVisible()
      await expect(ward.locator('[data-family-scene], [data-operator-city], [data-operator-geometry]')).toHaveCount(0)
      await expect.poll(() => countTone(ward, cardTone)).toBeGreaterThan(before)
      await closeDetail(ward)
      await expect.poll(() => countTone(ward, cardTone)).toBeGreaterThan(before + 1)
      const [first, next] = toneStarts(ward, cardTone).slice(before)
      expectSirenSweep(first)
      const interval = next.at - first.at
      assert.ok(Math.abs(interval - cardReminderInterval) < 300, mode + ' ' + width + 'px: reminder interval ' + interval + 'ms')
      await openDetail(ward)
      await dialog.getByRole('button', { name: /확인했어요/ }).click()
      await expect.poll(async () => (await latestNotice()).status).toBe('confirmed')
      await closeDetail(ward)
      const confirmedCount = countTone(ward, cardTone)
      await new Promise((resolve) => setTimeout(resolve, cardReminderInterval + 350))
      assert.equal(countTone(ward, cardTone), confirmedCount, mode + ' ' + width + 'px: confirmed card stays silent')
    }
    await Promise.all(phones.map((page, i) => page.setViewportSize(originalViewports[i])))
    await guardian.getByRole('button', { name: '홈', exact: true }).click()
  }
  const currentMode = operator.getByRole('button', { name: '현재 날씨', exact: true })
  const scenarioMode = operator.getByRole('button', { name: '가상 시나리오', exact: true })
  async function expectRainBelow(scene, reading) {
    await expect(reading).toBeVisible()
    const mapBox = await scene.boundingBox()
    const rainBox = await reading.boundingBox()
    assert.ok(
      mapBox && rainBox && rainBox.y >= mapBox.y + mapBox.height - 1 &&
        rainBox.x < mapBox.x + mapBox.width && rainBox.x + rainBox.width > mapBox.x,
      'rainfall is displayed below the simulator in the same column',
    )
  }
  async function expectCurrentWeather() {
    await expect(currentMode).toHaveAttribute('aria-pressed', 'true')
    await expect(operator.getByRole('spinbutton', { name: '강수량 (mm)', exact: true })).toBeHidden()
    const scene = await operator.request.get(origin + '/demo-api/v1/scene')
    assert.equal(scene.status(), 200)
    const { environment_mode, current_weather } = await scene.json()
    assert.equal(environment_mode, 'current')
    assert.ok(['fresh', 'stale', 'unavailable'].includes(current_weather.status))
    const observations = operator.getByRole('region', { name: '해운대 현재 날씨' })
    await expectRainBelow(operator.getByTestId('operator-scene-map'), observations)
    await expect(observations).toContainText('최근 1시간 강수량')
    if (current_weather.status === 'unavailable') {
      await expect(observations).toContainText('관측값 없음')
    } else {
      await expect(observations).toContainText(current_weather.rain_1h_mm + ' mm')
      await expect(observations.locator('time')).toHaveAttribute('datetime', current_weather.observed_at)
    }
    if (current_weather.status === 'stale') await expect(observations).toContainText('오래된 관측')
    for (const phone of phones) {
      await expect(phone.getByRole('region', { name: '해운대 현재 날씨' })).toBeVisible()
      const state = await readFamily(phone)
      assert.equal(state.environment_mode, 'current')
      assert.equal(state.depth_cm, null, 'current rainfall supplies no measured crossing depth')
      assert.equal(state.environment?.risk_alarm_id ?? null, null)
      await expect(alarm(phone)).toHaveCount(0)
    }
    await expect(guardian.locator('.care-family-reading').filter({ hasText: /수심\s*\d/ })).toHaveCount(0)
  }
  const initialZoom = '4.00'
  const mobilePortraitShares = []
  const familyScene = guardian.locator('[data-family-scene]')
  const familyMap = familyScene.locator('[data-family-viewport]')
  const familyPerson = familyScene.locator('[data-family-inset]')
  const map = operator.getByTestId('operator-scene-map')
  const person = operator.getByTestId('operator-scene-person')
  const showHomeDemo = () => guardian.getByRole('button', { name: '시연 위치로 보기' }).click()
  await expectCurrentWeather()
  await showHomeDemo()
  await expectGuardian3D('home', 'adult-male')
  await expectMobileInsets(familyMap, familyPerson)
  await guardian.getByRole('button', { name: '내 위치 사용' }).click()
  await expect(familyScene).toHaveAttribute('data-map', 'point')
  await guardian.getByRole('button', { name: '가족', exact: true }).click()
  await expectCardOnly()
  await expect(wardCard).toHaveCount(0)
  const fixedPerson = guardian.locator('[data-family-inset] [data-guardian-person]')
  await expect(fixedPerson.locator('.gp-reading')).toHaveText(/^기준\s+0\s*cm$/)
  await expect(fixedPerson.getByText(crossingLabel, { exact: true })).toBeHidden()
  await expect(fixedPerson).not.toContainText(/수심 자료 없음|현재 날씨에서는 침수/)
  await expectGuardian3D('ward', 'elderly-female')
  await expectMobileInsets(familyMap, familyPerson)
  await expectMobileInsets(map, person)
  await expectRainBelow(guardian.locator('[data-family-viewport]'), guardian.getByRole('region', { name: '해운대 현재 날씨' }))
  await expectCardDeliveryAtWidths('current')
  await scenarioMode.click()
  await expect(scenarioMode).toHaveAttribute('aria-pressed', 'true')
  await expectCardDeliveryAtWidths('scenario')
  const wardScene = await ward.request.get(origin + '/demo-api/v1/guardian-scene?view=ward')
  assert.equal(wardScene.status(), 403, 'ward cannot fetch the guardian 3D scene')
  const operatorScene = await guardian.request.get(origin + '/demo-api/v1/scene')
  assert.equal(operatorScene.status(), 403, 'guardian cannot fetch the operator scene')
  async function expectMinimalPortrait(portrait, site) {
    await expect(portrait.locator('.gp-reading')).toBeVisible()
    await expect(portrait.getByText(site, { exact: true })).toBeHidden()
    await expect(portrait.locator('.gp-time:visible')).toHaveCount(0)
  }
  async function expectInset(viewport, portrait, mobile) {
    const reading = portrait.locator('.gp-reading')
    await expect(reading).toBeVisible()
    await expect(reading).toHaveText(/cm|수심 자료 없음/)
    const [mapNode, portraitNode] = await Promise.all([viewport.elementHandle(), portrait.elementHandle()])
    const { pane, inset, fontSize, lines } = await reading.evaluate(async (node, [map, slot]) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const range = document.createRange()
      range.selectNodeContents(node)
      return {
        pane: map.getBoundingClientRect().toJSON(),
        inset: slot.getBoundingClientRect().toJSON(),
        fontSize: parseFloat(getComputedStyle(node).fontSize),
        lines: Array.from(range.getClientRects(), (r) => r.toJSON()),
      }
    }, [mapNode, portraitNode])
    await Promise.all([mapNode.dispose(), portraitNode.dispose()])
    const context = portrait.page().viewportSize().width + 'px ' + await reading.innerText()
    assert.ok(pane && inset, context + ': map and portrait are rendered')
    const rightGap = pane.x + pane.width - inset.x - inset.width
    const bottomGap = pane.y + pane.height - inset.y - inset.height
    assert.ok(rightGap >= -1 && rightGap <= pane.width * 0.05 && bottomGap >= -1 && bottomGap <= pane.height * 0.08,
      context + ': portrait sits inside the bottom-right corner')
    assert.ok(inset.x >= pane.x && inset.y >= pane.y, context + ': portrait fits within the map')
    if (mobile) {
      const share = inset.width * inset.height / (pane.width * pane.height)
      mobilePortraitShares.push(share * 100)
      assert.ok(Math.abs(share - 0.17) <= 0.006, context + ': portrait covers ' + (share * 100).toFixed(1) + '% of the map')
    }
    assert.ok(fontSize >= (mobile ? 10 : 12), context + ': legible depth label')
    assert.ok(lines.length && lines.every((line) => line.width > 0 && line.height > 0 &&
      line.left >= inset.x - 1 && line.right <= inset.x + inset.width + 1 &&
      line.top >= inset.y - 1 && line.bottom <= inset.y + inset.height + 1), context + ': complete water-depth label fits')
  }
  async function expectMobileInsets(viewport, portrait) {
    const page = viewport.page()
    const original = page.viewportSize()
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: original.height })
      await expect(viewport.locator('[data-operator-city="webgl"]')).toHaveAttribute('data-camera-zoom', initialZoom)
      await expectInset(viewport, portrait, true)
    }
    await page.setViewportSize(original)
  }
  async function expectMapControlsRemoved(scene) {
    await expect(scene.getByRole('button', { name: /^(?:확대|축소|회전|이동|OSM)$/ })).toHaveCount(0)
    await expect(scene.locator('summary').filter({ hasText: /지도 출처|OSM/ })).toHaveCount(0)
    await expect(scene.getByRole('link', { name: /OpenStreetMap contributors/ })).toHaveCount(0)
    const footer = scene.page().getByRole('contentinfo', { name: '지도 자료 출처' })
    await expect(scene.page().getByRole('link', { name: /OpenStreetMap contributors/ })).toHaveCount(1)
    assert.ok(await footer.evaluate((node) =>
      node.parentElement?.id === 'root' && node.previousElementSibling?.matches('.site-page') && !node.nextElementSibling,
    ), 'global map credits follow the entire app shell')
    await expect(footer.getByRole('link')).toHaveCount(5)
    await expect(footer.getByRole('link', { name: /OpenStreetMap contributors/ })).toBeVisible()
    await expect(footer).toContainText('FABDEM V1-2')
    await expect(footer).toContainText('ESA WorldCover 2021')
  }
  async function expectGuardian3D(view, profile) {
    const familyScene = guardian.locator('[data-family-scene]')
    const world = familyScene.locator('[data-operator-city="webgl"]')
    const actor = familyScene.locator('[data-guardian-person][data-renderer="webgl"]')
    await expect(familyScene).toHaveCount(1)
    await familyScene.scrollIntoViewIfNeeded()
    await expect.poll(() => guardianViews.has(view)).toBe(true)
    await expect(familyScene).toHaveAttribute('data-avatar', profile)
    await expect(familyScene).toHaveAttribute('data-active', 'true')
    await expect(familyScene).toHaveAttribute('data-map', 'webgl')
    await expect(world).toHaveCount(1)
    await expect(actor).toHaveCount(1)
    await expect(actor).toHaveAttribute('data-avatar', profile)
    for (const scene of [world, actor]) {
      const canvas = scene.locator('canvas').first()
      await expect(canvas).toBeVisible()
      assert.ok(await canvas.evaluate((c) => c.width > 1 && c.height > 1), view + ': rendered canvas')
    }
  }
  async function expectZoomThroughFrame(city, zoom) {
    const revision = Number(await city.getAttribute('data-frame-revision'))
    const rain = operator.getByRole('spinbutton', { name: '강수량 (mm)', exact: true })
    await rain.fill(await rain.inputValue() === '10' ? '8' : '10')
    await operator.getByRole('button', { name: '적용', exact: true }).click()
    await expect.poll(async () => Number(await city.getAttribute('data-frame-revision'))).toBeGreaterThan(revision)
    await expect(city).toHaveAttribute('data-camera-zoom', zoom)
  }
  async function expectFamilyCamera(scene) {
    const city = scene.locator('[data-operator-city="webgl"]')
    await expect(city).toHaveAttribute('data-camera-zoom', initialZoom)
    await city.locator('canvas').first().press('-')
    await expect(city).toHaveAttribute('data-camera-zoom', '3.20')
    await expectZoomThroughFrame(city, '3.20')
    const changeView = scene.getByRole('button', { name: '지도 시점 변경' })
    for (const view of ['near', 'top', 'overview']) {
      await changeView.click()
      await expect(scene).toHaveAttribute('data-viewpoint', view)
    }
    await expect(city).toHaveAttribute('data-camera-zoom', initialZoom)
  }
  // The guardian is outside the Haeundae terrain; showing the hotel's depth here would be misleading.
  await expect(guardian.locator('[data-family-scene]')).toHaveAttribute('data-map', 'point')
  await expect(guardian.locator('.care-family-reading')).toContainText('수심 미산출')
  await expect(guardian.locator('[data-family-scene] [data-operator-city="webgl"]')).toHaveCount(0)
  await showHomeDemo()
  await expectGuardian3D('home', 'adult-male')
  await expectMobileInsets(familyMap, familyPerson)
  await expectFamilyCamera(familyScene)
  await expectMapControlsRemoved(familyScene)
  await expectMinimalPortrait(familyScene.locator('[data-guardian-person]'), '해운대센트럴호텔')
  // 보호자는 가족 탭에서 어머니의 고정 지점과 카드를 확인한다.
  await guardian.getByRole('button', { name: '가족', exact: true }).click()
  await expect(guardian.getByRole('heading', { level: 1, name: '가족 소식' })).toBeVisible()
  await expectGuardian3D('ward', 'elderly-female')
  await expectFamilyCamera(familyScene)
  await expectMapControlsRemoved(familyScene)
  await expectMinimalPortrait(familyScene.locator('[data-guardian-person]'), crossingLabel)
  await expectMobileInsets(familyMap, familyPerson)
  async function expectDepth(page, cm) {
    if (page === guardian) {
      await expect(guardian.locator('.care-family-reading').getByText('수심 ' + cm + 'cm', { exact: true })).toBeVisible()
      return
    }
    await openDetail(ward)
    await expect(cardDialog(ward).getByRole('img', { name: crossingLabel + ' 침수 상황 예시 ' + cm + ' cm', exact: true })).toBeVisible()
    await closeDetail(ward)
  }
  const scenarioRain = operator.getByRole('region', { name: '가상 시나리오', exact: true })
  await expectRainBelow(map, scenarioRain)
  await expect(scenarioRain).toContainText('10 mm')
  const zones = map.getByRole('region', { name: '침수 구역 범례' }).getByRole('button')
  async function acknowledgeAlarms(heading, before) {
    for (const page of phones) {
      await expect(alarm(page)).toHaveCount(1)
      await expect(alarm(page).getByRole('heading', { name: heading })).toBeVisible()
      const guidance = alarm(page).locator('.care-alarm-message')
      if (page === guardian) await expect(guidance).toHaveCount(0)
      else await expect(guidance).toHaveText('가족이 대피 카드를 보내면 이 화면에 바로 떠요.')
      if (page === ward && await wardCard.isVisible()) {
        await ward.evaluate(() => window.scrollTo(0, 0))
        const title = await ward.getByRole('heading', { name: '우리 가족 소식', level: 1 }).boundingBox()
        const warning = await alarm(ward).boundingBox()
        const summary = await wardCard.boundingBox()
        assert.ok(title.y + title.height <= warning.y + 1 && warning.y + warning.height <= summary.y + 1,
          'ward sees the page title, then the active risk, then the received card summary')
      }
      const enable = alarm(page).getByRole('button', { name: '경보음 켜기' })
      if (await enable.isVisible()) await enable.click()
      await expect.poll(() => countTone(page, riskTone)).toBe(before.get(page) + 1)
      expectSirenSweep(toneStarts(page, riskTone).at(-1))
      await alarm(page).getByRole('button', { name: '경보 닫기' }).click()
      await expect(alarm(page)).toHaveCount(0)
    }
  }
  async function expectCrossingScene(cm) {
    await expect(person.locator('.gp-reading')).toHaveText(cm + ' cm')
    const displayedPoint = map.getByLabel('사람 위치 정보', { exact: true })
    await expect(displayedPoint).toHaveAttribute('data-lat', String(crossing.lat))
    await expect(displayedPoint).toHaveAttribute('data-lon', String(crossing.lon))
  }
  await expectDepth(guardian, 0)
  await expectCrossingScene(0)
  await expectMinimalPortrait(person, crossingLabel)
  await expectMapControlsRemoved(map)
  await expect(map).not.toContainText('합성')
  await expect(person.locator('[data-renderer="webgl"] canvas')).toBeVisible()
  await expectMobileInsets(map, person)
  const worldBox = await map.boundingBox()
  assert.ok(worldBox.width >= 1366 * 0.6 && worldBox.height >= 768 * 0.5, 'large laptop city view')
  assert.ok(worldBox.y >= 0 && worldBox.y + worldBox.height <= 769,
    `full city view without scrolling (top ${worldBox.y}, bottom ${worldBox.y + worldBox.height})`)
  await expectInset(map, person, false)
  const controlsClock = operator.locator('.care-operator-controls time[datetime]')
  const clockBox = await controlsClock.boundingBox()
  assert.ok(clockBox && clockBox.y + clockBox.height <= 768, 'operator clock and controls fit without scrolling')
  const renderedCity = map.locator('[data-operator-geometry="city"][data-operator-renderer="webgl"]')
  await expect(renderedCity.locator('canvas').first()).toBeVisible()
  await expect.poll(() => cityData.length).toBeGreaterThan(0)
  assert.equal(cityData[0].status(), 200)
  const city = await cityData[0].json()
  assert.equal(city.site_id, 'haeundae-hotel')
  assert.ok(city.buildings.features.length >= 1600 && city.roads.features.length >= 800, 'city-scale geometry')
  const road = city.roads.features.find(feature => feature.properties.osm_id === 1395803698)
  assert.equal(road.properties.footway, 'crossing')
  assert.ok(road.geometry.coordinates.some(([lon, lat]) => lon === crossing.lon && lat === crossing.lat))
  const cityStats = renderedCity.locator('[data-operator-city="webgl"]')
  await expect(cityStats).toHaveAttribute('data-building-count', String(city.buildings.features.length))
  await expect(cityStats).toHaveAttribute('data-road-count', String(city.roads.features.length))
  await expect(cityStats).toHaveAttribute('data-terrain-layers', /ocean/)
  await expect(cityStats).toHaveAttribute('data-facing-building-osm-id', '1467804490')
  const districtLegend = map.locator('[data-district-depth]')
  async function districtArea(kind = 'wet') {
    const attribute = await districtLegend.getAttribute('data-' + kind + '-area-m2')
    return attribute === null ? NaN : Number(attribute)
  }
  await expect.poll(districtArea).toBe(0)
  await expect(cityStats).toHaveAttribute('data-pool-count', '1')
  for (const field of ['window-patterns', 'roof-equipment-count', 'tree-count', 'bench-count']) {
    assert.ok(Number(await cityStats.getAttribute('data-' + field)) > 1, field + ' in the Haeundae scene')
  }
  const cityCanvas = cityStats.locator('canvas').first()
  await expect(cityStats).toHaveAttribute('data-camera-zoom', initialZoom)
  await cityCanvas.hover()
  await operator.mouse.wheel(0, 160)
  await expect.poll(async () => Number(await cityStats.getAttribute('data-camera-zoom'))).toBeLessThan(Number(initialZoom))
  await expectZoomThroughFrame(cityStats, await cityStats.getAttribute('data-camera-zoom'))
  await map.getByRole('button', { name: '원위치', exact: true }).click()
  await expect(cityStats).toHaveAttribute('data-camera-zoom', initialZoom)
  let soundsBeforeRisk = riskSoundCounts()
  await operator.getByRole('button', { name: '특보 발효', exact: true }).click()
  // The source reaches 10cm; the higher crossing is still dry.
  await expectDepth(guardian, 0)
  await expectCrossingScene(0)
  await expect.poll(districtArea).toBeGreaterThan(0)
  const warningArea = await districtArea()
  await acknowledgeAlarms('호우 특보가 발효됐어요', soundsBeforeRisk)

  // A closed ward page cannot acknowledge delivery. Reopening recovers the notification.
  await ward.goto('about:blank')
  await guardian.getByRole('button', { name: '어머니에게 지금 상황 보내기', exact: true }).click()
  // 미리보기 모달에서 카드를 확인하고 보낸다.
  await guardian.getByRole('button', { name: '이대로 보내기' }).click()
  await expect(guardian.getByText(/보냄 · 기기 전달 대기/)).toBeVisible()
  const beforeCard = countTone(ward, cardTone)
  // A fresh page needs a user gesture before the browser will play card reminders.
  await ward.goto(origin + '/')
  const wardAccount = ward.getByRole('combobox', { name: '시연 계정' })
  await wardAccount.click()
  await wardAccount.selectOption('ward')
  await expect(cardDialog(ward)).toBeVisible()
  await expect(cardDialog(ward).getByRole('img', { name: crossingLabel + ' 침수 상황 예시 0 cm', exact: true })).toBeVisible()
  await expect.poll(() => countTone(ward, cardTone)).toBeGreaterThan(beforeCard)
  await captureScreen(ward, 'ward-new-card-dry-crossing')
  await closeDetail(ward)
  await expectCardOnly()
  await expect(wardCard).toBeVisible()
  await expect(guardian.getByText(/기기 전달 .* 열람 대기/)).toBeVisible()
  const afterClose = countTone(ward, cardTone)
  const reminderTimeout = 15_000
  await expect.poll(() => countTone(ward, cardTone), { timeout: reminderTimeout }).toBeGreaterThan(afterClose)
  assert.ok(!(await latestNotice()).confirmed_at, 'dismissal does not acknowledge the card')
  await openDetail(ward)
  await expect(guardian.getByText(/어머니가 열어봄/)).toBeVisible()
  const confirm = cardDialog(ward).getByRole('button', { name: /확인했어요/ })
  const receiptUrl = '**/demo-api/v1/notifications/*/receipt'
  await ward.route(receiptUrl, (route) => route.request().postDataJSON()?.status === 'confirmed'
    ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' })
    : route.continue())
  await Promise.all([
    ward.waitForResponse((response) => response.url().endsWith('/receipt') && response.status() === 503),
    confirm.click(),
  ])
  await expect(confirm).toBeEnabled()
  assert.ok(!(await latestNotice()).confirmed_at)
  const afterFailedReceipt = countTone(ward, cardTone)
  await expect.poll(() => countTone(ward, cardTone), { timeout: reminderTimeout }).toBeGreaterThan(afterFailedReceipt)
  await ward.unroute(receiptUrl)
  await confirm.click()
  await expect(guardian.getByText(/어머니가 확인함/)).toBeVisible()
  const firstNotice = await latestNotice()
  assert.ok(firstNotice.confirmed_at)
  const afterConfirmation = countTone(ward, cardTone)
  await closeDetail(ward)
  // A second ward session recovers the confirmed card without reopening it or sounding a reminder.
  const restored = await openRole('ward', 'iPhone 13', '우리 가족 소식')
  await expect(cardDialog(restored)).toBeHidden()
  await openDetail(restored)
  await expect(cardDialog(restored).getByRole('button', { name: /확인했어요/ })).toBeDisabled()
  await closeDetail(restored)
  assert.equal(countTone(restored, cardTone), 0)
  await new Promise((resolve) => setTimeout(resolve, cardReminderInterval + 350))
  assert.equal(countTone(ward, cardTone), afterConfirmation, 'card reminders stopped after the successful acknowledgment')

  await guardian.getByRole('button', { name: '같은 카드 다시 보내기' }).click()
  await guardian.getByRole('dialog', { name: '어머니 화면 미리보기' }).getByRole('button', { name: '다시 보내기', exact: true }).click()
  await expect.poll(async () => (await latestNotice()).notification_id).not.toBe(firstNotice.notification_id)
  const newNotice = await latestNotice()
  assert.equal(newNotice.check_in_id, firstNotice.check_in_id)
  await expect(cardDialog(ward)).toBeVisible()
  await expect(cardDialog(restored)).toBeVisible()
  await expect.poll(() => countTone(restored, cardTone)).toBeGreaterThan(0)
  await restored.close()
  await closeDetail(ward)
  const familyUrl = origin + '/demo-api/v1/state?view=family'
  const stablePoll = await ward.waitForResponse((res) => res.url() === familyUrl && res.ok(), { timeout: 15_000 })
  assert.equal((await stablePoll.json()).notifications.at(-1).notification_id, newNotice.notification_id)
  await expect(cardDialog(ward)).toBeHidden()
  await expect(ward.getByText(/보낸 횟수/)).toHaveCount(0)
  await openDetail(ward)
  await confirm.click()
  await expect(guardian.getByText(/어머니가 확인함/)).toBeVisible()
  await closeDetail(ward)
  soundsBeforeRisk = riskSoundCounts()
  await operator.getByRole('button', { name: '침수 위험', exact: true }).click()
  for (const phone of phones) await expectDepth(phone, 25.2)
  await expectCrossingScene(25.2)
  const sceneResponse = await operator.request.get(origin + '/demo-api/v1/scene')
  assert.equal(sceneResponse.status(), 200)
  const frame = await sceneResponse.json()
  assert.deepEqual(frame.ward_location.point, hotel)
  assert.deepEqual(frame.risk.point, hotel)
  assert.equal(frame.risk.depth_m, dangerFrame.depth_m)
  assert.deepEqual(frame.ward_sample.point, crossing)
  assert.equal(frame.ward_sample.label, crossingLabel)
  assert.equal(frame.ward_sample.depth_cm, 25.2)
  await expect.poll(districtArea).toBeGreaterThan(Math.max(3000, warningArea))
  const dangerArea = await districtArea()
  assert.equal(Date.parse(frame.risk.frame_key.valid_at), Date.parse(dangerFrame.valid_at))
  await expect(person.locator('.gp-water')).toBeVisible()
  const swatches = await districtLegend.locator('i').evaluateAll((nodes) =>
    nodes.map((swatch) => getComputedStyle(swatch).backgroundColor.match(/\d+/g).map(Number)),
  )
  assert.ok(swatches.length >= 2 && swatches.every(([r, g, b]) => b > g && g > r), 'inundation swatches are blue')
  assert.ok(swatches.at(-1)[0] < swatches[0][0], 'deep flooded land is darker than shallow land')
  const zoneDetails = map.getByText('구역 상세', {exact: true})
  await zoneDetails.click()
  await expect.poll(() => zones.count()).toBeGreaterThanOrEqual(2)
  await zoneDetails.click()
  await acknowledgeAlarms('침수 위험이 커졌어요', soundsBeforeRisk)
  if (captureDir) {
    await openDetail(ward)
    await cardDialog(ward).getByRole('img', { name: crossingLabel + ' 침수 상황 예시 25.2 cm' }).scrollIntoViewIfNeeded()
    await captureScreen(ward, 'ward-crossing-25.2cm')
    await closeDetail(ward)
  }
  const movePerson = map.getByRole('button', { name: '사람 위치 조정', exact: true })
  const homePerson = map.getByRole('button', { name: '사람 원위치', exact: true })
  const position = map.getByLabel('사람 위치 정보', { exact: true })
  const canvasBox = await cityCanvas.boundingBox()
  const groundPoint = { x: Math.round(canvasBox.width * 0.4), y: Math.round(canvasBox.height * 0.6) }
  await expect(movePerson).toHaveAttribute('aria-pressed', 'false')
  await cityCanvas.click({ position: groundPoint })
  await expectCrossingScene(25.2)
  await cityCanvas.tap({ position: groundPoint })
  await expectCrossingScene(25.2)
  await movePerson.click()
  await cityCanvas.click({ position: groundPoint })
  await expect(position).toHaveAttribute('data-location', 'explored')
  await homePerson.click()
  await expectCrossingScene(25.2)
  await movePerson.click()
  // From the crossing, the second source polygon is 100m east and 35m north.
  for (let i = 0; i < 4; i++) await movePerson.press('Shift+ArrowRight')
  await movePerson.press('Shift+ArrowUp')
  for (let i = 0; i < 2; i++) await movePerson.press('ArrowUp')
  await expect(position).toHaveAttribute('data-quality', 'range_only')
  await expect(person.locator('.gp-reading')).toHaveText(/80\s*[–~]\s*120\s*cm/)
  const groundM = await position.getAttribute('data-ground-m')
  assert.ok(groundM?.trim() && Number.isFinite(Number(groundM)), 'terrain elevation at the selected point')
  await movePerson.press('Shift+ArrowRight')
  // This point is beyond the two original small polygons, but still on mapped city land.
  await expect(position).toHaveAttribute('data-location', 'explored')
  await expect(position).toHaveAttribute('data-quality', 'estimated')
  await expect(position).toHaveAttribute('data-source', 'district-model')
  await expect(person.locator('.gp-reading')).toHaveText(/^\d+(?:\.\d+)?\s*cm$/)
  for (const phone of phones) await expectDepth(phone, 25.2)
  await homePerson.click()
  await expectCrossingScene(25.2)
  await expect(guardian.getByRole('button', { name: '모의 전화' })).toHaveCount(0)

  // Editing another site's weather cannot move the family's registered point or its scene.
  const controlSite = operator.getByRole('combobox', { name: '시연 지점', exact: true })
  await controlSite.selectOption('geoje-suwol')
  await expect(operator.getByRole('button', { name: '호우 예고', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expectCrossingScene(25.2)
  for (const phone of phones) await expectDepth(phone, 25.2)
  await controlSite.selectOption('haeundae-hotel')
  await expect(operator.getByRole('button', { name: '침수 위험', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await operator.getByRole('button', { name: '특보 해제', exact: true }).click()
  // 특보가 끝나면 두 기기의 카드·알림 기록이 저절로 비워진다.
  await expect(wardCard).toHaveCount(0)
  await expect(ward.getByRole('heading', { name: '아직 받은 대피 카드가 없어요' })).toBeVisible()
  await expect(guardian.getByText(/마지막 알림/)).toHaveCount(0)
  // 해제 소식은 새 카드로 보낸다.
  await guardian.getByRole('button', { name: '어머니에게 해제 소식 보내기' }).click()
  await guardian.getByRole('button', { name: '이대로 보내기', exact: true }).click()
  await expect(cardDialog(ward)).toBeVisible()
  await expect(ward.getByText('특보가 해제됐어요')).toBeVisible()
  await expectCrossingScene(0)
  for (const phone of phones) await expectDepth(phone, 0)
  await operator.getByRole('button', { name: '호우 예고', exact: true }).click()
  await expectDepth(ward, 0)

  await controlSite.selectOption('geoje-suwol')
  const dangerButton = operator.getByRole('button', { name: '침수 위험', exact: true })
  await expect(dangerButton).toHaveAttribute('aria-pressed', 'false')
  await dangerButton.click()
  await expect(dangerButton).toHaveAttribute('aria-pressed', 'true')
  for (const page of phones) {
    const state = await (await page.request.get(origin + '/demo-api/v1/state?view=family')).json()
    assert.equal(state.environment.risk_alarm_id, null, 'no alarm for an unregistered site')
    await expect(alarm(page)).toHaveCount(0)
    await expectDepth(page, 0)
  }
  await operator.getByRole('button', { name: '호우 예고', exact: true }).click()
  await controlSite.selectOption('haeundae-hotel')
  await expect(operator.getByRole('button', { name: '호우 예고', exact: true })).toHaveAttribute('aria-pressed', 'true')

  // Rain edits drive the same simulated waterline for all three clients.
  const rainInput = operator.getByRole('spinbutton', { name: '강수량 (mm)', exact: true })
  async function changeRain(mm, cm) {
    await rainInput.fill(String(mm))
    await operator.getByRole('button', { name: '적용', exact: true }).click()
    await expect(operator.getByText('60분 강수량 ' + mm + ' mm', { exact: true })).toBeVisible()
    for (const page of phones) await expectDepth(page, cm)
    await expectCrossingScene(cm)
  }
  await changeRain(8, 0)
  await operator.getByRole('button', { name: '가상 시간 5분 진행' }).click()
  await expect.poll(districtArea).toBeGreaterThan(0)
  for (const page of phones) await expectDepth(page, 0)
  await expectCrossingScene(0)
  soundsBeforeRisk = riskSoundCounts()
  await changeRain(50, 0)
  await acknowledgeAlarms('호우 특보가 발효됐어요', soundsBeforeRisk)
  await operator.getByRole('slider', { name: '시간당 강수량 조절' }).press('ArrowRight')
  await expect(rainInput).toHaveValue('51')
  for (const page of phones) {
    await expectDepth(page, 0)
    await expect(alarm(page)).toHaveCount(0)
  }
  await expectCrossingScene(0)
  soundsBeforeRisk = riskSoundCounts()
  await changeRain(120, 25.2)
  await acknowledgeAlarms('침수 위험이 커졌어요', soundsBeforeRisk)
  const portrait = person.locator('[data-guardian-person]')
  await expect(portrait).toHaveAttribute('data-pose', 'footing')
  await changeRain(200, 55.9)
  await expect(portrait).toHaveAttribute('data-height-cm', '155')
  await expect(portrait).toHaveAttribute('data-pose', 'cane-support')
  await captureScreen(operator, 'operator-crossing-55.9cm')
  await expect.poll(districtArea).toBeGreaterThan(dangerArea)
  await expect.poll(() => districtArea('deep')).toBeGreaterThan(0)
  async function capturePhoneScene(view) {
    await guardian.locator('[data-family-scene]').evaluate(scene => scene.scrollIntoView({ block: 'center' }))
    const figure = guardian.locator('[data-guardian-person]')
    const cm = view === 'home' ? 72 : 55.9
    await expect(figure.locator('.gp-reading')).toHaveText(cm + ' cm')
    await expect(figure).toHaveAttribute('data-height-cm', view === 'home' ? '170' : '155')
    await expect(figure).toHaveAttribute('data-pose', view === 'home' ? 'wide-stance' : 'cane-support')
    await expect(figure).toHaveAttribute('data-rig-lean-deg', /^-?\d+\.\d+$/)
    const initialLean = await figure.getAttribute('data-rig-lean-deg')
    await expect.poll(async () => {
      const lean = await figure.getAttribute('data-rig-lean-deg')
      return lean !== null && lean !== initialLean
    }).toBe(true)
    await captureScreen(guardian, 'guardian-' + view + '-' + cm + 'cm')
  }
  await capturePhoneScene('family')
  await guardian.getByRole('button', { name: '홈', exact: true }).click()
  await expectGuardian3D('home', 'adult-male')
  await expectDepth(guardian, 72)
  await capturePhoneScene('home')
  await guardian.getByRole('button', { name: '가족', exact: true }).click()
  await expectGuardian3D('ward', 'elderly-female')
  await changeRain(120, 25.2)

  // Read the server clock through the operator session, while exercising only the visible controls.
  const operatorClock = async () => {
    const result = await operator.request.get(origin + '/demo-api/v1/state')
    assert.equal(result.status(), 200)
    const { environment } = await result.json()
    return Date.parse(environment.simulated_at)
  }
  const speed = operator.getByRole('combobox', { name: '재생 배속' })
  await speed.selectOption('120')
  const initialClock = await operatorClock()
  const initialText = await controlsClock.innerText()
  await operator.getByRole('button', { name: '시간 재생' }).click()
  await expect(controlsClock).not.toHaveText(initialText)
  await operator.getByRole('button', { name: '일시정지' }).click()
  await expect(operator.getByRole('button', { name: '시간 재생' })).toBeVisible()
  const pausedClock = await operatorClock()
  assert.ok(pausedClock > initialClock, 'clock ran while playing')
  // While paused, waiting for two family views to reload must not consume simulation time.
  await Promise.all(phones.map((page) => page.reload()))
  await expect(guardian.getByRole('heading', { name: '가족 소식' })).toBeVisible()
  await expect(ward.getByRole('heading', { name: '우리 가족 소식' })).toBeVisible()
  for (const page of phones) await expect(alarm(page)).toHaveCount(0)
  assert.equal(await operatorClock(), pausedClock, 'clock remains frozen across browser refresh')
  await operator.getByRole('button', { name: '가상 시간 5분 진행' }).click()
  await expect.poll(operatorClock).toBe(pausedClock + 300_000)
  await expect(guardian.getByRole('combobox', { name: '등록할 시연 지점' })).toHaveCount(0)
  await expectGuardian3D('ward', 'elderly-female')
  await expect(guardian.locator('.care-family-reading')).toContainText(crossingLabel)
  await operator.getByRole('button', { name: '특보 해제', exact: true }).click()
  await guardian.getByRole('button', { name: '어머니에게 해제 소식 보내기' }).click()
  await guardian.getByRole('button', { name: '이대로 보내기', exact: true }).click()
  await expect(cardDialog(ward)).toBeVisible()
  await expectDepth(ward, 0)
  // A Geoje warning must leave the family's fixed crossing, card and alarms unchanged.
  await controlSite.selectOption('geoje-suwol')
  await operator.getByRole('button', { name: '침수 위험', exact: true }).click()
  await expect(dangerButton).toHaveAttribute('aria-pressed', 'true')
  await expectCrossingScene(0)
  for (const phone of phones) {
    await expect(alarm(phone)).toHaveCount(0)
    await expectDepth(phone, 0)
  }
  const usedRound = await readFamily(guardian)
  assert.ok(usedRound.notifications.length && usedRound.check_ins.length)
  const reset = operator.getByRole('button', { name: '전체 초기화', exact: true })
  await reset.click()
  await operator.getByRole('button', { name: '취소', exact: true }).click()
  assert.equal((await readFamily(ward)).demo_id, usedRound.demo_id)
  await reset.click()
  await operator.getByRole('button', { name: '초기화하기', exact: true }).click()
  await expect(controlSite).toHaveValue('haeundae-hotel')
  await expect(controlsClock).toHaveText('17:30:00')
  await expect(speed).toHaveValue('20')
  await expect(rainInput).toHaveValue('10')
  await expectCrossingScene(0)
  await expectDepth(guardian, 0)
  await expect(wardCard).toHaveCount(0)
  const familyRounds = await Promise.all(phones.map(readFamily))
  assert.equal(familyRounds[0].demo_id, familyRounds[1].demo_id)
  assert.notEqual(familyRounds[0].demo_id, usedRound.demo_id)
  for (const family of familyRounds) {
    assert.equal(family.ward_location.site_id, usedRound.ward_location.site_id)
    assert.equal(family.ward_location.label, crossingLabel)
    assert.equal(family.environment.risk_alarm_id, null)
    assert.deepEqual(family.check_ins, [])
    assert.deepEqual(family.contacts, [])
    assert.deepEqual(family.notifications, [])
  }
  for (const phone of phones) await expect(alarm(phone)).toHaveCount(0)
  await expect(ward.locator('[data-guardian-person], [data-operator-geometry]')).toHaveCount(0)

  // The two recorded hours in Ulsan drive a rehearsal at the same Haeundae address.
  const pattern = operator.getByRole('combobox', { name: '강수 시나리오' })
  const hourStep = operator.getByRole('button', { name: '가상 시간 1시간 진행' })
  await guardian.getByRole('button', { name: /지금 상황 보내기/ }).click()
  await guardian.getByRole('button', { name: '이대로 보내기', exact: true }).click()
  await expect(cardDialog(ward)).toBeVisible()
  await pattern.selectOption('chaba-2016-ulsan')
  await expect(rainInput).toHaveValue('98.3')
  await operator.getByText('관측 강수 · 합성 수심', {exact: true}).click()
  await expect(operator.getByRole('link', { name: /기상청 울산 관측/ })).toBeVisible()
  await hourStep.click()
  await expect(rainInput).toHaveValue('62.8')
  await expectCrossingScene(82.8)
  for (const phone of phones) await expectDepth(phone, 82.8)

  // An overnight rehearsal spans more than the previous 24-hour clock.
  await pattern.selectOption('sustained-rain')
  await expect(rainInput).toHaveValue('0')
  // 강수 시나리오가 바뀌며 침수 위험이 끝났으므로 지난 카드는 저절로 지워진다. 새 상황 카드를 다시 보낸다.
  await expect(wardCard).toHaveCount(0)
  await guardian.getByRole('button', { name: /^어머니에게 .*보내기$/ }).click()
  await guardian.getByRole('button', { name: '이대로 보내기', exact: true }).click()
  await expect(cardDialog(ward)).toBeVisible()
  await speed.selectOption('1200')
  await operator.getByRole('button', { name: '가상 시간 6시간 진행' }).click()
  await expect(rainInput).toHaveValue('60')
  await expectCrossingScene(79)
  for (const phone of phones) await expectDepth(phone, 79)
  await operator.getByText('날짜·시각으로 이동', { exact: true }).click()
  const seek = operator.getByLabel('이동할 날짜와 시각 (KST)')
  await seek.fill('2026-11-29T17:30')
  await operator.locator('.care-time-seek').getByRole('button', { name: '이동', exact: true }).click()
  await expect.poll(operatorClock).toBe(Date.parse('2026-11-29T17:30:00+09:00'))
  await expectCrossingScene(0)
  await expect.poll(districtArea).toBe(0)
  await expectDepth(guardian, 0)
  // 비가 그쳐 위험 단계가 끝났으므로 피보호자의 지난 카드는 저절로 지워진다.
  await expect(wardCard).toHaveCount(0)
  await expect(ward.getByRole('heading', { name: '아직 받은 대피 카드가 없어요' })).toBeVisible()
  await guardian.getByRole('button', { name: /^어머니에게 .*보내기$/ }).click()
  await guardian.getByRole('button', { name: '이대로 보내기', exact: true }).click()
  await expect(cardDialog(ward)).toBeVisible()
  await changeRain(200, 55.9)
  for (const phone of phones) await expect(alarm(phone)).toBeVisible()
  await currentMode.click()
  await expectCurrentWeather()
  await operator.reload()
  await expectCurrentWeather()
  assert.deepEqual(unexpectedFamilyRequests, [])
  assert.deepEqual(externalMapRequests, [])
  assert.deepEqual(wardLocationCalls, [], 'the ward never requested device GPS')
  console.log('Mobile map portraits:', mobilePortraitShares.length, 'measurements,',
    Math.min(...mobilePortraitShares).toFixed(2) + '% to ' + Math.max(...mobilePortraitShares).toFixed(2) + '%')
  console.log(
    'PASS: current and scenario cards, repeat sound through failed confirmation, manual receipt and resend, ward screen order, map attribution and portrait layout, fixed crossing, alert clearing, reset and multi-day weather.',
  )
} finally {
  await browser?.close()
  await server.close()
}
