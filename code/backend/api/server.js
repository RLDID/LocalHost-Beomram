import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openForecastStore } from '../forecast/src/index.js';
import { emptyAlerts, fixtureAlerts, fixtureForecast, scenarioIds } from './fixtures.js';

const alertsPath = '/api/v1/alerts';
const forecastPath = '/api/v1/flood-forecast';
const invalidCoordinates = { code: 'INVALID_COORDINATES', message: '좌표를 확인해 주세요' };
const invalidScenario = { code: 'INVALID_SCENARIO', message: '시연 프리셋을 다시 선택해 주세요' };
const serviceUnavailable = { code: 'SERVICE_UNAVAILABLE', message: '잠시 후 다시 시도해 주세요' };
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function readCoordinate(query, name, limit) {
  const values = query.getAll(name);
  if (values.length !== 1 || !decimal.test(values[0])) return null;
  const coordinate = Number(values[0]);
  return Number.isFinite(coordinate) && Math.abs(coordinate) <= limit ? coordinate : null;
}

function respond(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function readForecast(databasePath, point, dataMode) {
  const store = openForecastStore(databasePath, { readOnly: true });
  try {
    return store.readLatestForecast(point.lat, point.lon, dataMode);
  } finally {
    store.close();
  }
}

/** @param {{dataMode?: string, databasePath?: string, forecastStore?: ReturnType<typeof openForecastStore>, webOrigin?: string}} [options] */
export function createApiHandler({ dataMode = 'fixture', databasePath, forecastStore, webOrigin } = {}) {
  if (!['fixture', 'live'].includes(dataMode)) throw new TypeError('API_DATA_MODE must be fixture or live.');
  if (webOrigin) {
    const origin = new URL(webOrigin);
    if (!/^https?:$/.test(origin.protocol) || origin.origin !== webOrigin) {
      throw new TypeError('API_WEB_ORIGIN must be an HTTP origin.');
    }
  }

  return (request, response) => {
    if (webOrigin) {
      response.setHeader('Vary', 'Origin');
      if (request.headers.origin === webOrigin) response.setHeader('Access-Control-Allow-Origin', webOrigin);
    }
    const url = new URL(`http://localhost${request.url.startsWith('/') ? request.url : '/'}`);
    if (url.pathname !== alertsPath && url.pathname !== forecastPath) {
      respond(response, 404, { error: { code: 'NOT_FOUND', message: '지원하는 조회 경로를 확인해 주세요' } });
      return;
    }
    if (request.method !== 'GET') {
      response.setHeader('Allow', 'GET');
      respond(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'GET으로 조회해 주세요' } });
      return;
    }

    const lat = readCoordinate(url.searchParams, 'lat', 90);
    const lon = readCoordinate(url.searchParams, 'lon', 180);
    if (lat === null || lon === null) {
      respond(response, 400, { error: invalidCoordinates });
      return;
    }

    const scenarios = dataMode === 'fixture' ? url.searchParams.getAll('scenario_id') : [];
    const scenarioId = scenarios[0] ?? null;
    if (scenarios.length > 1 || (scenarioId !== null && !scenarioIds.has(scenarioId))) {
      respond(response, 400, { error: invalidScenario });
      return;
    }

    const point = { lat, lon };
    try {
      if (url.pathname === alertsPath) {
        const alerts = dataMode === 'fixture'
          ? fixtureAlerts(point, scenarioId)
          : emptyAlerts('live', 'no_data', '이 지점에 적용할 공식 홍수특보 자료를 확인하지 못했습니다.');
        respond(response, 200, alerts);
      } else if (dataMode === 'fixture' && (scenarioId !== null || (!forecastStore && !databasePath))) {
        respond(response, 200, fixtureForecast(point, scenarioId));
      } else if (forecastStore || databasePath) {
        const forecast = forecastStore
          ? forecastStore.readLatestForecast(point.lat, point.lon, dataMode)
          : readForecast(databasePath, point, dataMode);
        respond(response, 200, dataMode === 'fixture' ? { ...forecast, scenario_id: null } : forecast);
      } else {
        respond(response, 503, { error: serviceUnavailable });
      }
    } catch (error) {
      if (error?.code === 'INVALID_COORDINATES') {
        respond(response, 400, { error: invalidCoordinates });
      } else {
        respond(response, 503, { error: serviceUnavailable });
      }
    }
  };
}

export function createApiServer(options) {
  return createServer(createApiHandler(options));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = Number(process.env.API_PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new TypeError('Invalid API_PORT.');
  const host = process.env.API_HOST ?? '127.0.0.1';
  const server = createApiServer({
    dataMode: process.env.API_DATA_MODE,
    databasePath: process.env.FORECAST_DB_PATH,
    webOrigin: process.env.API_WEB_ORIGIN,
  });
  server.listen(port, host, () => console.log(`Beomram API listening on ${host}:${port}`));
}
