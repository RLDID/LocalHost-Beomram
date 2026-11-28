import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { archiveCollection } from './source-archive.js';
import { resolveBundledSource } from './recovery-sources.js';
import { assert, canonical, object, text, timestamp } from './validation.js';
import { ForecastValidationError } from './errors.js';

function count(value, label) {
  assert(typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)), `Invalid ${label}.`);
  const number = Number(value);
  assert(Number.isSafeInteger(number) && number >= 0, `Invalid ${label}.`);
  return number;
}

function observationTime(value) {
  assert(typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?$/.test(value),
    'obsrTime must be a provider observation timestamp.');
  // Validate the calendar without assigning a timezone to the stored provider text.
  timestamp(value.replace(' ', 'T') + (value.length === 16 ? ':00Z' : 'Z'), 'obsrTime');
  return value;
}

export function parseRoadPage(content) {
  let page;
  try { page = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)); }
  catch { throw new ForecastValidationError('Road observations must be a UTF-8 JSON response.'); }
  assert(page?.response?.header?.resultCode === '00', 'Road provider did not return a successful response (00).');
  const body = object(page.response.body, 'response.body');
  const total = count(body.totalCount, 'totalCount');
  const pageSize = count(body.numOfRows, 'numOfRows');
  const pageNo = count(body.pageNo, 'pageNo');
  assert(pageNo >= 1 && pageSize >= 1, 'pageNo and numOfRows must be positive.');
  const offset = (pageNo - 1) * pageSize;
  assert(Number.isSafeInteger(offset) && (total === 0 ? pageNo === 1 : offset < total),
    'Road response page is outside totalCount.');
  const expected = Math.min(pageSize, total - offset);
  let rows = [];
  if (body.items != null && body.items !== '') {
    if (Array.isArray(body.items)) {
      assert(body.items.length === 0, 'Nonempty items must use the provider item wrapper.');
    } else {
      const items = object(body.items, 'items');
      assert(Object.hasOwn(items, 'item') || !Object.keys(items).length, 'Missing road item wrapper.');
      if (items.item != null && items.item !== '') rows = Array.isArray(items.item) ? items.item : [items.item];
    }
  }
  assert(rows.length === expected, 'Road observation row count does not match the declared page.');
  for (const row of rows) {
    object(row, 'road observation');
    text(row.siteCode, 'siteCode');
    observationTime(row.obsrTime);
    for (const field of ['siteName', 'fludLevel', 'sttus', 'sttusNm', 'alertLevel3', 'alertLevel3Nm', 'alertLevel4', 'alertLevel4Nm']) {
      const value = row[field];
      assert(value == null || typeof value === 'string' || Number.isFinite(value), `Invalid road observation ${field}.`);
    }
  }
  return { rows, page: { page_no: pageNo, page_size: pageSize, total_count: total,
    coverage: rows.length === total ? 'complete' : 'partial' } };
}

/** Preserve the supplied provider response bytes before publishing their SQLite references. */
export function prepareRoadCapture({ inputPath, archiveDirectory, collectedAt }) {
  text(inputPath, 'inputPath');
  text(archiveDirectory, 'archiveDirectory');
  const collected = new Date(timestamp(collectedAt, 'collectedAt')).toISOString();
  const content = readFileSync(inputPath);
  const page = parseRoadPage(content);
  const artifact = archiveCollection(content, archiveDirectory);
  return { ...page, artifact, collected };
}

export function saveRoadCapture(db, { rows, page, artifact, collected }) {
  // These optional tables keep v1 forecast, rainfall and read-only users compatible with old databases.
  db.exec(`
    CREATE TABLE IF NOT EXISTS road_captures (
      id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, source TEXT NOT NULL, collected_at TEXT NOT NULL,
      record_count INTEGER NOT NULL, UNIQUE (sha256, collected_at, source)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS road_observations (
      id INTEGER PRIMARY KEY, site_code TEXT NOT NULL, observed_at TEXT NOT NULL, revision TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)), UNIQUE (site_code, observed_at, revision)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS road_capture_rows (
      capture_id INTEGER NOT NULL REFERENCES road_captures(id), row_index INTEGER NOT NULL,
      observation_id INTEGER NOT NULL REFERENCES road_observations(id), PRIMARY KEY (capture_id, row_index)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS road_capture_observation ON road_capture_rows(observation_id);`);
  db.prepare(`INSERT INTO road_captures (sha256, source, collected_at, record_count) VALUES (?,?,?,?)
    ON CONFLICT (sha256, collected_at, source) DO NOTHING`).run(artifact.sha256, artifact.source, collected, rows.length);
  const captureId = db.prepare('SELECT id FROM road_captures WHERE sha256=? AND collected_at=? AND source=?')
    .get(artifact.sha256, collected, artifact.source).id;
  const insert = db.prepare(`INSERT INTO road_observations (site_code,observed_at,revision,payload_json)
    VALUES (?,?,?,?) ON CONFLICT (site_code,observed_at,revision) DO NOTHING`);
  const find = db.prepare('SELECT id FROM road_observations WHERE site_code=? AND observed_at=? AND revision=?');
  const attach = db.prepare(`INSERT INTO road_capture_rows (capture_id,row_index,observation_id) VALUES (?,?,?)
    ON CONFLICT (capture_id,row_index) DO NOTHING`);
  let inserted = 0;
  for (const [index, row] of rows.entries()) {
    const json = canonical(row);
    const revision = createHash('sha256').update(json).digest('hex');
    inserted += Number(insert.run(row.siteCode, row.obsrTime, revision, json).changes);
    const id = find.get(row.siteCode, row.obsrTime, revision).id;
    attach.run(captureId, index, id);
  }
  const status = page.coverage === 'partial' ? 'partial' : (rows.length ? 'ok' : 'no_data');
  return { status, page, capture_id: captureId, collected_at: collected,
    record_count: rows.length, inserted_count: inserted, existing_count: rows.length - inserted, input_artifacts: [artifact] };
}

export function queryRoadObservations(db, siteCode, observedAt) {
  text(siteCode, 'siteCode');
  observationTime(observedAt);
  const revisions = new Map();
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='road_observations'").get()) {
    const resolveSource = resolveBundledSource(db);
    const rows = db.prepare(`SELECT o.id, o.revision, o.payload_json, c.sha256, c.source, c.collected_at, r.row_index
      FROM road_observations o JOIN road_capture_rows r ON o.id=r.observation_id JOIN road_captures c ON c.id=r.capture_id
      WHERE o.site_code=? AND o.observed_at=? ORDER BY c.collected_at,c.id,r.row_index`).all(siteCode, observedAt);
    for (const row of rows) {
      if (!revisions.has(row.id)) {
        revisions.set(row.id, { revision: row.revision, observation: JSON.parse(row.payload_json), evidence: [] });
      }
      const source = resolveSource(row.sha256, row.source);
      revisions.get(row.id).evidence.push({ sha256: row.sha256, source,
        ...(source !== row.source && { original_source: row.source }),
        collected_at: row.collected_at, row_index: row.row_index });
    }
  }
  return { status: revisions.size ? 'ok' : 'no_data', site_code: siteCode, observed_at: observedAt,
    revisions: [...revisions.values()] };
}
