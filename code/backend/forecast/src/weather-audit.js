import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve, win32 } from 'node:path';
import { ForecastConflictError, ForecastStorageError, ForecastValidationError } from './errors.js';
import { validateWeatherCollection } from './weather-validation.js';
import * as v from './validation.js';

function readBytes(filename) {
  try { return readFileSync(filename); }
  catch (error) { throw new ForecastStorageError(error); }
}

function parseJson(bytes, label) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new ForecastValidationError(`${label} must be valid UTF-8 JSON.`); }
}

function validateReceipt(receipt, relocated) {
  v.object(receipt, 'Weather receipt');
  v.assert(receipt.status === 'ok' || receipt.status === 'no_data', 'Unknown weather receipt status.');
  for (const name of ['record_count', 'inserted_count', 'existing_count']) {
    v.assert(Number.isSafeInteger(receipt[name]) && receipt[name] >= 0,
      'Weather receipt counts must be nonnegative integers.');
  }
  v.assert(receipt.inserted_count + receipt.existing_count === receipt.record_count,
    'Weather receipt counts are inconsistent.');
  v.assert(Array.isArray(receipt.records) && receipt.records.length === receipt.record_count,
    'Weather receipt records must cover the collection.');
  v.assert(Array.isArray(receipt.input_ids)
    && receipt.input_ids.every((id) => Number.isSafeInteger(id) && id > 0)
    && new Set(receipt.input_ids).size === receipt.input_ids.length,
  'Weather receipt input_ids must contain unique positive integer IDs.');
  const seen = new Set();
  let inserted = 0;
  receipt.records.forEach((entry, index) => {
    v.object(entry, 'Weather receipt record');
    v.assert(entry.record_index === index && Number.isSafeInteger(entry.input_id) && entry.input_id > 0
      && typeof entry.inserted === 'boolean', 'Weather receipt record mapping is invalid.');
    v.assert(!seen.has(entry.input_id) || !entry.inserted,
      'Repeated weather receipt input IDs cannot be inserted again.');
    seen.add(entry.input_id);
    if (entry.inserted) inserted += 1;
  });
  v.assert(v.canonical([...seen]) === v.canonical(receipt.input_ids)
    && inserted === receipt.inserted_count, 'Weather receipt mappings and counts are inconsistent.');
  v.assert(receipt.status === 'no_data' ? receipt.record_count === 0 : receipt.record_count > 0,
    'Weather receipt status and record count are inconsistent.');
  v.assert(Array.isArray(receipt.input_artifacts) && receipt.input_artifacts.length === 1,
    'Weather receipt requires exactly one source artifact.');
  const artifact = v.object(receipt.input_artifacts[0], 'Weather source artifact');
  v.assert(typeof artifact.source === 'string' && (isAbsolute(artifact.source) || (relocated && win32.isAbsolute(artifact.source)))
    && typeof artifact.sha256 === 'string' && /^[a-f0-9]{64}$/.test(artifact.sha256),
  'Weather source artifact requires an absolute path and SHA-256.');
  return artifact;
}

// Match ingestRain's projection, including UTC normalization and removal of
// producer-only properties. Weather collections always supply source_record_id.
function normalizedRecord(record) {
  v.object(record, 'Weather DB record');
  const normalized = {
    data_mode: v.mode(record.data_mode), source: v.text(record.source, 'source'),
    revision: v.text(record.revision, 'revision'), kind: record.kind,
    area_id: v.text(record.area_id, 'area_id'), point: v.point(record.point),
    issued_at: v.timestamp(record.issued_at, 'issued_at'), valid_at: v.timestamp(record.valid_at, 'valid_at'),
    collected_at: v.timestamp(record.collected_at, 'collected_at'),
    rain_mm: record.rain_mm === null ? null : v.number(record.rain_mm, 'rain_mm', 0),
    interval_min: v.number(record.interval_min, 'interval_min', Number.MIN_VALUE),
    source_record_id: v.text(record.source_record_id, 'source_record_id'),
  };
  v.assert(['forecast', 'observation'].includes(normalized.kind), 'Unknown weather DB record kind.');
  return normalized;
}

