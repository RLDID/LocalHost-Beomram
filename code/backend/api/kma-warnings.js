import { createHash } from 'node:crypto';
import { kstToUtc, portalItems, PortalError } from './data-portal.js';

const BASE_URL = 'https://apis.data.go.kr/1360000/WthrWrnInfoService';
const HAZARDS = new Map([
  [1, 'strong_wind'], [2, 'heavy_rain'], [3, 'cold_wave'], [4, 'dry_weather'],
  [5, 'storm_surge'], [6, 'high_seas'], [7, 'typhoon'], [8, 'heavy_snow'],
  [9, 'yellow_dust'], [12, 'heat_wave'], [13, 'tropical_night'],
]);
const LEVELS = new Map([[0, 'advisory'], [1, 'warning'], [2, 'severe_warning']]);
const COMMANDS = new Map([
  [1, 'issue'], [2, 'clear'], [3, 'extend'], [6, 'correct'],
  [7, 'change_issue'], [8, 'change_clear'],
]);

function integer(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  return null;
}

function fieldText(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new PortalError('UPSTREAM_INVALID_RESPONSE');
  return value.trim() || null;
}

function sourceTime(value, required = false) {
  if (!required && (value == null || value === '')) return null;
  const text = String(value);
  try {
    if (!/^\d{12}$/.test(text)) throw new TypeError();
    return kstToUtc(text.slice(0, 8), text.slice(8));
  } catch {
    throw new PortalError('UPSTREAM_INVALID_RESPONSE');
  }
}

function withRevision(record) {
  const revision = createHash('sha256').update(JSON.stringify(record)).digest('hex');
  return { ...record, revision };
}

function normalizeHistory(item) {
  const code = integer(item?.warnVar);
  const level = LEVELS.get(integer(item?.warnStress));
  const command = COMMANDS.get(integer(item?.command));
  const cancel = item?.cancel == null || item.cancel === '' ? 0 : integer(item.cancel);
  const areaCode = item?.areaCode;
  const stationId = integer(item?.stnId);
  const sequence = integer(item?.tmSeq);
  if (typeof areaCode !== 'string' || !/^[A-Z]\d{7}$/.test(areaCode)
      || !HAZARDS.has(code) || !level || !command || (cancel !== 0 && cancel !== 1)) {
    throw new PortalError('UPSTREAM_INVALID_RESPONSE');
  }

  const issuedAt = sourceTime(item.tmFc, true);
  return withRevision({
    data_mode: 'live',
    source: 'kma-warning',
    source_record_id: ['getPwnCd', stationId ?? '-', issuedAt, sequence ?? '-', areaCode, code, level, command].join('/'),
    issuer: '기상청',
    kind: 'warning_event',
    area_id: areaCode,
    area_name: fieldText(item.areaName),
    station_id: stationId,
    sequence,
    hazard_code: code,
    hazard: HAZARDS.get(code),
    level,
    command,
    cancelled: cancel === 1,
    issued_at: issuedAt,
    starts_at: sourceTime(item.startTime),
    ends_at: sourceTime(item.endTime),
    all_ends_at: sourceTime(item.allEndTime),
  });
}

export async function collectKmaWarningHistory({
  serviceKey, areaCode, fromDate, toDate, warningType = 2, stationId, fetchImpl,
}) {
  if (typeof areaCode !== 'string' || !/^[A-Z]\d{7}$/.test(areaCode)
      || !HAZARDS.has(warningType)
      || !['string', 'number'].includes(typeof stationId) || !/^\d{1,5}$/.test(String(stationId))
      || typeof fromDate !== 'string' || typeof toDate !== 'string') {
    throw new PortalError('INVALID_CONFIGURATION');
  }
  try {
    if (kstToUtc(fromDate, '0000') > kstToUtc(toDate, '0000')) throw new TypeError();
  } catch {
    throw new PortalError('INVALID_CONFIGURATION');
  }
  const params = { fromTmFc: fromDate, toTmFc: toDate, areaCode, warningType, stnId: stationId };
  const { status, items } = await portalItems({
    baseUrl: BASE_URL, operation: 'getPwnCd', serviceKey, params, pageSize: 100, fetchImpl,
  });
  const revisions = new Map();
  for (const item of items) {
    if (item?.areaCode !== areaCode || integer(item.warnVar) !== warningType) continue;
    const record = normalizeHistory(item);
    revisions.set(record.revision, record);
  }
  return { status: revisions.size ? status : 'no_data', records: [...revisions.values()] };
}

