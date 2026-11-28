import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FamilyNotification, FamilyState, Receipt } from './api'
import { Ward, type Act } from './RoleScreens'
import { FamilyRiskAlarm } from './FamilyRiskAlarm'
import { installDialogMethods } from './cardDialog.test-support'

installDialogMethods()

vi.mock('./GuardianHome', () => ({ GuardianHome: () => null }))
vi.mock('./GuardianExtras', () => ({
  CardComposer: () => null,
  MapSlot: () => null,
  RainPanel: () => null,
}))

const site = { site_id: 'haeundae-hotel', label: '해운대센트럴호텔' }
const now = '2026-11-27T08:45:00Z'
const empty: FamilyState = {
  environment_mode: 'scenario', current_weather: { status: 'unavailable', observed_at: null, rain_1h_mm: null },
  demo_id: 'notification-test',
  role: 'ward',
  revision: 1,
  sites: [site],
  ward_location: site,
  depth_cm: 10,
  check_ins: [],
  notifications: [],
  contacts: [],
  environment: {
    phase: 'warning',
    simulated_at: now,
    risk_alarm_id: null,
    mock_alert_level: 'advisory',
  },
}

const check: FamilyState['check_ins'][number] = {
  check_in_id: 'check-1',
  site_id: site.site_id,
  reminder_count: 0,
  status: 'pending',
  answer: null,
  simulated_at: now,
  due_at: '2026-11-27T08:50:00Z',
  answered_at: null,
}
function notice(id: string, status: Receipt = 'sent'): FamilyNotification {
  return {
    notification_id: id,
    check_in_id: check.check_in_id,
    site_id: site.site_id,
    sent_at: now,
    status,
    delivered_at: status === 'sent' ? null : now,
    opened_at: status === 'opened' || status === 'confirmed' ? now : null,
    confirmed_at: status === 'confirmed' ? now : null,
    card: {
      guidance: 'go_upstairs',
      departure_at: null,
      destination: '기존 대피소',
      destination_detail: null,
      companion: null,
      belongings: [],
      sent_by: '아들',
      recipient: '어머니',
    },
  }
}

const run: Act = async (request) => {
  await request()
  return true
}
const ward = (state: FamilyState, onArrival?: () => void) => (
  <Ward key={state.demo_id} state={state} act={run} working={false} onArrival={onArrival} />
)
const card = () => screen.getByRole('article', { name: '대피 카드' })
const scrolled = vi.fn()
const mutations = vi.fn<(url: string, headers: Record<string, string>, body: unknown) => void>()
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  scrolled.mockClear()
  mutations.mockClear()
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrolled,
  })
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST')
        mutations(
          url,
          options.headers as Record<string, string>,
          JSON.parse(options.body as string),
        )
      return new Response(null, { status: 204 })
    }),
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll)
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  if (originalAnimate) Object.defineProperty(Element.prototype, 'animate', originalAnimate)
  else Reflect.deleteProperty(Element.prototype, 'animate')
})

const dialog = () => screen.getByRole('dialog', { name: '받은 가족 카드' })

it.each(['current','scenario'] as const)('%s 카드가 처음 도착하면 한 번 열고, 닫거나 다시 열어도 수동 확인 전에는 확인되지 않는다', async (mode) => {
  const n = notice('arrival')
  const state: FamilyState = { ...empty, environment_mode: mode, check_ins: [{ ...check, requested_by_guardian: true }],
    notifications: [{ ...n, card: mode === 'current' ? null : n.card }] }
  const ui = render(ward({ ...state, notifications: [] }))
  expect(screen.queryByRole('button', { name: '받은 카드 보기' })).toBeNull()
  expect(screen.queryByText(/안부 묻기|안부 확인|괜찮으세요\?/)).toBeNull()
  expect(screen.queryByRole('button', { name: /괜찮아요|도와주세요/ })).toBeNull()
  ui.rerender(ward(state))
  expect(dialog()).toBeVisible()
  expect(screen.queryByRole('button', { name: /괜찮아요|도와주세요/ })).toBeNull()
  await waitFor(() => expect(mutations).toHaveBeenCalledWith('/demo-api/v1/notifications/arrival/receipt',
    expect.objectContaining({ 'X-Environment-Mode': mode }), { status: 'delivered' }))
  fireEvent.click(within(dialog()).getByRole('button', { name: '닫기' }))
  ui.rerender(ward({ ...state, revision: 2 }))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '받은 카드 보기' }))
  expect(dialog()).toBeVisible()
  await waitFor(() => expect(mutations.mock.calls.map(([, , body]) => body)).toEqual([
    { status: 'delivered' }, { status: 'opened' },
  ]))
  fireEvent.click(within(dialog()).getByRole('button', { name: /확인했어요/ }))
  await waitFor(() => expect(mutations.mock.calls.at(-1)?.[2]).toEqual({ status: 'confirmed' }))
  expect(mutations.mock.calls.every(([, headers]) => headers['X-Environment-Mode'] === mode)).toBe(true)
  expect(screen.queryByRole('region', { name: '가족 안부 질문' })).toBeNull()
})

