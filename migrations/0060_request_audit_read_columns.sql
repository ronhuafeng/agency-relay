-- Every request stored the client's session and thread ids and the upstream's
-- response id, and nothing read them back. A request is identified by its own
-- `id` and `request_id`; the transport trace keeps the session and thread.
ALTER TABLE request_audit DROP COLUMN session_id;
ALTER TABLE request_audit DROP COLUMN thread_id;
ALTER TABLE request_audit DROP COLUMN response_id;