/** Check a saved import receipt against its source bytes and existing DB inputs.
 * This verifies local consistency, not source authenticity or flood predictions.
 */
export function auditWeatherImport(store, { receiptPath, relocatedArchiveDirectory }) {
  v.text(receiptPath, 'receiptPath');
  const receipt = parseJson(readBytes(receiptPath), 'Weather receipt');
  const raw = receipt?.input_artifacts?.[0];
  const resolved = relocatedArchiveDirectory === undefined && raw
    ? store.resolveSourcePath?.(raw.sha256, raw.source) : undefined;
  const artifact = validateReceipt(receipt, relocatedArchiveDirectory !== undefined
    || (resolved !== undefined && resolved !== raw.source));
  const source = relocatedArchiveDirectory === undefined
    ? (resolved ?? artifact.source) : join(resolve(v.text(relocatedArchiveDirectory, 'relocatedArchiveDirectory')), `${artifact.sha256}.json`);
  const bytes = readBytes(source);
  if (createHash('sha256').update(bytes).digest('hex') !== artifact.sha256) {
    throw new ForecastConflictError('Weather source bytes differ from the receipt SHA-256.');
  }
  const collection = parseJson(bytes, 'Weather collection');
  const entries = validateWeatherCollection(collection);
  if (collection.status !== receipt.status || entries.length !== receipt.record_count) {
    throw new ForecastConflictError('Weather receipt does not describe the archived collection.');
  }
  let retainedCollectionTimeCount = 0;
  const records = entries.map((entry, index) => {
    const expected = normalizedRecord(entry.record);
    let stored;
    try { stored = store.readInput(receipt.records[index].input_id); }
    catch (error) {
      if (error instanceof ForecastStorageError) throw error;
      throw new ForecastStorageError(error);
    }
    let actual;
    try { actual = normalizedRecord(stored); }
    catch { throw new ForecastConflictError('Weather receipt references a missing or invalid DB input.'); }
    const { collected_at: expectedCollection, ...expectedContent } = expected;
    const { collected_at: actualCollection, ...actualContent } = actual;
    if (v.canonical(actualContent) !== v.canonical(expectedContent)) {
      throw new ForecastConflictError('Weather source record differs from its mapped DB input.');
    }
    // Idempotent imports retain the DB's first collection timestamp. The source
    // archive still records the timestamp of this particular collection.
    if (expectedCollection !== actualCollection) retainedCollectionTimeCount += 1;
    return expected;
  });
  const targetTimes = records.map((record) => record.valid_at)
    .sort((left, right) => Date.parse(left) - Date.parse(right));
  const first = records[0];
  return {
    status: 'verified', collection_status: collection.status, operation: collection.operation,
    requested_cycle: { base_date: collection.requested_cycle.base_date, base_time: collection.requested_cycle.base_time },
    issued_at: first ? v.timestamp(collection.issued_at) : null,
    collected_at: first?.collected_at ?? null,
    valid_from: targetTimes[0] ?? null, valid_to: targetTimes.at(-1) ?? null,
    site: first ? { area_id: first.area_id, point: first.point,
      grid: { nx: entries[0].provenance.grid.nx, ny: entries[0].provenance.grid.ny } } : null,
    record_count: records.length,
    zero_count: records.filter((record) => record.rain_mm === 0).length,
    positive_count: records.filter((record) => record.rain_mm !== null && record.rain_mm > 0).length,
    missing_count: records.filter((record) => record.rain_mm === null).length,
    input_ids: [...receipt.input_ids], input_artifacts: [{ source, sha256: artifact.sha256 }],
    retained_collection_time_count: retainedCollectionTimeCount,
  };
}
