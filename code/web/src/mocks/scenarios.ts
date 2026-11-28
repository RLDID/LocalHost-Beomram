import alertsFixture from '@fixtures/alerts.json'
import forecastFixture from '@fixtures/forecast.json'
import {
  alertsResponseSchema,
  forecastResponseSchema,
  type AlertsResponse,
  type ForecastResponse,
  type Frame,
} from '@/api/schema'

// 개발 서버 주소에 ?scenario=<이름>을 붙여 고른다.
export const scenarioNames = [
  'default',
  'zero',
  'range',
  'unavailable',
  'extent-null',
  'extent-empty',
  'no-data',
  'out-of-coverage',
  'service-unavailable',
  'wind',
  'many-frames',
  'mixed-alerts',
  'no-alerts',
] as const
export type Scenario = (typeof scenarioNames)[number]

// 공통 예시도 계약 스키마로 검증한다. 예시가 계약과 어긋나면 여기서 바로 실패한다.
export const baseAlerts = alertsResponseSchema.parse(alertsFixture)
export const baseForecast = forecastResponseSchema.parse(forecastFixture)

const withFrames = (patch: (frame: Frame) => Frame): ForecastResponse => ({
  ...baseForecast,
  frames: baseForecast.frames.map(patch),
})

export function forecastFor(scenario: Scenario): ForecastResponse | null {
  switch (scenario) {
    case 'zero':
      return withFrames((f) => ({ ...f, depth_m: 0 }))
    case 'range':
      return withFrames((f) => ({
        ...f,
        quality: 'range_only',
        depth_m: null,
        depth_range_m: [0.1, 0.4],
      }))
    case 'unavailable':
      return withFrames((f) => ({
        ...f,
        quality: 'unavailable',
        depth_m: null,
        depth_range_m: null,
        reason: '지형 자료 해상도 부족으로 미산출',
      }))
    case 'extent-null':
      return withFrames((f) => ({ ...f, extent: null }))
    case 'extent-empty':
      return withFrames((f) => ({ ...f, extent: { type: 'FeatureCollection', features: [] } }))
    case 'no-data':
    case 'out-of-coverage':
      return {
        ...baseForecast,
        status: scenario === 'no-data' ? 'no_data' : 'out_of_coverage',
        reason: scenario === 'no-data' ? '예측 자료 미확보' : '지원 범위 밖',
        run_id: null,
        issued_at: null,
        frames: [],
      }
    case 'service-unavailable':
      return null
    case 'wind':
      return withFrames((f) => ({ ...f, risk_types: ['flood', 'wind'] }))
    case 'many-frames': {
      // 시간 막대가 좁은 화면에서 넘치는지 보는 6시간짜리 회차
      const [first] = baseForecast.frames
      const start = Date.parse(first.valid_at)
      return {
        ...baseForecast,
        frames: Array.from({ length: 6 }, (_, i) => ({
          ...first,
          valid_at: new Date(start + i * 3_600_000).toISOString().replace('.000Z', 'Z'),
          depth_m: Math.round((0.1 + i * 0.15) * 100) / 100,
        })),
      }
    }
    default:
      return baseForecast
  }
}

export function currentScenario(): Scenario {
  if (typeof window === 'undefined') return 'default'
  const value = new URLSearchParams(window.location.search).get('scenario')
  return (scenarioNames as readonly string[]).includes(value ?? '')
    ? (value as Scenario)
    : 'default'
}

type Position = number[]
const shiftCoords = (c: unknown, dLon: number, dLat: number): unknown =>
  Array.isArray(c) && typeof c[0] === 'number'
    ? [(c as Position)[0] + dLon, (c as Position)[1] + dLat, ...(c as Position).slice(2)]
    : Array.isArray(c)
      ? c.map((x) => shiftCoords(x, dLon, dLat))
      : c

/**
 * 합성 예시의 침수 범위를 요청 지점 주변으로 평행 이동한다.
 * 가짜 API에서만 쓰며, 어느 지점을 골라도 demo-01과 같은 모양의 범위가 그 자리에 보이게 한다.
 */
export function moveForecastTo(body: ForecastResponse, point: { lat: number; lon: number }) {
  const dLat = point.lat - body.point.lat
  const dLon = point.lon - body.point.lon
  return {
    ...body,
    point,
    frames: body.frames.map((f) =>
      f.extent
        ? {
            ...f,
            extent: {
              ...f.extent,
              features: f.extent.features.map((feat) => ({
                ...feat,
                geometry: {
                  ...feat.geometry,
                  coordinates: shiftCoords(
                    (feat.geometry as { coordinates: unknown }).coordinates,
                    dLon,
                    dLat,
                  ),
                },
              })),
            },
          }
        : f,
    ),
  } as ForecastResponse
}

/** 특보 응답. no-data·out-of-coverage 시나리오에서는 특보도 같은 조회 상태와 빈 alerts를 돌려준다. */
export function alertsFor(scenario: Scenario): AlertsResponse {
  if (scenario === 'no-data' || scenario === 'out-of-coverage') {
    return {
      ...baseAlerts,
      status: scenario === 'no-data' ? 'no_data' : 'out_of_coverage',
      reason: scenario === 'no-data' ? '특보 자료 미확보' : '지원 범위 밖',
      alerts: [],
    }
  }
  if (scenario === 'no-alerts') {
    // 정상 조회에 발효 중 특보가 없는 경우 (확인 시각 as_of는 그대로)
    return { ...baseAlerts, alerts: [] }
  }
  if (scenario === 'mixed-alerts') {
    // 홍수주의보와 다른 종류의 경보가 함께 발효 중인 경우 (띠는 더 높은 단계인 경보 색이어야 한다)
    const [flood] = baseAlerts.alerts
    return {
      ...baseAlerts,
      alerts: [
        flood,
        {
          ...flood,
          alert_id: 'demo-alert-02',
          type: 'heavy_rain_warning',
          area_id: 'demo-area-01',
        },
      ],
    }
  }
  return baseAlerts
}
