-- One usage ledger per kind. Each ledger carries the upstream connection as a
-- dimension, so a daily total is a sum over it and every fact is written once.
-- Until now each fact was written to a daily table and again to a per-upstream
-- table, and readers reconciled the two.
PRAGMA defer_foreign_keys = true;

DROP TRIGGER response_usage_split;
DROP TRIGGER video_jobs_usage_after_insert;
DROP TRIGGER video_jobs_usage_after_terminal;
DROP TRIGGER video_start_usage_split;
DROP TRIGGER video_terminal_usage_split;
DROP TRIGGER media_start_usage;
DROP VIEW observed_media_starts;

-- Responses. The per-upstream rows are kept as they are. Whatever the daily
-- table holds beyond them has no recorded upstream and goes under ''.
CREATE TABLE usage_ledger (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  response_model TEXT NOT NULL DEFAULT 'N/A',
  upstream_id TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL DEFAULT 0,
  ok_requests INTEGER NOT NULL DEFAULT 0,
  error_requests INTEGER NOT NULL DEFAULT 0,
  terminal_measurements INTEGER NOT NULL DEFAULT 0,
  confirmed_completions INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  token_measurements INTEGER NOT NULL DEFAULT 0,
  provider_cost_usd_ticks INTEGER NOT NULL DEFAULT 0,
  cost_measurements INTEGER NOT NULL DEFAULT 0,
  api_equivalent_usd_ticks INTEGER NOT NULL DEFAULT 0,
  api_equivalent_measurements INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (day, user_id, plan_id, response_model, upstream_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
) WITHOUT ROWID;

INSERT INTO usage_ledger
  (day, user_id, plan_id, response_model, upstream_id,
   requests, ok_requests, error_requests, terminal_measurements, confirmed_completions, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, last_seen_at)
SELECT day, user_id, plan_id, response_model, upstream_id,
   requests, ok_requests, error_requests, terminal_measurements, confirmed_completions, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, last_seen_at
FROM usage_upstream_daily;

INSERT INTO usage_ledger
  (day, user_id, plan_id, response_model, upstream_id,
   requests, ok_requests, error_requests, terminal_measurements, confirmed_completions, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, last_seen_at)
SELECT b.day, b.user_id, b.plan_id, b.response_model, '',
   max(b.requests - coalesce(d.requests, 0), 0), max(b.ok_requests - coalesce(d.ok_requests, 0), 0), max(b.error_requests - coalesce(d.error_requests, 0), 0), max(b.terminal_measurements - coalesce(d.terminal_measurements, 0), 0), max(b.confirmed_completions - coalesce(d.confirmed_completions, 0), 0), max(b.input_tokens - coalesce(d.input_tokens, 0), 0), max(b.cached_input_tokens - coalesce(d.cached_input_tokens, 0), 0), max(b.output_tokens - coalesce(d.output_tokens, 0), 0), max(b.reasoning_tokens - coalesce(d.reasoning_tokens, 0), 0), max(b.total_tokens - coalesce(d.total_tokens, 0), 0), max(b.token_measurements - coalesce(d.token_measurements, 0), 0), max(b.provider_cost_usd_ticks - coalesce(d.provider_cost_usd_ticks, 0), 0), max(b.cost_measurements - coalesce(d.cost_measurements, 0), 0), max(b.api_equivalent_usd_ticks - coalesce(d.api_equivalent_usd_ticks, 0), 0), max(b.api_equivalent_measurements - coalesce(d.api_equivalent_measurements, 0), 0), b.last_seen_at
FROM usage_daily b
LEFT JOIN (
  SELECT day, user_id, plan_id, response_model, sum(requests) AS requests, sum(ok_requests) AS ok_requests, sum(error_requests) AS error_requests, sum(terminal_measurements) AS terminal_measurements, sum(confirmed_completions) AS confirmed_completions, sum(input_tokens) AS input_tokens, sum(cached_input_tokens) AS cached_input_tokens, sum(output_tokens) AS output_tokens, sum(reasoning_tokens) AS reasoning_tokens, sum(total_tokens) AS total_tokens, sum(token_measurements) AS token_measurements, sum(provider_cost_usd_ticks) AS provider_cost_usd_ticks, sum(cost_measurements) AS cost_measurements, sum(api_equivalent_usd_ticks) AS api_equivalent_usd_ticks, sum(api_equivalent_measurements) AS api_equivalent_measurements
  FROM usage_upstream_daily GROUP BY day, user_id, plan_id, response_model
) d ON d.day = b.day AND d.user_id = b.user_id AND d.plan_id = b.plan_id AND d.response_model = b.response_model
WHERE b.requests > coalesce(d.requests, 0) OR b.ok_requests > coalesce(d.ok_requests, 0) OR b.error_requests > coalesce(d.error_requests, 0) OR b.terminal_measurements > coalesce(d.terminal_measurements, 0) OR b.confirmed_completions > coalesce(d.confirmed_completions, 0) OR b.input_tokens > coalesce(d.input_tokens, 0) OR b.cached_input_tokens > coalesce(d.cached_input_tokens, 0) OR b.output_tokens > coalesce(d.output_tokens, 0) OR b.reasoning_tokens > coalesce(d.reasoning_tokens, 0) OR b.total_tokens > coalesce(d.total_tokens, 0) OR b.token_measurements > coalesce(d.token_measurements, 0) OR b.provider_cost_usd_ticks > coalesce(d.provider_cost_usd_ticks, 0) OR b.cost_measurements > coalesce(d.cost_measurements, 0) OR b.api_equivalent_usd_ticks > coalesce(d.api_equivalent_usd_ticks, 0) OR b.api_equivalent_measurements > coalesce(d.api_equivalent_measurements, 0)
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

DROP TABLE usage_upstream_daily;
DROP TABLE usage_daily;
ALTER TABLE usage_ledger RENAME TO usage_daily;
CREATE INDEX idx_usage_daily_user_plan_last_seen ON usage_daily(user_id, plan_id, last_seen_at);
CREATE INDEX idx_usage_daily_user_last_seen ON usage_daily(user_id, last_seen_at);

-- Media, by the same rule.
CREATE TABLE media_ledger (
  day TEXT NOT NULL,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  upstream_id TEXT NOT NULL DEFAULT '',
  started_jobs INTEGER NOT NULL DEFAULT 0,
  completed_jobs INTEGER NOT NULL DEFAULT 0,
  failed_jobs INTEGER NOT NULL DEFAULT 0,
  expired_jobs INTEGER NOT NULL DEFAULT 0,
  outputs INTEGER NOT NULL DEFAULT 0,
  video_seconds REAL NOT NULL DEFAULT 0,
  output_measurements INTEGER NOT NULL DEFAULT 0,
  duration_measurements INTEGER NOT NULL DEFAULT 0,
  provider_cost_usd_ticks INTEGER NOT NULL DEFAULT 0,
  cost_measurements INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (day, user_id, plan_id, capability, upstream_id),
  FOREIGN KEY (user_id) REFERENCES users(id)
) WITHOUT ROWID;

INSERT INTO media_ledger
  (day, user_id, plan_id, capability, upstream_id,
   started_jobs, completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds, output_measurements, duration_measurements, provider_cost_usd_ticks, cost_measurements, last_seen_at)
SELECT day, user_id, plan_id, capability, upstream_id,
   started_jobs, completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds, output_measurements, duration_measurements, provider_cost_usd_ticks, cost_measurements, last_seen_at
FROM media_usage_upstream_daily;

INSERT INTO media_ledger
  (day, user_id, plan_id, capability, upstream_id,
   started_jobs, completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds, output_measurements, duration_measurements, provider_cost_usd_ticks, cost_measurements, last_seen_at)
SELECT b.day, b.user_id, b.plan_id, b.capability, '',
   max(b.started_jobs - coalesce(d.started_jobs, 0), 0), max(b.completed_jobs - coalesce(d.completed_jobs, 0), 0), max(b.failed_jobs - coalesce(d.failed_jobs, 0), 0), max(b.expired_jobs - coalesce(d.expired_jobs, 0), 0), max(b.outputs - coalesce(d.outputs, 0), 0), max(b.video_seconds - coalesce(d.video_seconds, 0), 0), max(b.output_measurements - coalesce(d.output_measurements, 0), 0), max(b.duration_measurements - coalesce(d.duration_measurements, 0), 0), max(b.provider_cost_usd_ticks - coalesce(d.provider_cost_usd_ticks, 0), 0), max(b.cost_measurements - coalesce(d.cost_measurements, 0), 0), b.last_seen_at
FROM media_usage_daily b
LEFT JOIN (
  SELECT day, user_id, plan_id, capability, sum(started_jobs) AS started_jobs, sum(completed_jobs) AS completed_jobs, sum(failed_jobs) AS failed_jobs, sum(expired_jobs) AS expired_jobs, sum(outputs) AS outputs, sum(video_seconds) AS video_seconds, sum(output_measurements) AS output_measurements, sum(duration_measurements) AS duration_measurements, sum(provider_cost_usd_ticks) AS provider_cost_usd_ticks, sum(cost_measurements) AS cost_measurements
  FROM media_usage_upstream_daily GROUP BY day, user_id, plan_id, capability
) d ON d.day = b.day AND d.user_id = b.user_id AND d.plan_id = b.plan_id AND d.capability = b.capability
WHERE b.started_jobs > coalesce(d.started_jobs, 0) OR b.completed_jobs > coalesce(d.completed_jobs, 0) OR b.failed_jobs > coalesce(d.failed_jobs, 0) OR b.expired_jobs > coalesce(d.expired_jobs, 0) OR b.outputs > coalesce(d.outputs, 0) OR b.video_seconds > coalesce(d.video_seconds, 0) OR b.output_measurements > coalesce(d.output_measurements, 0) OR b.duration_measurements > coalesce(d.duration_measurements, 0) OR b.provider_cost_usd_ticks > coalesce(d.provider_cost_usd_ticks, 0) OR b.cost_measurements > coalesce(d.cost_measurements, 0)
ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + excluded.started_jobs,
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

DROP TABLE media_usage_upstream_daily;
DROP TABLE media_usage_daily;
ALTER TABLE media_ledger RENAME TO media_usage_daily;
CREATE INDEX idx_media_usage_daily_user_plan_last_seen ON media_usage_daily(user_id, plan_id, last_seen_at);

-- One writer per fact.
CREATE TRIGGER response_usage AFTER INSERT ON request_audit
BEGIN
  INSERT INTO usage_daily
    (day, user_id, plan_id, response_model, upstream_id,
     requests, ok_requests, error_requests, terminal_measurements, confirmed_completions, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens, token_measurements, provider_cost_usd_ticks, cost_measurements, api_equivalent_usd_ticks, api_equivalent_measurements, last_seen_at)
  SELECT day, user_id, plan_id, response_model, upstream_id,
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
    (day, user_id, plan_id, capability, upstream_id, started_jobs, last_seen_at)
  VALUES (substr(NEW.created_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
          coalesce(NEW.start_upstream_id, ''), 1, NEW.created_at)
  ON CONFLICT DO UPDATE SET
    started_jobs = started_jobs + 1,
    last_seen_at = max(last_seen_at, excluded.last_seen_at);
END;

CREATE TRIGGER video_terminal_usage AFTER UPDATE OF usage_finalized_at ON video_jobs
WHEN OLD.usage_finalized_at IS NULL AND NEW.usage_finalized_at IS NOT NULL
BEGIN
  INSERT INTO media_usage_daily
    (day, user_id, plan_id, capability, upstream_id, completed_jobs, failed_jobs,
     expired_jobs, outputs, video_seconds, output_measurements, duration_measurements,
     provider_cost_usd_ticks, cost_measurements, last_seen_at)
  VALUES (substr(NEW.usage_finalized_at, 1, 10), NEW.user_id, NEW.plan_id, NEW.capability,
    coalesce(NEW.start_upstream_id, ''), NEW.status = 'done', NEW.status = 'failed', NEW.status = 'expired',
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
