-- One name for the Execution Plan id, one credential id per attempt, two account kinds.
-- Usage that no current plan owns is folded into its plan or removed.
PRAGMA defer_foreign_keys = true;

DROP TRIGGER response_usage_split;
DROP TRIGGER credit_admissions_terminal_identity;
DROP TRIGGER credit_admissions_terminal_confirm;
DROP TRIGGER credit_admissions_confirmation_witness;
DROP TRIGGER video_jobs_usage_after_insert;
DROP TRIGGER video_jobs_usage_after_terminal;
DROP TRIGGER video_start_usage_split;
DROP TRIGGER video_terminal_usage_split;
DROP VIEW response_usage_facts;
DROP VIEW observed_media_starts;

ALTER TABLE usage_daily RENAME COLUMN route_profile_id TO plan_id;
ALTER TABLE usage_upstream_daily RENAME COLUMN route_profile_id TO plan_id;
ALTER TABLE media_usage_daily RENAME COLUMN route_profile_id TO plan_id;
ALTER TABLE media_usage_upstream_daily RENAME COLUMN route_profile_id TO plan_id;

-- Codex usage recorded before plans were distinguished belongs to the Responses plan.
INSERT INTO usage_daily (user_id, day, plan_id, response_model, requests, ok_requests, error_requests, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, terminal_measurements, confirmed_completions, first_seen_at, last_seen_at)
SELECT user_id, day, 'codex.responses', response_model, requests, ok_requests, error_requests, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, terminal_measurements, confirmed_completions, first_seen_at, last_seen_at
FROM usage_daily WHERE plan_id = 'codex.historical.responses'
ON CONFLICT (user_id, day, plan_id, response_model) DO UPDATE SET
  requests = requests + excluded.requests,
  ok_requests = ok_requests + excluded.ok_requests,
  error_requests = error_requests + excluded.error_requests,
  input_tokens = input_tokens + excluded.input_tokens,
  cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
  output_tokens = output_tokens + excluded.output_tokens,
  reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
  total_tokens = total_tokens + excluded.total_tokens,
  token_measurements = token_measurements + excluded.token_measurements,
  provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
  cost_measurements = cost_measurements + excluded.cost_measurements,
  api_equivalent_usd_ticks = api_equivalent_usd_ticks + excluded.api_equivalent_usd_ticks,
  api_equivalent_measurements = api_equivalent_measurements + excluded.api_equivalent_measurements,
  terminal_measurements = terminal_measurements + excluded.terminal_measurements,
  confirmed_completions = confirmed_completions + excluded.confirmed_completions,
  first_seen_at = CASE WHEN first_seen_at IS NULL OR excluded.first_seen_at < first_seen_at
                       THEN excluded.first_seen_at ELSE first_seen_at END,
  last_seen_at = max(last_seen_at, excluded.last_seen_at);
-- Usage without a plan cannot be attributed to a service.
DELETE FROM usage_daily WHERE plan_id IN ('codex.historical.responses', 'N/A');
DELETE FROM media_usage_daily WHERE plan_id = 'N/A';
DELETE FROM media_usage_upstream_daily WHERE plan_id = 'N/A';

CREATE TABLE video_jobs_next (
  request_id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  capability TEXT NOT NULL CHECK (capability IN ('video_generation', 'video_edit', 'video_extension')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'done', 'failed', 'expired')),
  video_seconds REAL CHECK (video_seconds IS NULL OR video_seconds >= 0),
  outputs INTEGER CHECK (outputs IS NULL OR outputs >= 0),
  provider_cost_usd_ticks INTEGER CHECK (provider_cost_usd_ticks IS NULL OR provider_cost_usd_ticks >= 0),
  start_upstream_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  terminal_at TEXT,
  usage_finalized_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
INSERT INTO video_jobs_next
SELECT request_id_hash, user_id, route_profile_id, capability, status, video_seconds, outputs,
       provider_cost_usd_ticks, start_upstream_id, created_at, updated_at, terminal_at, usage_finalized_at
FROM video_jobs;
DROP TABLE video_jobs;
ALTER TABLE video_jobs_next RENAME TO video_jobs;
CREATE INDEX idx_video_jobs_user_created ON video_jobs(user_id, created_at);
CREATE INDEX idx_video_jobs_updated ON video_jobs(updated_at);

