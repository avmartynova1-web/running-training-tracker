CREATE TABLE garmin_connections (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  encrypted_api_key TEXT NOT NULL,
  generation TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'connected' CHECK (state IN ('connected','error','reauth_required','rate_limited')),
  last_attempt_at TEXT,
  last_sync_at TEXT,
  next_sync_at TEXT,
  error TEXT
);
CREATE TABLE garmin_activities (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  local_date TEXT NOT NULL,
  sport TEXT NOT NULL CHECK (sport IN ('running','other')),
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  matched_workout_id TEXT REFERENCES workouts(id),
  match_reason TEXT,
  fit_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id,id),
  UNIQUE (user_id,matched_workout_id)
);
CREATE INDEX garmin_activities_user_date ON garmin_activities(user_id,local_date);
CREATE TABLE garmin_backoff (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, retry_at TEXT NOT NULL);
CREATE TABLE garmin_connect_attempts (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, last_attempt_at TEXT NOT NULL);
CREATE TABLE garmin_wellness (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  steps INTEGER CHECK (steps IS NULL OR steps >= 0),
  sleep_seconds INTEGER CHECK (sleep_seconds IS NULL OR sleep_seconds >= 0),
  sleep_score INTEGER CHECK (sleep_score IS NULL OR sleep_score BETWEEN 0 AND 100),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id,date)
);
