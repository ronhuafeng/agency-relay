-- Preserve the original daily ledgers and their keys. The optional organization
-- breakdown is accepted only when its measurements reconcile with a daily row.
-- Older Workers still writing during cutover identify Responses by the three
-- plans then in service. New writers specify the observer explicitly.
ALTER TABLE request_audit ADD COLUMN usage_observer TEXT;
CREATE VIEW response_usage_facts AS
SELECT a.id, a.user_id, substr(a.created_at, 1, 10) AS day, a.route_profile_id,
       a.response_model, a.created_at,
       CASE
         WHEN a.codex_auth_id IS NOT NULL AND a.subscription_account_id IS NOT NULL
              AND a.codex_auth_id <> a.subscription_account_id THEN ''
         ELSE coalesce(c.id, s.id, '')
       END AS upstream_id,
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
LEFT JOIN codex_auths c ON a.route_profile_id LIKE 'codex.%' AND c.kind = 'shared'
  AND c.id = coalesce(a.codex_auth_id, a.subscription_account_id)
LEFT JOIN subscription_accounts s ON (a.route_profile_id LIKE 'grok.%' OR a.route_profile_id LIKE 'xai.%')
  AND a.codex_auth_id IS NULL AND s.capability_source = 'grok' AND s.id = a.subscription_account_id
WHERE a.usage_observer = 'responses' OR (a.usage_observer IS NULL
  AND a.route_profile_id IN ('codex.responses', 'grok.production.responses', 'xai.production.responses'));

-- The empty key represents unrecorded or non-public identity. Never persist
-- personal connection identifiers in the organization breakdown.
CREATE TABLE usage_upstream_daily (
  user_id TEXT NOT NULL, day TEXT NOT NULL, route_profile_id TEXT NOT NULL,
  response_model TEXT NOT NULL, upstream_id TEXT NOT NULL,
  requests INTEGER NOT NULL, ok_requests INTEGER NOT NULL, error_requests INTEGER NOT NULL,
  terminal_measurements INTEGER NOT NULL, confirmed_completions INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL, cached_input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL, reasoning_tokens INTEGER NOT NULL, total_tokens INTEGER NOT NULL,
  token_measurements INTEGER NOT NULL, provider_cost_usd_ticks INTEGER NOT NULL,
  cost_measurements INTEGER NOT NULL, api_equivalent_usd_ticks INTEGER NOT NULL,
  api_equivalent_measurements INTEGER NOT NULL, last_seen_at TEXT NOT NULL,
  PRIMARY KEY (day, user_id, route_profile_id, response_model, upstream_id)
) WITHOUT ROWID;

INSERT INTO usage_upstream_daily
SELECT user_id, day, route_profile_id, response_model, upstream_id,
       count(*), sum(ok_requests), sum(error_requests), sum(terminal_measurements), sum(confirmed_completions),
       sum(input_tokens), sum(cached_input_tokens), sum(output_tokens), sum(reasoning_tokens),
       sum(total_tokens), sum(token_measurements), sum(provider_cost_usd_ticks), sum(cost_measurements),
       sum(api_equivalent_usd_ticks), sum(api_equivalent_measurements), max(created_at)
FROM response_usage_facts
GROUP BY day, user_id, route_profile_id, response_model, upstream_id;

CREATE TRIGGER response_usage_split AFTER INSERT ON request_audit
BEGIN
  INSERT INTO usage_upstream_daily
  SELECT user_id, day, route_profile_id, response_model, upstream_id,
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

-- Media has separate start/terminal semantics. Legacy video jobs did not
-- record a connection. A later poll must never supply the missing identity.
ALTER TABLE video_jobs ADD COLUMN start_upstream_id TEXT;
CREATE TABLE media_usage_upstream_daily (
  user_id TEXT NOT NULL, day TEXT NOT NULL, route_profile_id TEXT NOT NULL, capability TEXT NOT NULL,
  started_jobs INTEGER NOT NULL DEFAULT 0, completed_jobs INTEGER NOT NULL DEFAULT 0,
  failed_jobs INTEGER NOT NULL DEFAULT 0, expired_jobs INTEGER NOT NULL DEFAULT 0,
  outputs INTEGER NOT NULL DEFAULT 0, video_seconds REAL NOT NULL DEFAULT 0,
  output_measurements INTEGER NOT NULL DEFAULT 0, duration_measurements INTEGER NOT NULL DEFAULT 0,
  provider_cost_usd_ticks INTEGER NOT NULL DEFAULT 0, cost_measurements INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, upstream_id TEXT NOT NULL,
  PRIMARY KEY (day, user_id, route_profile_id, capability, upstream_id)
) WITHOUT ROWID;

INSERT INTO media_usage_upstream_daily
SELECT user_id, day, route_profile_id, capability, started_jobs, completed_jobs,
       failed_jobs, expired_jobs, outputs, video_seconds, output_measurements,
       duration_measurements, provider_cost_usd_ticks, cost_measurements,
       first_seen_at, last_seen_at, ''
FROM media_usage_daily;

CREATE TRIGGER video_start_usage_split AFTER INSERT ON video_jobs
BEGIN
  INSERT INTO media_usage_upstream_daily
    (user_id, day, route_profile_id, capability, upstream_id, started_jobs, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, substr(NEW.created_at, 1, 10), NEW.route_profile_id, NEW.capability,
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
    (user_id, day, route_profile_id, capability, upstream_id, completed_jobs, failed_jobs,
     expired_jobs, outputs, video_seconds, output_measurements, duration_measurements,
     provider_cost_usd_ticks, cost_measurements, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, substr(NEW.usage_finalized_at, 1, 10), NEW.route_profile_id, NEW.capability,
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

-- A write-only view lets image observations and starts without a job ID
-- post both daily projections in one statement. No raw event is retained.
CREATE VIEW observed_media_starts AS
SELECT user_id, day, route_profile_id, capability, upstream_id, completed_jobs,
       failed_jobs, outputs, output_measurements, provider_cost_usd_ticks,
       cost_measurements, last_seen_at
FROM media_usage_upstream_daily WHERE 0;

CREATE TRIGGER media_start_usage INSTEAD OF INSERT ON observed_media_starts
BEGIN
  INSERT INTO media_usage_daily
    (user_id, day, route_profile_id, capability, started_jobs, completed_jobs,
     failed_jobs, outputs, output_measurements, provider_cost_usd_ticks,
     cost_measurements, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, NEW.day, NEW.route_profile_id, NEW.capability, 1, NEW.completed_jobs,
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
    (user_id, day, route_profile_id, capability, upstream_id, started_jobs, completed_jobs,
     failed_jobs, outputs, output_measurements, provider_cost_usd_ticks,
     cost_measurements, first_seen_at, last_seen_at)
  VALUES (NEW.user_id, NEW.day, NEW.route_profile_id, NEW.capability, NEW.upstream_id, 1, NEW.completed_jobs,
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
