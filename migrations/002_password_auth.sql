ALTER TABLE users ADD COLUMN password_hash TEXT;
DELETE FROM sessions;
CREATE TABLE auth_rate_limits (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, resets_at INTEGER NOT NULL);
CREATE INDEX auth_rate_limits_expiry ON auth_rate_limits(resets_at);
