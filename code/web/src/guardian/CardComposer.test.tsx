import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CardGuide, CareGuide, FamilyEnvironment, FamilyState } from './api'
import { riskOf } from './careGuide'
import { CardComposer } from './GuardianExtras'
import { ReceivedCard } from './ReceivedCard'
import { installDialogMethods } from './cardDialog.test-support'
import { Guardian } from './RoleScreens'

vi.mock('./FamilyScene', () => ({ FamilyScene: () => null }))
installDialogMethods()

const now = '2026-11-27T08:30:00.000Z' // 17:30 KST
const site = { site_id: 'haeundae-hotel', label: '호텔 앞 횡단보도' }
const family: FamilyState = {
  demo_id: 'card-test', revision: 1, role: 'guardian', sites: [site], ward_location: site,
  environment_mode: 'scenario', current_weather: { status: 'unavailable', rain_1h_mm: null, observed_at: null },
  environment: { phase: 'outlook', mock_alert_level: 'none', risk_alarm_id: null, simulated_at: now },
  depth_cm: 6, check_ins: [], notifications: [], contacts: [],
}
const forecast: CareGuide = {
  revision: 1, site_id: site.site_id, simulated_at: now, rain_mm: 70, interval_min: 60,
  mock_alert_level: 'none', cumulative_mm: 70, series: [],
  frames: [
    { valid_at: now, quality: 'estimated', depth_cm: 6, depth_range_cm: null, reason: null },
    { valid_at: '2026-11-27T09:30:00.000Z', quality: 'estimated', depth_cm: 25, depth_range_cm: null, reason: null },
  ],
  shelters: [
    { id: 'a', name: '가상 대피 장소 A', walk_min: 12, step_free: true },
    { id: 'b', name: '가상 대피 장소 B', walk_min: 18, step_free: false },
  ],
}
const run = async (task: () => Promise<unknown>) => { await task(); return true }
const composer = (state: FamilyState) => (
  <CardComposer state={state} guide={{ ...forecast, mock_alert_level: state.environment.mock_alert_level }} working={false} act={run} />
)
const alarm = (env: Partial<FamilyEnvironment>): FamilyState => ({
  ...family, environment: { ...family.environment, ...env },
})

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals() })

function openPreview(buttonName: string) {
  fireEvent.click(screen.getByRole('button', { name: buttonName }))
  return within(screen.getByRole('dialog'))
}

it.each<Partial<FamilyEnvironment>>([
  { phase: 'outlook' }, { phase: 'warning', mock_alert_level: 'advisory' },
  { phase: 'danger', mock_alert_level: 'warning', risk_alarm_id: 'alarm-1' }, { phase: 'cleared' },
])('모든 단계에서 출발 마감과 대피 장소 입력란을 표시하지 않는다 (%o)', (env) => {
  const { container } = render(composer(alarm(env)))
  expect(screen.queryByText('출발 마감(한국시간)')).toBeNull()
  expect(screen.queryByText('대피 장소(가상)')).toBeNull()
  expect(container.querySelector('input[type="time"], select')).toBeNull()
})

it('17:30 경보에서 자동 마감 18:00과 기본 대피 장소가 미리보기·전송·수신에 일치한다', async () => {
  const request = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', request)
  const state = alarm({ phase: 'warning', mock_alert_level: 'warning', risk_alarm_id: 'alarm-1' })
  const ui = render(composer(state))
  const preview = openPreview('어머니에게 대피 알림 보내기')
  const verifyGuide = (card: ReturnType<typeof within>) => {
    expect(card.getByText('저녁 6시', { selector: 'mark' })).toBeVisible()
    expect(card.getByText('가상 대피 장소 A')).toBeVisible()
    expect(card.queryByText('가상 대피 장소 B')).toBeNull()
  }
  verifyGuide(preview)
  fireEvent.click(preview.getByRole('button', { name: '이대로 보내기' }))
  await waitFor(() => expect(request).toHaveBeenCalledWith('/demo-api/v1/notifications', expect.objectContaining({ method: 'POST' })))
  const [, options] = vi.mocked(fetch).mock.calls[0]
  const { card } = JSON.parse(String(options?.body)) as { card: CardGuide }
  expect(options?.headers).toMatchObject({ 'X-Environment-Mode': 'scenario' })
  expect(card).toMatchObject({
    guidance: 'leave_early', departure_at: '2026-11-27T09:00:00.000Z',
    destination: '가상 대피 장소 A', destination_detail: '걸어서 12분 · 계단 없는 길',
  })
  ui.unmount()
  render(<ReceivedCard notice={{ notification_id: 'sent', check_in_id: 'check', site_id: site.site_id,
    status: 'delivered', sent_at: now, card }} demoId={state.demo_id} mode="scenario" weather={state.current_weather} siteLabel={site.label}
    sentSiteLabel={null} risk={riskOf(state, forecast)} guide={forecast} cleared={false} working={false} act={run} />)
  verifyGuide(within(screen.getByRole('article', { name: '대피 카드' })))
})

