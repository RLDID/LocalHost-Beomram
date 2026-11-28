import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAlarmSound } from './useAlarmSound'

// 잠긴 상태로 시작하는 오디오. resume()을 부르면(=사용자 터치 안에서) 열린다.
class LockedAudio {
  static made = 0
  state: AudioContextState = 'suspended'
  onstatechange: (() => void) | null = null
  constructor() {
    LockedAudio.made++
  }
  resume = vi.fn(async () => {
    this.state = 'running'
    this.onstatechange?.()
  })
  close = vi.fn(async () => {})
}

const original = window.AudioContext
beforeEach(() => {
  LockedAudio.made = 0
  window.AudioContext = LockedAudio as unknown as typeof AudioContext
})
afterEach(() => {
  window.AudioContext = original
})

describe('경보음 자동 켜기', () => {
  it('가족 계정이면 화면을 처음 누르는 순간 소리가 열린다', async () => {
    const { result } = renderHook(() => useAlarmSound(true))
    expect(result.current.ready).toBe(false)
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    await waitFor(() => expect(result.current.ready).toBe(true))
    expect(LockedAudio.made).toBe(1)
    // 이미 열린 뒤에는 더 누르더라도 오디오를 새로 만들지 않는다.
    act(() => {
      document.body.dispatchEvent(new Event('click', { bubbles: true }))
    })
    expect(LockedAudio.made).toBe(1)
  })

  it('가족 계정이 아니면 화면을 눌러도 소리를 열지 않는다', () => {
    const { result } = renderHook(() => useAlarmSound(false))
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
    expect(result.current.ready).toBe(false)
    expect(LockedAudio.made).toBe(0)
  })
})

it.each(['card-first', 'risk-first'])('%s에서도 카드와 위험 사이렌이 한 번씩 들리고 확인 시 카드음이 바로 멎는다', async (order) => {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn<(value: number, at: number) => void>(),
    linearRampToValueAtTime: vi.fn<(value: number, at: number) => void>(),
    cancelScheduledValues: vi.fn(),
  })
  const createOscillator = vi.fn(() => ({
    type: 'sine', context: { currentTime: 1 }, frequency: param(),
    connect: vi.fn((output) => output), disconnect: vi.fn(),
    start: vi.fn(), stop: vi.fn<(at: number) => void>(), onended: null as (() => void) | null,
  }))
  const createGain = vi.fn(() => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() }))
  class SirenAudio extends LockedAudio {
    currentTime = 1
    createOscillator = createOscillator
    createGain = createGain
  }
  window.AudioContext = SirenAudio as unknown as typeof AudioContext
  const { result } = renderHook(() => useAlarmSound())
  await act(async () => { await result.current.enable() })
  if (order === 'risk-first') result.current.play()
  result.current.notifyArrival()
  result.current.notifyArrival()
  if (order === 'card-first') result.current.play()
  expect(createOscillator).toHaveBeenCalledTimes(2)
  const cardIndex = order === 'card-first' ? 0 : 1
  const card: ReturnType<typeof createOscillator> = createOscillator.mock.results[cardIndex].value
  const risk: ReturnType<typeof createOscillator> = createOscillator.mock.results[1 - cardIndex].value
  const cardVolume = createGain.mock.results[cardIndex].value
  const riskVolume = createGain.mock.results[1 - cardIndex].value
  expect(card.frequency.value).toBe(820)
  expect(card.frequency.linearRampToValueAtTime.mock.calls.map(([hz]) => hz)).toEqual([1640, 690, 1640, 690, 1640, 690])
  expect(cardVolume.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.34, 1.012)
  const cardEnd = card.stop.mock.calls[0][0]
  expect(risk.frequency.value).toBe(540)
  const riskBeats = risk.frequency.setValueAtTime.mock.calls.slice(-3)
  expect(riskBeats[0][1]).toBeGreaterThan(cardEnd)
  expect(risk.frequency.linearRampToValueAtTime.mock.calls.slice(-6).map(([hz]) => hz)).toEqual([1320, 720, 1320, 720, 1320, 720])
  expect(riskVolume.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.30, riskBeats[0][1] + 0.012)
  result.current.stopArrival()
  expect(card.stop).toHaveBeenLastCalledWith(1.012)
  card.onended?.()
  expect(card.disconnect).toHaveBeenCalledOnce()
  expect(cardVolume.disconnect).toHaveBeenCalledOnce()
  expect(risk.stop.mock.lastCall![0]).toBeLessThan(2.6)
})
