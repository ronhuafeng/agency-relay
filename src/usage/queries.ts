import { detailSource } from "./credential-detail";
import { d1ChangeCount, nextUtcDayStart, nonNegativeIntegerOrZero, stringOrNull, utcDayStart } from "../records";
import type { UsageSummaryTotals, UsageSummaryRow, MediaUsageSummaryTotals, MediaUsageSummaryRow, MediaUsageSummaryResult, UsageSummaryResult, MediaUsageDailyPoint, UsageDailyResult } from "./types";
import type { UsageDailyPoint } from "./types";
import { HttpError } from "../errors";
import { REAL_TASK_EXECUTION_PLAN_IDS } from "../plans/execution-plans";

interface UsageRangeQuery {
  mode: "all" | "day" | "range";
  day?: string | null;
  from?: string | null;
  to?: string | null;
  q?: string | null;
}

interface UsageSummaryQuery extends UsageRangeQuery {
  byCredential?: boolean;
  user_id?: string | null;
  plan_id?: string | null;
  response_model?: string | null;
  limit: number;
}

interface MediaUsageSummaryQuery extends UsageRangeQuery {
  byCredential?: boolean;
  user_id?: string | null;
  plan_id?: string | null;
  limit: number;
}

export function requestAuditRetentionDays(raw: string): number {
  const invalid = new HttpError(500, "REQUEST_AUDIT_RETENTION_DAYS must be an integer from 1 to 3650", "server_error", "invalid_request_audit_retention_days");
  if (!/^[1-9]\d*$/.test(raw)) throw invalid;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed > 3650) throw invalid;
  return parsed;
}

export async function cleanupRequestAudit(env: Env, cutoffIso: string): Promise<number> {
  const result = await env.DB.prepare("DELETE FROM request_audit WHERE created_at < ?").bind(cutoffIso).run();
  return d1ChangeCount(result);
}

type MeasureKind = "count" | "ticks" | "seconds";

/** The measures of each ledger, in the order every aggregate returns them. */
const RESPONSE_MEASURES = {
  requests: "count",
  ok_requests: "count",
  terminal_measurements: "count",
  confirmed_completions: "count",
  model_measurements: "count",
  error_requests: "count",
  input_tokens: "count",
  cached_input_tokens: "count",
  output_tokens: "count",
  reasoning_tokens: "count",
  total_tokens: "count",
  token_measurements: "count",
  provider_cost_usd_ticks: "ticks",
  cost_measurements: "count",
  api_equivalent_usd_ticks: "ticks",
  api_equivalent_measurements: "count"
} as const satisfies Record<keyof UsageSummaryTotals, MeasureKind>;

const MEDIA_MEASURES = {
  started_jobs: "count",
  completed_jobs: "count",
  failed_jobs: "count",
  expired_jobs: "count",
  outputs: "count",
  video_seconds: "seconds",
  output_measurements: "count",
  duration_measurements: "count",
  provider_cost_usd_ticks: "ticks",
  cost_measurements: "count"
} as const satisfies Record<keyof MediaUsageSummaryTotals, MeasureKind>;

/** The fields of one `/admin/usage` row of each ledger. */
export const USAGE_ROW_FIELDS: readonly string[] = [
  "first_day", "last_day", "user_id", "email", "plan_id", "response_model",
  ...Object.keys(RESPONSE_MEASURES), "last_seen_at"
];
export const MEDIA_USAGE_ROW_FIELDS: readonly string[] = [
  "first_day", "last_day", "user_id", "email", "plan_id", "capability",
  ...Object.keys(MEDIA_MEASURES), "last_seen_at"
];

/** One measure summed over a scope. `model_measurements` is not stored: it counts requests whose model was observed. */
function sum(alias: "ud" | "mu", measure: string): string {
  const value = measure === "model_measurements"
    ? `CASE WHEN ${alias}.response_model <> 'N/A' THEN ${alias}.requests ELSE 0 END`
    : `${alias}.${measure}`;
  return `COALESCE(SUM(${value}), 0)`;
}

