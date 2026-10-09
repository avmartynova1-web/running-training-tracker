import type { DatabaseSync } from "node:sqlite";

// The SQL is mirrored in migrations/001_initial.sql for review. Keeping the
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
