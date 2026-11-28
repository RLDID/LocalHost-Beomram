import { describe, expect, it } from 'vitest'
import { isActiveFloodAlert } from './alerts'

describe('isActiveFloodAlert', () => {
  it('발효 중인 홍수주의보만 침수 조회를 연다', () => {
    expect(isActiveFloodAlert({ type: 'flood_advisory', state: 'active' })).toBe(true)
  })

  it('해제된 홍수주의보나 다른 종류의 특보로는 열지 않는다', () => {
    expect(isActiveFloodAlert({ type: 'flood_advisory', state: 'cleared' })).toBe(false)
    expect(isActiveFloodAlert({ type: 'heavy_rain_advisory', state: 'active' })).toBe(false)
  })
})
