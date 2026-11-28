import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createHandlers } from '@/mocks/handlers'
import type { Scenario } from '@/mocks/scenarios'
import { ApiError, fetchAlerts, fetchForecast } from './client'

let scenario: Scenario = 'default'
const server = setupServer(...createHandlers(() => scenario))

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
afterEach(() => {
  scenario = 'default'
})
afterAll(() => server.close())

const demo = { lat: 35.54, lon: 129.31 }

describe('조회 API 클라이언트', () => {
  it('특보와 demo-01 예측을 계약 형식으로 읽는다', async () => {
    const alerts = await fetchAlerts(demo)
    expect(alerts.alerts[0].alert_id).toBe('demo-alert-01')

    const forecast = await fetchForecast(demo)
    expect(forecast.run_id).toBe('demo-01')
    expect(forecast.data_mode).toBe('fixture')
    expect(forecast.frames).toHaveLength(2)
  })

  it('위도 91은 400 INVALID_COORDINATES', async () => {
    await expect(fetchForecast({ lat: 91, lon: 129.31 })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_COORDINATES',
    })
  })

  it('503은 재시도 가능한 SERVICE_UNAVAILABLE', async () => {
    scenario = 'service-unavailable'
    const error = await fetchForecast(demo).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).code).toBe('SERVICE_UNAVAILABLE')
    expect((error as ApiError).retryable).toBe(true)
  })

  it('no_data는 200, 빈 frames와 null run_id', async () => {
    scenario = 'no-data'
    const forecast = await fetchForecast(demo)
    expect(forecast).toMatchObject({ status: 'no_data', run_id: null, frames: [] })
  })
})

describe('가짜 API의 지점 이동', () => {
  it('다른 지점을 요청하면 침수 범위가 그 지점 주변으로 옮겨진다', async () => {
    const forecast = await fetchForecast({ lat: 37.5, lon: 127 })
    expect(forecast.point).toEqual({ lat: 37.5, lon: 127 })
    const ring = (
      forecast.frames[0].extent!.features[0].geometry as unknown as {
        coordinates: number[][][]
      }
    ).coordinates[0]
    for (const [lon, lat] of ring) {
      expect(Math.abs(lon - 127)).toBeLessThan(0.01)
      expect(Math.abs(lat - 37.5)).toBeLessThan(0.01)
    }
  })
})