it('열람·카드 확인을 따로 보내고, 해제된 카드에서는 대피 지시를 숨긴다', async () => {
  const delivered = {
    ...empty,
    check_ins: [check],
    notifications: [notice('delivery-1', 'delivered')],
  }
  const ui = render(ward(delivered))
  expect(within(card()).getByText('기존 대피소')).toBeVisible()
  // 어르신 화면에는 물 차는 시각 요약과 '안내 자세히 보기' 버튼을 두지 않는다.
  expect(within(card()).queryByText(/물이 차요|걷기 위험한 정도까지/)).toBeNull()
  expect(within(card()).queryByRole('button', { name: '안내 자세히 보기' })).toBeNull()
  // 시간별 수심 그래프와 '어떻게' 줄도 어르신 화면에서는 뺀다(제목이 같은 행동을 크게 보여 준다).
  expect(within(card()).queryByText(/예상 수심 변화/)).toBeNull()
  expect(within(card()).queryByText('어떻게')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '받은 카드 보기' }))
  await waitFor(() =>
    expect(mutations.mock.calls.map(([, , body]) => body)).toEqual([{ status: 'opened' }]),
  )
  fireEvent.click(within(card()).getByRole('button', { name: /확인했어요/ }))
  await waitFor(() =>
    expect(mutations.mock.calls.map(([, , body]) => body)).toEqual([
      { status: 'opened' },
      { status: 'confirmed' },
    ]),
  )
  expect(screen.queryByRole('button', { name: '괜찮아요' })).not.toBeInTheDocument()

  ui.rerender(
    ward({
      ...delivered,
      notifications: [notice('delivery-1', 'confirmed')],
      environment: { ...empty.environment, phase: 'cleared', mock_alert_level: 'none' },
    }),
  )
  expect(within(card()).getByRole('heading', { name: /특보가 해제됐어요/ })).toBeVisible()
  expect(within(card()).queryByText('기존 대피소')).not.toBeInTheDocument()
  expect(mutations.mock.calls.map(([url, , body]) => [url, body])).toEqual([
    ['/demo-api/v1/notifications/delivery-1/receipt', { status: 'opened' }],
    ['/demo-api/v1/notifications/delivery-1/receipt', { status: 'confirmed' }],
  ])
  expect(mutations.mock.calls.every(([, headers]) => headers['X-Demo-Id'] === empty.demo_id)).toBe(
    true,
  )
})

it('피보호자 카드와 경보는 GPS 조회 없이 서버가 정한 도로와 그 지점의 수심을 표시한다', () => {
  const crossing = { site_id: site.site_id, label: '호텔 앞 횡단보도' }
  const getCurrentPosition = vi.fn()
  const query = vi.fn()
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition }, permissions: { query } })
  const snapshot: FamilyState = {
    ...empty, sites: [crossing], ward_location: crossing, depth_cm: 25.2,
    environment: { ...empty.environment, phase: 'danger', risk_alarm_id: 'crossing-alarm' },
    notifications: [{ ...notice('crossing-card', 'delivered'), site_id: crossing.site_id }],
  }
  const sound = { supported: false, ready: false, enable: vi.fn(), play: vi.fn(), stop: vi.fn() }
  render(<Ward state={snapshot} act={run} working={false}><FamilyRiskAlarm state={snapshot} sound={sound} /></Ward>)
  expect(within(card()).getByRole('heading', { name: /호텔 앞 횡단보도 현재 수심/ })).toBeVisible()
  expect(within(card()).getByRole('img', { name: '호텔 앞 횡단보도 침수 상황 예시 25.2 cm' })).toBeVisible()
  const alarm = screen.getByRole('alert', { name: '등록 지점 위험 알림' })
  const heading = screen.getByRole('heading', { name: '우리 가족 소식' })
  expect(heading.parentElement?.nextElementSibling).toBe(alarm)
  expect(alarm).toHaveTextContent(crossing.label)
  expect(alarm).toHaveTextContent('시연 수심 25.2 cm')
  expect(getCurrentPosition).not.toHaveBeenCalled()
  expect(query).not.toHaveBeenCalled()
})

