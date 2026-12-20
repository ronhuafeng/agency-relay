import type { CodexTransportObservation } from "../codex/types";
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

/** The final commit for one completed Provider Attempt. The audit row is the
 * only write: the schema derives the usage ledger from it in the same statement. */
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
  await prepareAuditInsert(env, {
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
  }, now).run();
}

function modelIdOrNA(value: string | null | undefined): string {
  if (typeof value !== "string") {
    return "N/A";
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : "N/A";
}
