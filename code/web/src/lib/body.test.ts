import { describe, expect, it } from 'vitest'
import { forecastFor } from '@/mocks/scenarios'
import { bodyPartFor, frameDepthCm, waterLevelCm } from './body'

describe('몸 기준 수심', () => {
  it('demo-01 두 프레임은 10cm·40cm', () => {
    const frames = forecastFor('default')!.frames
    expect(frames.map((f) => frameDepthCm(f).label)).toEqual(['10 cm', '40 cm'])
  })
  it('부위 표현', () => {
    expect(bodyPartFor(0)).toBe('물 없음')
    expect(bodyPartFor(10)).toBe('발목 아래')
    expect(bodyPartFor(30)).toBe('종아리 아래')
    expect(bodyPartFor(40)).toBe('무릎 아래')
  })
  it('범위는 상한까지 칠하고 자료 없음은 칠하지 않는다', () => {
    expect(waterLevelCm(frameDepthCm(forecastFor('range')!.frames[0]))).toBe(40)
    expect(waterLevelCm(frameDepthCm(forecastFor('unavailable')!.frames[0]))).toBeNull()
  })
})

describe('깊은 수심 그림', () => {
  it('1.5m는 120cm에서 잘리지 않고 150cm 높이로 그린다', async () => {
    const { waterTopRatio, FIGURE } = await import('./body')
    expect(waterTopRatio(150)).toBeCloseTo((FIGURE.ground - 150 * FIGURE.pxPerCm) / FIGURE.height)
    expect(waterTopRatio(150)).toBeLessThan(waterTopRatio(120))
  })
})
