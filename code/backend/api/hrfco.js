import { createHash } from 'node:crypto';
import { kstToUtc } from './data-portal.js';

const BASE_URL = 'https://api.hrfco.go.kr';
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_XML_DEPTH = 8;
const XML_NAME = '[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?';
const XML_ATTRIBUTE = "\\s+" + XML_NAME + "\\s*=\\s*(?:\"[^\"<]*\"|'[^'<]*')";
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const ERROR_MESSAGES = {
  INVALID_CONFIGURATION: '홍수통제소 요청 설정이 올바르지 않습니다.',
  UPSTREAM_UNAVAILABLE: '홍수통제소에 일시적으로 연결할 수 없습니다.',
  UPSTREAM_REJECTED: '홍수통제소가 요청을 거부했습니다.',
  UPSTREAM_INVALID_RESPONSE: '홍수통제소 응답을 확인할 수 없습니다.',
};

class HrfcoError extends Error {
  constructor(code) {
    super(ERROR_MESSAGES[code]);
    this.name = 'HrfcoError';
    this.code = code;
  }
}

function invalidResponse() {
  return new HrfcoError('UPSTREAM_INVALID_RESPONSE');
}

function decodeText(value) {
  return value.replace(/&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[\da-fA-F]{1,6});|&/g, (reference) => {
    if (reference === '&') throw invalidResponse();
    const entity = reference.slice(1, -1);
    if (Object.hasOwn(ENTITY, entity)) return ENTITY[entity];
    const codePoint = entity.startsWith('#x') ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    const valid = [9, 10, 13].includes(codePoint)
      || (codePoint >= 32 && codePoint <= 0xD7FF)
      || (codePoint >= 0xE000 && codePoint <= 0xFFFD)
      || (codePoint >= 0x10000 && codePoint <= 0x10FFFF);
    if (!valid) throw invalidResponse();
    return String.fromCodePoint(codePoint);
  });
}

// The provider format is shallow XML with scalar fields. This grammar does
// not accept DTDs, document entities or arbitrary processing instructions.
function parseXml(text) {
  const xml = text.trim().replace(/^<\?xml\s+[^?<>]*\?>\s*/, '');
  const tag = new RegExp('<(/?)(' + XML_NAME + ')((?:' + XML_ATTRIBUTE + ')*)\\s*(/?)>|([^<]+)', 'y');
  const stack = [{ children: [], text: '' }];
  while (tag.lastIndex < xml.length) {
    const token = tag.exec(xml);
    if (!token) throw invalidResponse();
    const [, close, name, attributes, empty, textNode] = token;
    const parent = stack.at(-1);
    if (textNode !== undefined) {
      if (textNode.includes(']]>') || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(textNode)) throw invalidResponse();
      parent.text += decodeText(textNode);
    } else if (close) {
      if (attributes || empty || parent.name !== name) throw invalidResponse();
      stack.pop();
    } else {
      if (stack.length > MAX_XML_DEPTH) throw invalidResponse();
      const node = { name, key: name.split(':').at(-1).toLowerCase(), children: [], text: '' };
      parent.children.push(node);
      if (!empty) stack.push(node);
    }
  }
  const [document] = stack;
  if (stack.length !== 1 || document.children.length !== 1 || document.text.trim()) throw invalidResponse();
  return document.children[0];
}

function fields(node) {
  if (node.text.trim()) throw invalidResponse();
  const values = Object.create(null);
  for (const field of node.children) {
    if (field.children.length || Object.hasOwn(values, field.key)) throw invalidResponse();
    values[field.key] = field.text.trim() || null;
  }
  return values;
}

function xmlRows(root, identity) {
  if (root.key === 'info' && root.children.some((child) => child.key === 'code')) {
    const info = fields(root);
    if (info.code === '990') return { status: 'no_data', reason: 'provider_990', rows: [] };
    if (info.code === '940') throw new HrfcoError('UPSTREAM_REJECTED');
    throw invalidResponse();
  }

  // Atom links are metadata and may contain the credential-bearing request URL.
  const containers = new Set(['entities', 'list', 'content', 'contents', 'items', 'response']);
  const collectRows = (node) => {
    if (node.children.some((child) => child.key === identity)) return [fields(node)];
    if (node.text.trim() || !containers.has(node.key)) {
      throw invalidResponse();
    }
    const children = node === root && node.key === 'entities'
      ? node.children.filter(child => child.name !== 'atom:link' || child.children.length || child.text.trim())
      : node.children;
    return children.flatMap(collectRows);
  };
  const rows = collectRows(root);
  if (!rows.length) return { status: 'no_data', reason: 'empty_response', rows };
  return { status: 'ok', rows };
}