function sums(alias: "ud" | "mu", measures: Record<string, MeasureKind>): string {
  return Object.keys(measures).map((measure) => `${sum(alias, measure)} AS ${measure}`).join(", ");
}

const NORMALIZE: Record<MeasureKind, (value: number | null | undefined) => number> = {
  count: nonNegativeIntegerOrZero,
  ticks: moneyOrZero,
  seconds: nonNegativeNumberOrZero
};

function totals<M extends Record<string, MeasureKind>>(
  measures: M,
  row: Partial<Record<keyof M, number | null>> | null
): Record<keyof M, number> {
  return Object.fromEntries(Object.entries(measures).map(
    ([measure, kind]) => [measure, NORMALIZE[kind](row?.[measure])]
  )) as Record<keyof M, number>;
}

export async function queryUsageSummary(
  env: Env,
  input: UsageSummaryQuery
): Promise<UsageSummaryResult> {
  const { where, bindings } = usageSummaryWhere(input);
  // Totals and rows are independent aggregates over the same scope: one D1 round trip.
  const [totalsResult, rowsResult] = await env.DB.batch<unknown>([env.DB.prepare(
    `SELECT
       ${sums("ud", RESPONSE_MEASURES)},
       COUNT(DISTINCT ud.user_id) AS users_with_usage,
       MAX(ud.last_seen_at) AS latest_usage_at
     FROM usage_daily AS ud
     ${where}`
  ).bind(...bindings), usageSummaryRowsStatement(env, where, bindings, input.limit, input.byCredential)]);
  const totalsRow = (totalsResult?.results[0] ?? null) as UsageSummaryTotalsRow | null;
  const rows = (rowsResult?.results ?? []) as UsageSummaryRow[];

  return {
    totals: totals(RESPONSE_MEASURES, totalsRow),
    rows,
    usersWithUsage: nonNegativeIntegerOrZero(totalsRow?.users_with_usage),
    latestUsageAt: stringOrNull(totalsRow?.latest_usage_at)
  };
}

export async function queryMediaUsageSummary(
  env: Env,
  input: MediaUsageSummaryQuery
): Promise<MediaUsageSummaryResult> {
  const { where, bindings } = mediaUsageSummaryWhere(input);
  const detail = detailSource("mu", input.byCredential);
  // One D1 round trip for both aggregates over the same scope.
  const [totalsResult, rowsResult] = await env.DB.batch<unknown>([env.DB.prepare(
    `SELECT ${sums("mu", MEDIA_MEASURES)}
     FROM media_usage_daily AS mu
     ${where}`
  ).bind(...bindings), env.DB.prepare(
    `SELECT
       MIN(mu.day) AS first_day,
       MAX(mu.day) AS last_day,
       mu.user_id AS user_id,
       users.email AS email, ${detail.fields}
       mu.plan_id AS plan_id,
       mu.capability AS capability,
       ${sums("mu", MEDIA_MEASURES)},
       MAX(mu.last_seen_at) AS last_seen_at
     FROM media_usage_daily AS mu
     LEFT JOIN users ON users.id = mu.user_id
     ${detail.joins}
     ${where}
     GROUP BY mu.user_id, users.email, mu.plan_id, mu.capability${detail.grouping}
     ORDER BY provider_cost_usd_ticks DESC, started_jobs DESC, mu.user_id, mu.plan_id, mu.capability${detail.grouping}
     LIMIT ?`
  ).bind(...bindings, input.limit)]);
  return {
    totals: totals(MEDIA_MEASURES, (totalsResult?.results[0] ?? null) as Partial<MediaUsageSummaryTotals> | null),
    rows: (rowsResult?.results ?? []) as MediaUsageSummaryRow[]
  };
}

/** Preserve explicit actor, route and date bounds. A free-text query may match
 * the actor as well as a model, so report the gap before that search. */
export async function queryUsageCoverage(env: Env, input: UsageSummaryQuery) {
  if (!input.q && !input.response_model) return undefined;
  const filter = usageSummaryWhere({...input,q:null,response_model:null});
  return env.DB.prepare(`SELECT ${sum("ud", "requests")} AS requests, ${sum("ud", "token_measurements")} AS tokens,
    ${sums("ud", { terminal_measurements: "count", confirmed_completions: "count", model_measurements: "count" })}
    FROM usage_daily AS ud ${filter.where}`).bind(...filter.bindings)
    .first<{requests:number;tokens:number;model_measurements:number}>();
}

