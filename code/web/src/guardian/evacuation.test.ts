import { describe, expect, it } from 'vitest'
import type { DepthFrameCm } from './api'
import { dangerWindow, defaultGuidance, frameLabel, peakOf, suggestDeparture } from './evacuation'

const f = (t: string, cm: number | null, range: [number, number] | null = null): DepthFrameCm => ({
  valid_at: `2026-11-27T${t}:00Z`,
  quality: cm !== null ? 'estimated' : range ? 'range_only' : 'unavailable',
  depth_cm: cm,
  depth_range_cm: range,
  reason: cm === null && !range ? '범위 밖' : null,
})
// server/guardian-demo.mjs 특보 단계 예상 흐름
const warning = [f('08:45', 10), f('09:00', 12), f('09:30', 20), f('10:00', 35), f('10:30', 25)]
const danger = [f('08:50', 40), f('09:00', null, [40, 60]), f('09:10', null)]

describe('출발 마감과 대피 카드 계산(cm)', () => {
  it('수치·구간·자료 없음을 구분하고 소수 cm를 보존한다', () => {
    expect(frameLabel(f('08:50', 12.5))).toBe('12.5cm')
    expect(frameLabel(danger[1])).toBe('40~60cm')
    expect(frameLabel(danger[2])).toBe('자료 없음')
  })
  it('특보 단계: 18:30 KST에 20cm → 출발 마감 18:00 KST', () => {
    expect(dangerWindow(warning)).toEqual({ from: '2026-11-27T09:30:00Z', to: null })
    expect(suggestDeparture(warning)).toBe('2026-11-27T09:00:00.000Z')
    expect(defaultGuidance(suggestDeparture(warning), Date.parse('2026-11-27T08:45:00Z'))).toBe(
      'leave_early',
    )
  })
  it('위험 단계: 이미 40cm라 마감이 지나 위층 대피를 권한다', () => {
    expect(peakOf(danger)).toEqual({ valid_at: '2026-11-27T09:00:00Z', cm: 60 })
    expect(defaultGuidance(suggestDeparture(danger), Date.parse('2026-11-27T08:50:00Z'))).toBe(
      'stay_upstairs',
    )
  })
})
