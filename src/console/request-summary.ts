/**
 * What the request records page shows beside its list: the daily trend, the operations that failed
 * most and the refusals of the same period. Real requests are counted from
 * the hourly outcomes (`request_outcomes_hourly`), a few rows per hour whatever the traffic;
 * refusals from the denial ledger, which never enters the list because a refused request was not admitted.
 */
import { executionPlanById } from "../plans/execution-plans";
import { listCredentials } from "../auth/credentials";
import { capabilitySourceLabel } from "../auth/credential-policy";
import { outcomeDayHours } from "../catalog/records";
import { personLabel, type PersonIdentity } from "./format";
import type { RequestHistoryQuery } from "./request-history-query";
import { periodDays, type RequestPeriod } from "./request-period";

const FAILING_LIMIT = 5;
const KEY_CHOICES = 50;

export interface DailyRequests { day: string; observed: number; failed: number }
interface DenialReasonCount { reason: string; count: number; keys: number; lastAt: string }

export interface RequestSummary {
  /** One entry per day of the period; null when the aggregate could not be read. */
  trend: DailyRequests[] | null;
  /** The list is narrowed by account, key or connection, which the trend counts across. */
  partial: boolean;
  /** Operations with the most explicit failures in the period; null when unreadable, empty when the
   * list is narrowed so that a ranking of every account's operations would not describe it. */
  failing: Array<{ plan: string; failed: number; total: number }> | null;
  /** Refusals in the period under the same account, key, connection and service; null when unreadable. */
  denials: { total: number; reasons: DenialReasonCount[] } | null;
}

export async function readRequestSummary(env: Env, query: RequestHistoryQuery, period: RequestPeriod): Promise<RequestSummary> {
  const hours = outcomeDayHours(period.from, period.to);
  const partial = Boolean(query.user || query.key || query.credential);
  const [trend, failing, denials] = await Promise.all([
    env.DB.prepare(`SELECT substr(hour, 1, 10) AS day, SUM(requests) AS observed, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed
      FROM request_outcomes_hourly WHERE hour >= ? AND hour < ?${query.plan ? " AND plan_id = ?" : ""} GROUP BY day ORDER BY day`)
      .bind(...hours, ...(query.plan ? [query.plan] : [])).all<DailyRequests>()
      .then(({ results }) => periodDays(period).map(day => results.find(row => row.day === day) ?? { day, observed: 0, failed: 0 })).catch(() => null),
    query.plan || partial || query.result === "denied" ? [] : env.DB.prepare(`SELECT plan_id AS plan, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed, SUM(requests) AS total
      FROM request_outcomes_hourly WHERE hour >= ? AND hour < ? GROUP BY plan_id HAVING failed > 0 ORDER BY failed DESC, plan_id LIMIT ?`)
      .bind(...hours, FAILING_LIMIT).all<{ plan: string; failed: number; total: number }>().then(result => result.results).catch(() => null),
    readDenials(env, query, period).catch(() => null)
  ]);
  return { trend, partial, failing, denials };
}

/** A refusal is counted per service (surface grant), so an operation filter narrows refusals to its service. */
async function readDenials(env: Env, query: RequestHistoryQuery, period: RequestPeriod): Promise<RequestSummary["denials"]> {
  const where = ["day >= ?", "day <= ?"], values: string[] = [period.from, period.to];
  if (query.key) { where.push("key_id = ?"); values.push(query.key); }
  if (query.credential) { where.push("credential_id = ?"); values.push(query.credential); }
  if (query.user) { where.push("(user_id = ? OR user_id IN (SELECT id FROM users WHERE email = ?))"); values.push(query.user, query.user); }
  if (query.plan) { where.push("surface_grant = ?"); values.push(executionPlanById(query.plan)?.surfaceGrant ?? ""); }
  const reasons = (await env.DB.prepare(`SELECT reason, SUM(denials) AS count, COUNT(DISTINCT key_id) AS keys, MAX(last_at) AS lastAt
    FROM admission_denials WHERE ${where.join(" AND ")} GROUP BY reason ORDER BY count DESC, reason`).bind(...values).all<DenialReasonCount>()).results ?? [];
  return { total: reasons.reduce((sum, row) => sum + row.count, 0), reasons };
}

export interface RequestFilterChoices {
  /** The filtered account, however the filter names it; without one, the filtered key's account. */
  user: { id: string; label: string } | null;
  /** The filter names an account that does not exist. A failed lookup does not say so. */
  userMissing: boolean;
  /** Shared connections; a personal connection is never offered. */
  connections: Array<{ id: string; label: string; name: string }>;
  /** That account's keys; empty without one. */
  keys: Array<{ id: string; label: string }>;
}

export async function readRequestFilterChoices(env: Env, query: Pick<RequestHistoryQuery, "key" | "user">): Promise<RequestFilterChoices> {
  const account = "SELECT id, account_kind, email, display_name FROM users WHERE";
  const [connections, owner] = await Promise.all([
    listCredentials(env).then(rows => rows.map(row => ({ id: row.id, name: row.label, label: `${capabilitySourceLabel(row.capability_source)}，${row.label}` }))).catch(() => []),
    (query.user ? env.DB.prepare(`${account} id = ? OR email = ? LIMIT 1`).bind(query.user, query.user).first<PersonIdentity & { id: string }>()
      : query.key ? env.DB.prepare(`${account} id = (SELECT user_id FROM api_keys WHERE id = ?)`).bind(query.key).first<PersonIdentity & { id: string }>()
      : Promise.resolve(null)).catch(() => undefined)
  ]);
  const keys = owner ? ((await env.DB.prepare("SELECT id, name, revoked_at FROM api_keys WHERE user_id = ? ORDER BY revoked_at IS NOT NULL, created_at DESC LIMIT ?")
    .bind(owner.id, KEY_CHOICES).all<{ id: string; name: string; revoked_at: string | null }>().catch(() => ({ results: [] }))).results ?? [])
    .map(row => ({ id: row.id, label: `${row.name}${row.revoked_at ? "（已撤销）" : ""}` })) : [];
  return { user: owner ? { id: owner.id, label: personLabel(owner) } : null, userMissing: query.user !== "" && owner === null, connections, keys };
}