it('등록지를 옮기면 발송지 제목만 보존하고 현재 지점의 수심을 표시한다', async () => {
  const geoje = { site_id: 'geoje-suwol', label: '거제 수월1지구' }
  const original = notice('hotel-guide', 'delivered')
  const hotelCard: FamilyNotification = {
    ...original,
    card: {
      ...original.card!,
      guidance: 'leave_early',
      destination: '호텔 앞 대피소',
      departure_at: '2026-11-27T09:35:00Z',
    },
  }
  const initial = { ...empty, sites: [site, geoje], notifications: [hotelCard] }
  const ui = render(ward(initial))
  expect(within(card()).getByText('호텔 앞 대피소')).toBeVisible()
  expect(within(card()).getByRole('heading', { name: /나가셔야 해요/ })).toBeVisible()
  const deadline = card().querySelector('mark')!.textContent!

  ui.rerender(ward({
    ...initial, revision: 2, ward_location: geoje, depth_cm: null,
    check_ins: [{ ...check, site_id: geoje.site_id, check_in_id: 'geoje-check' }],
  }))
  const received = within(card())
  expect(received.getByRole('heading', { name: '해운대센트럴호텔 기준으로 보낸 이전 카드' })).toBeVisible()
  const current = received.getByRole('heading', { name: /현재 등록지 · 거제 수월1지구 수심/ })
  expect(within(current.closest('section')!).getByText('자료 없음')).toBeVisible()
  expect(received.queryByText('호텔 앞 대피소')).not.toBeInTheDocument()
  expect(received.queryByText(deadline, { exact: false })).not.toBeInTheDocument()
  expect(received.queryByRole('heading', { name: /나가셔야 해요/ })).not.toBeInTheDocument()
  fireEvent.click(received.getByRole('button', { name: /확인했어요/ }))
  await waitFor(() => expect(mutations.mock.calls.map(([url, , payload]) => [url, payload])).toEqual([
    ['/demo-api/v1/notifications/hotel-guide/receipt', { status: 'confirmed' }],
  ]))
})

it('다른 기기에서 확인한 카드는 조용히 복구하고 새 재알림만 연다', async () => {
  const restored = notice('confirmed-elsewhere', 'confirmed')
  const arrive = vi.fn()
  const ui = render(ward({ ...empty, notifications: [restored] }, arrive))
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '받은 카드 보기' }))
  expect(within(dialog()).getByRole('button', { name: /확인했어요/ })).toBeDisabled()
  expect(arrive).not.toHaveBeenCalled()
  expect(mutations).not.toHaveBeenCalled()
  ui.rerender(ward({ ...empty, notifications: [restored, notice('next-reminder')] }, arrive))
  expect(within(dialog()).getByRole('button', { name: /확인했어요/ })).toBeEnabled()
  await waitFor(() => expect(arrive).toHaveBeenCalledTimes(1))
})

it('현재 날씨에서는 남아 있는 시연 카드·경보·수심을 표시하거나 전달 처리하지 않는다', () => {
  const stale = {
    ...empty, environment_mode: 'current' as const,
    current_weather: { status: 'fresh' as const, rain_1h_mm: 0, observed_at: now },
    depth_cm: 55.9, notifications: [notice('from-scenario')],
    environment: { ...empty.environment, phase: 'danger' as const, risk_alarm_id: 'old-alarm' },
  }
  const sound = { supported: true, ready: true, enable: vi.fn(), play: vi.fn(), stop: vi.fn() }
  const arrive = vi.fn()
  render(<Ward state={stale} working={false} act={run} onArrival={arrive}>
    <FamilyRiskAlarm state={stale} sound={sound} />
  </Ward>)
  expect(screen.getByText('0 mm')).toBeVisible()
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByText(/55.9/)).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  expect(arrive).not.toHaveBeenCalled()
})

it('카드 도착 테두리는 한 번만 켜고 확인 체크는 저장 성공 뒤에만 그린다', async () => {
  const result = { ...empty, notifications: [notice('motion-id', 'delivered')] }
  const safeAct: Act = (task) => task().then(() => true, () => false)
  const view = (state: FamilyState) => <Ward state={state} working={false} act={safeAct} />
  const animate = vi.fn()
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate })
  const ui = render(view(result))
  expect(animate).toHaveBeenCalledTimes(1)
  ui.rerender(view({ ...result, revision: 2, depth_cm: 55.9 }))
  expect(animate).toHaveBeenCalledTimes(1)

  const button = screen.getByRole('button', { name: /확인했어요/ })
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
  await act(async () => fireEvent.click(button))
  expect(button).toHaveAttribute('aria-pressed', 'false')
  expect(button).not.toHaveClass('is-saved')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(notice('motion-id', 'confirmed')))
  fireEvent.click(button)
  await waitFor(() => expect(button).toHaveClass('is-saved'))
  expect(button).toHaveAttribute('aria-pressed', 'true')
  expect(button).toBeDisabled()
  ui.unmount()
  render(view({ ...result, notifications: [notice('motion-id', 'confirmed')] }))
  fireEvent.click(screen.getByRole('button', { name: '받은 카드 보기' }))
  expect(screen.getByRole('button', { name: /확인했어요/ })).not.toHaveClass('is-saved')
  expect(animate).toHaveBeenCalledTimes(1)
})

