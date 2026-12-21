-- A key's latest success and failure per task route are index seeks
-- (`queryClientVerification`), not a walk over every retained request of its owner.
-- The new index leads with `key_id`, so it also serves every lookup the
-- `(key_id, created_at)` index did; no query orders one key's requests by time alone.
CREATE INDEX idx_request_audit_key_plan_status_created ON request_audit(key_id, plan_id, status, created_at);
DROP INDEX idx_request_audit_key_created;
