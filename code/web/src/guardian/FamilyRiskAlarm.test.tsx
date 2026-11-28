import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FamilyState, Phase } from './api'
import { FamilyRiskAlarm } from './FamilyRiskAlarm'

const site = { site_id: 'haeundae-hotel', label: '해운대센트럴호텔' }
function family(role: FamilyState['role'], phase: Phase, id: string | null): FamilyState {
  return {
    environment_mode: 'scenario', current_weather: { status: 'unavailable', observed_at: null, rain_1h_mm: null },
    role,
    demo_id: 'demo-1',
    revision: 1,
    sites: [site],
    ward_location: site,
    depth_cm: 10,
    environment: {
      phase,
      mock_alert_level: 'none',
      risk_alarm_id: id,
      simulated_at: '2026-11-27T08:45:00Z',
    },
    check_ins: [],
    contacts: [],
    notifications: [],
  }
}
function sound() {
  return {
    supported: true,
    ready: true,
    enable: vi.fn(async () => {}),
    play: vi.fn(() => true),
    stop: vi.fn(),
    release: vi.fn(),
  }
}
beforeEach(() => sessionStorage.clear())
afterEach(cleanup)

describe('가족 위험 경보', () => {
  it.each(['guardian', 'ward'] as const)(
    '%s가 수동 카드 없이 등록 지점 경보를 받는다',
    async (role) => {
      const audio = sound()
      const state = family(role, 'warning', 'hotel-1')
      const panel = (snapshot: FamilyState) => <FamilyRiskAlarm state={snapshot} sound={audio} />
      const ui = render(panel(family(role, 'outlook', null)))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      ui.rerender(panel(state))
      expect(screen.getByRole('alert', { name: '등록 지점 위험 알림' })).toHaveTextContent(
        site.label,
      )
      expect(screen.getByRole('alert')).toHaveTextContent('시연 수심 10 cm')
      await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(1))
      ui.rerender(panel({ ...state, revision: 9, depth_cm: null }))
      expect(screen.getByRole('alert')).toHaveTextContent('시연 수심 자료 없음')
      fireEvent.click(screen.getByRole('button', { name: '경보 닫기' }))
      ui.unmount()
      const reopened = render(panel({ ...state, revision: 10 }))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      reopened.rerender(panel(family(role, 'danger', 'hotel-2')))
      expect(screen.getByRole('heading', { name: '침수 위험이 커졌어요' })).toBeVisible()
      await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(2))
      reopened.rerender(panel(family(role, 'cleared', null)))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      reopened.rerender(panel(family(role, 'warning', 'hotel-3')))
      await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(3))
    },
  )

  it('이전 지점의 경보를 제거하고 역할별로 닫힘을 구분한다', () => {
    const audio = sound()
    const panel = (state: FamilyState) => <FamilyRiskAlarm state={state} sound={audio} />
    const warn = family('guardian', 'danger', 'hotel-2')
    const ui = render(panel(warn))
    expect(screen.getByRole('alert').querySelector('.care-alarm-message')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '경보 닫기' }))
    ui.rerender(panel({ ...warn, role: 'ward' }))
    expect(screen.getByText('가족이 대피 카드를 보내면 이 화면에 바로 떠요.')).toBeVisible()
    ui.rerender(
      panel({
        ...family('ward', 'outlook', null),
        ward_location: { site_id: 'geoje', label: '거제' },
      }),
    )
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('닫은 경보는 작은 띠로 남고, 누르면 경보음 없이 다시 펼쳐진다', async () => {
    const audio = sound()
    const panel = (state: FamilyState) => <FamilyRiskAlarm state={state} sound={audio} />
    const ui = render(panel(family('guardian', 'danger', 'hotel-2')))
    await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: '경보 닫기' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const mini = screen.getByRole('button', { name: /침수 위험이 커졌어요.*경보 다시 보기/ })
    expect(mini).toHaveTextContent(site.label)
    expect(mini).toHaveTextContent('10cm')
    ui.unmount()
    // 새로고침해도 접힌 띠로 복구된다.
    render(panel(family('guardian', 'danger', 'hotel-2')))
    fireEvent.click(screen.getByRole('button', { name: /경보 다시 보기/ }))
    expect(screen.getByRole('alert', { name: '등록 지점 위험 알림' })).toBeVisible()
    expect(audio.play).toHaveBeenCalledTimes(1)
    // 펼친 경보의 윗줄(제목 줄)을 누르면 다시 접힌다.
    fireEvent.click(screen.getByRole('heading', { name: '침수 위험이 커졌어요' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /경보 다시 보기/ })).toBeVisible()
  })

  it('오디오가 잠긴 브라우저에서도 배너가 먼저 표시된다', async () => {
    const audio = { ...sound(), ready: false }
    render(<FamilyRiskAlarm state={family('ward', 'danger', 'hotel-2')} sound={audio} />)
    expect(screen.getByRole('alert')).toBeVisible()
    expect(audio.play).not.toHaveBeenCalled()
    // 따로 켜는 버튼 없이, 화면을 누르면 소리가 열린다는 안내만 보인다.
    expect(screen.queryByRole('button', { name: '경보음 켜기' })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('화면을 한 번 누르면 경보음이 울려요.')
  })

  it.each(['guardian', 'ward'] as const)(
    '%s는 침수 단계 전에도 모의 호우 경보를 받는다',
    async (role) => {
      const audio = sound()
      const base = { ...family(role, 'outlook', null), depth_cm: 0 }
      const panel = (state: FamilyState) => <FamilyRiskAlarm state={state} sound={audio} />
      const ui = render(panel(base))
      ui.rerender(
        panel({
          ...base,
          environment: {
            ...base.environment,
            mock_alert_level: 'warning',
            risk_alarm_id: 'rain-1',
          },
        }),
      )
      expect(screen.getByRole('heading', { name: '호우 경보가 발효됐어요' })).toBeVisible()
      expect(screen.getByRole('alert')).toHaveTextContent('시연 수심 0 cm')
      await waitFor(() => expect(audio.play).toHaveBeenCalledTimes(1))
      ui.rerender(panel(base))
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    },
  )
})
