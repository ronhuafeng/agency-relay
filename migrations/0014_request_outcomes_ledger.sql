-- One request aggregate. request_outcomes_hourly counts the real (non-probe) requests the retained
-- request_audit holds, per UTC hour and every object a console page scopes requests to (operation,
-- status, upstream status, error code, connection, account, key), with their first and latest time
-- and latency. Every request total the console and `/admin/request-state` show is read from here;
-- an insert adds its row and a retention delete takes it away.
-- It is rebuilt only from the hour the previous hourly table started: earlier rows are not counted.
-- Counting them means scanning the whole retained request_audit, which exceeds D1's per-database
-- resource window and refuses the proxy's own queries for its duration.
DROP TRIGGER request_audit_daily_add;
DROP TRIGGER request_audit_daily_remove;
DROP TRIGGER request_audit_counted_columns;
DROP TRIGGER request_outcomes_hourly_add;
DROP TRIGGER request_outcomes_hourly_remove;
DROP TRIGGER request_outcomes_columns;
DROP TABLE request_audit_daily;

CREATE TABLE request_outcomes_hourly_next (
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
  last_at TEXT NOT NULL,
  latency_ms_total INTEGER NOT NULL,
  latency_measurements INTEGER NOT NULL CHECK (latency_measurements BETWEEN 0 AND requests)
);

INSERT INTO request_outcomes_hourly_next
  (hour, plan_id, status, upstream_status, error_code, credential_id, user_id, key_id,
   requests, first_at, last_at, latency_ms_total, latency_measurements)
SELECT substr(created_at, 1, 13), plan_id, status, upstream_status, error_code, credential_id, user_id, key_id,
       COUNT(*), MIN(created_at), MAX(created_at), coalesce(SUM(latency_ms), 0), COUNT(latency_ms)
FROM request_audit
WHERE is_probe = 0 AND created_at >= (SELECT substr(MIN(first_at), 1, 13) FROM request_outcomes_hourly)
GROUP BY substr(created_at, 1, 13), plan_id, status, upstream_status, error_code, credential_id, user_id, key_id;

DROP TABLE request_outcomes_hourly;
ALTER TABLE request_outcomes_hourly_next RENAME TO request_outcomes_hourly;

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
    (hour, plan_id, status, upstream_status, error_code, credential_id, user_id, key_id,
     requests, first_at, last_at, latency_ms_total, latency_measurements)
  VALUES (substr(NEW.created_at, 1, 13), NEW.plan_id, NEW.status, NEW.upstream_status, NEW.error_code,
          NEW.credential_id, NEW.user_id, NEW.key_id, 1, NEW.created_at, NEW.created_at,
          coalesce(NEW.latency_ms, 0), NEW.latency_ms IS NOT NULL)
  ON CONFLICT DO UPDATE SET
    requests = requests + 1,
    first_at = min(first_at, excluded.first_at),
    last_at = max(last_at, excluded.last_at),
    latency_ms_total = latency_ms_total + excluded.latency_ms_total,
    latency_measurements = latency_measurements + excluded.latency_measurements;
END;

-- A retention delete removes the oldest rows; the group's bounds may then name a removed time within
-- the same hour, which no reader distinguishes from a retained one. A row with no group was never
-- counted, and its delete changes nothing.
CREATE TRIGGER request_outcomes_hourly_remove AFTER DELETE ON request_audit WHEN OLD.is_probe = 0
BEGIN
  DELETE FROM request_outcomes_hourly
  WHERE hour = substr(OLD.created_at, 1, 13) AND plan_id = OLD.plan_id AND status = OLD.status
    AND coalesce(upstream_status, -1) = coalesce(OLD.upstream_status, -1) AND coalesce(error_code, '') = coalesce(OLD.error_code, '')
    AND coalesce(credential_id, '') = coalesce(OLD.credential_id, '') AND user_id = OLD.user_id AND coalesce(key_id, '') = coalesce(OLD.key_id, '')
    AND requests = 1;
  UPDATE request_outcomes_hourly SET
    requests = requests - 1,
    latency_ms_total = latency_ms_total - coalesce(OLD.latency_ms, 0),
    latency_measurements = latency_measurements - (OLD.latency_ms IS NOT NULL)
  WHERE hour = substr(OLD.created_at, 1, 13) AND plan_id = OLD.plan_id AND status = OLD.status
    AND coalesce(upstream_status, -1) = coalesce(OLD.upstream_status, -1) AND coalesce(error_code, '') = coalesce(OLD.error_code, '')
    AND coalesce(credential_id, '') = coalesce(OLD.credential_id, '') AND user_id = OLD.user_id AND coalesce(key_id, '') = coalesce(OLD.key_id, '');
END;

-- Every counted column is fixed once written; a write that would change one is refused rather than
-- letting the counts drift.
CREATE TRIGGER request_audit_counted_columns BEFORE UPDATE OF
  created_at, plan_id, status, upstream_status, latency_ms, error_code, credential_id, user_id, key_id, is_probe ON request_audit
WHEN NEW.created_at IS NOT OLD.created_at OR NEW.plan_id IS NOT OLD.plan_id OR NEW.status IS NOT OLD.status
  OR NEW.upstream_status IS NOT OLD.upstream_status OR NEW.latency_ms IS NOT OLD.latency_ms
  OR NEW.error_code IS NOT OLD.error_code OR NEW.credential_id IS NOT OLD.credential_id OR NEW.user_id IS NOT OLD.user_id
  OR NEW.key_id IS NOT OLD.key_id OR NEW.is_probe IS NOT OLD.is_probe
BEGIN SELECT RAISE(ABORT, 'request_audit_counted_columns_immutable'); END;

-- request_audit.egress is unused and no longer written; dropping the column would rewrite the whole
-- retained audit. Nothing reads by egress or by key admission time.
DROP INDEX request_traffic;
DROP INDEX idx_credit_admissions_key_time;
ALTER TABLE probes DROP COLUMN colo;
