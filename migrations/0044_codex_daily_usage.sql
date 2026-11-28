ALTER TABLE codex_auths ADD COLUMN daily_usage_policy TEXT
  CHECK (daily_usage_policy IS NULL OR json_valid(daily_usage_policy));
ALTER TABLE codex_auths ADD COLUMN daily_usage_revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE codex_daily_usage_observations (
  account_id TEXT NOT NULL REFERENCES codex_auths(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  reset_at INTEGER NOT NULL,
  window_seconds INTEGER NOT NULL,
  low_bps INTEGER NOT NULL CHECK (low_bps BETWEEN 0 AND 10000),
  high_bps INTEGER NOT NULL CHECK (high_bps BETWEEN low_bps AND 10000),
  observed_at TEXT NOT NULL,
  PRIMARY KEY (account_id, day, reset_at, window_seconds)
);
