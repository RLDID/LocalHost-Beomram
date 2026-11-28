import type { z } from 'zod'
import {
  alertsResponseSchema,
  apiErrorSchema,
  forecastResponseSchema,
  type AlertsResponse,
  type ForecastResponse,
  type Point,
} from './schema'

const baseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '')

/** 400 INVALID_COORDINATES, 503 SERVICE_UNAVAILABLE 등 계약된 오류와 네트워크·형식 오류. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }

  get retryable() {
    return this.status === 503 || this.status === 0
  }
}

async function getJson<S extends z.ZodType>(
  path: string,
  point: Point,
  schema: S,
  signal?: AbortSignal,
): Promise<z.infer<S>> {
  const query = new URLSearchParams({ lat: String(point.lat), lon: String(point.lon) })
  let res: Response
  try {
    res = await fetch(`${baseUrl}${path}?${query}`, { signal })
  } catch (cause) {
    if (signal?.aborted) throw cause
    throw new ApiError(0, 'NETWORK_ERROR', '서버에 연결할 수 없습니다')
  }

  const body: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(body)
    const code = parsed.success ? parsed.data.error.code : `HTTP_${res.status}`
    const message = parsed.success ? parsed.data.error.message : '조회에 실패했습니다'
    throw new ApiError(res.status, code, message)
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(res.status, 'INVALID_RESPONSE', '응답 형식이 계약과 다릅니다')
  }
  return parsed.data
}

export function fetchAlerts(point: Point, signal?: AbortSignal): Promise<AlertsResponse> {
  return getJson('/api/v1/alerts', point, alertsResponseSchema, signal)
}

export function fetchForecast(point: Point, signal?: AbortSignal): Promise<ForecastResponse> {
  return getJson('/api/v1/flood-forecast', point, forecastResponseSchema, signal)
}