CREATE TABLE request_audit_next (
  id TEXT PRIMARY KEY,
  request_id TEXT,
  plan_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  key_id TEXT,
  credential_id TEXT,
  usage_observer TEXT NOT NULL DEFAULT 'none' CHECK (usage_observer IN ('responses', 'image', 'video', 'none')),
  response_model TEXT NOT NULL DEFAULT 'N/A',
  status TEXT NOT NULL,
  upstream_status INTEGER,
  error_code TEXT,
  terminal_event TEXT,
  observation_error_code TEXT,
  session_id TEXT,
  thread_id TEXT,
  response_id TEXT,
  latency_ms INTEGER,
  input_tokens INTEGER,
  cached_input_tokens INTEGER,
  cache_write_input_tokens INTEGER CHECK (cache_write_input_tokens >= 0),
  output_tokens INTEGER,
  reasoning_tokens INTEGER,
  total_tokens INTEGER,
  provider_cost_usd_ticks INTEGER CHECK (provider_cost_usd_ticks >= 0),
  api_equivalent_usd_ticks INTEGER CHECK (api_equivalent_usd_ticks >= 0),
  api_price_version TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
INSERT INTO request_audit_next
SELECT id, request_id, route_profile_id, user_id, key_id,
       coalesce(subscription_account_id, codex_auth_id),
       coalesce(usage_observer, CASE
         WHEN route_profile_id IN ('codex.responses', 'grok.production.responses', 'xai.production.responses') THEN 'responses'
         WHEN route_profile_id IN ('grok.production.images_generations', 'grok.production.images_edits', 'xai.production.images_generations', 'xai.production.images_edits') THEN 'image'
         WHEN route_profile_id IN ('grok.production.videos_generations', 'grok.production.videos_edits', 'grok.production.videos_extensions', 'grok.production.videos_poll', 'xai.production.videos_generations', 'xai.production.videos_edits', 'xai.production.videos_extensions', 'xai.production.video') THEN 'video'
         ELSE 'none' END),
       response_model, status, upstream_status, error_code, terminal_event, observation_error_code,
       session_id, thread_id, response_id, latency_ms, input_tokens, cached_input_tokens,
       cache_write_input_tokens, output_tokens, reasoning_tokens, total_tokens,
       provider_cost_usd_ticks, api_equivalent_usd_ticks, api_price_version, created_at
FROM request_audit;
DROP TABLE request_audit;
ALTER TABLE request_audit_next RENAME TO request_audit;
CREATE INDEX idx_request_audit_created ON request_audit(created_at);
CREATE INDEX idx_request_audit_user_created ON request_audit(user_id, created_at);
CREATE INDEX idx_request_audit_key_created ON request_audit(key_id, created_at);
CREATE INDEX idx_request_audit_request_id ON request_audit(request_id);
CREATE INDEX idx_request_audit_plan_status_created ON request_audit(plan_id, status, created_at);

-- Dropping a parent table deletes its rows first, so the rows it would cascade to are set aside.
CREATE TABLE users_rows AS SELECT * FROM users;
CREATE TABLE xai_connection_access_rows AS SELECT * FROM xai_connection_access;
DELETE FROM xai_connection_access;
DROP TABLE users;
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  canonical_email TEXT,
  login_capable INTEGER NOT NULL DEFAULT 0
    CHECK (login_capable IN (0, 1) AND (login_capable = 0 OR canonical_email IS NOT NULL)),
  console_session_epoch INTEGER NOT NULL DEFAULT 0,
  account_kind TEXT NOT NULL CHECK (account_kind IN ('human', 'service')),
  display_name TEXT,
  admin_protected INTEGER NOT NULL DEFAULT 0
    CHECK (admin_protected IN (0, 1) AND (admin_protected = 0 OR (
      role = 'admin' AND status = 'active' AND account_kind = 'human' AND login_capable = 1
    )))
);
INSERT INTO users SELECT * FROM users_rows;
INSERT INTO xai_connection_access SELECT * FROM xai_connection_access_rows;
DROP TABLE users_rows;
DROP TABLE xai_connection_access_rows;
CREATE UNIQUE INDEX idx_users_login_canonical_email
  ON users(canonical_email)
  WHERE login_capable = 1;
CREATE UNIQUE INDEX users_service_name_unique
  ON users(lower(trim(display_name)))
  WHERE account_kind = 'service';
CREATE TRIGGER users_service_identity_insert BEFORE INSERT ON users
WHEN NEW.account_kind = 'service' AND (
  NEW.login_capable <> 0 OR NEW.email IS NOT NULL OR NEW.canonical_email IS NOT NULL
  OR NEW.role <> 'user' OR NEW.display_name IS NULL
  OR length(trim(NEW.display_name)) NOT BETWEEN 1 AND 64
)
BEGIN SELECT RAISE(ABORT, 'invalid_service_identity'); END;
CREATE TRIGGER users_service_identity_update BEFORE UPDATE ON users
WHEN NEW.account_kind <> OLD.account_kind OR
  (NEW.account_kind = 'service' AND (
    NEW.login_capable <> 0 OR NEW.email IS NOT NULL OR NEW.canonical_email IS NOT NULL
    OR NEW.role <> 'user' OR NEW.display_name IS NULL
    OR length(trim(NEW.display_name)) NOT BETWEEN 1 AND 64
  ))
