import {
  closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { ForecastConflictError } from './errors.js';

function verifyArchive(filename, content) {
  if (!lstatSync(filename).isFile() || !readFileSync(filename).equals(content)) {
    throw new ForecastConflictError('Archived source differs from its content hash.');
  }
}

export function prepareCollectionArchive(content, directory) {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const root = resolve(directory);
  const artifact = { source: join(root, `${sha256}.json`), sha256 };
  return { artifact, archive: () => installArchive(content, root, artifact) };
}

export function archiveCollection(content, directory) {
  return prepareCollectionArchive(content, directory).archive();
}

function installArchive(content, root, { source, sha256 }) {
  mkdirSync(root, { recursive: true });
  try {
    verifyArchive(source, content);
    return { source, sha256 };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = join(root, `.${sha256}-${randomUUID()}.tmp`);
  const descriptor = openSync(temporary, 'wx');
  try {
    try {
      writeFileSync(descriptor, content);
      fsyncSync(descriptor);
    } finally { closeSync(descriptor); }
    try {
      // Install a fully written file without replacing an existing archive, even
      // when two importers receive identical bytes at the same time.
      linkSync(temporary, source);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      verifyArchive(source, content);
    }
  } finally {
    try { unlinkSync(temporary); } catch { /* An unused temp file is never a source artifact. */ }
  }
  return { source, sha256 };
}
