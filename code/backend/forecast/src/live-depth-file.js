import { readFileSync } from 'node:fs';
import { evaluateDepthAccuracy } from './depth-accuracy.js';
import { ForecastConflictError, ForecastStorageError, ForecastValidationError } from './errors.js';
import { prepareCollectionArchive } from './source-archive.js';
import { assert, object, text } from './validation.js';

function readDepthFile(path) {
  text(path, 'inputPath');
  let content;
  try { content = readFileSync(path); }
  catch (error) { throw new ForecastStorageError(error); }
  try { return { content, json: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)) }; }
  catch { throw new ForecastValidationError('Depth input must be valid UTF-8 JSON.'); }
}

export function importDepthFile(store, { inputPath, archiveDirectory, receiptPath }) {
  text(archiveDirectory, 'archiveDirectory');
  const { content, json } = readDepthFile(inputPath);
  const { artifact, archive: install } = prepareCollectionArchive(content, archiveDirectory);
  const archive = () => {
    try { return install(); }
    catch (error) {
      if (error instanceof ForecastConflictError) throw error;
      throw new ForecastStorageError(error);
    }
  };
  if (receiptPath !== undefined) {
    const { json: receipt } = readDepthFile(receiptPath);
    object(receipt, 'Depth import receipt');
    text(receipt.file_artifact?.source, 'receipt.file_artifact.source');
    assert(Number.isSafeInteger(receipt.input_id) && receipt.input_id > 0, 'Invalid depth receipt input_id.');
    if (receipt.file_artifact.sha256 !== artifact.sha256 || receipt.run_id !== json?.run_id) {
      throw new ForecastConflictError('Depth file bytes or run differ from the historical receipt.');
    }
    return store.linkHistoricalDepthFile(json, receipt, archive);
  }
  // Reserve the raw digest with the run. A failed filesystem write can be retried after publication.
  const result = store.ingestModeledDepthGrid(json, artifact);
  archive();
  store.confirmDepthFilePath(result, artifact);
  return { ...result, file_artifact: artifact };
}

export function checkDepthFile(store, { inputPath, runId, siteId }) {
  const { json } = readDepthFile(inputPath);
  return evaluateDepthAccuracy(store, { runId, siteId, observations: json });
}