BEGIN SELECT RAISE(ABORT, 'invalid_service_identity'); END;
CREATE TRIGGER runtime_access_on_human_disable
AFTER UPDATE OF status ON users
WHEN OLD.account_kind = 'human' AND OLD.status = 'active' AND NEW.status = 'disabled'
BEGIN
  UPDATE runtime_installation_access SET revision = revision + 1, updated_at = NEW.updated_at
  WHERE user_id = NEW.id;
END;

-- A pending authorization or a console session past its expiry can never be used again.
DELETE FROM oauth_pending_sessions WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
DELETE FROM console_sessions WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

CREATE TRIGGER video_jobs_usage_after_insert
AFTER INSERT ON video_jobs
BEGIN
  INSERT INTO media_usage_daily
    (user_id, day, plan_id, capability, started_jobs, completed_jobs,
     failed_jobs, expired_jobs, outputs, video_seconds, output_measurements,
     duration_measurements, provider_cost_usd_ticks, cost_measurements,
     first_seen_at, last_seen_at)
  VALUES
    (NEW.user_id, substr(NEW.created_at, 1, 10), NEW.plan_id,
     NEW.capability, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0,
     NEW.created_at, NEW.created_at)
  ON CONFLICT(user_id, day, plan_id, capability) DO UPDATE SET
    started_jobs = media_usage_daily.started_jobs + 1,
    first_seen_at = MIN(media_usage_daily.first_seen_at, excluded.first_seen_at),
    last_seen_at = MAX(media_usage_daily.last_seen_at, excluded.last_seen_at);
END;
CREATE TRIGGER video_jobs_usage_after_terminal
AFTER UPDATE OF usage_finalized_at ON video_jobs
WHEN OLD.usage_finalized_at IS NULL AND NEW.usage_finalized_at IS NOT NULL
BEGIN
  INSERT INTO media_usage_daily
    (user_id, day, plan_id, capability, started_jobs, completed_jobs,
     failed_jobs, expired_jobs, outputs, video_seconds, output_measurements,
     duration_measurements, provider_cost_usd_ticks, cost_measurements,
     first_seen_at, last_seen_at)
  VALUES
    (NEW.user_id, substr(NEW.usage_finalized_at, 1, 10), NEW.plan_id,
     NEW.capability,
     0,
     CASE WHEN NEW.status = 'done' THEN 1 ELSE 0 END,
     CASE WHEN NEW.status = 'failed' THEN 1 ELSE 0 END,
     CASE WHEN NEW.status = 'expired' THEN 1 ELSE 0 END,
     CASE WHEN NEW.status = 'done' THEN COALESCE(NEW.outputs, 0) ELSE 0 END,
     CASE WHEN NEW.status = 'done' THEN COALESCE(NEW.video_seconds, 0) ELSE 0 END,
     CASE WHEN NEW.status = 'done' AND NEW.outputs IS NOT NULL THEN 1 ELSE 0 END,
     CASE WHEN NEW.status = 'done' AND NEW.video_seconds IS NOT NULL THEN 1 ELSE 0 END,
     CASE WHEN NEW.status = 'done' THEN COALESCE(NEW.provider_cost_usd_ticks, 0) ELSE 0 END,
     CASE WHEN NEW.status = 'done' AND NEW.provider_cost_usd_ticks IS NOT NULL THEN 1 ELSE 0 END,
     NEW.usage_finalized_at, NEW.usage_finalized_at)
  ON CONFLICT(user_id, day, plan_id, capability) DO UPDATE SET
    completed_jobs = media_usage_daily.completed_jobs + excluded.completed_jobs,
    failed_jobs = media_usage_daily.failed_jobs + excluded.failed_jobs,
    expired_jobs = media_usage_daily.expired_jobs + excluded.expired_jobs,
    outputs = media_usage_daily.outputs + excluded.outputs,
    video_seconds = media_usage_daily.video_seconds + excluded.video_seconds,
    output_measurements = media_usage_daily.output_measurements + excluded.output_measurements,
    duration_measurements = media_usage_daily.duration_measurements + excluded.duration_measurements,
    provider_cost_usd_ticks = media_usage_daily.provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = media_usage_daily.cost_measurements + excluded.cost_measurements,
    first_seen_at = MIN(media_usage_daily.first_seen_at, excluded.first_seen_at),
    last_seen_at = MAX(media_usage_daily.last_seen_at, excluded.last_seen_at);
