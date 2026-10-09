CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE training_plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_name TEXT NOT NULL,
  athlete TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE workouts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT REFERENCES training_plans(id),
  date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','completed','partially_completed','skipped','rescheduled')),
  planned_json TEXT NOT NULL CHECK (json_valid(planned_json)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX workouts_user_date ON workouts(user_id, date) WHERE deleted_at IS NULL;
CREATE TABLE workout_results (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL UNIQUE REFERENCES workouts(id),
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  updated_at TEXT NOT NULL
);
CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL REFERENCES workouts(id),
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  stored_name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX attachments_workout ON attachments(workout_id);
CREATE TABLE workout_history (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL REFERENCES workouts(id),
  kind TEXT NOT NULL,
  from_date TEXT,
  to_date TEXT,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX history_workout ON workout_history(workout_id, created_at);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