it('특보 해제 소식에는 출발 시각과 장소를 보내지 않는다', async () => {
  const request = vi.fn(async () => new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', request)
  render(composer(alarm({ phase: 'cleared' })))
  expect(screen.queryByLabelText('출발 마감(한국시간)')).toBeNull()
  expect(screen.queryByLabelText('대피 장소(가상)')).toBeNull()
  const cleared = openPreview('어머니에게 해제 소식 보내기')
  expect(cleared.getByRole('heading', { name: /특보가 해제됐어요/ })).toBeVisible()
  fireEvent.click(cleared.getByRole('button', { name: '이대로 보내기' }))
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({ card: null })
})

it.each(['current', 'scenario'] as const)('%s 보호자는 가족 탭에서만 카드를 보내고 다시 보낼 수 있다', (mode) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
  vi.stubGlobal('scrollTo', vi.fn())
  const state: FamilyState = {
    ...family, environment_mode: mode,
    notifications: [{ notification_id: 'n1', check_in_id: 'c1', site_id: site.site_id, sent_at: now, status: 'sent', card: null }],
    check_ins: [{ check_in_id: 'c1', site_id: site.site_id, requested_by_guardian: true, status: 'pending',
      reminder_count: 0, simulated_at: now, due_at: now, answered_at: null, answer: null }],
  }
  render(<Guardian state={state} working={false} act={run} />)
  const send = mode === 'current' ? '현재 날씨 카드 보내기' : /어머니에게 .* 보내기/
  const resend = '같은 카드 다시 보내기'
  function expectHome() {
    expect(screen.getByRole('heading', { name: mode === 'current' ? '내 위치 지도' : '내 위치 침수 보기' })).toBeVisible()
    expect(screen.queryByRole('button', { name: send })).toBeNull()
    expect(screen.queryByRole('button', { name: resend })).toBeNull()
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
    expect(screen.queryByText(/안부 묻기|안부 확인/)).toBeNull()
  }
  expectHome()
  fireEvent.click(screen.getByRole('button', { name: '가족' }))
  expect(screen.queryByText(/안부 묻기|안부 확인/)).toBeNull()
  expect(screen.getByRole('button', { name: resend })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: send }))
  const preview = within(screen.getByRole('dialog', { name: '어머니 화면 미리보기' }))
  expect(preview.getByRole('button', { name: '이대로 보내기' })).toBeEnabled()
  fireEvent.click(preview.getAllByRole('button', { name: '닫기' })[0])
  fireEvent.click(screen.getByRole('button', { name: '홈' }))
  expectHome()
})

it('현재 날씨 미리보기에는 관측만 담고 새 발송과 재발송에 모드를 고정한다', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
  const state: FamilyState = {
    ...family, environment_mode: 'current',
    current_weather: { status: 'stale', observed_at: now, rain_1h_mm: 1.5 },
    notifications: [{ notification_id: 'n1', check_in_id: 'c1', site_id: site.site_id, sent_at: now, status: 'sent', card: null }],
  }
  render(composer(state))
  const preview = openPreview('현재 날씨 카드 보내기')
  expect(preview.getByText('1.5 mm')).toBeVisible()
  expect(preview.getByText(/오래된 관측/)).toBeVisible()
  expect(preview.queryByText('가상 대피 장소 A')).toBeNull()
  fireEvent.click(preview.getByRole('button', { name: '이대로 보내기' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const again = openPreview('같은 카드 다시 보내기')
  fireEvent.click(again.getByRole('button', { name: '다시 보내기' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const writes = vi.mocked(fetch).mock.calls
  expect(writes.map(([url, options]) => [url, JSON.parse(String(options?.body))])).toEqual([
    ['/demo-api/v1/notifications', { card: null }], ['/demo-api/v1/check-ins/c1/reminders', {}],
  ])
  for (const [, options] of writes) expect(options?.headers).toMatchObject({
    'Idempotency-Key': expect.any(String), 'X-Environment-Mode': 'current', 'X-Demo-Id': state.demo_id,
  })
})