END;
CREATE TRIGGER video_start_usage_split AFTER INSERT ON video_jobs
BEGIN
  INSERT INTO media_usage_upstream_daily
    (user_id, day, plan_id, capability, upstream_id, started_jobs, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, substr(NEW.created_at, 1, 10), NEW.plan_id, NEW.capability,
          coalesce(NEW.start_upstream_id, ''), 1, NEW.created_at, NEW.created_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    first_seen_at = min(first_seen_at, excluded.first_seen_at),
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;
CREATE TRIGGER video_terminal_usage_split AFTER UPDATE OF usage_finalized_at ON video_jobs
WHEN OLD.usage_finalized_at IS NULL AND NEW.usage_finalized_at IS NOT NULL
BEGIN
  INSERT INTO media_usage_upstream_daily
    (user_id, day, plan_id, capability, upstream_id, completed_jobs, failed_jobs,
     expired_jobs, outputs, video_seconds, output_measurements, duration_measurements,
     provider_cost_usd_ticks, cost_measurements, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, substr(NEW.usage_finalized_at, 1, 10), NEW.plan_id, NEW.capability,
    coalesce(NEW.start_upstream_id, ''), NEW.status = 'done', NEW.status = 'failed', NEW.status = 'expired',
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.outputs, 0) ELSE 0 END,
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.video_seconds, 0) ELSE 0 END,
    NEW.status = 'done' AND NEW.outputs IS NOT NULL, NEW.status = 'done' AND NEW.video_seconds IS NOT NULL,
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.provider_cost_usd_ticks, 0) ELSE 0 END,
    NEW.status = 'done' AND NEW.provider_cost_usd_ticks IS NOT NULL,
    NEW.usage_finalized_at, NEW.usage_finalized_at)
  ON CONFLICT DO UPDATE SET
    completed_jobs = completed_jobs + excluded.completed_jobs,
    failed_jobs = failed_jobs + excluded.failed_jobs,
    expired_jobs = expired_jobs + excluded.expired_jobs,
    outputs = outputs + excluded.outputs,
    video_seconds = video_seconds + excluded.video_seconds,
    output_measurements = output_measurements + excluded.output_measurements,
    duration_measurements = duration_measurements + excluded.duration_measurements,
    provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = cost_measurements + excluded.cost_measurements,
    first_seen_at = min(first_seen_at, excluded.first_seen_at),
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;
CREATE VIEW observed_media_starts AS
SELECT user_id, day, plan_id, capability, upstream_id, completed_jobs,
       failed_jobs, outputs, output_measurements, provider_cost_usd_ticks,
       cost_measurements, last_seen_at
