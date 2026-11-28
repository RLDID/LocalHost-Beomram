import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import GuardianDemo from './GuardianDemo'
import { MapSlot } from './GuardianExtras'
import type { FamilyState } from './api'

const { drawScene } = vi.hoisted(() => ({ drawScene: vi.fn() }))
vi.mock('../../../simulator/family-scene.js', () => ({
  mountFamilyScene: () => ({
    setState: drawScene,
    setActive: vi.fn(),
    setViewpoint: vi.fn(),
    dispose: vi.fn(),
  }),
}))

afterEach(() => {
  cleanup()
  drawScene.mockClear()
  vi.unstubAllGlobals()
})

it.each([
  [0, 0, null, '수심 0cm'],
  [40, 25.2, null, '수심 25.2cm'],
  [72, 55.9, null, '수심 55.9cm'],
  [40, null, [20, 50], '수심 20~50cm'],
  [40, null, null, '수심 미산출'],
] as const)(
  '호텔 기준 %s cm일 때 위험 도로의 표본(%s, %s)을 %s로 표시한다',
  async (anchorCm, sampledCm, range, expected) => {
    const crossing = { site_id: 'haeundae-hotel', label: '호텔 앞 횡단보도' }
    const reason = sampledCm === null ? (range ? '구간 자료만 제공됩니다.' : '해당 시각의 자료가 없습니다.') : null
    const state: FamilyState = {
      environment_mode: 'scenario', current_weather: { status: 'unavailable', observed_at: null, rain_1h_mm: null },
      demo_id: 'sample-test', role: 'guardian', revision: 2, sites: [crossing], ward_location: crossing,
      environment: { phase: 'danger', simulated_at: '2026-11-27T08:30:00Z', risk_alarm_id: null, mock_alert_level: 'warning' },
      depth_cm: 12.4, check_ins: [], contacts: [], notifications: [],
    }
    const scene = {
      environment_mode: state.environment_mode, current_weather: state.current_weather,
      demo_id: state.demo_id,
      ward_location: { site_id: 'haeundae-hotel', label: '해운대센트럴호텔', point: { lat: 35.16094, lon: 129.1672 } },
      risk: { quality: 'estimated', depth_cm: anchorCm },
      environment: { data_mode: 'fixture' },
      ward_sample: {
        label: crossing.label, point: { lat: 35.1606053, lon: 129.1662462 },
        quality: sampledCm !== null ? 'estimated' : range ? 'range_only' : 'unavailable',
        source: sampledCm !== null ? 'district-model' : range ? 'source-area' : 'unavailable',
        depth_cm: sampledCm, depth_range_cm: range, reason,
      },
    }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(scene)))
    render(<MapSlot state={state} />)
    expect(screen.getByText('수심 12.4cm')).toBeVisible()
    await screen.findByText(expected)
    if (reason) {
      expect(screen.getByText(reason)).toBeVisible()
      expect(screen.queryByText(/키의 약/)).toBeNull()
    }
    expect(screen.queryByText('수심 12.4cm')).toBeNull()
    await waitFor(() => expect(drawScene).toHaveBeenCalledWith(scene, expect.objectContaining({ avatar: 'elderly-female' })))
  },
)

