import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openForecastStore } from '../src/index.js';

const measured = '2026-11-27 14:12';
const collected = '2026-11-27T14:23:44.013Z';
const first = { siteCode: '00-220-0002', siteName: 'station A', obsrTime: measured,
  fludLevel: '0.0', alertLevel3: '5.0', alertLevel4: '15.0', sttus: '00', sttusNm: 'normal' };
const second = { siteCode: '00-220-0004', siteName: 'station B', obsrTime: measured,
  fludLevel: null, sttus: '07', sttusNm: 'unknown' };

function page(items) {
  return { response: { header: { resultCode: '00', resultMsg: 'NORMAL_CODE' },
    body: { totalCount: String(items.length), pageNo: '1', numOfRows: '100', items: { item: items } } } };
}

function context(t) {
  const root = mkdtempSync(join(tmpdir(), 'road-observations-'));
  const db = join(root, 'forecast.sqlite');
  const store = openForecastStore(db);
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const inputPath = join(root, 'response.json');
  const options = { inputPath, archiveDirectory: join(root, 'archive'), collectedAt: collected };
  function write(response) {
    const bytes = Buffer.from('\uFEFF' + JSON.stringify(response) + '\r\n');
    writeFileSync(inputPath, bytes);
    return bytes;
  }
  return { root, db, store, options, write };
}

