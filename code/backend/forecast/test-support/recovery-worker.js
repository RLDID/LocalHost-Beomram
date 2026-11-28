import { writeSync } from 'node:fs';
import { openForecastStore, runFixtureGrid, seedDemo } from '../src/index.js';

// Only the parent test launches this worker and supplies its disposable database.
// A synchronous pipe write confirms the committed checkpoint before we block;
// it does not depend on the child's event loop flushing a process.send callback.
function pause(checkpoint) {
  writeSync(1, `${JSON.stringify({ checkpoint })}\n`);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error('The parent must terminate this paused test worker.');
}

process.once('message', ({ filename, kind, job, checkpoint, savedFrames }) => {
  const store = openForecastStore(filename);
  if (checkpoint === 'partial') {
    const save = store.saveFrame.bind(store);
    let count = 0;
    store.saveFrame = (...args) => {
      save(...args);
      if (++count === savedFrames) pause(checkpoint);
    };
  } else if (checkpoint === 'published') {
    const publish = store.publishRun.bind(store);
    store.publishRun = (...args) => {
      publish(...args);
      pause(checkpoint);
    };
  } else {
    throw new Error(`Unknown recovery checkpoint: ${checkpoint}`);
  }

  if (kind === 'grid') runFixtureGrid(store, job);
  else if (kind === 'demo') seedDemo(store);
  else throw new Error(`Unknown recovery job: ${kind}`);
  throw new Error('The requested recovery checkpoint was not reached.');
});