/** Full-ledger SQL aggregation, independent of the bounded detail/export rows.
 * Only finite ranges reach this seam. Model applies only to Responses, as in summary/export.
 */
export async function queryUsageDaily(env: Env, input: UsageSummaryQuery): Promise<UsageDailyResult> {
  const from = input.mode === "day" ? input.day : input.from;
  const to = input.mode === "day" ? input.day : input.to;
  if (input.mode === "all" || !from || !to || !Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to))
    || from > to || (Date.parse(to) - Date.parse(from)) / 86_400_000 >= 30) throw new Error("Daily usage requires a finite range of at most 30 UTC days");
  const responseFilter = usageSummaryWhere(input);
  const mediaFilter = mediaUsageSummaryWhere(input);
  // Both ledgers in one D1 round trip.
  const [responses, media] = await env.DB.batch<unknown>([
    env.DB.prepare(`SELECT ud.day, ud.plan_id, ${sums("ud", RESPONSE_MEASURES)}
      FROM usage_daily AS ud ${responseFilter.where}
      GROUP BY ud.day, ud.plan_id ORDER BY ud.plan_id, ud.day`)
      .bind(...responseFilter.bindings),
    env.DB.prepare(`SELECT mu.day, mu.plan_id, mu.capability, ${sums("mu", MEDIA_MEASURES)}
      FROM media_usage_daily AS mu ${mediaFilter.where}
      GROUP BY mu.day, mu.plan_id, mu.capability ORDER BY mu.plan_id, mu.capability, mu.day`)
      .bind(...mediaFilter.bindings)
  ]);
  return { responses: (responses?.results ?? []) as UsageDailyPoint[], media: (media?.results ?? []) as MediaUsageDailyPoint[] };
}

export interface RequestAttemptStateRow {
  plan_id: string;
  request_count: number;
  ok_count: number;
  error_count: number;
  last_success_at: string | null;
  last_failure_at: string | null;
  avg_latency_ms: number | null;
  upstream_status_sample: string | null;
}

export interface KeyClientVerificationRow {
  user_id: string;
  key_id: string;
  plan_id: string;
  last_success_at: string | null;
  last_failure_at: string | null;
}

/** Task-related request observations of each of an owner's keys; ok does not establish
 * terminal task completion. Driven by the owner's keys: per key and task route, two seeks
 * (idx_request_audit_key_plan_status_created) find the latest success and failure, so the
 * cost follows keys × routes, not the owner's retained requests. A pair with only rows of
 * another status is still reported, with no times. */
export async function queryClientVerification(env: Env, userId: string): Promise<KeyClientVerificationRow[]> {
  const latest = (status: "ok" | "error") => `(SELECT created_at FROM request_audit
         WHERE key_id = k.id AND plan_id = plans.value AND status = '${status}' AND user_id = k.user_id
         ORDER BY created_at DESC LIMIT 1)`;
  const result = await env.DB.prepare(
    // MATERIALIZED evaluates each seek once; a flattened subquery repeats them in WHERE.
    `WITH observed AS MATERIALIZED (
       SELECT k.user_id AS user_id, k.id AS key_id, plans.value AS plan_id,
         ${latest("ok")} AS last_success_at,
         ${latest("error")} AS last_failure_at
       FROM api_keys AS k, json_each(?) AS plans
       WHERE k.user_id = ?
     )
     SELECT user_id, key_id, plan_id, last_success_at, last_failure_at FROM observed
     WHERE last_success_at IS NOT NULL OR last_failure_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM request_audit AS r
         WHERE r.key_id = observed.key_id AND r.plan_id = observed.plan_id AND r.user_id = observed.user_id)
     ORDER BY key_id, plan_id`
  ).bind(JSON.stringify(REAL_TASK_EXECUTION_PLAN_IDS), userId).all<KeyClientVerificationRow>();
  return result.results ?? [];
}

