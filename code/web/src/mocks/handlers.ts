import { HttpResponse, http } from 'msw/http'
import { alertsFor, currentScenario, forecastFor, moveForecastTo, type Scenario } from './scenarios'

const invalidCoordinates = () =>
  HttpResponse.json(
    { error: { code: 'INVALID_COORDINATES', message: '좌표를 확인해 주세요' } },
    { status: 400 },
  )

const serviceUnavailable = () =>
  HttpResponse.json(
    { error: { code: 'SERVICE_UNAVAILABLE', message: '잠시 후 다시 시도해 주세요' } },
    { status: 503 },
  )

function parsePoint(url: URL) {
  const lat = Number(url.searchParams.get('lat'))
  const lon = Number(url.searchParams.get('lon'))
  const valid =
    url.searchParams.has('lat') &&
    url.searchParams.has('lon') &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180
  return valid ? { lat, lon } : null
}

export function createHandlers(getScenario: () => Scenario = currentScenario) {
  return [
    http.get('*/api/v1/alerts', ({ request }) => {
      if (!parsePoint(new URL(request.url))) return invalidCoordinates()
      if (getScenario() === 'service-unavailable') return serviceUnavailable()
      return HttpResponse.json(alertsFor(getScenario()))
    }),
    http.get('*/api/v1/flood-forecast', ({ request }) => {
      const point = parsePoint(new URL(request.url))
      if (!point) return invalidCoordinates()
      const body = forecastFor(getScenario())
      if (!body) return serviceUnavailable()
      return HttpResponse.json(moveForecastTo(body, point))
    }),
  ]
}

export const handlers = createHandlers()
