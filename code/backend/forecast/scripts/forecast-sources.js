import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { prepareModeledDepth } from '../src/live-depth.js';
import { parseRoadPage } from '../src/road-observations.js';
import { hasRecoveryTable, verifyPublishedDepth } from '../src/recovery-sources.js';
import { canonical } from '../src/validation.js';

export function sourceInventory(db) {
  const roadTables = ['road_captures', 'road_observations', 'road_capture_rows'].filter(name => hasRecoveryTable(db, name));
  if (roadTables.length && roadTables.length !== 3) throw new Error('Incomplete road capture schema.');
  const roads = roadTables.length
    ? db.prepare('SELECT id, sha256, source, record_count FROM road_captures ORDER BY id').all() : [];
  const depths = hasRecoveryTable(db, 'modeled_depth_files')
    ? db.prepare('SELECT run_id, input_id, sha256, source FROM modeled_depth_files ORDER BY run_id,input_id,sha256').all() : [];
  const modeled = db.prepare(`SELECT r.run_id, i.id AS input_id FROM normalized_inputs i
    LEFT JOIN run_inputs r ON r.input_id=i.id WHERE json_extract(i.payload_json,'$.kind')='modeled_depth_grid'
    ORDER BY r.run_id,i.id`).all();
  const identified = new Set(depths.map(row => JSON.stringify([row.run_id, row.input_id])));
  const unlinkedDepthRuns = modeled.filter(row => !identified.has(JSON.stringify([row.run_id, row.input_id])));
  return { roads, depths, unlinkedDepthRuns };
}

export function setBundledSources(db, hashes) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('CREATE TABLE IF NOT EXISTS bundled_sources (sha256 TEXT PRIMARY KEY) STRICT; DELETE FROM bundled_sources;');
    const insert = db.prepare('INSERT INTO bundled_sources (sha256) VALUES (?)');
    for (const sha256 of hashes) insert.run(sha256);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function verifyRoadRows(db, roads, archivePath) {
  if (!roads.length) return;
  const records = db.prepare(`SELECT r.row_index, o.site_code, o.observed_at, o.revision, o.payload_json
    FROM road_capture_rows r JOIN road_observations o ON r.observation_id=o.id
    WHERE r.capture_id=? ORDER BY r.row_index`);
  for (const capture of roads) {
    const { rows } = parseRoadPage(readFileSync(archivePath(capture.sha256)));
    const stored = records.all(capture.id);
    if (stored.length !== rows.length || rows.length !== capture.record_count) throw new Error('Road capture row count mismatch.');
    rows.forEach((row, index) => {
      const record = stored[index];
      const json = canonical(row);
      if (record.row_index !== index || record.site_code !== row.siteCode || record.observed_at !== row.obsrTime
          || record.payload_json !== json || record.revision !== createHash('sha256').update(json).digest('hex')) {
        throw new Error('Road capture row differs from its archived response.');
      }
    });
  }
}

function verifyDepthFiles(db, depths, archivePath) {
  for (const row of depths) {
    const content = readFileSync(archivePath(row.sha256));
    const prepared = prepareModeledDepth(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)));
    if (row.run_id !== prepared.definition.run_id) throw new Error('Depth file differs from its linked run.');
    verifyPublishedDepth(db, prepared, row.input_id);
  }
}

export function verifySources(db, manifest, archivePath) {
  const { roads, depths, unlinkedDepthRuns } = sourceInventory(db);
  if (canonical(unlinkedDepthRuns) !== canonical(manifest.unlinked_depth_runs ?? [])) {
    throw new Error('Unlinked depth evidence differs from the snapshot.');
  }
  const expected = new Set([...roads, ...depths].map(row => row.sha256));
  for (const receipt of manifest.receipts) expected.add(receipt.source_sha256);
  const stored = db.prepare('SELECT sha256 FROM bundled_sources ORDER BY sha256').all().map(row => row.sha256);
  if (canonical(stored) !== canonical([...expected].sort()) || canonical(stored) !== canonical([...manifest.sources].sort())) {
    throw new Error('Source inventory differs from the forecast snapshot or manifest.');
  }
  verifyRoadRows(db, roads, archivePath);
  verifyDepthFiles(db, depths, archivePath);
  return { road_capture_count: roads.length, road_file_count: new Set(roads.map(row => row.sha256)).size,
    depth_file_link_count: depths.length, depth_file_count: new Set(depths.map(row => row.sha256)).size,
    unlinked_depth_runs: unlinkedDepthRuns };
}
