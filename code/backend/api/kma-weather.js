import { createHash } from 'node:crypto';
import { kstToUtc, portalItems, PortalError } from './data-portal.js';

const BASE_URL = 'https://apis.data.go.kr/1360000/VilageFcstInfoService_2.0';
const SOURCE_URL = 'https://www.data.go.kr/data/15084084/openapi.do';
const MINUTE_MS = 60_000;
const KOREA_OFFSET_MINUTES = 9 * 60;
const RAIN_INTERVAL_MINUTES = 60;
const MAX_PREVIOUS_CYCLES = 2;
const PAGE_SIZE = 1_000;
const OPERATIONS = {
  getUltraSrtNcst: { kind: 'observation', category: 'RN1', startMinute: 0, period: 60, delay: 10 },
  getUltraSrtFcst: { kind: 'forecast', category: 'RN1', startMinute: 30, period: 60, delay: 15 },
  getVilageFcst: { kind: 'forecast', category: 'PCP', startMinute: 120, period: 180, delay: 10 },
};

export const KMA_WEATHER_OPERATIONS = Object.freeze(Object.keys(OPERATIONS));

function validateSite(site) {
  const { area_id, point, grid } = site ?? {};
  if (typeof area_id !== 'string' || !area_id.trim()
    || !Number.isFinite(point?.lat) || Math.abs(point.lat) > 90
    || !Number.isFinite(point?.lon) || Math.abs(point.lon) > 180
    || !Number.isSafeInteger(grid?.nx) || grid.nx < 1 || grid.nx > 149
    || !Number.isSafeInteger(grid?.ny) || grid.ny < 1 || grid.ny > 253) {
    throw new TypeError('A confirmed KMA grid, a WGS84 point and an area_id are required.');
  }
  return { area_id, point: { lat: point.lat, lon: point.lon }, grid: { nx: grid.nx, ny: grid.ny } };
}

function requestCycle(definition, now, cyclesBack) {
  const koreanMinutes = now.getTime() / MINUTE_MS + KOREA_OFFSET_MINUTES;
  const latest = Math.floor((koreanMinutes - definition.startMinute - definition.delay) / definition.period);
  const local = new Date(((latest - cyclesBack) * definition.period + definition.startMinute) * MINUTE_MS);
  const calendar = local.toISOString();
  return {
    base_date: calendar.slice(0, 10).replaceAll('-', ''),
    base_time: calendar.slice(11, 16).replace(':', ''),
  };
}

function responseTime(date, time) {
  const dateText = String(date);
  const timeText = Number.isInteger(time) && time >= 0 ? String(time).padStart(4, '0') : String(time);
  try {
    return kstToUtc(dateText, timeText).replace('.000Z', 'Z');
  } catch {
    throw new PortalError('UPSTREAM_INVALID_RESPONSE');
  }
}

function rainfallAmount(rawValue, { kind, category }) {
  if (rawValue === null) return null;
  const value = String(rawValue).trim();
  if (/^강수\s*없음$/.test(value)) return 0;
  const numeric = /^(\d+(?:\.\d+)?)(\s*mm)?$/i.exec(value);
  if (!numeric) return null;
  const amount = Number(numeric[1]);
  if (!Number.isFinite(amount)) return null;
  if (numeric[2] || kind === 'observation' || amount === 0) return amount;
  // The guide represents positive bare forecast values below 1 or at least 30 as ranges.
  // PCP 1, 2, and 3 without a unit can also be qualitative codes.
  if (amount < 1 || amount >= 30 || (category === 'PCP' && [1, 2, 3].includes(amount))) return null;
  return amount;
}

function responseGridMatches(item, { nx, ny }) {
  return String(item.nx) === String(nx) && String(item.ny) === String(ny);
}

