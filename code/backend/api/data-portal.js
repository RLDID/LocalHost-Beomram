import { setTimeout as delay } from 'node:timers/promises';

const MAX_PAGES = 50;
const MAX_PAGE_SIZE = 1000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const RETRY_DELAYS_MS = [200, 400];
const MAX_RETRY_WAIT_MS = 2000;

const errorMessages = {
  INVALID_CONFIGURATION: '공공데이터포털 요청 설정이 올바르지 않습니다.',
  UPSTREAM_UNAVAILABLE: '공공데이터포털에 일시적으로 연결할 수 없습니다.',
  UPSTREAM_REJECTED: '공공데이터포털이 요청을 거부했습니다.',
  UPSTREAM_INVALID_RESPONSE: '공공데이터포털 응답을 확인할 수 없습니다.'
};

export class PortalError extends Error {
  constructor(code) {
    super(errorMessages[code]);
    this.name = 'PortalError';
    this.code = code;
  }
}

export function kstToUtc(date, time) {
  if (typeof date !== 'string' || !/^\d{8}$/.test(date) ||
      typeof time !== 'string' || !/^(?:[01]\d|2[0-3])[0-5]\d$/.test(time)) {
    throw new TypeError('KST 시각은 YYYYMMDD 및 HHMM 형식이어야 합니다.');
  }

  const clock = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:00`;
  const wallTime = Date.parse(`${clock}Z`);
  if (!Number.isFinite(wallTime) || new Date(wallTime).toISOString().slice(0, 19) !== clock) {
    throw new TypeError('유효한 KST 날짜가 필요합니다.');
  }
  return new Date(wallTime - 9 * 60 * 60 * 1000).toISOString();
}

function invalidResponse() {
  return new PortalError('UPSTREAM_INVALID_RESPONSE');
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function parseCount(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0) throw invalidResponse();
  return value;
}

function parseCode(value) {
  const code = String(value);
  if (!/^\d{1,2}$/.test(code)) throw invalidResponse();
  return code.padStart(2, '0');
}

function requestUrl(baseUrl, operation, serviceKey, params, pageSize) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new PortalError('INVALID_CONFIGURATION');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      typeof operation !== 'string' || !/^[A-Za-z][A-Za-z0-9]*$/.test(operation) ||
      typeof serviceKey !== 'string' || serviceKey.trim() === '' ||
      !positiveInteger(pageSize) || pageSize > MAX_PAGE_SIZE) {
    throw new PortalError('INVALID_CONFIGURATION');
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${operation}`;
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  url.searchParams.set('serviceKey', serviceKey);
  url.searchParams.set('dataType', 'JSON');
  url.searchParams.set('numOfRows', pageSize);
  return url;
}

function parseXmlError(text) {
  const xml = text.replace(/^<\?xml\s+[^?]*\?>\s*/, '');
  const common = /^<OpenAPI_ServiceResponse>\s*<cmmMsgHeader>([^]*?)<\/cmmMsgHeader>\s*<\/OpenAPI_ServiceResponse>$/.exec(xml);
  const standard = /^<response>\s*<header>([^]*?)<\/header>\s*(?:<body\s*\/>|<body>\s*<\/body>)?\s*<\/response>$/.exec(xml);
  const header = common?.[1] ?? standard?.[1];
  if (header === undefined) throw invalidResponse();

  const fields = header.trimEnd();
  const fieldPattern = /\s*<([A-Za-z]+)>\s*([^<]*?)\s*<\/\1>/y;
  const codeField = common ? 'returnReasonCode' : 'resultCode';
  let code;
  while (fieldPattern.lastIndex < fields.length) {
    const field = fieldPattern.exec(fields);
    if (!field) throw invalidResponse();
    if (field[1] !== codeField) continue;
    if (code !== undefined) throw invalidResponse();
    code = parseCode(field[2]);
  }
  if (code === undefined || code === '00') throw invalidResponse();
  return { code };
}

function parseResponse(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith('<')) return parseXmlError(trimmed);
  let envelope;
  try {
    envelope = JSON.parse(trimmed);
  } catch {
    throw invalidResponse();
  }
  const response = envelope?.response;
  return { code: parseCode(response?.header?.resultCode), body: response?.body };
}

