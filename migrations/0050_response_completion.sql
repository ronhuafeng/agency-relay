-- Old attempts retain unknown terminal state. HTTP 2xx alone proves no completion.
ALTER TABLE request_audit ADD COLUMN terminal_event TEXT; -- completed, incomplete, failed, error or NULL
ALTER TABLE request_audit ADD COLUMN observation_error_code TEXT;
ALTER TABLE usage_daily ADD COLUMN terminal_measurements INTEGER NOT NULL DEFAULT 0;
ALTER TABLE usage_daily ADD COLUMN confirmed_completions INTEGER NOT NULL DEFAULT 0;
