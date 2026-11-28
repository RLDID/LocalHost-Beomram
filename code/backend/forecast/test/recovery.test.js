import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildGridFrames, openForecastStore, runFixtureGrid, seedDemo } from '../src/index.js';

const grid = JSON.parse(readFileSync(new URL('../fixtures/grid-demo.json', import.meta.url), 'utf8'));
const forecast = JSON.parse(readFileSync(new URL('../../../../data/examples/forecast.json', import.meta.url), 'utf8'));

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'forecast-recovery-'));
  const filename = join(directory, 'forecast.sqlite');
  const handles = [];
  const workers = [];
  const open = (options) => {
    const store = openForecastStore(filename, options);
    handles.push(store);
    return store;
  };
  t.after(async () => {
    // Stop only children spawned by this test, and wait for their file handles.
    for (const worker of workers) await worker.stop();
    for (const store of handles) store.close();
    assert.equal(dirname(directory), resolve(tmpdir()));
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return { filename, open, workers };
}

async function pausedWorker(environment, configuration) {
  const child = fork(new URL('../test-support/recovery-worker.js', import.meta.url), [], {
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { diagnostics += chunk; });
  const closed = new Promise((resolveClosed) => child.once('close', resolveClosed));
  const worker = {
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
    },
  };
  environment.workers.push(worker);
  const lines = createInterface({ input: child.stdout });
  try {
    await new Promise((resolveCheckpoint, rejectCheckpoint) => {
      const timer = setTimeout(() => {
        rejectCheckpoint(new Error(`Recovery worker did not reach its checkpoint. ${diagnostics}`));
      }, 10_000);
      const cleanup = () => {
        clearTimeout(timer);
        lines.off('line', onLine);
        child.off('error', onError);
        child.off('exit', onExit);
      };
      const onError = (error) => { cleanup(); rejectCheckpoint(error); };
      const onExit = (code, signal) => {
        cleanup();
        rejectCheckpoint(new Error(`Recovery worker exited before its checkpoint (${code}/${signal}). ${diagnostics}`));
      };
      const onLine = (line) => {
        try {
          assert.deepEqual(JSON.parse(line), { checkpoint: configuration.checkpoint });
          cleanup();
          resolveCheckpoint();
        } catch (error) { onError(error); }
      };
      lines.on('line', onLine);
      child.once('error', onError);
      child.once('exit', onExit);
      child.send({ ...configuration, filename: environment.filename }, (error) => {
        if (error) onError(error);
      });
    });
  } catch (error) {
    await worker.stop();
    throw error;
  } finally {
    lines.close();
  }
  return worker;
}

function frameCount(filename, runId) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    return db.prepare('SELECT count(*) AS count FROM frames WHERE run_id=?').get(runId).count;
  } finally { db.close(); }
}

test('a killed partial grid job stays hidden and resumes all times without duplicate frames', { timeout: 20_000 }, async (t) => {
  const environment = setup(t);
  const initial = environment.open();
  const previousJob = {
    run_id: 'previous-grid', issued_at: '2026-11-27T08:30:00Z', area_id: 'recovery-area', grids: [grid],
  };
  runFixtureGrid(initial, previousJob);
  initial.close();
  const reader = environment.open({ readOnly: true });
  const previous = reader.readLatestForecast(35.5411, 129.3113, 'fixture');

  const first = structuredClone(grid);
  first.rows[0][1] = 0.3;
  const later = structuredClone(grid);
  later.valid_at = '2026-11-27T10:00:00Z';
  later.rows[0][1] = 0.8;
  const nextJob = { ...previousJob, run_id: 'interrupted-grid', issued_at: '2026-11-27T08:45:00Z', grids: [first, later] };
  const worker = await pausedWorker(environment, { kind: 'grid', job: nextJob, checkpoint: 'partial', savedFrames: 3 });
  const pending = reader.inspectRun(nextJob.run_id);
  assert.equal(pending.state, 'preparing');
  assert.equal(frameCount(environment.filename, nextJob.run_id), 3);
  assert.deepEqual(reader.readLatestForecast(35.5411, 129.3113, 'fixture'), previous);
  await worker.stop();
  assert.deepEqual(reader.readLatestForecast(35.5411, 129.3113, 'fixture'), previous);
  reader.close();

  const resumed = environment.open();
  assert.deepEqual(resumed.inspectRun(nextJob.run_id), pending);
  assert.deepEqual(resumed.readLatestForecast(35.5411, 129.3113, 'fixture'), previous);
  const changed = structuredClone(nextJob);
  changed.grids[0].rows[0][1] = 99;
  assert.throws(() => runFixtureGrid(resumed, changed), { code: 'CONFLICT' });
  assert.deepEqual(resumed.inspectRun(nextJob.run_id), pending);
  assert.equal(frameCount(environment.filename, nextJob.run_id), 3);
  assert.deepEqual(runFixtureGrid(resumed, nextJob), { run_id: nextJob.run_id, frame_count: 12 });
  const published = resumed.inspectRun(nextJob.run_id);
  assert.deepEqual(published, { ...pending, state: 'published' });

  // Compare every location to an uninterrupted run, including both time slices.
  const reference = openForecastStore(':memory:');
  try {
    runFixtureGrid(reference, nextJob);
    for (const cell of buildGridFrames(grid)) {
      assert.deepEqual(resumed.readLatestForecast(cell.point.lat, cell.point.lon, 'fixture'),
        reference.readLatestForecast(cell.point.lat, cell.point.lon, 'fixture'));
    }
  } finally { reference.close(); }
  assert.equal(frameCount(environment.filename, nextJob.run_id), 12);
  assert.equal(frameCount(environment.filename, previousJob.run_id), 6);
  assert.deepEqual(runFixtureGrid(resumed, nextJob), { run_id: nextJob.run_id, frame_count: 12 });
  assert.deepEqual(resumed.inspectRun(nextJob.run_id), published);
  assert.equal(frameCount(environment.filename, nextJob.run_id), 12);
});

test('a killed demo publisher can replay after commit without duplicate input or changed provenance', { timeout: 20_000 }, async (t) => {
  const environment = setup(t);
  environment.open().close();
  const worker = await pausedWorker(environment, { kind: 'demo', checkpoint: 'published' });
  const reader = environment.open({ readOnly: true });
  const published = reader.inspectRun(forecast.run_id);
  assert.equal(published.state, 'published');
  assert.deepEqual(reader.readLatestForecast(forecast.point.lat, forecast.point.lon, 'fixture'), forecast);
  await worker.stop();
  assert.deepEqual(reader.readLatestForecast(forecast.point.lat, forecast.point.lon, 'fixture'), forecast);
  reader.close();

  const replay = environment.open();
  assert.deepEqual(seedDemo(replay), { run_id: forecast.run_id, frame_count: 2 });
  assert.deepEqual(replay.inspectRun(forecast.run_id), published);
  assert.deepEqual(replay.readLatestForecast(forecast.point.lat, forecast.point.lon, 'fixture'), forecast);
  assert.equal(frameCount(environment.filename, forecast.run_id), 2);
  const db = new DatabaseSync(environment.filename, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) AS count FROM normalized_inputs').get().count, 1);
    assert.equal(db.prepare('SELECT count(*) AS count FROM runs').get().count, 1);
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});
