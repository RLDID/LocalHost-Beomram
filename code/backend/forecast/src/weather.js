import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { archiveCollection } from './source-archive.js';
import { ForecastConflictError, ForecastStorageError, ForecastValidationError } from './errors.js';
import { validateWeatherCollection } from './weather-validation.js';
import { text } from './validation.js';
import { prepareWeatherReceipt, persistWeatherReceipt } from './weather-receipt.js';

/** Receive the existing weather collector JSON without changing its producer contract. */
export function importWeatherCollection(store, { inputPath, archiveDirectory, receiptPath }) {
  text(inputPath, 'inputPath');
  text(archiveDirectory, 'archiveDirectory');
  let content;
  try { content = readFileSync(inputPath); }
  catch (error) { throw new ForecastStorageError(error); }
  let collection;
  try { collection = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)); }
  catch { throw new ForecastValidationError('Weather collection must be valid UTF-8 JSON.'); }
  const entries = validateWeatherCollection(collection);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const receiptFilename = receiptPath === undefined ? undefined : prepareWeatherReceipt(store, receiptPath, {
    source: join(resolve(archiveDirectory), `${sha256}.json`), sha256,
  });
  let artifact;
  try { artifact = archiveCollection(content, archiveDirectory); }
  catch (error) {
    if (error instanceof ForecastConflictError) throw error;
    throw new ForecastStorageError(error);
  }
  // Preserve the original before committing DB rows. A failed DB transaction may
  // leave an unused archive, but never rows whose provenance was discarded.
  const results = store.ingestRainBatch(entries.map((entry) => entry.record));
  const insertedCount = results.filter((result) => result.inserted).length;
  const receipt = {
    status: collection.status,
    record_count: results.length,
    inserted_count: insertedCount,
    existing_count: results.length - insertedCount,
    input_ids: [...new Set(results.map((result) => result.id))],
    input_artifacts: [artifact],
    records: results.map((result, record_index) => ({ record_index, input_id: result.id, inserted: result.inserted })),
  };
  // A failure here leaves committed, deduplicated inputs and the archived source.
  // Repeating this import can complete the missing receipt without new DB rows.
  if (receiptFilename !== undefined) persistWeatherReceipt(store, receiptFilename, receipt);
  return receipt;
}
