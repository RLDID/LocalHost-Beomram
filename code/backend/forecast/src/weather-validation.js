import * as v from './validation.js';

const SOURCE_URL = 'https://www.data.go.kr/data/15084084/openapi.do';
const REQUERY_ORIGIN = 'https://apis.data.go.kr';
const REQUERY_PATH = '/1360000/VilageFcstInfoService_2.0/';
const OPERATIONS = {
  getUltraSrtNcst: { kind: 'observation', category: 'RN1' },
  getUltraSrtFcst: { kind: 'forecast', category: 'RN1' },
  getVilageFcst: { kind: 'forecast', category: 'PCP' },
};
const REQUERY_PARAMETERS = ['base_date', 'base_time', 'nx', 'ny', 'pageNo', 'numOfRows', 'dataType'];

function validateCycle(value) {
  v.object(value, 'requested_cycle');
  v.assert(typeof value.base_date === 'string' && /^\d{8}$/.test(value.base_date)
    && typeof value.base_time === 'string' && /^(?:[01]\d|2[0-3])[0-5]\d$/.test(value.base_time),
  'requested_cycle requires a KST YYYYMMDD date and HHMM time.');
  const { base_date: date, base_time: time } = value;
  // Validate the calendar without equating the requested cycle to the returned
  // release. The collector deliberately preserves the provider's actual release.
  v.timestamp(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${time.slice(0, 2)}:${time.slice(2)}:00Z`,
    'requested_cycle calendar');
}

function validateRequery(value, operation, cycle, grid) {
  v.text(value, 'provenance.requery_url');
  let url;
  try { url = new URL(value); }
  catch { v.assert(false, 'provenance.requery_url must be a credential-free KMA weather URL.'); }
  v.assert(url.origin === REQUERY_ORIGIN && url.pathname === `${REQUERY_PATH}${operation}`
    && !url.username && !url.password && !url.hash,
  'provenance.requery_url must be a credential-free KMA weather URL.');
  // An allowlist also rejects serviceKey and other accidental credentials. Never
  // include the supplied URL or parameter values in validation errors.
  const names = [...url.searchParams.keys()];
  v.assert(names.length === REQUERY_PARAMETERS.length
    && REQUERY_PARAMETERS.every((name) => url.searchParams.getAll(name).length === 1),
  'provenance.requery_url contains unsupported or duplicate query parameters.');
  v.assert(url.searchParams.get('base_date') === cycle.base_date
    && url.searchParams.get('base_time') === cycle.base_time
    && url.searchParams.get('nx') === String(grid.nx)
    && url.searchParams.get('ny') === String(grid.ny)
    && url.searchParams.get('pageNo') === '1'
    && url.searchParams.get('numOfRows') === '1000'
    && url.searchParams.get('dataType') === 'JSON',
  'provenance.requery_url must match the collection request and grid.');
}

function validateIdentity(record, operation, grid, issuedAt, validAt, category) {
  const parts = v.text(record.source_record_id, 'source_record_id').split('/');
  v.assert(parts.length === 6 && parts[0] === operation
    && parts[1] === String(grid.nx) && parts[2] === String(grid.ny) && parts[5] === category,
  'source_record_id must match the KMA operation, grid and category.');
  v.assert(v.timestamp(parts[3], 'source_record_id release') === issuedAt
    && v.timestamp(parts[4], 'source_record_id target') === validAt,
  'source_record_id must match the record release and target times.');
}

/** Validate the existing weather collector envelope without rewriting its data. */
export function validateWeatherCollection(collection) {
  v.object(collection, 'weather collection');
  v.assert(typeof collection.operation === 'string' && Object.hasOwn(OPERATIONS, collection.operation),
    'Unsupported weather collection operation.');
  const definition = OPERATIONS[collection.operation];
  validateCycle(collection.requested_cycle);
  v.assert(Array.isArray(collection.records), 'weather collection records must be an array.');
  v.assert(collection.status === 'ok' || collection.status === 'no_data', 'Unknown weather collection status.');
  if (collection.status === 'no_data') {
    v.assert(collection.records.length === 0 && collection.issued_at === null
      && collection.cycles_back === null && collection.age_minutes === null,
    'no_data requires empty records and null release metadata.');
    return collection.records;
  }
  v.assert(collection.records.length > 0, 'An ok weather collection requires records.');
  const issuedAt = v.timestamp(collection.issued_at, 'weather collection issued_at');
  v.assert(Number.isSafeInteger(collection.cycles_back) && collection.cycles_back >= 0,
    'cycles_back must be a nonnegative integer.');
  v.assert(Number.isSafeInteger(collection.age_minutes) && collection.age_minutes >= 0,
    'age_minutes must be a nonnegative integer.');

  let collectionSite;
  let collectedAt;
  for (const entry of collection.records) {
    v.object(entry, 'weather collection entry');
    const record = v.object(entry.record, 'weather record');
    const provenance = v.object(entry.provenance, 'weather provenance');
    v.assert(record.data_mode === 'live' && record.source === 'kma', 'Weather records must be live KMA data.');
    v.assert(record.kind === definition.kind, 'Weather record kind must match the operation.');
    v.text(record.revision, 'revision');
    v.text(record.area_id, 'area_id');
    const point = v.point(record.point);
    v.assert(record.interval_min === 60, 'KMA weather records require a 60-minute rainfall interval.');
    if (record.rain_mm !== null) v.number(record.rain_mm, 'rain_mm', 0);
    const recordIssuedAt = v.timestamp(record.issued_at, 'record.issued_at');
    const validAt = v.timestamp(record.valid_at, 'record.valid_at');
    const recordCollectedAt = v.timestamp(record.collected_at, 'record.collected_at');
    v.assert(recordIssuedAt === issuedAt, 'Weather record release must match the collection release.');
    v.assert(Date.parse(validAt) >= Date.parse(issuedAt)
      && (definition.kind !== 'observation' || validAt === issuedAt),
    'Weather target time is inconsistent with its release or observation kind.');
    v.assert(Math.floor((Date.parse(recordCollectedAt) - Date.parse(issuedAt)) / 60_000) === collection.age_minutes,
      'Weather collection age must match the release and collection times.');
    collectedAt ??= recordCollectedAt;
    v.assert(recordCollectedAt === collectedAt, 'All weather records must share the collection time.');

    v.assert(provenance.source_url === SOURCE_URL, 'Weather provenance requires the official source URL.');
    v.assert(provenance.grid_system === 'KMA_DFS', 'Weather provenance requires the KMA_DFS grid.');
    const grid = v.object(provenance.grid, 'provenance.grid');
    v.assert(Number.isSafeInteger(grid.nx) && grid.nx >= 1 && grid.nx <= 149
      && Number.isSafeInteger(grid.ny) && grid.ny >= 1 && grid.ny <= 253,
    'Weather provenance grid is outside the supported KMA range.');
    const site = v.canonical({ area_id: record.area_id, point, grid: { nx: grid.nx, ny: grid.ny } });
    collectionSite ??= site;
    v.assert(site === collectionSite, 'All weather records must share one area, point and grid.');
    v.assert(provenance.category === definition.category, 'Weather provenance category must match the operation.');
    v.assert(provenance.raw_value === null || typeof provenance.raw_value === 'string'
      || (typeof provenance.raw_value === 'number' && Number.isFinite(provenance.raw_value)),
    'Weather raw_value must be a string, finite number or null.');
    v.assert(Date.parse(v.timestamp(provenance.interval_start_at, 'provenance.interval_start_at'))
      === Date.parse(validAt) - 60 * 60_000,
    'Weather provenance must describe the 60-minute interval ending at valid_at.');
    validateRequery(provenance.requery_url, collection.operation, collection.requested_cycle, grid);
    validateIdentity(record, collection.operation, grid, issuedAt, validAt, definition.category);
  }
  return collection.records;
}