export interface DailyRequestObservation {
  day: string;
  observed: number;
  failed: number;
}

/** Retained requests and failures per UTC day of a finite range, from request_audit_daily:
 * a few rows per day, whatever the traffic. */
export async function queryDailyRequestObservations(env: Env, range: { from: string; to: string }): Promise<DailyRequestObservation[]> {
  const result = await env.DB.prepare(`SELECT day, SUM(requests) AS observed,
      SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed
    FROM request_audit_daily WHERE day >= ? AND day <= ?
    GROUP BY day ORDER BY day`)
    .bind(range.from, range.to).all<DailyRequestObservation>();
  return result.results;
}

export interface RouteRecentOutcome {
  plan_id: string;
  last_success_at: string | null;
  last_failure_at: string | null;
}

/**
 * The latest success and failure of each named route. Two index seeks per route
 * (idx_request_audit_plan_status_created), independent of retained audit size.
 */
export async function queryRouteRecentOutcomes(env: Env, planIds: readonly string[]): Promise<RouteRecentOutcome[]> {
  if (planIds.length === 0) return [];
  const result = await env.DB.prepare(
    `SELECT
       routes.value AS plan_id,
       (SELECT created_at FROM request_audit
         WHERE plan_id = routes.value AND status = 'ok'
         ORDER BY created_at DESC LIMIT 1) AS last_success_at,
       (SELECT created_at FROM request_audit
         WHERE plan_id = routes.value AND status = 'error'
         ORDER BY created_at DESC LIMIT 1) AS last_failure_at
     FROM json_each(?) AS routes`
  ).bind(JSON.stringify(planIds)).all<RouteRecentOutcome>();
  return (result.results ?? []).map(row => ({
    plan_id: String(row.plan_id ?? ""),
    last_success_at: stringOrNull(row.last_success_at),
    last_failure_at: stringOrNull(row.last_failure_at)
  }));
}

/**
 * Attempt state of each route over a finite UTC day range. Counts, mean latency and upstream
 * statuses come from request_audit_daily (rows per day × route × status × upstream status);
 * the latest success and failure are two index seeks per route
 * (idx_request_audit_plan_status_created) bounded by the range. Neither grows with traffic.
 */
export async function queryRequestAttemptState(env: Env, range: { from: string; to: string }): Promise<RequestAttemptStateRow[]> {
  const latest = (status: "ok" | "error") => `(SELECT created_at FROM request_audit
         WHERE plan_id = routes.plan_id AND status = '${status}' AND created_at >= ? AND created_at < ?
         ORDER BY created_at DESC LIMIT 1)`;
  const start = utcDayStart(range.from), end = nextUtcDayStart(range.to);
  const result = await env.DB.prepare(
    // MATERIALIZED evaluates each route's seeks once.
    `WITH routes AS MATERIALIZED (
       SELECT
         plan_id,
         SUM(requests) AS request_count,
         SUM(CASE WHEN status = 'ok' THEN requests ELSE 0 END) AS ok_count,
         SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS error_count,
         CAST(SUM(latency_ms_total) AS REAL) / NULLIF(SUM(latency_measurements), 0) AS avg_latency_ms,
         GROUP_CONCAT(DISTINCT upstream_status) AS upstream_status_sample
       FROM request_audit_daily
       WHERE day >= ? AND day <= ?
       GROUP BY plan_id
     )
     SELECT plan_id, request_count, ok_count, error_count,
       ${latest("ok")} AS last_success_at,
       ${latest("error")} AS last_failure_at,
       avg_latency_ms, upstream_status_sample
     FROM routes
     ORDER BY plan_id ASC`
  ).bind(range.from, range.to, start, end, start, end).all<RequestAttemptStateRow>();
  return (result.results ?? []).map((row) => ({
    plan_id: String(row.plan_id ?? ""),
    request_count: nonNegativeIntegerOrZero(row.request_count),
    ok_count: nonNegativeIntegerOrZero(row.ok_count),
    error_count: nonNegativeIntegerOrZero(row.error_count),
    last_success_at: stringOrNull(row.last_success_at),
    last_failure_at: stringOrNull(row.last_failure_at),
    avg_latency_ms: row.avg_latency_ms === null || row.avg_latency_ms === undefined
      ? null
      : Number(row.avg_latency_ms),
    upstream_status_sample: stringOrNull(row.upstream_status_sample)
  }));
}

