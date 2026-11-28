import { createHash } from 'node:crypto';
import { constants, copyFileSync, createReadStream, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openForecastStore } from '../src/store.js';
import { auditWeatherImport } from '../src/weather-audit.js';
import { resolveBundledSource } from '../src/recovery-sources.js';
import { setBundledSources, sourceInventory, verifySources } from './forecast-sources.js';

function requireFile(filename) {
  if (!lstatSync(filename).isFile()) throw new Error('Expected a regular file.');
  return filename;
}

function requireDirectory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a directory.');
  return path;
}

function validHash(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Invalid SHA-256 digest.');
  return value;
}

function hashedFile(root, group, sha256) {
  return join(requireDirectory(join(root, group)), validHash(sha256) + '.json');
}

function hashBytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function parseJson(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('Expected valid UTF-8 JSON.'); }
}

async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(requireFile(filename))) hash.update(chunk);
  return hash.digest('hex');
}

function newBundle(output) {
  const root = resolve(output);
  mkdirSync(root); // Reserve a new directory; a repeated or concurrent destination must fail.
  mkdirSync(join(root, 'receipts'));
  mkdirSync(join(root, 'collections'));
  return root;
}

async function copyVerified(source, destination, sha256) {
  copyFileSync(requireFile(source), destination, constants.COPYFILE_EXCL);
  if (await hashFile(destination) !== validHash(sha256)) throw new Error('Copied file SHA-256 mismatch.');
}

// Compare required relational structure without depending on DDL spelling or column order.
const tableShape = `
  SELECT json_array('table', type, strict) AS shape FROM pragma_table_list WHERE schema='main' AND name=$table
  UNION ALL SELECT json_array('column', name, type, "notnull", pk) FROM pragma_table_info($table, 'main')
  UNION ALL SELECT json_array('unique', json_group_array(c.name ORDER BY c.seqno))
    FROM pragma_index_list($table, 'main') i JOIN pragma_index_info(i.name, 'main') c
    WHERE i."unique"=1 AND i.partial=0 GROUP BY i.name
  UNION ALL SELECT json_array('foreign', json_group_array(json_array("table", "from", "to", on_update, on_delete) ORDER BY seq))
    FROM pragma_foreign_key_list($table, 'main') GROUP BY id`;

function checkForecastSchema(db) {
  const reference = new DatabaseSync(':memory:');
  try {
    reference.exec(readFileSync(new URL('../src/schema.sql', import.meta.url), 'utf8'));
    const expected = reference.prepare(tableShape);
    const actual = db.prepare(tableShape);
    const tables = reference.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all();
    for (const { name } of tables) {
      const shapes = new Set(actual.all({ $table: name }).map(row => row.shape));
      if (!expected.all({ $table: name }).every(row => shapes.has(row.shape))) {
        throw new Error(`Forecast schema mismatch in table ${name}.`);
      }
    }
  } finally { reference.close(); }
}

function validateSnapshot(root, manifest) {
  const filename = join(root, 'forecast.sqlite');
  const db = new DatabaseSync(filename, { readOnly: true });
  let sourceCounts;
  let weatherInputCount;
  try {
    checkForecastSchema(db);
    const check = db.prepare('PRAGMA quick_check').all();
    if (check.length !== 1 || check[0].quick_check !== 'ok') throw new Error('SQLite quick_check failed.');
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite foreign_key_check failed.');
    weatherInputCount = db.prepare(`SELECT count(*) AS n FROM normalized_inputs
      WHERE json_extract(payload_json,'$.kind') IN ('forecast','observation')`).get().n;
    sourceCounts = manifest.version === 2
      ? verifySources(db, manifest, sha256 => hashedFile(root, 'collections', sha256))
      : { road_capture_count: null, road_file_count: null, depth_file_link_count: null, depth_file_count: null, unlinked_depth_runs: null };
  } finally { db.close(); }
  const store = openForecastStore(filename, { readOnly: true });
  try {
    const records = manifest.receipts.map(({ receipt_sha256, source_sha256 }) => {
      const result = auditWeatherImport(store, {
        receiptPath: hashedFile(root, 'receipts', receipt_sha256), relocatedArchiveDirectory: join(root, 'collections'),
      });
      if (result.input_artifacts[0].sha256 !== source_sha256) throw new Error('Receipt source differs from manifest.');
      return result;
    });
    const uniqueInputCount = new Set(records.flatMap(r => r.input_ids)).size;
    return {
      status: sourceCounts.unlinked_depth_runs?.length ? 'partial' : 'verified',
      root, quick_check: 'ok', foreign_key_violations: 0, db_sha256: manifest.db_sha256,
      source_coverage: { bundle_version: manifest.version, weather_scope: 'selected_receipts',
        weather_db_inputs_without_receipt: weatherInputCount - uniqueInputCount, ...sourceCounts },
      receipt_count: records.length, record_count: records.reduce((sum, r) => sum + r.record_count, 0),
      unique_input_count: uniqueInputCount,
      collections: records.map(r => ({ operation: r.operation, record_count: r.record_count,
        zero_count: r.zero_count, positive_count: r.positive_count, missing_count: r.missing_count })),
    };
  } finally { store.close(); }
}