it('keeps the signed-in family on the new round when a previous state arrives late', async () => {
  const homeSite = { site_id: 'haeundae-hotel', label: '해운대센트럴호텔', point: { lat: 35.16094, lon: 129.1672 } }
  const crossing = { site_id: homeSite.site_id, label: '호텔 앞 횡단보도', point: { lat: 35.1606053, lon: 129.1662462 } }
  const first: FamilyState = {
    environment_mode: 'scenario', current_weather: { status: 'unavailable', observed_at: null, rain_1h_mm: null },
    demo_id: 'old', role: 'guardian', revision: 4, sites: [crossing], ward_location: crossing,
    environment: { phase: 'outlook', simulated_at: '2026-11-27T08:30:00Z', risk_alarm_id: null, mock_alert_level: 'none' },
    depth_cm: 25.2, check_ins: [], contacts: [], notifications: [],
  }
  let state = first
  let homeReads = 0
  let delayNext = false
  let finishOld!: (result: Response) => void
  let events!: EventTarget
  vi.stubGlobal('EventSource', class extends EventTarget {
    readyState = 1
    constructor() { super(); events = this }
    close() { this.readyState = 2 }
  })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    switch (url.split('/demo-api/v1/')[1]) {
      case 'accounts': return Response.json({ accounts: [] })
      case 'session': return Response.json({ account_id: 'guardian', role: 'guardian', demo_id: 'old' })
      case 'guardian-scene?view=home':
      case 'guardian-scene?view=ward': {
        const home = url.endsWith('view=home')
        if (home) homeReads++
        const frame_key = {
          demo_id: state.demo_id, site_id: homeSite.site_id, scenario_id: 'fixture',
          run_id: 'run', valid_at: state.environment.simulated_at, frame_revision: state.revision,
        }
        return Response.json({
          environment_mode: state.environment_mode, current_weather: state.current_weather,
          demo_id: state.demo_id, revision: state.revision,
          ward_location: homeSite,
          environment: { ...state.environment, site_id: homeSite.site_id, data_mode: 'fixture', rain_mm: home ? 25 : 42 },
          risk: { frame_key, quality: 'estimated', point: homeSite.point, depth_m: home ? 0.124 : 0.4, depth_range_m: null },
          ...(!home && {
            ward_sample: {
              point: crossing.point, label: crossing.label, depth_cm: state.depth_cm, source: 'district-model',
              quality: 'estimated', depth_range_cm: null, reason: null,
            },
          }),
        })
      }
      case 'state?view=family':
        if (delayNext) {
          delayNext = false
          return new Promise<Response>((resolve) => { finishOld = resolve })
        }
        return Response.json(state)
      default: return new Response(null, { status: 503 })
    }
  }))
  const signalRound = (id: string) => events.dispatchEvent(
    new MessageEvent('state.changed', { data: JSON.stringify({ demo_id: id, revision: 5 }) }),
  )
  // 역할 주소로 연 기기는 저장된 세션으로 바로 들어간다(첫 화면 `/`는 계정 선택을 보여 준다).
  window.history.replaceState(null, '', '/?role=guardian')
  render(<GuardianDemo />)
  // 보호자 화면은 가족 탭에서 현재 회차의 장면과 수심을 표시한다.
  const familyTab = await screen.findByRole('button', { name: '가족' })
  await screen.findByText('현재 위치를 확인할 수 없어 해운대 시연 위치를 표시합니다')
  await screen.findByText('25 mm')
  await screen.findByText('시연 위치 · 해운대센트럴호텔', { selector: '.care-family-reading strong' })
  expect(screen.getByText('수심 12.4cm', { selector: '.care-family-reading span' })).toBeVisible()
  const originalGeolocation = Object.getOwnPropertyDescriptor(navigator, 'geolocation')
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      getCurrentPosition: (success: PositionCallback) => {
        success({ coords: { latitude: 37.5, longitude: 127, accuracy: 15 } } as GeolocationPosition)
      },
    },
  })
  try {
    act(() => screen.getByRole('button', { name: '내 위치 사용' }).click())
    await screen.findByText('내 위치 · 정확도 반경 15m')
    expect(screen.getByText('수심 미산출', { selector: '.care-family-reading span' })).toBeVisible()
    expect(screen.queryByText('시연 위치 · 해운대센트럴호텔')).toBeNull()
    act(() => screen.getByRole('button', { name: '시연 위치로 보기' }).click())
    await screen.findByText('시연 위치 · 해운대센트럴호텔', { selector: '.care-family-reading strong' })
  } finally {
    if (originalGeolocation) Object.defineProperty(navigator, 'geolocation', originalGeolocation)
    else Reflect.deleteProperty(navigator, 'geolocation')
  }
  await waitFor(() => expect(homeReads).toBeGreaterThan(1), { timeout: 2600 })
  act(() => familyTab.click())
  const homeReadsAtTabChange = homeReads
  const reading = (cm: number) => '수심 ' + cm + 'cm'
  await screen.findByText('고정 시연 지점 · 호텔 앞 횡단보도')
  await screen.findByText(reading(25.2), { selector: '.care-family-reading span' })
  await screen.findByText('42 mm')
  expect(screen.queryByText('25 mm')).toBeNull()
  expect(screen.queryByRole('combobox', { name: '등록할 시연 지점' })).not.toBeInTheDocument()
  await waitFor(() => expect(drawScene).toHaveBeenCalledWith(
    expect.objectContaining({
      ward_location: homeSite, risk: expect.objectContaining({ depth_m: 0.4 }),
      ward_sample: {
        point: crossing.point, label: crossing.label, depth_cm: 25.2, source: 'district-model',
        quality: 'estimated', depth_range_cm: null, reason: null,
      },
    }),
    expect.objectContaining({ avatar: 'elderly-female' }),
  ))
  delayNext = true
  act(() => { signalRound('old') })
  expect(finishOld).toBeTypeOf('function')
  state = { ...first, demo_id: 'new', revision: 6, depth_cm: 0 }
  act(() => { signalRound('new') })
  await screen.findByText(reading(0), { selector: '.care-family-reading span' })
  await act(async () => { finishOld(Response.json(first)) })
  expect(screen.getByRole('heading', { name: '가족 소식' })).toBeVisible()
  expect(screen.getByText(reading(0), { selector: '.care-family-reading span' })).toBeVisible()
  expect(screen.queryByText(reading(25.2), { selector: '.care-family-reading span' })).toBeNull()
  expect(homeReads).toBe(homeReadsAtTabChange)
})