FROM media_usage_upstream_daily WHERE 0;
CREATE TRIGGER media_start_usage INSTEAD OF INSERT ON observed_media_starts
BEGIN
  INSERT INTO media_usage_daily
    (user_id, day, plan_id, capability, started_jobs, completed_jobs,
     failed_jobs, outputs, output_measurements, provider_cost_usd_ticks,
     cost_measurements, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, NEW.day, NEW.plan_id, NEW.capability, 1, NEW.completed_jobs,
    NEW.failed_jobs, NEW.outputs, NEW.output_measurements, NEW.provider_cost_usd_ticks,
    NEW.cost_measurements, NEW.last_seen_at, NEW.last_seen_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    completed_jobs = completed_jobs + excluded.completed_jobs,
    failed_jobs = failed_jobs + excluded.failed_jobs,
    outputs = outputs + excluded.outputs,
    output_measurements = output_measurements + excluded.output_measurements,
    provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = cost_measurements + excluded.cost_measurements,
    first_seen_at = min(first_seen_at, excluded.first_seen_at),
    last_seen_at = max(last_seen_at, excluded.last_seen_at);

  INSERT INTO media_usage_upstream_daily
    (user_id, day, plan_id, capability, upstream_id, started_jobs, completed_jobs,
     failed_jobs, outputs, output_measurements, provider_cost_usd_ticks,
     cost_measurements, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, NEW.day, NEW.plan_id, NEW.capability, NEW.upstream_id, 1, NEW.completed_jobs,
    NEW.failed_jobs, NEW.outputs, NEW.output_measurements, NEW.provider_cost_usd_ticks,
    NEW.cost_measurements, NEW.last_seen_at, NEW.last_seen_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    completed_jobs = completed_jobs + excluded.completed_jobs,
    failed_jobs = failed_jobs + excluded.failed_jobs,
    outputs = outputs + excluded.outputs,
    output_measurements = output_measurements + excluded.output_measurements,
    provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = cost_measurements + excluded.cost_measurements,
    first_seen_at = min(first_seen_at, excluded.first_seen_at),
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;
CREATE VIEW response_usage_facts AS
SELECT a.id, a.user_id, substr(a.created_at, 1, 10) AS day, a.plan_id,
       a.response_model, a.created_at,
       coalesce(c.id, s.id, '') AS upstream_id,
       a.status = 'ok' AS ok_requests, a.status = 'error' AS error_requests,
       a.terminal_event IS NOT NULL AS terminal_measurements,
       CASE WHEN a.terminal_event = 'completed' AND a.status = 'ok' AND a.upstream_status BETWEEN 200 AND 299
            THEN 1 ELSE 0 END AS confirmed_completions,
       coalesce(a.input_tokens, 0) AS input_tokens,
       coalesce(a.cached_input_tokens, 0) AS cached_input_tokens,
       coalesce(a.output_tokens, 0) AS output_tokens,
       coalesce(a.reasoning_tokens, 0) AS reasoning_tokens,
       coalesce(a.total_tokens, 0) AS total_tokens,
       a.total_tokens IS NOT NULL AS token_measurements,
       coalesce(a.provider_cost_usd_ticks, 0) AS provider_cost_usd_ticks,
       a.provider_cost_usd_ticks IS NOT NULL AS cost_measurements,
       coalesce(a.api_equivalent_usd_ticks, 0) AS api_equivalent_usd_ticks,
       a.api_equivalent_usd_ticks IS NOT NULL AS api_equivalent_measurements
FROM request_audit a
LEFT JOIN codex_auths c ON a.plan_id LIKE 'codex.%' AND c.kind = 'shared' AND c.id = a.credential_id
LEFT JOIN subscription_accounts s ON (a.plan_id LIKE 'grok.%' OR a.plan_id LIKE 'xai.%')
  AND s.capability_source = 'grok' AND s.id = a.credential_id
WHERE a.usage_observer = 'responses';
CREATE TRIGGER response_usage_split AFTER INSERT ON request_audit
BEGIN
  INSERT INTO usage_upstream_daily
  SELECT user_id, day, plan_id, response_model, upstream_id,
         1, ok_requests, error_requests, terminal_measurements, confirmed_completions,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
         total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements,
         api_equivalent_usd_ticks, api_equivalent_measurements, created_at
  FROM response_usage_facts WHERE id = NEW.id
  ON CONFLICT DO UPDATE SET
    requests = requests + 1,
    ok_requests = ok_requests + excluded.ok_requests,
    error_requests = error_requests + excluded.error_requests,
    terminal_measurements = terminal_measurements + excluded.terminal_measurements,
    confirmed_completions = confirmed_completions + excluded.confirmed_completions,
    input_tokens = input_tokens + excluded.input_tokens,
    cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
    output_tokens = output_tokens + excluded.output_tokens,
    reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
    total_tokens = total_tokens + excluded.total_tokens,
    token_measurements = token_measurements + excluded.token_measurements,
    provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
    cost_measurements = cost_measurements + excluded.cost_measurements,
    api_equivalent_usd_ticks = api_equivalent_usd_ticks + excluded.api_equivalent_usd_ticks,
    api_equivalent_measurements = api_equivalent_measurements + excluded.api_equivalent_measurements,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;
CREATE TRIGGER credit_admissions_confirmation_witness
BEFORE UPDATE OF terminal_confirmed ON credit_admissions
WHEN OLD.terminal_confirmed = 0 AND NEW.terminal_confirmed = 1 AND NOT EXISTS (
  SELECT 1 FROM request_audit WHERE id = NEW.attempt_id
    AND user_id IS NEW.user_id AND key_id IS NEW.key_id AND plan_id IS NEW.plan_id
)
BEGIN SELECT RAISE(ABORT, 'credit_terminal_witness_missing'); END;
CREATE TRIGGER credit_admissions_terminal_identity
BEFORE INSERT ON request_audit
WHEN EXISTS (
  SELECT 1 FROM credit_admissions WHERE attempt_id = NEW.id
    AND (user_id IS NOT NEW.user_id OR key_id IS NOT NEW.key_id OR plan_id IS NOT NEW.plan_id)
)
BEGIN SELECT RAISE(ABORT, 'credit_terminal_identity_mismatch'); END;
CREATE TRIGGER credit_admissions_terminal_confirm
AFTER INSERT ON request_audit
BEGIN
  UPDATE credit_admissions SET terminal_confirmed = 1 WHERE attempt_id = NEW.id;
END;
