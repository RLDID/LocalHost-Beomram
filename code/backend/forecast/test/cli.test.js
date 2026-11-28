import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const packageDirectory = fileURLToPath(new URL('..', import.meta.url));
const forecastExample = JSON.parse(readFileSync(new URL('../../../../data/examples/forecast.json', import.meta.url), 'utf8'));
const rainPath = fileURLToPath(new URL('../../../../data/examples/rain.json', import.meta.url));
const gridPath = fileURLToPath(new URL('../fixtures/grid-demo.json', import.meta.url));

function temporaryDatabase(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-cli-'));
  t.after(() => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.includes('beomram-cli-'));
    rmSync(directory, { recursive: true, force: true });
  });
  return join(directory, 'forecast.sqlite');
}

function runCli(args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: packageDirectory,
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.error, undefined, result.error?.message);
  return result;
}

function success(args) {
  const result = runCli(args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

function failure(args) {
  const result = runCli(args);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout.trim(), '');
  const jsonLine = result.stderr.trim().split(/\r?\n/).findLast((line) => line.startsWith('{'));
  assert.ok(jsonLine, result.stderr);
  const body = JSON.parse(jsonLine);
  assert.equal(typeof body.error.code, 'string');
  assert.equal(typeof body.error.message, 'string');
  return body.error;
}

test('demo runs in memory and returns the documented forecast', () => {
  assert.deepEqual(success(['demo']), forecastExample);
});

test('demo persists, repeats idempotently, and is readable by a separate query process', (t) => {
  const db = temporaryDatabase(t);
  assert.deepEqual(success(['demo', '--db', db]), forecastExample);
  assert.ok(existsSync(db));
  assert.deepEqual(success(['demo', '--db', db]), forecastExample);
  assert.deepEqual(success([
    'query', '--db', db, '--lat', '35.54', '--lon', '129.31', '--mode', 'fixture',
  ]), forecastExample);
});

test('query of an absent database fails without creating a file', (t) => {
  const db = temporaryDatabase(t);
  const error = failure([
    'query', '--db', db, '--lat', '35.54', '--lon', '129.31', '--mode', 'fixture',
  ]);
  assert.equal(error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(existsSync(db), false);
});

test('invalid or missing coordinates produce structured CLI errors', (t) => {
  const db = temporaryDatabase(t);
  success(['demo', '--db', db]);
  for (const lat of ['91', 'not-a-number', 'Infinity']) {
    const error = failure(['query', '--db', db, '--lat', lat, '--lon', '129.31', '--mode', 'fixture']);
    assert.equal(error.code, 'INVALID_COORDINATES');
  }
  failure(['query', '--db', db, '--lon', '129.31', '--mode', 'fixture']);
});

test('init creates an empty database and rainfall ingestion is idempotent', (t) => {
  const db = temporaryDatabase(t);
  assert.deepEqual(success(['init', '--db', db]), { status: 'initialized' });
  const first = success(['ingest-rain', '--db', db, '--input', rainPath]);
  const repeated = success(['ingest-rain', '--db', db, '--input', rainPath]);
  assert.ok(Number.isSafeInteger(first.id));
  assert.ok(first.id > 0);
  assert.equal(first.inserted, true);
  assert.deepEqual(repeated, { id: first.id, inserted: false });
});

test('grid command publishes calculated cell depth and matching extent', (t) => {
  const db = temporaryDatabase(t);
  const input = JSON.parse(readFileSync(gridPath, 'utf8'));
  const published = success([
    'grid', '--db', db, '--input', gridPath,
    '--run-id', 'grid-run-01', '--issued-at', '2026-11-27T08:30:00Z', '--area-id', 'demo-grid',
  ]);
  assert.deepEqual(published, { run_id: 'grid-run-01', frame_count: 6 });
  const response = success([
    'query', '--db', db,
    '--lat', String(input.south + input.cell_height / 2),
    '--lon', String(input.west + input.cell_width * 1.5), '--mode', 'fixture',
  ]);
  assert.equal(response.status, 'ok');
  assert.equal(response.run_id, 'grid-run-01');
  assert.equal(response.frames.length, 1);
  assert.equal(response.frames[0].depth_m, 0.1);
  assert.equal(response.frames[0].extent.features.length, 4);
});

test('grid array publishes two time steps in one run and sorts them on query', (t) => {
  const db = temporaryDatabase(t);
  const first = JSON.parse(readFileSync(gridPath, 'utf8'));
  const second = structuredClone(first);
  second.valid_at = '2026-11-27T10:00:00Z';
  second.rows[0][1] = 0.4;
  const inputPath = join(dirname(db), 'grid-input.json');
  writeFileSync(inputPath, JSON.stringify([second, first]));
  assert.deepEqual(success([
    'grid', '--db', db, '--input', inputPath,
    '--run-id', 'grid-two-times', '--issued-at', '2026-11-27T08:30:00Z', '--area-id', 'demo-grid',
  ]), { run_id: 'grid-two-times', frame_count: 12 });
  const response = success([
    'query', '--db', db,
    '--lat', String(first.south + first.cell_height / 2),
    '--lon', String(first.west + first.cell_width * 1.5), '--mode', 'fixture',
  ]);
  assert.equal(response.run_id, 'grid-two-times');
  assert.deepEqual(response.frames.map((frame) => frame.depth_m), [0.1, 0.4]);
  assert.deepEqual(response.frames.map((frame) => frame.valid_at), [first.valid_at, second.valid_at]);
});
