import type { CodexTransportObservation } from "../codex/types";
import { nonNegativeIntegerOrZero, utcDay } from "../records";
import type { CapturedProviderUsage, CapturedResponseUsage } from "./types";
import { nowIso } from "../crypto";
import { executionPlanPresentation } from "../plans/execution-plans";
import type { UsageObserver } from "../plans/execution-plans";
import { apiEquivalentValue } from "./api-value";

interface RequestAuditSubject {
  request_id?: string | null;
  plan_id: string;
  user_id: string;
  key_id?: string | null;
  /** The credential account the attempt used; null when it stopped before one was selected. */
  credential_id?: string | null;
  upstream_status?: number | null;
  error_code?: string | null;
  session_id?: string | null;
  thread_id?: string | null;
  latency_ms?: number | null;
  terminal_event?: CodexTransportObservation["terminal_event"];
  observation_error_code?: CodexTransportObservation["observation_error_code"];
}

function prepareAuditInsert(
  env: Env,
  input: RequestAuditSubject & {
    id: string;
    usage_observer: UsageObserver;
    response_model?: string | null;
    status: string;
    response_id?: string | null;
    usage?: CapturedProviderUsage | null;
    apiValue?: { ticks: number; version: string } | null;
  },
  now: Date
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO request_audit
     (id, request_id, plan_id, user_id, key_id, credential_id, response_model, status, upstream_status, error_code, session_id, thread_id, latency_ms,
      response_id, input_tokens, cached_input_tokens, output_tokens, reasoning_tokens, total_tokens,
      provider_cost_usd_ticks, created_at,
      cache_write_input_tokens, api_equivalent_usd_ticks, api_price_version,
      terminal_event, observation_error_code, usage_observer)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    input.id,
    input.request_id ?? null,
    input.plan_id,
    input.user_id,
    input.key_id ?? null,
    input.credential_id ?? null,
    modelIdOrNA(input.response_model),
    input.status,
    input.upstream_status ?? null,
    input.error_code ?? null,
    input.session_id ?? null,
    input.thread_id ?? null,
    input.latency_ms ?? null,
    input.response_id ?? null,
    input.usage?.input_tokens ?? null,
    input.usage?.cached_input_tokens ?? null,
    input.usage?.output_tokens ?? null,
    input.usage?.reasoning_tokens ?? null,
    input.usage?.total_tokens ?? null,
    input.usage?.provider_cost_usd_ticks ?? null,
    nowIso(now),
    input.usage?.cache_write_input_tokens ?? null,
    input.apiValue?.ticks ?? null,
    input.apiValue?.version ?? null,
    input.terminal_event?.replace(/^response\./, "") ?? null,
    input.observation_error_code ?? null,
    input.usage_observer
  );
}

function prepareUsageDailyUpsert(
  env: Env,
  input: {
    user_id: string;
    plan_id: string;
    response_model?: string | null;
    requests: number;
    ok_requests: number;
    error_requests: number;
    input_tokens: number;
    cached_input_tokens: number;
    output_tokens: number;
    reasoning_tokens: number;
    total_tokens: number;
    token_measurements: number;
    terminal_measurements: number;
    confirmed_completions: number;
    provider_cost_usd_ticks: number;
    cost_measurements: number;
    api_equivalent_usd_ticks: number;
    api_equivalent_measurements: number;
  },
  now = new Date()
): D1PreparedStatement {
  const responseModel = modelIdOrNA(input.response_model);
  const seenAt = nowIso(now);
  const day = utcDay(now);

  return env.DB.prepare(
    `INSERT INTO usage_daily
     (user_id, day, plan_id, response_model, requests, ok_requests,
      error_requests, input_tokens, cached_input_tokens, output_tokens,
      reasoning_tokens, total_tokens, token_measurements,
      provider_cost_usd_ticks, cost_measurements, first_seen_at, last_seen_at,
      api_equivalent_usd_ticks, api_equivalent_measurements, terminal_measurements, confirmed_completions)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, day, plan_id, response_model) DO UPDATE SET
       requests = usage_daily.requests + excluded.requests,
       terminal_measurements = usage_daily.terminal_measurements + excluded.terminal_measurements,
       confirmed_completions = usage_daily.confirmed_completions + excluded.confirmed_completions,
       ok_requests = usage_daily.ok_requests + excluded.ok_requests,
       error_requests = usage_daily.error_requests + excluded.error_requests,
       input_tokens = usage_daily.input_tokens + excluded.input_tokens,
       cached_input_tokens = usage_daily.cached_input_tokens + excluded.cached_input_tokens,
       output_tokens = usage_daily.output_tokens + excluded.output_tokens,
       reasoning_tokens = usage_daily.reasoning_tokens + excluded.reasoning_tokens,
       total_tokens = usage_daily.total_tokens + excluded.total_tokens,
       token_measurements = usage_daily.token_measurements + excluded.token_measurements,
       provider_cost_usd_ticks = usage_daily.provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
       cost_measurements = usage_daily.cost_measurements + excluded.cost_measurements,
       api_equivalent_usd_ticks = usage_daily.api_equivalent_usd_ticks + excluded.api_equivalent_usd_ticks,
       api_equivalent_measurements = usage_daily.api_equivalent_measurements + excluded.api_equivalent_measurements,
       first_seen_at = CASE
         WHEN usage_daily.first_seen_at IS NULL OR excluded.first_seen_at < usage_daily.first_seen_at
           THEN excluded.first_seen_at
         ELSE usage_daily.first_seen_at
       END,
       last_seen_at = MAX(usage_daily.last_seen_at, excluded.last_seen_at)`
  ).bind(
    input.user_id,
    day,
    input.plan_id,
    responseModel,
    input.requests,
    input.ok_requests,
    input.error_requests,
    input.input_tokens,
    input.cached_input_tokens,
    input.output_tokens,
    input.reasoning_tokens,
    input.total_tokens,
    input.token_measurements,
    input.provider_cost_usd_ticks,
    input.cost_measurements,
    seenAt,
    seenAt,
    input.api_equivalent_usd_ticks,
    input.api_equivalent_measurements,
    input.terminal_measurements,
    input.confirmed_completions
  );
}