async function readXml(response) {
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
      return parseXml(text + decoder.decode());
    } catch {
      throw invalidResponse();
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function requestRows(serviceKey, path, identity, fetchImpl) {
  if (typeof serviceKey !== 'string' || !/^[\x21-\x7e]{1,300}$/.test(serviceKey)
      || serviceKey === '.' || serviceKey === '..' || typeof fetchImpl !== 'function') {
    throw new HrfcoError('INVALID_CONFIGURATION');
  }
  const url = new URL('/' + encodeURIComponent(serviceKey) + '/' + path, BASE_URL);
  try {
    const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const transient = response.status === 408 || response.status === 429 || response.status >= 500;
      throw new HrfcoError(transient ? 'UPSTREAM_UNAVAILABLE' : 'UPSTREAM_REJECTED');
    }
    return xmlRows(await readXml(response), identity);
  } catch (error) {
    // HTTP client errors may include the raw path and its authentication key.
    if (error instanceof HrfcoError) throw error;
    throw new HrfcoError('UPSTREAM_UNAVAILABLE');
  }
}

function sourceTime(value, required = false) {
  if (!value && !required) return null;
  if (!value || !/^\d{12}$/.test(value)) throw invalidResponse();
  try {
    return kstToUtc(value.slice(0, 8), value.slice(8));
  } catch {
    throw invalidResponse();
  }
}

function sourceNumber(value) {
  if (value == null) return null;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value))) {
    throw invalidResponse();
  }
  return Number(value);
}

function revision(record) {
  const hash = createHash('sha256').update(JSON.stringify(record)).digest('hex');
  return { ...record, revision: hash };
}

function results(result, normalize) {
  const records = result.rows.map(normalize);
  const revisions = new Map(records.map((record) => [record.revision, record]));
  const output = { status: result.status, records: [...revisions.values()] };
  if (result.reason) output.reason = result.reason;
  return output;
}

export async function collectRiverLevels({ serviceKey, stationCode, fetchImpl = fetch }) {
  if (typeof stationCode !== 'string' || !/^\d{7}$/.test(stationCode)) {
    throw new HrfcoError('INVALID_CONFIGURATION');
  }
  const response = await requestRows(serviceKey, 'waterlevel/list/10M/' + stationCode + '.xml', 'wlobscd', fetchImpl);
  return results(response, (row) => {
    if (row.wlobscd !== stationCode) throw invalidResponse();
    const validAt = sourceTime(row.ymdhm, true);
    return revision({
      data_mode: 'live',
      source: 'hrfco',
      source_record_id: ['waterlevel', row.wlobscd, validAt].join('/'),
      kind: 'river_level_observation',
      station_code: row.wlobscd,
      valid_at: validAt,
      river_level: sourceNumber(row.wl),
      river_flow: sourceNumber(row.fw),
    });
  });
}

export async function collectFloodNotices({ serviceKey, date, fetchImpl = fetch }) {
  if (date !== undefined) {
    try {
      kstToUtc(date, '0000');
    } catch {
      throw new HrfcoError('INVALID_CONFIGURATION');
    }
  }
  const path = date === undefined ? 'fldfct/list.xml' : 'fldfct/list/' + date + '.xml';
  const response = await requestRows(serviceKey, path, 'ancdt', fetchImpl);
  return results(response, (row) => {
    const issuedAt = sourceTime(row.ancdt, true);
    if (!row.ancnm || !row.kind || !row.no) throw invalidResponse();
    const level = /홍수\s*(주의보|경보)/.exec(row.kind)?.[1];
    const action = /해제|변경|발령/.exec(row.kind)?.[0];
    return revision({
      data_mode: 'live',
      source: 'hrfco',
      source_record_id: JSON.stringify(['fldfct', row.ancnm, issuedAt, row.no, row.sttnm, row.kind]),
      kind: 'river_flood_notice',
      issuer: row.ancnm,
      provider_notice_kind: row.kind,
      level: { 주의보: 'advisory', 경보: 'warning' }[level] ?? null,
      action: { 해제: 'clear', 변경: 'change', 발령: 'issue' }[action] ?? null,
      notice_number: row.no,
      station_name: row.obsnm ?? null,
      station_code: row.sttnm ?? null,
      river_name: row.rvrnm ?? null,
      warning_area: row.wrnaranm ?? null,
      warning_river: row.wrnrvrnm ?? null,
      issued_at: issuedAt,
      forecast_at: sourceTime(row.fctdt),
      forecast_height: sourceNumber(row.fcthgt),
      forecast_sea_level: sourceNumber(row.fctsealvl),
      observed_at: sourceTime(row.sttcurdt),
      observed_height: sourceNumber(row.sttcurhgt),
      observed_sea_level: sourceNumber(row.sttcursealvl),
      station_forecast_at: sourceTime(row.sttfctdt),
      station_forecast_height: sourceNumber(row.sttfcthgt),
      station_forecast_sea_level: sourceNumber(row.sttfctsealvl),
    });
  });
}
