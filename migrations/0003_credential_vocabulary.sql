-- One name per concept. A credential is named by its id and its capability source
-- (chatgpt or grok); recorded audit actions, audit metadata, request error codes and
-- pending OAuth sessions are rewritten to those names, and the columns that hold a
-- credential id are named credential_id.

UPDATE operator_mutation_audit SET action = CASE action
  WHEN 'credential.codex_create' THEN 'credential.chatgpt_create'
  WHEN 'subscription.grok_create' THEN 'credential.grok_create'
  WHEN 'credential.codex_oauth_start' THEN 'credential.chatgpt_oauth_start'
  WHEN 'credential.codex_oauth_complete' THEN 'credential.chatgpt_oauth_complete'
  WHEN 'credential.codex_refresh' THEN 'credential.chatgpt_refresh'
  WHEN 'credential.codex_import' THEN 'credential.chatgpt_import'
  WHEN 'credential.codex_pause' THEN 'credential.chatgpt_pause'
  WHEN 'credential.codex_resume' THEN 'credential.chatgpt_resume'
  WHEN 'credential.codex_daily_usage' THEN 'credential.chatgpt_daily_usage'
  WHEN 'credential.grok_storage_purge' THEN 'credential.storage_purge'
END
WHERE action IN ('credential.codex_create', 'subscription.grok_create', 'credential.codex_oauth_start',
  'credential.codex_oauth_complete', 'credential.codex_refresh', 'credential.codex_import',
  'credential.codex_pause', 'credential.codex_resume', 'credential.codex_daily_usage',
  'credential.grok_storage_purge');

UPDATE operator_mutation_audit
SET meta = json_remove(json_set(meta, '$.capability_source',
  CASE json_extract(meta, '$.kind') WHEN 'codex' THEN 'chatgpt' ELSE json_extract(meta, '$.kind') END), '$.kind')
WHERE target_type = 'credential' AND json_valid(meta) AND json_extract(meta, '$.kind') IN ('codex', 'grok');

UPDATE operator_mutation_audit
SET meta = json_remove(json_set(meta, '$.replacement_credential_id', json_extract(meta, '$.replacement_account_id')), '$.replacement_account_id')
WHERE json_valid(meta) AND json_type(meta, '$.replacement_account_id') IS NOT NULL;

UPDATE operator_mutation_audit
SET meta = json_remove(json_set(meta, '$.credential_id', json_extract(meta, '$.credential_account_id')), '$.credential_account_id')
WHERE json_valid(meta) AND json_type(meta, '$.credential_account_id') IS NOT NULL;

UPDATE operator_mutation_audit
SET meta = json_remove(json_set(meta, '$.credential_id', json_extract(meta, '$.account_id')), '$.account_id')
WHERE action IN ('xai_access.grant', 'xai_access.revoke') AND json_valid(meta) AND json_type(meta, '$.account_id') IS NOT NULL;

UPDATE request_audit SET error_code = CASE error_code
  WHEN 'codex_auth_not_found' THEN 'credential_not_found'
  WHEN 'subscription_not_found' THEN 'credential_not_found'
  WHEN 'credential_account_not_found' THEN 'credential_not_found'
  WHEN 'missing_codex_auth' THEN 'missing_credential_token'
  WHEN 'missing_subscription_credential' THEN 'missing_credential_token'
  WHEN 'codex_auth_inactive' THEN 'credential_inactive'
  WHEN 'subscription_inactive' THEN 'credential_inactive'
  WHEN 'missing_auth_id' THEN 'missing_credential_id'
  WHEN 'missing_account_id' THEN 'missing_credential_id'
  WHEN 'missing_credential_account' THEN 'missing_credential'
  WHEN 'invalid_credential_account' THEN 'invalid_credential'
END
WHERE error_code IN ('codex_auth_not_found', 'subscription_not_found', 'credential_account_not_found',
  'missing_codex_auth', 'missing_subscription_credential', 'codex_auth_inactive', 'subscription_inactive',
  'missing_auth_id', 'missing_account_id', 'missing_credential_account', 'invalid_credential_account');

