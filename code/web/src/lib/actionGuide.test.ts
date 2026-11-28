import { describe, expect, it } from 'vitest'
import { actionGuideFor } from './actionGuide'

describe('actionGuideFor', () => {
  it('홍수 특보에는 침수 행동 요령을 준다', () => {
    expect(actionGuideFor('flood_advisory')?.length).toBeGreaterThan(0)
  })
  it('호우 특보에도 같은 안내를 준다', () => {
    expect(actionGuideFor('heavy_rain_warning')?.length).toBeGreaterThan(0)
  })
  it('준비된 안내가 없는 종류에는 아무것도 주지 않는다', () => {
    expect(actionGuideFor('wind_advisory')).toBeNull()
    expect(actionGuideFor(undefined)).toBeNull()
  })
})
