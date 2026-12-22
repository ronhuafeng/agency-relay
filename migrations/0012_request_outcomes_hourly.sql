-- Real (non-probe) request outcomes per UTC hour, by every object a console page scopes
-- requests to: the operation, the connection, the account and the key. Operation records,
-- source traffic and an object's timeline read a few rows per hour from here instead of
-- every retained request; one organization-wide 30-day scan of request_audit exceeds D1's
-- per-database resource window and refuses every other query for its duration.
-- It counts the non-probe rows request_audit receives from this migration on: an insert adds
-- its row and a retention delete takes it away. Earlier rows are not backfilled; reading them
-- once is the same full scan this table exists to avoid.
CREATE TABLE request_outcomes_hourly (
  hour TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL,
  upstream_status INTEGER,
  error_code TEXT,
  credential_id TEXT,
  user_id TEXT NOT NULL,
  key_id TEXT,
  requests INTEGER NOT NULL CHECK (requests > 0),
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL
);

-- NULLs never compare equal, so each nullable column groups through a sentinel.
CREATE UNIQUE INDEX request_outcomes_hourly_group ON request_outcomes_hourly(
  hour, plan_id, status, coalesce(upstream_status, -1), coalesce(error_code, ''),
  coalesce(credential_id, ''), user_id, coalesce(key_id, ''));
CREATE INDEX request_outcomes_hourly_credential ON request_outcomes_hourly(credential_id, hour);
CREATE INDEX request_outcomes_hourly_user ON request_outcomes_hourly(user_id, hour);
CREATE INDEX request_outcomes_hourly_key ON request_outcomes_hourly(key_id, hour);

CREATE TRIGGER request_outcomes_hourly_add AFTER INSERT ON request_audit WHEN NEW.is_probe = 0
BEGIN
  INSERT INTO request_outcomes_hourly
    (hour, plan_id, status, upstream_status, error_code, credential_id, user_id, key_id, requests, first_at, last_at)
  VALUES (substr(NEW.created_at, 1, 13), NEW.plan_id, NEW.status, NEW.upstream_status, NEW.error_code,
          NEW.credential_id, NEW.user_id, NEW.key_id, 1, NEW.created_at, NEW.created_at)
  ON CONFLICT DO UPDATE SET
    requests = requests + 1,
    first_at = min(first_at, excluded.first_at),
    last_at = max(last_at, excluded.last_at);
END;

-- A retention delete removes the oldest rows; the group's bounds may then name a removed
-- time within the same hour, which no reader distinguishes from a retained one. A row older
-- than its group's first counted request was written before this migration and was never counted.
CREATE TRIGGER request_outcomes_hourly_remove AFTER DELETE ON request_audit WHEN OLD.is_probe = 0
BEGIN
  DELETE FROM request_outcomes_hourly
  WHERE hour = substr(OLD.created_at, 1, 13) AND plan_id = OLD.plan_id AND status = OLD.status
    AND coalesce(upstream_status, -1) = coalesce(OLD.upstream_status, -1) AND coalesce(error_code, '') = coalesce(OLD.error_code, '')
    AND coalesce(credential_id, '') = coalesce(OLD.credential_id, '') AND user_id = OLD.user_id AND coalesce(key_id, '') = coalesce(OLD.key_id, '')
    AND OLD.created_at >= first_at AND requests = 1;
  UPDATE request_outcomes_hourly SET requests = requests - 1
  WHERE hour = substr(OLD.created_at, 1, 13) AND plan_id = OLD.plan_id AND status = OLD.status
    AND coalesce(upstream_status, -1) = coalesce(OLD.upstream_status, -1) AND coalesce(error_code, '') = coalesce(OLD.error_code, '')
    AND coalesce(credential_id, '') = coalesce(OLD.credential_id, '') AND user_id = OLD.user_id AND coalesce(key_id, '') = coalesce(OLD.key_id, '')
    AND OLD.created_at >= first_at;
END;

-- The grouped columns, the probe flag and the time are fixed once written, as the other
-- request aggregate already requires of the time, plan and status.
CREATE TRIGGER request_outcomes_columns BEFORE UPDATE OF error_code, credential_id, user_id, key_id, is_probe ON request_audit
WHEN NEW.error_code IS NOT OLD.error_code OR NEW.credential_id IS NOT OLD.credential_id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.key_id IS NOT OLD.key_id OR NEW.is_probe IS NOT OLD.is_probe
BEGIN SELECT RAISE(ABORT, 'request_outcomes_columns_immutable'); END;