function makeRecord(operation, definition, site, requeryUrl, issuedAt, validAt, rawValue, collectedAt) {
  const { nx, ny } = site.grid;
  const amount = rainfallAmount(rawValue, definition);
  const revision = createHash('sha256').update(JSON.stringify([rawValue, amount, site.area_id, site.point])).digest('hex');
  return {
    record: {
      data_mode: 'live',
      source: 'kma',
      source_record_id: [operation, nx, ny, issuedAt, validAt, definition.category].join('/'),
      revision: `sha256:${revision}`,
      kind: definition.kind,
      area_id: site.area_id,
      point: site.point,
      issued_at: issuedAt,
      valid_at: validAt,
      collected_at: collectedAt,
      rain_mm: amount,
      interval_min: RAIN_INTERVAL_MINUTES,
    },
    provenance: {
      source_url: SOURCE_URL,
      requery_url: requeryUrl,
      grid_system: 'KMA_DFS',
      grid: site.grid,
      category: definition.category,
      raw_value: rawValue,
      interval_start_at: new Date(Date.parse(validAt) - RAIN_INTERVAL_MINUTES * MINUTE_MS)
        .toISOString().replace('.000Z', 'Z'),
    },
  };
}

function normalize(operation, definition, site, request, now, items) {
  const amounts = new Map();
  const targetTimes = new Set();
  let issuedAt;
  for (const item of items) {
    if (!item || !responseGridMatches(item, site.grid) || typeof item.category !== 'string' || !item.category) {
      throw new PortalError('UPSTREAM_INVALID_RESPONSE');
    }
    const baseAt = responseTime(item.baseDate, item.baseTime);
    if ((issuedAt !== undefined && issuedAt !== baseAt) || Date.parse(baseAt) > now.getTime()) {
      throw new PortalError('UPSTREAM_INVALID_RESPONSE');
    }
    issuedAt = baseAt;
    const validAt = definition.kind === 'observation' ? issuedAt : responseTime(item.fcstDate, item.fcstTime);
    if (validAt < issuedAt) throw new PortalError('UPSTREAM_INVALID_RESPONSE');
    targetTimes.add(validAt);
    if (item.category !== definition.category) continue;

    const raw = (definition.kind === 'observation' ? item.obsrValue : item.fcstValue) ?? null;
    if ((raw !== null && typeof raw !== 'string' && !Number.isFinite(raw))
      || (amounts.has(validAt) && amounts.get(validAt) !== raw)) {
      throw new PortalError('UPSTREAM_INVALID_RESPONSE');
    }
    amounts.set(validAt, raw);
  }
  const requeryUrl = new URL(`${BASE_URL}/${operation}`);
  requeryUrl.search = new URLSearchParams({
    ...request, ...site.grid, pageNo: 1, numOfRows: PAGE_SIZE, dataType: 'JSON',
  }).toString();
  const collectedAt = now.toISOString().replace('.000Z', 'Z');
  const records = [...targetTimes].sort().map((validAt) =>
    makeRecord(operation, definition, site, requeryUrl.href, issuedAt, validAt, amounts.get(validAt) ?? null, collectedAt));
  return { issuedAt, records };
}

export async function collectKmaWeather({ operation, serviceKey, site, now = new Date(), fetchImpl }) {
  if (!KMA_WEATHER_OPERATIONS.includes(operation)) throw new TypeError('Unsupported KMA weather operation.');
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) || !/^\d{4}-/.test(now.toISOString())) {
    throw new TypeError('The collection time must be a valid Date.');
  }
  const definition = OPERATIONS[operation];
  const verifiedSite = validateSite(site);
  const latestCycle = requestCycle(definition, now, 0);
  for (let cyclesBack = 0; cyclesBack <= MAX_PREVIOUS_CYCLES; cyclesBack++) {
    const requestedCycle = requestCycle(definition, now, cyclesBack);
    const response = await portalItems({
      baseUrl: BASE_URL,
      operation,
      serviceKey,
      params: { ...requestedCycle, ...verifiedSite.grid },
      pageSize: PAGE_SIZE,
      fetchImpl,
    });
    if (response.status === 'no_data' || response.items.length === 0) continue;

    const { issuedAt, records } = normalize(operation, definition, verifiedSite, requestedCycle, now, response.items);
    return {
      status: 'ok',
      operation,
      requested_cycle: requestedCycle,
      issued_at: issuedAt,
      cycles_back: cyclesBack,
      age_minutes: Math.floor((now.getTime() - Date.parse(issuedAt)) / MINUTE_MS),
      records,
    };
  }
  return {
    status: 'no_data',
    operation,
    requested_cycle: latestCycle,
    issued_at: null,
    cycles_back: null,
    age_minutes: null,
    records: [],
  };
}