UPDATE oauth_pending_sessions SET provider = 'chatgpt' WHERE provider = 'codex';
ALTER TABLE oauth_pending_sessions RENAME COLUMN credential_account_id TO credential_id;

-- The usage ledgers and video jobs record the credential a request used.
DROP TRIGGER response_usage;
DROP TRIGGER video_start_usage;
DROP TRIGGER video_terminal_usage;
DROP VIEW response_usage_facts;

ALTER TABLE usage_daily RENAME COLUMN upstream_id TO credential_id;
ALTER TABLE media_usage_daily RENAME COLUMN upstream_id TO credential_id;
ALTER TABLE video_jobs RENAME COLUMN start_upstream_id TO start_credential_id;

CREATE VIEW response_usage_facts AS
SELECT a.id, a.user_id, substr(a.created_at, 1, 10) AS day, a.plan_id,
       a.response_model, a.created_at,
       coalesce(c.id, '') AS credential_id,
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
LEFT JOIN credentials c ON c.id = a.credential_id AND c.kind = 'shared'
WHERE a.usage_observer = 'responses';

CREATE TRIGGER response_usage AFTER INSERT ON request_audit
BEGIN
  INSERT INTO usage_daily
    (day, user_id, plan_id, response_model, credential_id,
     requests, ok_requests, error_requests, terminal_measurements, confirmed_completions, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, last_seen_at)
  SELECT day, user_id, plan_id, response_model, credential_id,
         1, ok_requests, error_requests, terminal_measurements, confirmed_completions,
         input_tokens, cached_input_tokens, output_tokens, reasoning_tokens,
         total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements,
         api_equivalent_usd_ticks, api_equivalent_measurements, created_at
  FROM response_usage_facts WHERE id = NEW.id
  ON CONFLICT DO UPDATE SET
    requests = requests + excluded.requests,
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

CREATE TRIGGER video_start_usage AFTER INSERT ON video_jobs
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, credential_id, started_jobs, last_seen_at)
  VALUES (substr(NEW.created_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
          coalesce(NEW.start_credential_id, ''), 1, NEW.created_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

CREATE TRIGGER video_terminal_usage AFTER UPDATE OF usage_finalized_at ON video_jobs
WHEN OLD.usage_finalized_at IS NULL AND NEW.usage_finalized_at IS NOT NULL
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, credential_id, completed_jobs, failed_jobs,
     expired_jobs, outputs, video_seconds, output_measurements, duration_measurements,
     provider_cost_usd_ticks, cost_measurements, last_seen_at)
  VALUES (substr(NEW.usage_finalized_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
    coalesce(NEW.start_credential_id, ''), NEW.status = 'done', NEW.status = 'failed', NEW.status = 'expired',
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.outputs, 0) ELSE 0 END,
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.video_seconds, 0) ELSE 0 END,
    NEW.status = 'done' AND NEW.outputs IS NOT NULL, NEW.status = 'done' AND NEW.video_seconds IS NOT NULL,
    CASE WHEN NEW.status = 'done' THEN coalesce(NEW.provider_cost_usd_ticks, 0) ELSE 0 END,
    NEW.status = 'done' AND NEW.provider_cost_usd_ticks IS NOT NULL,
    NEW.usage_finalized_at)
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
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

-- A credential's statuses are a closed set; the selectable rule names only those.
DROP TRIGGER api_key_surface_credentials_selectable_insert;
DROP TRIGGER api_key_surface_credentials_selectable_update;

CREATE TRIGGER api_key_surface_credentials_selectable_insert
BEFORE INSERT ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id
  AND (status IN ('retiring', 'revoked') OR admission_state = 'paused'))
BEGIN SELECT RAISE(ABORT, 'credential_not_selectable'); END;

CREATE TRIGGER api_key_surface_credentials_selectable_update
BEFORE UPDATE ON api_key_surface_credentials
WHEN EXISTS (SELECT 1 FROM credentials WHERE id = NEW.credential_id
  AND (status IN ('retiring', 'revoked') OR admission_state = 'paused'))
BEGIN SELECT RAISE(ABORT, 'credential_not_selectable'); END;