export async function collectKmaWarningStatus({ serviceKey, fetchImpl }) {
  const { status, items } = await portalItems({
    baseUrl: BASE_URL, operation: 'getPwnStatus', serviceKey, params: {}, pageSize: 10, fetchImpl,
  });
  const snapshots = items.map((item) => {
    const issuedAt = sourceTime(item?.tmFc, true);
    return withRevision({
      data_mode: 'live',
      source: 'kma-warning',
      source_record_id: ['getPwnStatus', issuedAt, integer(item.tmSeq) ?? '-'].join('/'),
      issuer: '기상청',
      kind: 'warning_status',
      issued_at: issuedAt,
      effective_at: sourceTime(item.tmEf, true),
      current_text: fieldText(item.t6),
      preliminary_text: fieldText(item.t7),
      remarks: fieldText(item.other),
    });
  });
  return { status: snapshots.length ? status : 'no_data', snapshots };
}

function effectiveAt(record) {
  switch (record.command) {
    case 'clear':
    case 'change_clear':
      return record.ends_at ?? record.all_ends_at;
    case 'extend':
    case 'correct':
      return record.starts_at ?? record.issued_at;
    default:
      return record.starts_at;
  }
}

function compareEvents(a, b) {
  const timeOrder = effectiveAt(a).localeCompare(effectiveAt(b))
    || a.issued_at.localeCompare(b.issued_at);
  return timeOrder || (a.sequence ?? 0) - (b.sequence ?? 0)
    || Number(b.command === 'change_clear') - Number(a.command === 'change_clear')
    || a.source_record_id.localeCompare(b.source_record_id);
}

/**
 * Summarize only the supplied regional history. A status bulletin or verified
 * full history is still needed before exposing a current official warning.
 */
export function resolveKmaWarningHistory(records, { areaCode, warningType = 2, asOf = new Date() }) {
  const at = new Date(asOf).toISOString();
  const scoped = records.filter((r) => r.area_id === areaCode && r.hazard_code === warningType && r.issued_at <= at);
  const cancelled = new Set(scoped.filter((r) => r.cancelled).map((r) => r.source_record_id));
  const events = new Map();
  const unknown = (reason) => ({ state: 'unknown', warning: null, reason });
  for (const row of scoped) {
    if (cancelled.has(row.source_record_id)) continue;
    const prior = events.get(row.source_record_id);
    if (prior && prior.revision !== row.revision) return unknown('conflicting_revisions');
    if (!effectiveAt(row)) return unknown('missing_effective_time');
    events.set(row.source_record_id, row);
  }

  let warning = null;
  let state = 'unknown';
  for (const record of [...events.values()].sort(compareEvents)) {
    if (effectiveAt(record) > at) break;
    if (warning && record.issued_at < warning.issued_at) {
      return unknown('overlapping_announcement_times');
    }
    switch (record.command) {
      case 'issue':
      case 'change_issue':
        state = 'active';
        warning = record;
        break;
      case 'clear':
        state = 'cleared';
        warning = record;
        break;
      case 'change_clear':
        if (state === 'active' && warning.level === record.level) {
          state = 'unknown';
          warning = null;
        }
        break;
      case 'extend':
      case 'correct':
        if (state === 'cleared' || (warning && record.command === 'extend' && warning.level !== record.level)) {
          return unknown('missing_matching_issue');
        }
        if (state === 'active') warning = record;
        break;
    }
  }
  return state === 'unknown' ? unknown('insufficient_history') : { state, warning };
}
