import { describe, expect, it } from 'vitest'
import { alertsResponseSchema, forecastResponseSchema, frameSchema, isoTime } from './schema'

describe('isoTime', () => {
  it('UTC ISO 8601 시각을 받는다', () => {
    expect(isoTime.safeParse('2026-11-27T08:30:00Z').success).toBe(true)
    expect(isoTime.safeParse('2026-11-27T08:30:00.123Z').success).toBe(true)
  })

  it('형식이 틀리거나 UTC가 아닌 시각은 거부한다', () => {
    expect(isoTime.safeParse('not-a-time').success).toBe(false)
    expect(isoTime.safeParse('2026-11-27 08:30').success).toBe(false)
    expect(isoTime.safeParse('2026-11-27T17:30:00+09:00').success).toBe(false)
  })

  it('valid_at이 잘못된 프레임은 계약 위반으로 처리한다', () => {
    const frame = {
      valid_at: 'garbage',
      quality: 'estimated',
      depth_m: 0.1,
      depth_range_m: null,
      extent: null,
      risk_types: ['flood'],
    }
    expect(frameSchema.safeParse(frame).success).toBe(false)
  })
})

const baseFrame = {
  valid_at: '2026-11-27T09:00:00Z',
  quality: 'estimated',
  depth_m: 0.1,
  depth_range_m: null,
  extent: null,
  risk_types: ['flood'],
}

describe('frameSchema quality별 수심 필드', () => {
  it.each([
    ['estimated', 0, null],
    ['range_only', null, [0.1, 0.4]],
    ['unavailable', null, null],
  ])('%s 조합을 받는다', (quality, depth_m, depth_range_m) => {
    expect(frameSchema.safeParse({ ...baseFrame, quality, depth_m, depth_range_m }).success).toBe(
      true,
    )
  })

  it.each([
    ['estimated', null, null],
    ['estimated', 0.1, [0.1, 0.4]],
    ['range_only', null, null],
    ['range_only', 0.2, [0.1, 0.4]],
    ['range_only', null, [0.4, 0.1]],
    ['unavailable', 0.1, null],
    ['unavailable', null, [0.1, 0.4]],
  ])('%s에 depth_m=%s, depth_range_m=%j 조합은 거부한다', (quality, depth_m, depth_range_m) => {
    expect(frameSchema.safeParse({ ...baseFrame, quality, depth_m, depth_range_m }).success).toBe(
      false,
    )
  })
})

describe('조회 상태와 본문의 관계', () => {
  const forecast = {
    schema_version: '1.0',
    data_mode: 'fixture',
    reason: '예측 자료 미확보',
    point: { lat: 35.54, lon: 129.31 },
  }

  it('no_data 예측은 빈 frames와 null run_id·issued_at이면 통과한다', () => {
    const res = { ...forecast, status: 'no_data', run_id: null, issued_at: null, frames: [] }
    expect(forecastResponseSchema.safeParse(res).success).toBe(true)
  })

  it.each(['no_data', 'out_of_coverage'])('%s 예측에 회차·프레임이 섞이면 거부한다', (status) => {
    const res = {
      ...forecast,
      status,
      run_id: 'demo-01',
      issued_at: '2026-11-27T08:30:00Z',
      frames: [baseFrame],
    }
    expect(forecastResponseSchema.safeParse(res).success).toBe(false)
    expect(forecastResponseSchema.safeParse({ ...res, frames: [] }).success).toBe(false)
  })

  it('no_data 특보에 특보 목록이 섞이면 거부한다', () => {
    const alert = {
      alert_id: 'a1',
      issuer: '기상청',
      type: 'flood_advisory',
      state: 'active',
      issued_at: '2026-11-27T08:30:00Z',
      area_id: 'ulsan',
    }
    const res = { schema_version: '1.0', data_mode: 'fixture', status: 'no_data', alerts: [alert] }
    expect(alertsResponseSchema.safeParse(res).success).toBe(false)
    expect(alertsResponseSchema.safeParse({ ...res, alerts: [] }).success).toBe(true)
  })
})
