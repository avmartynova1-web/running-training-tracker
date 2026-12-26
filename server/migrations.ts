import type { DatabaseSync } from "node:sqlite";

// The SQL is mirrored in migrations/*.sql for review. Keeping the
// migration in the compiled module makes both local and Docker launches reliable.
const migrations = [
  {
    version: 1,
    sql: `
CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL, username_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
CREATE TABLE training_plans (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), plan_name TEXT NOT NULL, athlete TEXT, created_at TEXT NOT NULL);
CREATE TABLE workouts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), plan_id TEXT REFERENCES training_plans(id), date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('planned','completed','partially_completed','skipped','rescheduled')),
  planned_json TEXT NOT NULL CHECK (json_valid(planned_json)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX workouts_user_date ON workouts(user_id, date) WHERE deleted_at IS NULL;
CREATE TABLE workout_results (id TEXT PRIMARY KEY, workout_id TEXT NOT NULL UNIQUE REFERENCES workouts(id), result_json TEXT NOT NULL CHECK (json_valid(result_json)), updated_at TEXT NOT NULL);
CREATE TABLE attachments (
  id TEXT PRIMARY KEY, workout_id TEXT NOT NULL REFERENCES workouts(id), original_name TEXT NOT NULL, mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0), stored_name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
);
CREATE INDEX attachments_workout ON attachments(workout_id);
CREATE TABLE workout_history (id TEXT PRIMARY KEY, workout_id TEXT NOT NULL REFERENCES workouts(id), kind TEXT NOT NULL, from_date TEXT, to_date TEXT, reason TEXT, created_at TEXT NOT NULL);
CREATE INDEX history_workout ON workout_history(workout_id, created_at);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX sessions_expiry ON sessions(expires_at);
`,
  },
  {
    version: 2,
    sql: `
ALTER TABLE users ADD COLUMN password_hash TEXT;
DELETE FROM sessions;
CREATE TABLE auth_rate_limits (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, resets_at INTEGER NOT NULL);
CREATE INDEX auth_rate_limits_expiry ON auth_rate_limits(resets_at);
`,
  },
  {
    version: 3,
    sql: `
CREATE TABLE garmin_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  encrypted_api_key TEXT NOT NULL, generation TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'connected' CHECK (state IN ('connected','error','reauth_required','rate_limited')),
  last_attempt_at TEXT, last_sync_at TEXT, next_sync_at TEXT, error TEXT
);
CREATE TABLE garmin_activities (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
  name TEXT NOT NULL, started_at TEXT NOT NULL, local_date TEXT NOT NULL,
  sport TEXT NOT NULL CHECK (sport IN ('running','other')),
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  matched_workout_id TEXT REFERENCES workouts(id), match_reason TEXT, fit_checked_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id,id), UNIQUE (user_id,matched_workout_id)
);
CREATE INDEX garmin_activities_user_date ON garmin_activities(user_id,local_date);
CREATE TABLE garmin_backoff (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, retry_at TEXT NOT NULL);
CREATE TABLE garmin_connect_attempts (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, last_attempt_at TEXT NOT NULL);
CREATE TABLE garmin_wellness (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, date TEXT NOT NULL,
  steps INTEGER CHECK (steps IS NULL OR steps >= 0), sleep_seconds INTEGER CHECK (sleep_seconds IS NULL OR sleep_seconds >= 0),
  sleep_score INTEGER CHECK (sleep_score IS NULL OR sleep_score BETWEEN 0 AND 100), updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id,date)
);
`,
  },
  {
    version: 4,
    sql: `
ALTER TABLE workouts ADD COLUMN is_unplanned INTEGER NOT NULL DEFAULT 0 CHECK (is_unplanned IN (0,1));
`,
  },
  {
    version: 5,
    sql: `
ALTER TABLE garmin_activities ADD COLUMN details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json));
ALTER TABLE garmin_activities ADD COLUMN fit_details_version INTEGER NOT NULL DEFAULT 0 CHECK (fit_details_version >= 0);
`,
  },
];

export function migrate(db: DatabaseSync): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  for (const migration of migrations) {
    if (
      db
        .prepare("SELECT 1 FROM schema_migrations WHERE version = ?")
        .get(migration.version)
    )
      continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(migration.sql);
      db.prepare(
        "INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)",
      ).run(migration.version, new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}
