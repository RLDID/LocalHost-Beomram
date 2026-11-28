import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { prepareModeledDepth } from './live-depth.js';
import { hasRecoveryTable, resolveBundledSource, verifyPublishedDepth } from './recovery-sources.js';
import * as v from './validation.js';
import { prepareRoadCapture, saveRoadCapture, queryRoadObservations } from './road-observations.js';
import { ForecastValidationError, ForecastConflictError, ForecastStorageError } from './errors.js';

export function openForecastStore(filename, options = {}) {
  return new ForecastStore(filename, options);
}

class ForecastStore {
  #db;
  #closed = false;
  #inTransaction = false;

  constructor(filename, { readOnly = false } = {}) {
    v.text(filename, 'database filename');
    try {
      this.#db = new DatabaseSync(filename, { readOnly });
      this.#db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
      if (!readOnly) {
        this.#db.exec('PRAGMA journal_mode = WAL;');
        this.#transaction(() => {
          const version = this.#db.prepare('PRAGMA user_version').get().user_version;
          if (version === 0) this.#db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
          else v.assert(version === 1, 'Unsupported forecast database version.');
        });
      } else v.assert(this.#db.prepare('PRAGMA user_version').get().user_version === 1, 'Forecast DB must be initialized.');
    } catch (error) {
      this.#db?.close();
      throw new ForecastStorageError(error);
    }
  }

  #operation(action) {
    try { return action(); }
    catch (error) {
      if (error instanceof ForecastValidationError || error instanceof ForecastConflictError
        || error instanceof ForecastStorageError) throw error;
      throw new ForecastStorageError(error);
    }
  }

  #transaction(action) {
    // Internal staged operations join their caller's transaction.
    if (this.#inTransaction) return action();
    return this.#operation(() => {
      this.#db.exec('BEGIN IMMEDIATE');
      this.#inTransaction = true;
      try {
        const result = action();
        this.#db.exec('COMMIT');
        return result;
      } catch (error) {
        try { this.#db.exec('ROLLBACK'); } catch { /* Preserve original transaction failure. */ }
        throw error;
      } finally {
        this.#inTransaction = false;
      }
    });
  }

  close() {
    if (this.#closed) return;
    return this.#operation(() => {
      this.#db.close();
      this.#closed = true;
    });
  }

  resolveSourcePath(sha256, originalPath) {
    return this.#operation(() => resolveBundledSource(this.#db)(sha256, originalPath));
  }

  importRoadObservations(options) {
    const capture = this.#operation(() => prepareRoadCapture(options));
    return this.#transaction(() => saveRoadCapture(this.#db, capture));
  }

  readRoadObservations(siteCode, observedAt) {
    return this.#operation(() => queryRoadObservations(this.#db, siteCode, observedAt));
  }

  ingestRain(record) {
    v.object(record, 'rain');
    const normalized = {
      data_mode: v.mode(record.data_mode), source: v.text(record.source, 'source'),
      revision: v.text(record.revision, 'revision'), kind: record.kind,
      area_id: v.text(record.area_id, 'area_id'), point: v.point(record.point),
      issued_at: v.timestamp(record.issued_at, 'issued_at'), valid_at: v.timestamp(record.valid_at, 'valid_at'),
      collected_at: v.timestamp(record.collected_at, 'collected_at'),
      rain_mm: record.rain_mm === null ? null : v.number(record.rain_mm, 'rain_mm', 0),
      interval_min: v.number(record.interval_min, 'interval_min', Number.MIN_VALUE),
    };
    v.assert(['forecast', 'observation'].includes(normalized.kind), 'kind must be forecast or observation.');
    const { collected_at, ...content } = normalized;
    const sourceId = record.source_record_id == null
      ? `sha256:${createHash('sha256').update(v.canonical(content)).digest('hex')}`
      : v.text(record.source_record_id, 'source_record_id');
    normalized.source_record_id = sourceId;
    return this.#transaction(() => this.#saveInput(normalized));
  }

  #saveInput(normalized) {
    const identity = [normalized.data_mode, normalized.source, normalized.source_record_id,
      normalized.issued_at, normalized.revision];
    const previous = this.#db.prepare(`SELECT id, payload_json FROM normalized_inputs
      WHERE data_mode=? AND source=? AND source_record_id=? AND issued_at=? AND revision=?`).get(...identity);
    if (previous) {
      const { collected_at: originalTime, ...original } = JSON.parse(previous.payload_json);
      const { collected_at: retryTime, ...retry } = normalized;
      if (v.canonical(original) !== v.canonical(retry)) {
        throw new ForecastConflictError('Input identity already exists with different content. Supply a new revision.');
      }
      return { id: previous.id, inserted: false };
    }
    const result = this.#db.prepare(`INSERT INTO normalized_inputs
      (data_mode,source,source_record_id,issued_at,revision,payload_json) VALUES (?,?,?,?,?,?)`)
      .run(...identity, v.canonical(normalized));
    return { id: Number(result.lastInsertRowid), inserted: true };
  }

  #registerDepthFile(result, artifact) {
    this.#db.exec(`CREATE TABLE IF NOT EXISTS modeled_depth_files (
      run_id TEXT NOT NULL, input_id INTEGER NOT NULL, sha256 TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (run_id, input_id, sha256),
      FOREIGN KEY (run_id, input_id) REFERENCES run_inputs(run_id, input_id)
    ) STRICT`);
    this.#db.prepare(`INSERT INTO modeled_depth_files(run_id,input_id,sha256,source) VALUES (?,?,?,?)
      ON CONFLICT (run_id,input_id,sha256) DO NOTHING`)
      .run(result.run_id, result.input_id, artifact.sha256, artifact.source);
  }

  confirmDepthFilePath({ run_id, input_id }, artifact) {
    // This runs only after the bytes at the new path have been installed and verified.
    this.#operation(() => this.#db.prepare(`INSERT INTO modeled_depth_files(run_id,input_id,sha256,source)
      VALUES (?,?,?,?) ON CONFLICT (run_id,input_id,sha256) DO UPDATE SET source=excluded.source
      WHERE source<>excluded.source`).run(run_id, input_id, artifact.sha256, artifact.source));
  }

  readDepthFiles(runId) {
    v.text(runId, 'run_id');
    return this.#operation(() => {
      let files = [];
      if (hasRecoveryTable(this.#db, 'modeled_depth_files')) {
        const resolveSource = resolveBundledSource(this.#db);
        files = this.#db.prepare('SELECT input_id,sha256,source FROM modeled_depth_files WHERE run_id=? ORDER BY input_id,sha256')
          .all(runId).map(row => ({ ...row, source: resolveSource(row.sha256, row.source) }));
      }
      return { run_id: runId, file_artifacts: files };
    });
  }

  linkHistoricalDepthFile(collection, receipt, archive) {
    const prepared = prepareModeledDepth(collection);
    const { definition, frames } = prepared;
    return this.#transaction(() => {
      if (receipt.frame_count !== frames.length || receipt.run_id !== definition.run_id) {
        throw new ForecastConflictError('Historical receipt differs from the modeled run.');
      }
      verifyPublishedDepth(this.#db, prepared, receipt.input_id);
      const result = { run_id: definition.run_id, frame_count: frames.length, input_id: receipt.input_id };
      const artifact = archive();
      this.#registerDepthFile(result, artifact);
      this.confirmDepthFilePath(result, artifact);
      return { ...result, file_artifact: artifact };
    });
  }

  ingestModeledDepthGrid(collection, fileArtifact) {
    const { input, definition, location, cellBounds, frames } = prepareModeledDepth(collection);
    return this.#transaction(() => {
      const published = this.inspectRun(definition.run_id)?.state === 'published';
      if (fileArtifact && published
          && !this.readDepthFiles(definition.run_id).file_artifacts.length) {
        throw new ForecastConflictError('Use link-depth-file with the historical receipt for a published run without raw evidence.');
      }
      const existing = this.#db.prepare('SELECT definition_json FROM locations WHERE location_id=? AND data_mode=?')
        .get(location.location_id, location.data_mode);
      if (existing) {
        const { point, bounds } = JSON.parse(existing.definition_json);
        if (point.lat !== location.point.lat || point.lon !== location.point.lon) {
          throw new ForecastConflictError('Registered point differs from the modeled target.');
        }
        if (bounds && (bounds.west < cellBounds.west || bounds.south < cellBounds.south
            || bounds.east > cellBounds.east || bounds.north > cellBounds.north)) {
          throw new ForecastConflictError('Registered coverage extends beyond the sampled model cell.');
        }
      }
      const { id } = this.#saveInput(input);
      // Keep the existing area_id and its full immutable definition where already registered.
      this.stageRun({ ...definition, input_ids: [id] }, existing ? [] : [location]);
      if (!published) {
        for (const frame of frames) this.saveFrame(definition.run_id, location.location_id, frame);
        this.publishRun(definition.run_id);
      }
      const result = { run_id: definition.run_id, frame_count: frames.length, input_id: id };
      // Reserve the first file with publication so the same bytes can repair a failed write.
      // Later variants become evidence only after their archive succeeds.
      if (fileArtifact && !published) this.#registerDepthFile(result, fileArtifact);
      return result;
    });
  }

  ingestRainBatch(records) {
    v.assert(Array.isArray(records), 'rain records must be an array.');
    if (records.length === 0) return [];
    return this.#transaction(() => {
      const results = [];
      // A validation or identity conflict anywhere rolls back the whole batch.
      for (const record of records) results.push(this.ingestRain(record));
      return results;
    });
  }

  readInput(id) {
    v.assert(Number.isSafeInteger(id) && id > 0, 'Input ID must be a positive integer.');
    return this.#operation(() => {
      const row = this.#db.prepare('SELECT payload_json FROM normalized_inputs WHERE id=?').get(id);
      return row ? JSON.parse(row.payload_json) : null;
    });
  }

  inspectRun(runId) {
    v.text(runId, 'run_id');
    return this.#operation(() => {
      const row = this.#db.prepare('SELECT * FROM runs WHERE run_id=?').get(runId);
      return row ? { ...JSON.parse(row.definition_json), state: row.state, failure_reason: row.failure_reason } : null;
    });
  }

  registerLocation(definition) {
    v.object(definition, 'location');
    const location = { location_id: v.text(definition.location_id, 'location_id'),
      area_id: v.text(definition.area_id, 'area_id'), data_mode: v.mode(definition.data_mode), point: v.point(definition.point) };
    if (definition.bounds !== undefined) {
      location.bounds = v.bounds(definition.bounds);
      v.assert(v.contains(location, location.point), 'Calculation point must lie inside bounds.');
    }
    return this.#transaction(() => {
      const previous = this.#db.prepare('SELECT definition_json FROM locations WHERE location_id=? AND data_mode=?')
        .get(location.location_id, location.data_mode);
      if (previous) {
        if (previous.definition_json !== v.canonical(location)) throw new ForecastConflictError('Location definition is immutable.');
        return;
      }
      const others = this.#db.prepare('SELECT definition_json FROM locations WHERE data_mode=?').all(location.data_mode);
      for (const row of others) {
        const other = JSON.parse(row.definition_json);
        let overlaps;
        if (location.bounds && other.bounds) {
          overlaps = location.bounds.west < other.bounds.east && location.bounds.east > other.bounds.west
            && location.bounds.south < other.bounds.north && location.bounds.north > other.bounds.south;
        } else overlaps = v.contains(location, other.point) || v.contains(other, location.point);
        if (overlaps) throw new ForecastConflictError('Supported locations must not overlap within one data mode.');
      }
      this.#db.prepare('INSERT INTO locations VALUES (?,?,?)').run(location.location_id, location.data_mode, v.canonical(location));
    });
  }

  createRun(definition) {
    v.object(definition, 'run');
    const run = { run_id: v.text(definition.run_id, 'run_id'), issued_at: v.timestamp(definition.issued_at, 'issued_at'),
      data_mode: v.mode(definition.data_mode), model_version: v.text(definition.model_version, 'model_version') };
    v.assert(Array.isArray(definition.input_ids) && definition.input_ids.every((id) => Number.isSafeInteger(id) && id > 0),
      'input_ids must be an array of positive integer IDs.');
    v.assert(new Set(definition.input_ids).size === definition.input_ids.length, 'Duplicate input IDs.');
    run.input_ids = [...definition.input_ids].sort((a, b) => a - b);
    v.assert(definition.input_artifacts === undefined || Array.isArray(definition.input_artifacts), 'input_artifacts must be an array.');
    run.input_artifacts = (definition.input_artifacts ?? []).map((item) => {
      v.object(item, 'input artifact');
      v.assert(typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/.test(item.sha256), 'Artifact SHA-256 is required.');
      return { source: v.text(item.source, 'artifact source'), sha256: item.sha256 };
    }).sort((a, b) => v.canonical(a).localeCompare(v.canonical(b)));
    v.assert(run.data_mode === 'fixture' || run.input_ids.length > 0, 'live runs require input provenance.');
    v.assert(Array.isArray(definition.expected) && definition.expected.length > 0, 'A run requires expected frames.');
    run.expected = definition.expected.map((item) => {
      v.object(item, 'expected frame');
      return { location_id: v.text(item.location_id, 'location_id'), valid_at: v.timestamp(item.valid_at, 'valid_at') };
    }).sort((a, b) => a.location_id.localeCompare(b.location_id) || Date.parse(a.valid_at) - Date.parse(b.valid_at));
    v.assert(new Set(run.expected.map(v.canonical)).size === run.expected.length, 'Duplicate expected frames.');
    return this.#transaction(() => {
      const previous = this.#db.prepare('SELECT definition_json FROM runs WHERE run_id=?').get(run.run_id);
      if (previous) {
        if (previous.definition_json !== v.canonical(run)) throw new ForecastConflictError('run_id already identifies a different run.');
        return;
      }
      for (const id of run.input_ids) {
        const input = this.#db.prepare('SELECT data_mode FROM normalized_inputs WHERE id=?').get(id);
        v.assert(input?.data_mode === run.data_mode, 'Input must exist in the same data mode as the run.');
      }
      for (const item of run.expected) {
        v.assert(this.#db.prepare('SELECT 1 FROM locations WHERE location_id=? AND data_mode=?').get(item.location_id, run.data_mode),
          'Expected location is not registered in this data mode.');
      }
      this.#db.prepare(`INSERT INTO runs
        (run_id,issued_at,issued_epoch,data_mode,model_version,state,definition_json) VALUES (?,?,?,?,?,'preparing',?)`)
        .run(run.run_id, run.issued_at, Date.parse(run.issued_at), run.data_mode, run.model_version, v.canonical(run));
      for (const id of run.input_ids) this.#db.prepare('INSERT INTO run_inputs VALUES (?,?)').run(run.run_id, id);
      for (const item of run.expected) this.#db.prepare('INSERT INTO expected_frames VALUES (?,?,?,?)')
        .run(run.run_id, item.location_id, run.data_mode, item.valid_at);
    });
  }

  stageRun(definition, locations) {
    v.assert(Array.isArray(locations), 'locations must be an array.');
    return this.#transaction(() => {
      for (const location of locations) this.registerLocation(location);
      this.createRun(definition);
    });
  }

  #preparing(runId) {
    const run = this.#db.prepare('SELECT state FROM runs WHERE run_id=?').get(runId);
    v.assert(run, 'Unknown run_id.');
    if (run.state !== 'preparing') throw new ForecastConflictError('Only preparing runs can be changed.');
  }

  saveFrame(runId, locationId, value) {
    v.text(runId, 'run_id'); v.text(locationId, 'location_id');
    const frame = v.frame(value);
    return this.#transaction(() => {
      this.#preparing(runId);
      v.assert(this.#db.prepare('SELECT 1 FROM expected_frames WHERE run_id=? AND location_id=? AND valid_at=?')
        .get(runId, locationId, frame.valid_at), 'Frame must match the expected run, location and time.');
      const previous = this.#db.prepare('SELECT frame_json FROM frames WHERE run_id=? AND location_id=? AND valid_at=?')
        .get(runId, locationId, frame.valid_at);
      if (previous) {
        if (previous.frame_json !== v.canonical(frame)) throw new ForecastConflictError('Frame already exists with different content.');
        return;
      }
      this.#db.prepare('INSERT INTO frames VALUES (?,?,?,?)').run(runId, locationId, frame.valid_at, v.canonical(frame));
    });
  }

  publishRun(runId) {
    v.text(runId, 'run_id');
    return this.#transaction(() => {
      const run = this.#db.prepare('SELECT state FROM runs WHERE run_id=?').get(runId);
      if (run?.state === 'published') return;
      this.#preparing(runId);
      const expected = this.#db.prepare('SELECT count(*) AS count FROM expected_frames WHERE run_id=?').get(runId).count;
      const frames = this.#db.prepare('SELECT frame_json FROM frames WHERE run_id=?').all(runId);
      v.assert(expected > 0 && frames.length === expected, 'Every expected frame must exist before publication.');
      frames.forEach((row) => v.frame(JSON.parse(row.frame_json)));
      this.#db.prepare("UPDATE runs SET state='published' WHERE run_id=?").run(runId);
    });
  }

  failRun(runId, reason) {
    v.text(runId, 'run_id'); v.text(reason, 'reason');
    return this.#transaction(() => {
      this.#preparing(runId);
      this.#db.prepare("UPDATE runs SET state='failed', failure_reason=? WHERE run_id=?").run(reason, runId);
    });
  }

  readPublishedFrameAt(runId, locationId, dataMode, at) {
    v.text(runId, 'run_id'); v.text(locationId, 'location_id'); v.mode(dataMode);
    const time = v.timestamp(at, 'at');
    return this.#operation(() => {
      const row = this.#db.prepare(`SELECT f.frame_json FROM frames f JOIN runs r ON r.run_id=f.run_id
        WHERE r.run_id=? AND r.data_mode=? AND r.state='published' AND f.location_id=?
        AND julianday(f.valid_at)<=julianday(?) ORDER BY julianday(f.valid_at) DESC LIMIT 1`)
        .get(runId, dataMode, locationId, time);
      return row ? JSON.parse(row.frame_json) : null;
    });
  }

  #siteFrames(runId, siteId) {
    return this.#db.prepare('SELECT frame_json FROM frames WHERE run_id=? AND location_id=?')
      .all(runId, siteId).map((row) => JSON.parse(row.frame_json))
      .sort((a, b) => Date.parse(a.valid_at) - Date.parse(b.valid_at));
  }

  readPublishedSiteSeries(runId, siteId) {
    v.text(runId, 'run_id'); v.text(siteId, 'site_id');
    return this.#operation(() => {
      const row = this.#db.prepare(`SELECT r.definition_json AS run, l.definition_json AS location
        FROM runs r JOIN locations l ON l.data_mode=r.data_mode
        WHERE r.run_id=? AND l.location_id=? AND r.state='published'
        AND EXISTS (SELECT 1 FROM frames f WHERE f.run_id=r.run_id AND f.location_id=l.location_id)`)
        .get(runId, siteId);
      if (!row) return null;
      const run = JSON.parse(row.run);
      const inputSources = this.#db.prepare(`SELECT i.source, i.source_record_id, i.revision,
        json_extract(i.payload_json,'$.kind') AS kind, json_extract(i.payload_json,'$.event_id') AS event_id
        FROM normalized_inputs i JOIN run_inputs ri ON ri.input_id=i.id WHERE ri.run_id=? ORDER BY i.id`).all(runId);
      const eventIds = new Set(inputSources.filter(i => i.kind === 'modeled_depth_grid').map(i => i.event_id));
      return { run_id: runId, site_id: siteId, data_mode: run.data_mode, point: JSON.parse(row.location).point,
        issued_at: run.issued_at, model_version: run.model_version, input_ids: run.input_ids,
        input_artifacts: run.input_artifacts, event_id: eventIds.size === 1 ? [...eventIds][0] : null,
        input_sources: inputSources, frames: this.#siteFrames(runId, siteId) };
    });
  }

  readLatestForecast(lat, lon, dataMode) {
    let position;
    try { position = v.point({ lat, lon }); }
    catch { throw new ForecastValidationError('Coordinates must be finite WGS84 lat/lon numbers.', 'INVALID_COORDINATES'); }
    v.mode(dataMode);
    return this.#operation(() => {
      const response = { schema_version: '1.0', data_mode: dataMode, status: 'out_of_coverage',
        run_id: null, issued_at: null, point: position, frames: [], reason: 'Location is outside the supported calculation area.' };
      const locations = this.#db.prepare('SELECT definition_json FROM locations WHERE data_mode=?').all(dataMode);
      const location = locations.map((row) => JSON.parse(row.definition_json)).find((item) => v.contains(item, position));
      if (!location) return response;
      response.point = location.point;
      // Capture one immutable published run so a concurrent publication cannot mix frames.
      const run = this.#db.prepare(`SELECT r.run_id, r.issued_at FROM runs r
        WHERE r.data_mode=? AND r.state='published' AND EXISTS
        (SELECT 1 FROM frames f WHERE f.run_id=r.run_id AND f.location_id=?)
        ORDER BY r.issued_epoch DESC, r.run_id DESC LIMIT 1`).get(dataMode, location.location_id);
      if (!run) return { ...response, status: 'no_data', reason: 'No published forecast is available for this location.' };
      return { schema_version: '1.0', data_mode: dataMode, status: 'ok', run_id: run.run_id,
        issued_at: run.issued_at, point: location.point, frames: this.#siteFrames(run.run_id, location.location_id) };
    });
  }
}
