/**
 * What the request records page shows beside its list: the daily trend, the results, the
 * operations that failed most and the refusals of the same period. Real requests are counted from
 * the hourly outcomes (`request_outcomes_hourly`), a few rows per hour whatever the traffic;
 * refusals from the denial ledger, which never enters the list because a refused request was not admitted.
 */
import { executionPlanById } from "../plans/execution-plans";
import { listCredentials } from "../auth/credentials";
import { capabilitySourceLabel } from "../auth/credential-policy";
import { outcomeDayHours, outcomeHour } from "../catalog/records";
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import type { RequestHistoryQuery } from "./request-history-query";

const DAY_MS = 86_400_000;
/** The trend covers at most the retained month; a longer selection shows its latest 30 days. */
const SUMMARY_DAYS_MAX = 30;
const RECENT_DAYS = 7;
const FAILING_LIMIT = 5;
const KEY_CHOICES = 50;

const utcDay = (millis: number) => new Date(millis).toISOString().slice(0, 10);
const dayMillis = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

interface SummaryPeriod {
  days: string[];
  /** `range` follows the selected dates; `recent` is the last 7 days when none are selected. */
  source: "range" | "recent";
  /** The selection is longer than the trend shows. */
  capped: boolean;
}

/** The selected dates, their latest 30 days when longer; the last 7 days when none are selected. */
function summaryPeriod(query: Pick<RequestHistoryQuery, "from" | "to">, now: Date): SummaryPeriod {
  const today = utcDay(now.getTime());
  const to = query.to || (query.from && query.from > today ? query.from : today);
  let from = query.from || utcDay(dayMillis(to) - (RECENT_DAYS - 1) * DAY_MS);
  const capped = (dayMillis(to) - dayMillis(from)) / DAY_MS + 1 > SUMMARY_DAYS_MAX;
  if (capped) from = utcDay(dayMillis(to) - (SUMMARY_DAYS_MAX - 1) * DAY_MS);
  const days: string[] = [];
  for (let at = dayMillis(from); at <= dayMillis(to); at += DAY_MS) days.push(utcDay(at));
  return { days, source: query.from || query.to ? "range" : "recent", capped };
}

interface DailyRequests { day: string; observed: number; failed: number }
interface RequestResults { all: number; ok: number; error: number; unknown: number }
interface DenialReasonCount { reason: string; count: number; keys: number; lastAt: string }

export interface RequestSummary {
  period: SummaryPeriod;
  /** Null when the aggregate could not be read. */
  trend: DailyRequests[] | null;
  /**
   * The list's results over its dates and operation. Null when an account, key, connection or
   * record filter narrows the list further than the aggregate can, or when it could not be read.
   */
  results: RequestResults | null;
  /** The trend leaves out the list's account, key, connection and ID filters. */
  partial: boolean;
  /** Operations with the most explicit failures in the period; null when unreadable. */
  failing: Array<{ plan: string; failed: number; total: number }> | null;
  /** Refusals in the period under the same account, key, connection and service; null when unreadable. */
  denials: { total: number; reasons: DenialReasonCount[] } | null;
  /** Refusals have no record identity, so an exact record filter has none to summarize. */
  denialsApplicable: boolean;
}

const narrowedBeyondAggregate = (query: RequestHistoryQuery) => Boolean(query.user || query.key || query.credential || query.request || query.recordId);

export async function readRequestSummary(env: Env, query: RequestHistoryQuery, now: Date): Promise<RequestSummary> {
  const period = summaryPeriod(query, now);
  const first = period.days[0]!, last = period.days.at(-1)!;
  const hours = outcomeDayHours(first, last);
  const plan = query.plan ? [query.plan] : [];
  const planSql = query.plan ? " AND plan_id = ?" : "";
  const denialsApplicable = !query.request && !query.recordId;
  const [trend, results, failing, denials] = await Promise.all([
    env.DB.prepare(`SELECT substr(hour, 1, 10) AS day, SUM(requests) AS observed, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed
      FROM request_outcomes_hourly WHERE hour >= ? AND hour < ?${planSql} GROUP BY day ORDER BY day`)
      .bind(...hours, ...plan).all<DailyRequests>().then(result => result.results ?? []).catch(() => null),
    narrowedBeyondAggregate(query) ? null : readResults(env, query, now).catch(() => null),
    query.plan ? [] : env.DB.prepare(`SELECT plan_id AS plan, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed, SUM(requests) AS total
      FROM request_outcomes_hourly WHERE hour >= ? AND hour < ? GROUP BY plan_id HAVING failed > 0 ORDER BY failed DESC, plan_id LIMIT ?`)
      .bind(...hours, FAILING_LIMIT).all<{ plan: string; failed: number; total: number }>().then(result => result.results ?? []).catch(() => null),
    denialsApplicable ? readDenials(env, query, first, last).catch(() => null) : { total: 0, reasons: [] }
  ]);
  return { period, trend, results, partial: narrowedBeyondAggregate(query), failing, denials, denialsApplicable };
}