export async function backupWeather({ database, archiveDirectory, receipts = [], allowUnlinkedDepth = false, output }) {
  if (!Array.isArray(receipts)) throw new Error('Expected a list of weather receipts.');
  requireFile(database);
  if (receipts.length && !archiveDirectory) throw new Error('Supply --archive-dir for the selected weather receipts.');
  if (archiveDirectory) requireDirectory(archiveDirectory);
  const root = newBundle(output);
  const snapshot = join(root, 'forecast.sqlite');
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('VACUUM INTO ?').run(snapshot);
  } finally { db.close(); }
  const manifest = { version: 2, receipts: [], sources: [] };
  const copiedReceipts = new Set();
  const candidates = new Map();
  function addSource(sha256, source) {
    validHash(sha256);
    if (!candidates.has(sha256)) candidates.set(sha256, new Set());
    candidates.get(sha256).add(source);
  }
  for (const receiptPath of receipts) {
    const bytes = readFileSync(requireFile(receiptPath));
    const receiptHash = hashBytes(bytes);
    if (copiedReceipts.has(receiptHash)) continue;
    const receipt = parseJson(bytes);
    const sourceHash = validHash(receipt?.input_artifacts?.[0]?.sha256);
    const receiptCopy = hashedFile(root, 'receipts', receiptHash);
    writeFileSync(receiptCopy, bytes, { flag: 'wx' });
    if (await hashFile(receiptCopy) !== receiptHash) throw new Error('Copied receipt SHA-256 mismatch.');
    addSource(sourceHash, join(archiveDirectory, sourceHash + '.json'));
    manifest.receipts.push({ receipt_sha256: receiptHash, source_sha256: sourceHash });
    copiedReceipts.add(receiptHash);
  }
  // Index only the independent snapshot. Resolve a previous bundle relative to the input DB.
  const copy = new DatabaseSync(snapshot);
  try {
    checkForecastSchema(copy);
    const locate = resolveBundledSource(copy, resolve(database));
    const { roads, depths, unlinkedDepthRuns } = sourceInventory(copy);
    if (unlinkedDepthRuns.length && !allowUnlinkedDepth) {
      const { run_id, input_id } = unlinkedDepthRuns[0];
      throw new Error(`Missing original depth evidence for run ${run_id}, input ${input_id}. Use link-depth-file with original bytes and receipt, or specify --allow-unlinked-depth for partial recovery.`);
    }
    manifest.unlinked_depth_runs = unlinkedDepthRuns;
    for (const row of [...roads, ...depths]) {
      addSource(row.sha256, locate(row.sha256, row.source));
      addSource(row.sha256, row.source);
      if (archiveDirectory) addSource(row.sha256, join(archiveDirectory, row.sha256 + '.json'));
    }
    if (!candidates.size && !unlinkedDepthRuns.length) throw new Error('Select a weather receipt or a DB with road captures or modeled depth files.');
    for (const [sha256, paths] of candidates) {
      let found;
      for (const candidate of paths) {
        try { found = requireFile(candidate); break; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      if (!found) throw new Error(`Missing original source file for SHA-256 ${sha256}.`);
      await copyVerified(found, hashedFile(root, 'collections', sha256), sha256);
    }
    manifest.sources = [...candidates.keys()].sort();
    setBundledSources(copy, manifest.sources);
  } finally { copy.close(); }
  manifest.db_sha256 = await hashFile(snapshot);
  const report = validateSnapshot(root, manifest);
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return report;
}

export async function restoreWeather({ from, output }) {
  const sourceRoot = requireDirectory(resolve(from));
  const manifestBytes = readFileSync(requireFile(join(sourceRoot, 'manifest.json')));
  const manifest = parseJson(manifestBytes);
  if (![1, 2].includes(manifest?.version) || !Array.isArray(manifest.receipts)
      || (manifest.version === 1 && !manifest.receipts.length)
      || (manifest.version === 2 && (!Array.isArray(manifest.sources)
        || (!manifest.sources.length && !manifest.unlinked_depth_runs?.length)))) {
    throw new Error('Invalid or incomplete backup manifest.');
  }
  validHash(manifest.db_sha256);
  const receiptHashes = new Set();
  for (const entry of manifest.receipts) {
    validHash(entry?.receipt_sha256);
    validHash(entry?.source_sha256);
    if (receiptHashes.has(entry.receipt_sha256)) throw new Error('Duplicate receipt in backup manifest.');
    receiptHashes.add(entry.receipt_sha256);
  }
  const sources = manifest.version === 1
    ? [...new Set(manifest.receipts.map(entry => entry.source_sha256))] : manifest.sources;
  sources.forEach(validHash);
  if (new Set(sources).size !== sources.length) throw new Error('Duplicate source in backup manifest.');
  const root = newBundle(output);
  await copyVerified(join(sourceRoot, 'forecast.sqlite'), join(root, 'forecast.sqlite'), manifest.db_sha256);
  for (const { receipt_sha256 } of manifest.receipts) {
    await copyVerified(hashedFile(sourceRoot, 'receipts', receipt_sha256), hashedFile(root, 'receipts', receipt_sha256), receipt_sha256);
  }
  for (const sha256 of sources) {
    await copyVerified(hashedFile(sourceRoot, 'collections', sha256), hashedFile(root, 'collections', sha256), sha256);
  }
  const report = validateSnapshot(root, manifest);
  writeFileSync(join(root, 'manifest.json'), manifestBytes, { flag: 'wx' });
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [action, ...args] = process.argv.slice(2);
    const options = action === 'backup'
      ? { db: { type: 'string' }, 'archive-dir': { type: 'string' }, receipt: { type: 'string', multiple: true },
          'allow-unlinked-depth': { type: 'boolean' } }
      : { from: { type: 'string' } };
    const { values } = parseArgs({ args, options: { ...options, out: { type: 'string' } } });
    let report;
    if (action === 'backup') {
      report = await backupWeather({ database: values.db, archiveDirectory: values['archive-dir'],
        receipts: values.receipt, allowUnlinkedDepth: values['allow-unlinked-depth'], output: values.out });
    } else if (action === 'restore') {
      report = await restoreWeather({ from: values.from, output: values.out });
    } else throw new Error('Choose backup or restore.');
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
