-- request_audit_daily: the retained request audit counted per UTC day, route, status and
-- upstream status, so the overview and `/admin/request-state` read a few rows per day
-- instead of every retained request in their range. It holds exactly the rows
-- request_audit holds: an insert adds its row and a retention delete takes it away, and a
-- group exists only while one of its rows is retained. `usage_daily` cannot serve: it
-- counts only Responses rows and outlives retention.
-- The grouped columns and latency never change after insert; a write that would change
-- them is refused rather than letting the counts drift.
CREATE TABLE request_audit_daily (
  day TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL,
  upstream_status INTEGER,
  requests INTEGER NOT NULL CHECK (requests > 0),
  latency_ms_total INTEGER NOT NULL,
  latency_measurements INTEGER NOT NULL CHECK (latency_measurements BETWEEN 0 AND requests)
);

-- A request without an upstream status forms its own group; NULLs never compare equal.
CREATE UNIQUE INDEX request_audit_daily_group
  ON request_audit_daily(day, plan_id, status, coalesce(upstream_status, -1));

INSERT INTO request_audit_daily
  (day, plan_id, status, upstream_status, requests, latency_ms_total, latency_measurements)
SELECT substr(created_at, 1, 10), plan_id, status, upstream_status,
       COUNT(*), coalesce(SUM(latency_ms), 0), COUNT(latency_ms)
FROM request_audit
GROUP BY substr(created_at, 1, 10), plan_id, status, upstream_status;

CREATE TRIGGER request_audit_daily_add AFTER INSERT ON request_audit
BEGIN
  INSERT INTO request_audit_daily
    (day, plan_id, status, upstream_status, requests, latency_ms_total, latency_measurements)
  VALUES (substr(NEW.created_at, 1, 10), NEW.plan_id, NEW.status, NEW.upstream_status,
          1, coalesce(NEW.latency_ms, 0), NEW.latency_ms IS NOT NULL)
  ON CONFLICT DO UPDATE SET
    requests = requests + 1,
    latency_ms_total = latency_ms_total + excluded.latency_ms_total,
    latency_measurements = latency_measurements + excluded.latency_measurements;
END;

CREATE TRIGGER request_audit_daily_remove AFTER DELETE ON request_audit
BEGIN
  DELETE FROM request_audit_daily
  WHERE day = substr(OLD.created_at, 1, 10) AND plan_id = OLD.plan_id AND status = OLD.status
    AND coalesce(upstream_status, -1) = coalesce(OLD.upstream_status, -1) AND requests = 1;
  UPDATE request_audit_daily SET
    requests = requests - 1,
    latency_ms_total = latency_ms_total - coalesce(OLD.latency_ms, 0),
    latency_measurements = latency_measurements - (OLD.latency_ms IS NOT NULL)
  WHERE day = substr(OLD.created_at, 1, 10) AND plan_id = OLD.plan_id AND status = OLD.status
    AND coalesce(upstream_status, -1) = coalesce(OLD.upstream_status, -1);
END;

CREATE TRIGGER request_audit_counted_columns BEFORE UPDATE OF created_at, plan_id, status, upstream_status, latency_ms ON request_audit
WHEN NEW.created_at IS NOT OLD.created_at OR NEW.plan_id IS NOT OLD.plan_id OR NEW.status IS NOT OLD.status
  OR NEW.upstream_status IS NOT OLD.upstream_status OR NEW.latency_ms IS NOT OLD.latency_ms
BEGIN SELECT RAISE(ABORT, 'request_audit_counted_columns_immutable'); END;
