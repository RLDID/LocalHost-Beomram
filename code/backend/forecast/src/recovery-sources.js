import { dirname, join } from 'node:path';
import { ForecastConflictError } from './errors.js';
import { canonical, frame } from './validation.js';

export function hasRecoveryTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
}

/** Bundles keep historical paths and resolve only hashes explicitly packed beside this DB. */
export function resolveBundledSource(db, databasePath) {
  if (!hasRecoveryTable(db, 'bundled_sources')) return (_sha256, originalPath) => originalPath;
  const file = databasePath ?? db.prepare('PRAGMA database_list').all().find(row => row.name === 'main').file;
  const bundled = db.prepare('SELECT 1 FROM bundled_sources WHERE sha256=?');
  return (sha256, originalPath) => /^[a-f0-9]{64}$/.test(sha256) && bundled.get(sha256)
    ? join(dirname(file), 'collections', sha256 + '.json') : originalPath;
}

/** Require the archived model to reproduce the point and every published frame of this run. */
export function verifyPublishedDepth(db, { input, definition, location, frames }, inputId) {
  const row = db.prepare(`SELECT r.state,r.definition_json,n.payload_json,l.definition_json AS site
    FROM runs r JOIN run_inputs i ON i.run_id=r.run_id JOIN normalized_inputs n ON n.id=i.input_id
    JOIN locations l ON l.location_id=? AND l.data_mode=r.data_mode
    WHERE r.run_id=? AND i.input_id=? AND r.data_mode='live'`).get(location.location_id, definition.run_id, inputId);
  const site = row && JSON.parse(row.site);
  if (row?.state !== 'published' || row.payload_json !== canonical(input)
      || row.definition_json !== canonical({ ...definition, input_ids: [inputId] })
      || site?.location_id !== location.location_id || site.data_mode !== location.data_mode
      || canonical(site.point) !== canonical(location.point)) {
    throw new ForecastConflictError('Depth file differs from its stored input, run or target.');
  }
  const times = new Map(frames.map(item => [item.valid_at, item]));
  const declared = db.prepare('SELECT count(*) AS n FROM expected_frames WHERE run_id=?').get(definition.run_id).n;
  const saved = db.prepare(`SELECT f.location_id,f.valid_at,f.frame_json,e.data_mode
    FROM frames f LEFT JOIN expected_frames e
    ON e.run_id=f.run_id AND e.location_id=f.location_id AND e.valid_at=f.valid_at
    WHERE f.run_id=?`).all(definition.run_id);
  if (declared !== times.size || saved.length !== times.size || saved.some(record => {
    const expected = times.get(record.valid_at);
    return record.location_id !== location.location_id || record.data_mode !== 'live' || !expected
      || canonical(JSON.parse(record.frame_json)) !== canonical(frame(expected));
  })) {
    throw new ForecastConflictError('Published depth frames differ from the original modeled grid.');
  }
}