it('모션 줄이기 환경에서는 전경 도착 시 테두리 없이 카드를 바로 표시한다', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const animate = vi.fn()
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: animate })
  render(ward({ ...empty, notifications: [notice('reduced-motion', 'delivered')] }))
  expect(card()).toBeVisible()
  expect(dialog()).toBeVisible()
  expect(animate).not.toHaveBeenCalled()
})

it('전경에 표시한 뒤 1.6초 간격으로 울리고 수심·열람·경보 닫기·백그라운드에도 확인 성공까지 반복한다', async () => {
  vi.useFakeTimers()
  const arrive = vi.fn()
  const stop = vi.fn()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  const sound = { supported: false, ready: false, play: vi.fn(), stop: vi.fn() }
  let snapshot = { ...empty, notifications: [notice('repeat', 'delivered')],
    environment: { ...empty.environment, risk_alarm_id: 'risk' } }
  const safeAct: Act = (task) => task().then(() => true, () => false)
  const view = (ready = true) => <Ward state={snapshot} working={false} act={safeAct}
    onArrival={ready ? arrive : undefined} onStopArrival={stop}>
    <FamilyRiskAlarm state={snapshot} sound={sound} /></Ward>
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const ui = render(view())
  await advance(8000)
  expect(arrive).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  await advance(0)
  expect(dialog()).toBeVisible()
  expect(arrive).toHaveBeenCalledTimes(1)
  fireEvent.click(within(dialog()).getByRole('button', { name: '닫기' }))
  fireEvent.click(screen.getByRole('button', { name: '경보 닫기' }))
  snapshot = { ...snapshot, revision: 2, depth_cm: 55.9, notifications: [notice('repeat', 'opened')] }
  ui.rerender(view())
  visibility.mockReturnValue('hidden')
  fireEvent(document, new Event('visibilitychange'))
  await advance(1599)
  expect(arrive).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(arrive).toHaveBeenCalledTimes(2)
  await advance(1600)
  expect(arrive).toHaveBeenCalledTimes(3)
  visibility.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  await advance(0)
  expect(arrive).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByRole('button', { name: '받은 카드 보기' }))
  const button = within(dialog()).getByRole('button', { name: /확인했어요/ })
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }))
  await act(async () => fireEvent.click(button))
  await advance(1600)
  expect(arrive).toHaveBeenCalledTimes(4)
  expect(button).toBeEnabled()
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(notice('repeat', 'confirmed')))
  await act(async () => fireEvent.click(button))
  await advance(8000)
  expect(arrive).toHaveBeenCalledTimes(4)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(button).toBeDisabled()
})

it('세션 복귀·오디오 재허용 시 미확인 카드만 재개하고, 재발송·다른 기기의 확인·모드 전환에 타이머를 교체한다', async () => {
  vi.useFakeTimers()
  const ring = vi.fn()
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const first = { ...empty, notifications: [notice('one', 'opened')] }
  const ui = render(ward(first))
  fireEvent.click(within(dialog()).getByRole('button', { name: '닫기' }))
  ui.unmount()
  const restored = render(ward(first))
  expect(screen.queryByRole('dialog')).toBeNull()
  restored.rerender(ward(first, ring))
  await advance(1600)
  expect(ring).toHaveBeenCalledTimes(2)
  const next = { ...first, notifications: [notice('two', 'delivered')] }
  restored.rerender(ward(next, ring))
  expect(dialog()).toBeVisible()
  await advance(1600)
  expect(ring).toHaveBeenCalledTimes(4)
  restored.rerender(ward({ ...next, notifications: [notice('two', 'confirmed')] }, ring))
  await advance(8000)
  expect(ring).toHaveBeenCalledTimes(4)
  restored.rerender(ward({ ...empty, environment_mode: 'current', notifications: [{ ...notice('current', 'opened'), card: null }] }, ring))
  await advance(0)
  expect(ring).toHaveBeenCalledTimes(5)
  restored.rerender(ward(empty, ring))
  await advance(8000)
  expect(ring).toHaveBeenCalledTimes(5)
  restored.unmount()
})
