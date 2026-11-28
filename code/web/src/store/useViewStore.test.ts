import { describe, expect, it } from 'vitest'
import { alertPointOf, DEMO_POINT, demoPointOf } from './useViewStore'

const here = { lat: 37.5665, lon: 126.978 }
const picked = { lat: 35.5, lon: 129.3 }

describe('alertPointOf', () => {
  it('아무 위치도 없으면 시연 지점 특보를 본다', () => {
    expect(alertPointOf({ point: null, nearby: null })).toEqual(DEMO_POINT)
  })

  it('시작 시 지도를 현재 위치로 옮겼으면 그 위치 특보를 본다', () => {
    expect(alertPointOf({ point: null, nearby: here })).toEqual(here)
  })

  it('지점을 고르면 선택 지점 특보를 본다', () => {
    expect(alertPointOf({ point: picked, nearby: here })).toEqual(picked)
  })
})

describe('demoPointOf', () => {
  it('현재 위치를 받았으면 시연 지점도 그 위치다', () => {
    expect(demoPointOf({ nearby: { lat: 35.16, lon: 129.16 } })).toEqual({
      lat: 35.16,
      lon: 129.16,
    })
  })
  it('현재 위치가 없으면 공통 시연 지점 demo-01', () => {
    expect(demoPointOf({ nearby: null })).toEqual(DEMO_POINT)
  })
})
