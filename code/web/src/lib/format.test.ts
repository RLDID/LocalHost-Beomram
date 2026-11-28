import { describe, expect, it } from 'vitest'
import { forecastFor } from '@/mocks/scenarios'
import { describeDepth, describeExtent, formatKstTime } from './format'

// 0m, 구간, 결측

const firstFrame = (scenario: Parameters<typeof forecastFor>[0]) => forecastFor(scenario)!.frames[0]

describe('describeDepth', () => {
  it('demo-01 두 프레임은 0.1m, 0.4m', () => {
    const frames = forecastFor('default')!.frames
    expect(frames.map((f) => describeDepth(f).label)).toEqual(['0.1m', '0.4m'])
  })

  it('estimated 0m는 자료 없음이 아니라 0m로 표시', () => {
    expect(describeDepth(firstFrame('zero'))).toMatchObject({ kind: 'value', label: '0m' })
  })

  it('range_only는 하한~상한 범위', () => {
    expect(describeDepth(firstFrame('range'))).toMatchObject({ kind: 'range', label: '0.1~0.4m' })
  })

  it('unavailable은 사유와 함께 자료 없음', () => {
    expect(describeDepth(firstFrame('unavailable'))).toMatchObject({
      kind: 'unavailable',
      reason: '지형 자료 해상도 부족으로 미산출',
    })
  })
})

describe('describeExtent', () => {
  it('extent=null과 빈 FeatureCollection을 구분', () => {
    expect(describeExtent(firstFrame('extent-null').extent).kind).toBe('missing')
    expect(describeExtent(firstFrame('extent-empty').extent).kind).toBe('empty')
    expect(describeExtent(firstFrame('default').extent).kind).toBe('present')
  })
})

describe('formatKstTime', () => {
  it('UTC 09:00Z와 10:00Z는 한국시간 18:00, 19:00', () => {
    expect(formatKstTime('2026-11-27T09:00:00Z')).toBe('18:00')
    expect(formatKstTime('2026-11-27T10:00:00Z')).toBe('19:00')
  })
})
