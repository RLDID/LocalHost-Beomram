import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { auditWeatherImport } from './weather-audit.js';
import { ForecastConflictError, ForecastStorageError } from './errors.js';
import { canonical, text } from './validation.js';

function conflict() {
  return new ForecastConflictError('Receipt path already contains a different or invalid weather import.');
}

function identity(receipt) {
  // Replaying the same input changes insertion counts, but must retain the first
  // receipt and its original source-to-DB mapping.
  return canonical({
    status: receipt.status, record_count: receipt.record_count,
    input_ids: receipt.input_ids, input_artifacts: receipt.input_artifacts,
    records: receipt.records.map(({ record_index, input_id }) => ({ record_index, input_id })),
  });
}

function checkExisting(store, filename, artifact, expectedReceipt) {
  try {
    if (!lstatSync(filename).isFile()) throw conflict();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  const bytes = readFileSync(filename);
  let receipt;
  try {
    receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch { throw conflict(); }
  try {
    if (canonical(receipt?.input_artifacts ?? null) !== canonical([artifact])) throw conflict();
    auditWeatherImport(store, { receiptPath: filename });
  }
  catch (error) {
    if (error instanceof ForecastStorageError) throw error;
    throw conflict();
  }
  if (expectedReceipt && identity(receipt) !== identity(expectedReceipt)) throw conflict();
  return true;
}

function storageOperation(action) {
  try { return action(); }
  catch (error) {
    if (error instanceof ForecastConflictError || error instanceof ForecastStorageError) throw error;
    throw new ForecastStorageError(error);
  }
}

/** Check collisions before inserting any rows. Existing receipts are immutable. */
export function prepareWeatherReceipt(store, receiptPath, artifact) {
  text(receiptPath, 'receiptPath');
  const filename = resolve(receiptPath);
  const comparable = (value) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (comparable(filename) === comparable(artifact.source)) throw conflict();
  storageOperation(() => {
    mkdirSync(dirname(filename), { recursive: true });
    checkExisting(store, filename, artifact);
  });
  return filename;
}

/** Install a complete receipt after the DB commit, without replacing any file. */
export function persistWeatherReceipt(store, filename, receipt) {
  return storageOperation(() => {
    const artifact = receipt.input_artifacts[0];
    if (checkExisting(store, filename, artifact, receipt)) return;
    const temporary = join(dirname(filename), `.weather-receipt-${randomUUID()}.tmp`);
    const descriptor = openSync(temporary, 'wx');
    try {
      try {
        writeFileSync(descriptor, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
        fsyncSync(descriptor);
      } finally { closeSync(descriptor); }
      try { linkSync(temporary, filename); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        // A concurrent identical importer may have completed first.
        if (!checkExisting(store, filename, artifact, receipt)) throw error;
      }
    } finally {
      try { unlinkSync(temporary); } catch { /* An unused temp file is not a receipt. */ }
    }
  });
}