test('station measurements retain provider types and times, raw evidence, retries and corrections across reopen', (t) => {
  const { db, store, options, write } = context(t);
  assert.equal(store.readRoadObservations(first.siteCode, measured).status, 'no_data');
  const bytes = write(page([first, second]));
  const receipt = store.importRoadObservations(options);
  assert.deepEqual([receipt.status, receipt.record_count, receipt.inserted_count], ['ok', 2, 2]);
  assert.deepEqual(receipt.page, { page_no: 1, page_size: 100, total_count: 2, coverage: 'complete' });
  const [artifact] = receipt.input_artifacts;
  assert.equal(artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(readFileSync(artifact.source), bytes);
  const retry = store.importRoadObservations(options);
  assert.equal(retry.capture_id, receipt.capture_id);
  assert.deepEqual([retry.inserted_count, retry.existing_count], [0, 2]);
  const later = '2026-11-27T15:00:00.000Z';
  assert.equal(store.importRoadObservations({ ...options, collectedAt: later }).existing_count, 2);
  const correction = { ...first, fludLevel: '1.7' };
  write(page([correction, second]));
  assert.equal(store.importRoadObservations({ ...options, collectedAt: '2026-11-28T00:00:00Z' }).inserted_count, 1);
  store.close();
  const reader = openForecastStore(db, { readOnly: true });
  try {
    const result = reader.readRoadObservations(first.siteCode, measured);
    assert.deepEqual(result.revisions.map((r) => r.observation), [first, correction]);
    assert.deepEqual(result.revisions[0].evidence.map((r) => r.collected_at), [collected, later]);
    assert.equal(result.revisions[0].evidence[0].row_index, 0);
    assert.equal(result.revisions[0].evidence[0].sha256, artifact.sha256);
    assert.deepEqual(reader.readRoadObservations(second.siteCode, measured).revisions[0].observation, second);
    assert.equal(reader.readRoadObservations('unrepresented-site', measured).status, 'no_data');
    assert.equal(reader.readInput(1), null);
    assert.equal(reader.readLatestForecast(35.16094, 129.1672, 'live').status, 'out_of_coverage');
  } finally { reader.close(); }
});

test('no_data is a complete empty first page; provider errors, out-of-range or truncated pages fail', (t) => {
  const { db, store, options, write } = context(t);
  const zero = page([]);
  zero.response.body.items = '';
  write(zero);
  const result = store.importRoadObservations(options);
  assert.deepEqual([result.status, result.record_count, result.inserted_count], ['no_data', 0, 0]);
  assert.deepEqual(result.page, { page_no: 1, page_size: 100, total_count: 0, coverage: 'complete' });
  const denied = page([]);
  denied.response.header.resultCode = '20';
  const truncated = page([first]);
  truncated.response.body.numOfRows = 2;
  truncated.response.body.totalCount = 3;
  const laterPage = page([first]);
  laterPage.response.body.pageNo = '2';
  const incorrectCount = page([first, second]);
  incorrectCount.response.body.totalCount = 1;
  const cases = [
    [denied, /successful response/], [truncated, /row count/], [laterPage, /outside totalCount/],
    [incorrectCount, /row count/],
    [page([first, { ...second, siteCode: '' }]), /siteCode/], [page([{ ...first, obsrTime: '2026-02-30 14:12' }]), /invalid/],
  ];
  for (const [response, expected] of cases) {
    write(response);
    assert.throws(() => store.importRoadObservations(options), expected);
  }
  const reader = new DatabaseSync(db, { readOnly: true });
  try {
    assert.equal(reader.prepare('SELECT count(*) AS n FROM road_captures').get().n, 1);
    assert.equal(reader.prepare('SELECT count(*) AS n FROM road_observations').get().n, 0);
  } finally { reader.close(); }
});

test('legal pages preserve per-page evidence and repeated provider rows without inferring a full snapshot', (t) => {
  const { store, options, write } = context(t);
  const one = page([first, first]);
  Object.assign(one.response.body, { numOfRows: 2, totalCount: 3 });
  write(one);
  const firstPage = store.importRoadObservations(options);
  assert.deepEqual(firstPage.page, { page_no: 1, page_size: 2, total_count: 3, coverage: 'partial' });
  assert.deepEqual([firstPage.status, firstPage.inserted_count, firstPage.existing_count], ['partial', 1, 1]);
  assert.deepEqual(store.readRoadObservations(first.siteCode, measured).revisions[0].evidence.map((e) => e.row_index), [0, 1]);
  const two = page([second]);
  Object.assign(two.response.body, { pageNo: '2', numOfRows: '2', totalCount: '3', items: { item: second } });
  write(two);
  const lastPage = store.importRoadObservations({ ...options, collectedAt: '2026-11-27T15:00:00Z' });
  assert.deepEqual(lastPage.page, { page_no: 2, page_size: 2, total_count: 3, coverage: 'partial' });
  assert.deepEqual([lastPage.status, lastPage.record_count, lastPage.inserted_count], ['partial', 1, 1]);
  assert.notEqual(firstPage.capture_id, lastPage.capture_id);
  assert.equal(store.readRoadObservations(second.siteCode, measured).revisions[0].evidence[0].sha256, lastPage.input_artifacts[0].sha256);
  two.response.body.totalCount = 4;
  write(two);
  assert.throws(() => store.importRoadObservations(options), /row count/);
});

test('DB failure rolls back the entire page and a corrupted content-addressed source is rejected', (t) => {
  const { db, store, options, write } = context(t);
  write(page([]));
  const empty = store.importRoadObservations(options);
  const control = new DatabaseSync(db);
  try {
    control.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON road_observations
      WHEN NEW.site_code='00-220-0004' BEGIN SELECT RAISE(ABORT,'storage failure'); END`);
    write(page([first, second]));
    assert.throws(() => store.importRoadObservations(options), { code: 'SERVICE_UNAVAILABLE' });
    assert.equal(store.readRoadObservations(first.siteCode, measured).status, 'no_data');
    assert.equal(control.prepare('SELECT count(*) AS n FROM road_captures').get().n, 1);
    control.exec('DROP TRIGGER fail_second');
    assert.equal(store.importRoadObservations(options).inserted_count, 2);
    writeFileSync(empty.input_artifacts[0].source, 'altered');
    write(page([]));
    assert.throws(() => store.importRoadObservations(options), { code: 'CONFLICT' });
  } finally { control.close(); }
});

test('CLI imports and looks up a provider row carrying a missing raw level', (t) => {
  const { db, options, write, store } = context(t);
  write(page([second]));
  store.close();
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const result = run('ingest-road', '--input', options.inputPath, '--db', db,
    '--archive-dir', options.archiveDirectory, '--collected-at', collected);
  assert.equal(result.inserted_count, 1);
  const query = run('query-road', '--db', db, '--site-code', second.siteCode, '--observed-at', measured);
  assert.deepEqual(query.revisions[0].observation, second);
});