function usageSummaryRowsStatement(
  env: Env,
  where: string,
  bindings: unknown[],
  limit: number,
  byCredential?: boolean
): D1PreparedStatement {
  const detail = detailSource("ud", byCredential);
  return env.DB.prepare(
    `SELECT
       MIN(ud.day) AS first_day,
       MAX(ud.day) AS last_day,
       ud.user_id AS user_id,
       users.email AS email, ${detail.fields}
       ud.plan_id AS plan_id,
       ud.response_model AS response_model,
       ${sums("ud", RESPONSE_MEASURES)},
       MAX(ud.last_seen_at) AS last_seen_at
     FROM usage_daily AS ud
     LEFT JOIN users ON users.id = ud.user_id
     ${detail.joins}
     ${where}
     GROUP BY ud.user_id, users.email, ud.plan_id, ud.response_model${detail.grouping}
     ORDER BY total_tokens DESC, requests DESC, ud.user_id, ud.plan_id, ud.response_model${detail.grouping}
     LIMIT ?`
  ).bind(...bindings, limit);
}

function appendUsageScope(
  alias: "ud" | "mu",
  input: UsageRangeQuery & { user_id?: string | null; plan_id?: string | null },
  conditions: string[],
  bindings: unknown[]
): void {
  if (input.mode === "day") {
    conditions.push(`${alias}.day = ?`);
    bindings.push(input.day);
  } else if (input.mode === "range") {
    conditions.push(`${alias}.day >= ?`, `${alias}.day <= ?`);
    bindings.push(input.from, input.to);
  }
  if (input.user_id) {
    conditions.push(`${alias}.user_id = ?`);
    bindings.push(input.user_id);
  }
  if (input.plan_id) {
    conditions.push(`${alias}.plan_id = ?`);
    bindings.push(input.plan_id);
  }
}

function usageSummaryWhere(input: UsageRangeQuery & {
  user_id?: string | null;
  plan_id?: string | null;
  response_model?: string | null;
}): { where: string; bindings: unknown[] } {
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  appendUsageScope("ud", input, conditions, bindings);
  if (input.response_model) {
    conditions.push("ud.response_model = ?");
    bindings.push(input.response_model);
  }
  if (input.q) {
    conditions.push(usageSearchWhere("ud", true));
    bindings.push(input.q, input.q, input.q, input.q);
  }
  return {
    where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
    bindings
  };
}

function moneyOrZero(value: number | null | undefined): number {
  if (value == null) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError("Usage amount exceeds exact integer range");
  return value;
}

function mediaUsageSummaryWhere(input: MediaUsageSummaryQuery): { where: string; bindings: unknown[] } {
  const conditions: string[] = [];
  const bindings: unknown[] = [];
  appendUsageScope("mu", input, conditions, bindings);
  if (input.q) {
    conditions.push(usageSearchWhere("mu", false));
    bindings.push(input.q, input.q, input.q);
  }
  return {
    where: conditions.length ? `WHERE ${conditions.join(" AND ")}` : "",
    bindings
  };
}

function usageSearchWhere(alias: "ud" | "mu", model: boolean): string {
  return `(${model ? `instr(lower(${alias}.response_model), lower(?)) > 0 OR ` : ""}
    instr(lower(${alias}.user_id), lower(?)) > 0 OR
    ${alias}.user_id IN (SELECT id FROM users WHERE
      instr(lower(COALESCE(email, '')), lower(?)) > 0 OR
      instr(lower(COALESCE(display_name, '')), lower(?)) > 0))`;
}

interface UsageSummaryTotalsRow extends UsageSummaryTotals {
  users_with_usage: number;
  latest_usage_at: string | null;
}

function nonNegativeNumberOrZero(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}
