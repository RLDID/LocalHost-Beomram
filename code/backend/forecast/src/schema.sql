CREATE TABLE normalized_inputs (
  id INTEGER PRIMARY KEY,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('fixture', 'live')),
  source TEXT NOT NULL,
  source_record_id TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  revision TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  UNIQUE (data_mode, source, source_record_id, issued_at, revision)
) STRICT;

CREATE TABLE locations (
  location_id TEXT NOT NULL,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('fixture', 'live')),
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  PRIMARY KEY (location_id, data_mode)
) STRICT;

CREATE TABLE runs (
  run_id TEXT PRIMARY KEY,
  issued_at TEXT NOT NULL,
  issued_epoch INTEGER NOT NULL,
  data_mode TEXT NOT NULL CHECK (data_mode IN ('fixture', 'live')),
  model_version TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('preparing', 'published', 'failed')),
  definition_json TEXT NOT NULL CHECK (json_valid(definition_json)),
  failure_reason TEXT
) STRICT;
CREATE INDEX published_runs ON runs (data_mode, state, issued_epoch DESC, run_id DESC);

CREATE TABLE run_inputs (
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  input_id INTEGER NOT NULL REFERENCES normalized_inputs(id),
  PRIMARY KEY (run_id, input_id)
) STRICT;

CREATE TABLE expected_frames (
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  location_id TEXT NOT NULL,
  data_mode TEXT NOT NULL,
  valid_at TEXT NOT NULL,
  PRIMARY KEY (run_id, location_id, valid_at),
  FOREIGN KEY (location_id, data_mode) REFERENCES locations(location_id, data_mode)
) STRICT;

CREATE TABLE frames (
  run_id TEXT NOT NULL,
  location_id TEXT NOT NULL,
  valid_at TEXT NOT NULL,
  frame_json TEXT NOT NULL CHECK (json_valid(frame_json)),
  PRIMARY KEY (run_id, location_id, valid_at),
  FOREIGN KEY (run_id, location_id, valid_at) REFERENCES expected_frames(run_id, location_id, valid_at)
) STRICT;
PRAGMA user_version = 1;