/** The list's results: its dates, or the retained window when it names no start. */
async function readResults(env: Env, query: RequestHistoryQuery, now: Date): Promise<RequestResults> {
  const where: string[] = [], values: string[] = [];
  const start = query.from ? outcomeDayHours(query.from, query.from)[0]
    : outcomeHour(new Date(now.getTime() - REQUEST_RETENTION_DAYS * DAY_MS));
  where.push("hour >= ?"); values.push(start);
  if (query.to) { where.push("hour < ?"); values.push(outcomeDayHours(query.to, query.to)[1]); }
  if (query.plan) { where.push("plan_id = ?"); values.push(query.plan); }
  const rows = (await env.DB.prepare(`SELECT status, SUM(requests) AS n FROM request_outcomes_hourly ${where.length ? `WHERE ${where.join(" AND ")}` : ""} GROUP BY status`)
    .bind(...values).all<{ status: string; n: number }>()).results ?? [];
  const count = (predicate: (status: string) => boolean) => rows.filter(row => predicate(row.status)).reduce((sum, row) => sum + row.n, 0);
  return { all: count(() => true), ok: count(status => status === "ok"), error: count(status => status === "error"), unknown: count(status => status !== "ok" && status !== "error") };
}

/** A refusal is counted per service (surface grant), so an operation filter narrows refusals to its service. */
async function readDenials(env: Env, query: RequestHistoryQuery, first: string, last: string): Promise<RequestSummary["denials"]> {
  const where = ["day >= ?", "day <= ?"], values: string[] = [first, last];
  if (query.key) { where.push("key_id = ?"); values.push(query.key); }
  if (query.credential) { where.push("credential_id = ?"); values.push(query.credential); }
  if (query.user) { where.push("(user_id = ? OR user_id IN (SELECT id FROM users WHERE email = ?))"); values.push(query.user, query.user); }
  if (query.plan) { where.push("surface_grant = ?"); values.push(executionPlanById(query.plan)?.surfaceGrant ?? ""); }
  const reasons = (await env.DB.prepare(`SELECT reason, SUM(denials) AS count, COUNT(DISTINCT key_id) AS keys, MAX(last_at) AS lastAt
    FROM admission_denials WHERE ${where.join(" AND ")} GROUP BY reason ORDER BY count DESC, reason`).bind(...values).all<DenialReasonCount>()).results ?? [];
  return { total: reasons.reduce((sum, row) => sum + row.count, 0), reasons };
}

export interface RequestFilterChoices {
  /** The filtered account by its ID, however the filter names it; without one, the filtered key's account. */
  user: string | null;
  /** The filter names an account that does not exist. A failed lookup does not say so. */
  userMissing: boolean;
  /** Shared connections; a personal connection is never offered. */
  connections: Array<{ id: string; label: string; name: string }>;
  /** That account's keys; empty without one. */
  keys: Array<{ id: string; label: string }>;
}

export async function readRequestFilterChoices(env: Env, query: Pick<RequestHistoryQuery, "key" | "user">): Promise<RequestFilterChoices> {
  const [connections, owner] = await Promise.all([
    listCredentials(env).then(rows => rows.map(row => ({ id: row.id, name: row.label, label: `${capabilitySourceLabel(row.capability_source)} · ${row.label}` }))).catch(() => []),
    (query.user ? env.DB.prepare("SELECT id FROM users WHERE id = ? OR email = ? LIMIT 1").bind(query.user, query.user).first<{ id: string }>()
      : query.key ? env.DB.prepare("SELECT user_id AS id FROM api_keys WHERE id = ?").bind(query.key).first<{ id: string }>()
      : Promise.resolve(null)).catch(() => undefined)
  ]);
  const keys = owner ? ((await env.DB.prepare("SELECT id, name, revoked_at FROM api_keys WHERE user_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC LIMIT ?")
    .bind(owner.id, KEY_CHOICES).all<{ id: string; name: string; revoked_at: string | null }>().catch(() => ({ results: [] }))).results ?? [])
    .map(row => ({ id: row.id, label: `${row.name}${row.revoked_at ? "（已撤销）" : ""}` })) : [];
  return { user: owner?.id ?? null, userMissing: query.user !== "" && owner === null, connections, keys };
}
