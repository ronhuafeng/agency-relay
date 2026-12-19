-- Each route's most recent success and failure are read by index seek instead of
-- aggregating the whole retained audit on every Routes page load.
CREATE INDEX IF NOT EXISTS idx_request_audit_profile_status_created
  ON request_audit(route_profile_id, status, created_at);