async function readBody(response) {
  const reader = response.body?.getReader();
  if (!reader) throw invalidResponse();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw invalidResponse();
      try {
        text += decoder.decode(value, { stream: true });
      } catch {
        throw invalidResponse();
      }
    }
    try {
      return text + decoder.decode();
    } catch {
      throw invalidResponse();
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function retryAfterMs(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}

async function requestPage(url, fetchImpl, signal) {
  let response;
  let text;
  try {
    response = await fetchImpl(url, { redirect: 'manual', signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        return { retryAfter: retryAfterMs(response.headers.get('retry-after')) };
      }
      throw new PortalError('UPSTREAM_REJECTED');
    }
    text = await readBody(response);
  } catch (error) {
    // Never expose an upstream URL, body, or fetch error that could contain the key.
    if (error instanceof PortalError) throw error;
    return { retryAfter: 0 };
  }

  const page = parseResponse(text);
  if (['01', '02', '04', '05', '23'].includes(page.code)) {
    const retryAfter = retryAfterMs(response.headers.get('retry-after'));
    // Code 23 is a per-second limit. Give that window time to reset.
    return { retryAfter: page.code === '23' ? Math.max(1000, retryAfter) : retryAfter };
  }
  if (['22', '99'].includes(page.code)) throw new PortalError('UPSTREAM_UNAVAILABLE');
  if (page.code !== '00' && page.code !== '03') throw new PortalError('UPSTREAM_REJECTED');
  return page;
}

async function fetchPage(url, fetchImpl, timeoutMs) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ retryAfter: 0 });
      }, timeoutMs);
    });
    let page;
    try {
      page = await Promise.race([requestPage(url, fetchImpl, controller.signal), deadline]);
    } finally {
      clearTimeout(timer);
    }
    if (page.retryAfter === undefined) return page;
    if (attempt === RETRY_DELAYS_MS.length || page.retryAfter > MAX_RETRY_WAIT_MS) break;
    await delay(Math.max(RETRY_DELAYS_MS[attempt], page.retryAfter));
  }
  throw new PortalError('UPSTREAM_UNAVAILABLE');
}

function readItems(body, totalCount) {
  const container = body.items;
  if (totalCount === 0 && (container == null || container === '')) return [];
  const records = container?.item;
  if (!Array.isArray(records) || records.some(item => item === null || typeof item !== 'object' || Array.isArray(item))) {
    throw invalidResponse();
  }
  return records;
}

export async function portalItems({ baseUrl, operation, serviceKey, params = {}, pageSize = 1000,
  fetchImpl = globalThis.fetch, timeoutMs = 5000 }) {
  if (typeof fetchImpl !== 'function' || !positiveInteger(timeoutMs) || timeoutMs > 30000) {
    throw new PortalError('INVALID_CONFIGURATION');
  }
  const url = requestUrl(baseUrl, operation, serviceKey, params, pageSize);
  const items = [];
  const pages = new Set();
  let totalCount;
  let rowsPerPage;
  for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo++) {
    const pageUrl = new URL(url);
    pageUrl.searchParams.set('pageNo', pageNo);
    const { code, body } = await fetchPage(pageUrl, fetchImpl, timeoutMs);
    if (code === '03' && pageNo === 1) return { status: 'no_data', items };
    if (code === '03' || parseCount(body?.pageNo) !== pageNo) throw invalidResponse();

    const count = parseCount(body.totalCount);
    const rows = parseCount(body.numOfRows);
    if (pageNo === 1) {
      totalCount = count;
      rowsPerPage = rows;
    }
    if (count !== totalCount || rows !== rowsPerPage || rows < 1 || rows > pageSize || count > rows * MAX_PAGES) {
      throw invalidResponse();
    }
    const records = readItems(body, count);
    if (records.length !== Math.min(rows, totalCount - items.length)) throw invalidResponse();
    if (totalCount === 0) return { status: 'no_data', items };

    // Repeated complete pages indicate broken pagination even when headers advance.
    const signature = JSON.stringify(records);
    if (pages.has(signature)) throw invalidResponse();
    pages.add(signature);

    items.push(...records);
    if (items.length === totalCount) return { status: 'ok', items };
  }
  throw invalidResponse();
}
