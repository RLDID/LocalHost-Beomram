import { describe, expect, it } from 'vitest'
import { forecastFor } from '@/mocks/scenarios'
import { peakFrame, peakNote } from './peak'

describe('peakFrame', () => {
  it('값 프레임은 정확한 cm와 몸 부위', () => {
    const p = peakFrame(forecastFor('default')!)!
    expect(p.depth.label).toBe('40 cm')
    expect(peakNote(p)).toBe('무릎 아래')
  })
  it('범위 프레임은 범위 그대로 표기하고 몸 부위 대신 가능 범위', () => {
    const p = peakFrame(forecastFor('range')!)!
    expect(p.depth.label).toBe('10~40 cm')
    expect(peakNote(p)).toBe('가능 범위')
  })
  it('자료 없음·조회 실패 상태면 null', () => {
    expect(peakFrame(forecastFor('unavailable')!)).toBeNull()
    expect(peakFrame(forecastFor('no-data')!)).toBeNull()
  })
})