/** Atomic final commit for one completed Provider Attempt. */
export async function commitProviderAttemptAccounting(
  env: Env,
  input: RequestAuditSubject & {
    audit_id: string;
    status: "ok" | "error";
    usage_observer: UsageObserver;
    usage_capture: CapturedResponseUsage | null;
  },
  now = new Date()
): Promise<void> {
  if (input.usage_observer !== "responses" && input.usage_capture !== null) {
    throw new Error(`Execution Plan ${input.plan_id} cannot commit Responses usage`);
  }

  const usage = input.usage_capture?.usage;
  const apiValue = input.usage_observer === "responses"
    && executionPlanPresentation(input.plan_id).costBasis === "openai_standard"
    ? apiEquivalentValue(input.usage_capture) : null;
  const statements: D1PreparedStatement[] = [prepareAuditInsert(env, {
    id: input.audit_id,
    usage_observer: input.usage_observer,
    request_id: input.request_id,
    plan_id: input.plan_id,
    user_id: input.user_id,
    key_id: input.key_id,
    credential_id: input.credential_id,
    response_model: input.usage_capture?.model,
    status: input.status,
    upstream_status: input.upstream_status,
    error_code: input.error_code,
    session_id: input.session_id,
    thread_id: input.thread_id,
    latency_ms: input.latency_ms,
    terminal_event: input.terminal_event,
    observation_error_code: input.observation_error_code,
    response_id: input.usage_capture?.response_id,
    usage,
    apiValue
  }, now)];

  if (input.usage_observer === "responses") {
    statements.push(prepareUsageDailyUpsert(env, {
      user_id: input.user_id,
      plan_id: input.plan_id,
      response_model: input.usage_capture?.model,
      requests: 1,
      terminal_measurements: input.terminal_event ? 1 : 0,
      confirmed_completions: input.terminal_event === "response.completed" && input.status === "ok"
        && input.upstream_status != null && input.upstream_status >= 200 && input.upstream_status < 300 ? 1 : 0,
      ok_requests: input.status === "ok" ? 1 : 0,
      error_requests: input.status === "error" ? 1 : 0,
      input_tokens: nonNegativeIntegerOrZero(usage?.input_tokens),
      cached_input_tokens: nonNegativeIntegerOrZero(usage?.cached_input_tokens),
      output_tokens: nonNegativeIntegerOrZero(usage?.output_tokens),
      reasoning_tokens: nonNegativeIntegerOrZero(usage?.reasoning_tokens),
      total_tokens: nonNegativeIntegerOrZero(usage?.total_tokens),
      token_measurements: hasTokenMeasurement(usage) ? 1 : 0,
      provider_cost_usd_ticks: nonNegativeIntegerOrZero(usage?.provider_cost_usd_ticks),
      cost_measurements: usage?.provider_cost_usd_ticks !== null
        && usage?.provider_cost_usd_ticks !== undefined ? 1 : 0,
      api_equivalent_usd_ticks: apiValue?.ticks ?? 0,
      api_equivalent_measurements: apiValue ? 1 : 0
    }, now));
  }

  await env.DB.batch(statements);
}

function hasTokenMeasurement(usage: CapturedProviderUsage | null | undefined): boolean {
  return usage?.total_tokens !== null && usage?.total_tokens !== undefined;
}

function modelIdOrNA(value: string | null | undefined): string {
  if (typeof value !== "string") {
    return "N/A";
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : "N/A";
}
