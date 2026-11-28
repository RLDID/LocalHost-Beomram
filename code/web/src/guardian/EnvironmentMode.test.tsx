import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RainfallReading } from './RainfallReading'
import GuardianDemo from './GuardianDemo'
import type { CurrentWeather, EnvironmentMode, OperatorState } from './api'
import type { WeatherSceneFrame } from './mapSlot'

vi.mock('./OperatorScene', () => ({
  default: ({ frame }: { frame: WeatherSceneFrame }) => (
    <output aria-label="3D 입력">{frame.environment_mode} · {frame.current_weather.rain_1h_mm}</output>
  ),
}))
const observed = { status: 'fresh', rain_1h_mm: 0, observed_at: '2026-11-27T23:40:00Z' } as const
const site = { site_id: 'haeundae-hotel', label: '해운대센트럴호텔' }
const operator: OperatorState = {
  demo_id: 'mode-test', role: 'operator', revision: 1, sites: [site],
  environment_mode: 'current', current_weather: observed,
  environment: {
    site_id: site.site_id, phase: 'warning', simulated_at: '2026-11-01T08:00:00Z',
    rain_mm: 45, interval_min: 60, speed: 1, playing: false, weather_pattern: 'baseline', pattern_started_at: null,
  },
  weather_controls: {
    patterns: [{ id: 'baseline', label: '기본 강수', description: '', duration_minutes: 0 }],
    speeds: [1, 60], rain_max_mm: 100, max_advance_minutes: 360,
    clock_start: '2026-11-01T00:00:00Z', clock_end: '2026-11-02T00:00:00Z',
  },
}
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

it.each<[CurrentWeather, string]>([
  [observed, '0 mm'],
  [{ ...observed, status: 'stale', rain_1h_mm: 2.5 }, '2.5 mm'],
  [{ status: 'unavailable', rain_1h_mm: null, observed_at: null }, '관측값 없음'],
])('해운대 관측 값과 기준 시각을 표시한다 (%o)', (weather, value) => {
  render(<RainfallReading mode="current" weather={weather} />)
  expect(screen.getByText(value)).toBeVisible()
  if (weather.observed_at) expect(screen.getByText(/08:40 KST 관측/)).toHaveAttribute('datetime', weather.observed_at)
  else expect(screen.getByText(/관측 시각 미제공/)).toBeVisible()
  expect(Boolean(screen.queryByText(/오래된 관측/))).toBe(weather.status === 'stale')
})

it('가상 모드에서는 해당 장면의 1시간 강수량을 쓰고 관측값으로 대체하지 않는다', () => {
  const ui = render(<RainfallReading mode="scenario" weather={observed} scenarioMm={18.5} />)
  expect(screen.getByText('18.5 mm')).toBeVisible()
  expect(screen.getByText('가상 시나리오')).toBeVisible()
  ui.rerender(<RainfallReading mode="scenario" weather={observed} />)
  expect(screen.getByText('가상 강수값 없음')).toBeVisible()
  expect(screen.queryByText('0 mm')).toBeNull()
})

it('서버 전환 성공·재접속·SSE에서 운영자가 선택한 모드의 장면만 그린다', async () => {
  let state = operator
  let sceneMode: EnvironmentMode = 'current'
  let refuse = true
  let delayedScene: Promise<Response> | null = null
  const streams: EventTarget[] = []
  vi.stubGlobal('EventSource', class extends EventTarget {
    readyState = 1
    constructor() { super(); streams.push(this) }
    close() { this.readyState = 2 }
  })
  const request = vi.fn(async (url: string, init: RequestInit) => {
    switch (url) {
      case '/demo-api/v1/accounts': return Response.json({ accounts: [] })
      case '/demo-api/v1/session': return Response.json({ account_id: 'op', role: 'operator', demo_id: state.demo_id })
      case '/demo-api/v1/state': return Response.json(state)
      case '/demo-api/v1/scene': return delayedScene ?? Response.json({
        demo_id: state.demo_id, ward_location: site, environment_mode: sceneMode, current_weather: observed,
      })
      case '/demo-api/v1/environment-mode': {
        if (refuse) return Response.json({ error: { message: '전환 요청 실패' } }, { status: 503 })
        const { environment_mode } = JSON.parse(String(init.body))
        state = { ...state, environment_mode, revision: state.revision + 1 }
        return Response.json({ environment_mode, current_weather: observed })
      }
      default: throw Error(url)
    }
  })
  vi.stubGlobal('fetch', request)
  const change = () => act(() => {
    streams.at(-1)!.dispatchEvent(new MessageEvent('state.changed', { data: JSON.stringify({ demo_id: state.demo_id }) }))
  })
  window.history.replaceState(null, '', '/?role=operator')
  const ui = render(<GuardianDemo />)
  const scenario = await screen.findByRole('button', { name: '가상 시나리오' })
  expect(await screen.findByText('current · 0')).toBeVisible()
  expect(screen.queryByRole('combobox', { name: '강수 시나리오' })).toBeNull()
  fireEvent.click(scenario)
  expect(await screen.findByText('전환 요청 실패')).toBeVisible()
  expect(scenario).toHaveAttribute('aria-pressed', 'false')
  refuse = false
  fireEvent.click(scenario)
  expect(await screen.findByRole('combobox', { name: '강수 시나리오' })).toBeVisible()
  expect(screen.getByRole('button', { name: '시간 재생' })).toBeVisible()
  expect(request).toHaveBeenCalledWith('/demo-api/v1/environment-mode', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ environment_mode: 'scenario' }),
    headers: expect.objectContaining({ 'X-Demo-Id': state.demo_id }),
  }))
  expect(screen.queryByLabelText('3D 입력')).toBeNull()
  sceneMode = 'scenario'
  ui.unmount()
  render(<GuardianDemo />)
  expect(await screen.findByText('scenario · 0')).toBeVisible()
  let finishScene!: (response: Response) => void
  delayedScene = new Promise((resolve) => { finishScene = resolve })
  state = { ...state, environment_mode: 'current', revision: state.revision + 1 }
  change()
  await waitFor(() => expect(screen.queryByRole('button', { name: '시간 재생' })).toBeNull())
  expect(screen.getByText('0 mm')).toBeVisible()
  expect(screen.queryByLabelText('3D 입력')).toBeNull()
  await act(async () => finishScene(Response.json({
    demo_id: state.demo_id, ward_location: site, environment_mode: 'scenario', current_weather: observed,
  })))
  expect(screen.queryByLabelText('3D 입력')).toBeNull()
  delayedScene = null
  sceneMode = 'current'
  change()
  expect(await screen.findByText('current · 0')).toBeVisible()
})