it('가족 탭이 현재 날씨로 돌아오면 이전 도로 수심을 즉시 지우고 관측 장면만 넘긴다', async () => {
  const site = { site_id: 'haeundae-hotel', label: '호텔 앞 횡단보도' }
  const state: FamilyState = {
    demo_id: 'weather-scene', revision: 1, role: 'guardian', sites: [site], ward_location: site,
    environment_mode: 'scenario', current_weather: { status: 'fresh', rain_1h_mm: 3.2, observed_at: '2026-11-27T00:00:00Z' },
    environment: { phase: 'danger', simulated_at: '2026-11-01T08:00:00Z', risk_alarm_id: null, mock_alert_level: 'warning' },
    depth_cm: 55.9, check_ins: [], notifications: [], contacts: [],
  }
  const scene = { environment_mode: 'scenario', current_weather: state.current_weather, demo_id: state.demo_id,
    ward_location: site, environment: { data_mode: 'fixture' }, risk: { quality: 'estimated', depth_cm: 72 } }
  let resolveCurrent!: (response: Response) => void
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(scene))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveCurrent = resolve })))
  const ui = render(<MapSlot state={state} />)
  await waitFor(() => expect(drawScene).toHaveBeenCalledTimes(1))
  expect(screen.getByText('수심 55.9cm')).toBeVisible()
  ui.rerender(<MapSlot state={{ ...state, environment_mode: 'current' }} />)
  expect(screen.queryByText(/55.9cm|키의 약/)).toBeNull()
  const current = { ...scene, environment_mode: 'current', environment: { data_mode: 'live' },
    risk: { quality: 'unavailable', depth_m: null, extent: null } }
  await act(async () => { resolveCurrent(Response.json(current)) })
  await waitFor(() => expect(drawScene).toHaveBeenLastCalledWith(current, expect.objectContaining({ avatar: 'elderly-female' })))
  expect(screen.queryByText(/수심/)).toBeNull()
})
