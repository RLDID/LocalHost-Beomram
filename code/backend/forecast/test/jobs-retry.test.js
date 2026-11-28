import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  openForecastStore, runFixtureGrid, seedDemo, ForecastConflictError, ForecastStorageError,
} from '../src/index.js';

const grid = JSON.parse(readFileSync(new URL('../fixtures/grid-demo.json', import.meta.url), 'utf8'));
const forecast = JSON.parse(readFileSync(new URL('../../../../data/examples/forecast.json', import.meta.url), 'utf8'));
const job = {
  run_id: 'retry-grid', issued_at: '2026-11-27T08:30:00Z', area_id: 'retry-area', grids: [grid],
};

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), 'beomram-retry-'));
  const filename = join(directory, 'forecast.sqlite');
  const handles = [];
  const open = (options) => {
    const store = openForecastStore(filename, options);
    handles.push(store);
    return store;
  };
  t.after(() => {
    for (const handle of handles) handle.close();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(directory.startsWith(join(tmpdir(), 'beomram-retry-')));
    rmSync(directory, { recursive: true, force: true });
  });
  return { store: open(), open, filename };
}

function current(store) {
  return store.readLatestForecast(35.5411, 129.3113, 'fixture');
}

test('a concurrent identical demo retry succeeds when the other writer publishes after inspection', (t) => {
  const { store, open } = setup(t);
  const other = open();
  const inspect = store.inspectRun.bind(store);
  store.inspectRun = (id) => {
    const observed = inspect(id);
    if (observed.state === 'preparing') seedDemo(other);
    return observed;
  };
  assert.deepEqual(seedDemo(store), { run_id: 'demo-01', frame_count: 2 });
  assert.deepEqual(other.readLatestForecast(35.54, 129.31, 'fixture'), forecast);
  assert.equal(inspect('demo-01').state, 'published');
});

test('a concurrent identical grid retry succeeds when the other writer finishes between frame writes', (t) => {
  const { store, open } = setup(t);
  const other = open();
  const save = store.saveFrame.bind(store);
  let saved = 0;
  store.saveFrame = (...args) => {
    if (saved++ === 1) runFixtureGrid(other, job);
    return save(...args);
  };
  assert.deepEqual(runFixtureGrid(store, job), { run_id: job.run_id, frame_count: 6 });
  assert.equal(store.inspectRun(job.run_id).state, 'published');
  assert.equal(current(other).frames[0].depth_m, 0.1);
  assert.equal(current(other).frames[0].extent.features.length, 4);
  assert.deepEqual(current(store), current(other));
});

for (const operation of ['saveFrame', 'publishRun']) {
  test(`a real SQLite write lock during ${operation} leaves the run resumable`, { timeout: 20000 }, (t) => {
    const { store, open, filename } = setup(t);
    runFixtureGrid(store, { ...job, run_id: 'previous-grid' });
    const reader = open({ readOnly: true });
    const previous = current(reader);
    const next = { ...job, issued_at: '2026-11-27T08:45:00Z' };
    const original = store[operation].bind(store);
    const blocker = new DatabaseSync(filename);
    let calls = 0;
    // Hold a separate writer's lock only around one target operation. The store's
    // real busy timeout expires, then release the lock before error handling runs.
    store[operation] = (...args) => {
      if (++calls !== (operation === 'saveFrame' ? 2 : 1)) return original(...args);
      blocker.exec('BEGIN IMMEDIATE');
      try { return original(...args); }
      finally { blocker.exec('ROLLBACK'); }
    };
    try {
      assert.throws(() => runFixtureGrid(store, next), (error) => {
        assert.ok(error instanceof ForecastStorageError);
        assert.equal(error.cause.errcode, 5); // SQLITE_BUSY from the actual connection.
        return true;
      });
    } finally {
      blocker.close();
      store[operation] = original;
    }
    assert.equal(store.inspectRun(job.run_id).state, 'preparing');
    assert.equal(store.inspectRun(job.run_id).failure_reason, null);
    assert.deepEqual(current(reader), previous);
    assert.deepEqual(runFixtureGrid(store, next), { run_id: job.run_id, frame_count: 6 });
    assert.equal(store.inspectRun(job.run_id).state, 'published');
    assert.equal(current(reader).run_id, job.run_id);
    assert.equal(current(reader).frames[0].depth_m, 0.1);
  });
}

test('a storage error is preserved if the run cannot be inspected or failed afterwards', (t) => {
  const { store } = setup(t);
  const original = new ForecastStorageError(new Error('connection interrupted'));
  const inspect = store.inspectRun.bind(store);
  let failCalls = 0;
  store.failRun = () => { failCalls++; throw new Error('secondary failure'); };
  store.saveFrame = () => {
    store.inspectRun = () => { throw new ForecastStorageError(new Error('still unavailable')); };
    throw original;
  };
  assert.throws(() => runFixtureGrid(store, job), (error) => error === original);
  assert.equal(failCalls, 0);
  assert.equal(inspect(job.run_id).state, 'preparing');
});

test('a conflicting staged frame still fails the run and cannot replace a published result', (t) => {
  const { store, open } = setup(t);
  runFixtureGrid(store, { ...job, run_id: 'previous-grid' });
  const previous = current(store);
  const other = open();
  const inspect = store.inspectRun.bind(store);
  const conflictingFrame = { ...forecast.frames[0], depth_m: 99 };
  store.inspectRun = (id) => {
    const observed = inspect(id);
    if (observed.state === 'preparing') other.saveFrame(id, `${grid.grid_id}-r0-c0`, conflictingFrame);
    return observed;
  };
  assert.throws(() => runFixtureGrid(store, job), ForecastConflictError);
  assert.equal(inspect(job.run_id).state, 'failed');
  assert.deepEqual(current(other), previous);
  assert.throws(() => runFixtureGrid(store, job), ForecastConflictError);
});
