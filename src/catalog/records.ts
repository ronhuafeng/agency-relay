import { EXECUTION_PLANS } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import { egressProxyReady } from "../egress/fetch";
import type { CapabilitySource } from "../auth/credential-policy";
import type { ProviderAttemptErrorCode } from "../proxy/provider-attempt";
import { effectiveEgress, policySnapshot, type Policy } from "../egress/settings";
import { connectionTestTargets } from "../verification/catalog";
import { nextUtcDayStart, utcDayStart } from "../records";
import { CATALOG_OPERATIONS } from "./catalog";

/**
 * What the ledgers say about the catalog: each operation's latest records through one connection
 * (or one member's keys), each service's denials, each connection's latest test, and each
 * upstream origin's egress and tests. The catalog itself is static; these are the reads beside it.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Records are read from the request window: the last `days` (the caller passes REQUEST_RETENTION_DAYS). */
const windowStart = (now: Date, days: number): Date => new Date(now.getTime() - days * DAY_MS);

/**
 * The first whole UTC hour at or after an instant, as `request_outcomes_hourly.hour` spells it.
 * Request outcomes are counted per hour, so a window starts at the first hour wholly inside it.
 */
export function outcomeHour(at: Date | string): string {
  const time = typeof at === "string" ? Date.parse(at) : at.getTime();
  return new Date(Math.ceil(time / HOUR_MS) * HOUR_MS).toISOString().slice(0, 13);
}

/** The hours `[first, end)` of an inclusive UTC day range, for `hour >= ? AND hour < ?`. */
export function outcomeDayHours(from: string, to: string): [string, string] {
  return [outcomeHour(utcDayStart(from)), outcomeHour(nextUtcDayStart(to))];
}

/** Whose records: every connection or one (administrator), or the requests of a member's accounts. */
export type RecordScope = { organization: true } | { credentialId: string } | { userIds: readonly string[] };

export interface OperationRecord {
  total: number;
  failed: number;
  lastOk: string | null;
  lastError: { at: string; upstreamStatus: number | null; errorCode: ProviderAttemptErrorCode | null } | null;
}

function scopeSql(scope: RecordScope): { sql: string; values: unknown[] } {
  if ("organization" in scope) return { sql: "1 = 1", values: [] };
  return "credentialId" in scope
    ? { sql: "credential_id = ?", values: [scope.credentialId] }
    : { sql: "user_id IN (SELECT value FROM json_each(?))", values: [JSON.stringify(scope.userIds)] };
}

/** Each plan's real (non-probe) requests in the request window's whole hours, with the latest success and failure. */
export async function readOperationRecords(env: Pick<Env, "DB">, scope: RecordScope, now: Date, days: number): Promise<Map<string, OperationRecord>> {
  const filter = scopeSql(scope);
  const start = windowStart(now, days);
  // SQLite returns the other columns of the row that holds MAX(last_at) in each group.
  const rows = (await env.DB.prepare(`SELECT plan_id, status = 'error' AS failed, SUM(requests) AS n, MAX(last_at) AS at, upstream_status, error_code
      FROM request_outcomes_hourly WHERE ${filter.sql} AND hour >= ? GROUP BY plan_id, status = 'error'`)
    .bind(...filter.values, outcomeHour(start))
    .all<{ plan_id: string; failed: number; n: number; at: string; upstream_status: number | null; error_code: ProviderAttemptErrorCode | null }>()).results;
  const records = new Map<string, OperationRecord>();
  for (const row of rows) {
    const record = records.get(row.plan_id) ?? { total: 0, failed: 0, lastOk: null, lastError: null };
    record.total += row.n;
    if (!row.failed) record.lastOk = row.at;
    else {
      record.failed += row.n;
      record.lastError = { at: row.at, upstreamStatus: row.upstream_status, errorCode: row.error_code };
    }
    records.set(row.plan_id, record);
  }
  return records;
}

export interface ServiceDenial {
  surfaceGrant: string;
  /** The latest refusal, whatever its reason. */
  reason: string; at: string;
  /** Today's refusals by reason, the latest first; empty when none was counted today. */
  today: Array<{ reason: string; count: number }>;
}

/**
 * Each service's refusals before dispatch in the scope: the latest one, and today's count of every
 * reason. Refusals are counted per service, not per operation: an admission check refuses the key
 * for the service before an operation is reached.
 */
export async function readServiceDenials(env: Pick<Env, "DB">, scope: RecordScope, now: Date, days: number): Promise<ServiceDenial[]> {
  const filter = scopeSql(scope);
  const rows = (await env.DB.prepare(`SELECT surface_grant AS surfaceGrant, reason, MAX(last_at) AS at, SUM(CASE WHEN day = ? THEN denials ELSE 0 END) AS today
      FROM admission_denials WHERE ${filter.sql} AND last_at >= ? GROUP BY surface_grant, reason ORDER BY at DESC, reason`)
    .bind(now.toISOString().slice(0, 10), ...filter.values, windowStart(now, days).toISOString())
    .all<{ surfaceGrant: string; reason: string; at: string; today: number }>()).results;
  const services = new Map<string, ServiceDenial>();
  for (const { surfaceGrant, reason, at, today } of rows) {
    const service = services.get(surfaceGrant) ?? { surfaceGrant, reason, at, today: [] };
    if (today) service.today.push({ reason, count: today });
    services.set(surfaceGrant, service);
  }
  return [...services.values()];
}

export interface ConnectionTest {
  at: string; finished: string | null; outcome: string; status: number | null; egress: UpstreamEgress;
  generation: string; revision: string;
}

/** A connection's latest test (the free model-list read through real admission). */
export async function readConnectionTest(env: Pick<Env, "DB">, credentialId: string): Promise<ConnectionTest | null> {
  return await env.DB.prepare(`SELECT started AS at, finished, outcome, status, egress, generation, revision FROM probes
      WHERE connection = ? AND operation = 'L2' ORDER BY started DESC LIMIT 1`).bind(credentialId).first<ConnectionTest>();
}

/**
 * A test speaks for the connection only while its generation is the connection's and its egress and
 * route revision are those one of the provider's test plans reads through now.
 */
export function connectionTestCurrent(test: ConnectionTest, connection: { source: CapabilitySource; generation: string }, policy: Policy): boolean {
  return test.generation === connection.generation
    && connectionTestTargets(policy, connection.source).some(target => target.egress === test.egress && target.revision === test.revision);
}

export interface UpstreamSource {
  id: UpstreamId;
  origin: string;
  operations: number;
  egress: UpstreamEgress;
  /** The version a switch or restore must name (optimistic concurrency). */
  seq: number;
  /** The administrator's selection, or null while the table default applies. */
  selection: { egress: UpstreamEgress; at: string; actorUserId: string | null } | null;
  proxyReady: boolean;
  /** The latest origin test through each egress. */
  tests: Partial<Record<UpstreamEgress, { at: string; outcome: string; status: number | null }>>;
  /** Real requests in the last 24 whole hours. */
  requests: { total: number; failed: number };
}

export async function readUpstreamSources(env: Pick<Env, "DB"> & { EGRESS_PROXY?: unknown; EGRESS_PROXY_SECRET?: string }, now: Date): Promise<UpstreamSource[]> {
  const [policy, selections, tests, traffic] = await Promise.all([
    policySnapshot(env.DB, true),
    env.DB.prepare(`SELECT e.upstream, e.selection, e.updated_at,
        (SELECT c.actor_user_id FROM control_change_subjects s JOIN control_changes c ON c.id = s.change_id
          WHERE s.subject_type = 'upstream' AND s.subject_id = e.upstream ORDER BY s.at DESC, c.rowid DESC LIMIT 1) AS actor
      FROM egress_selections e WHERE e.selection IS NOT NULL`)
      .all<{ upstream: string; selection: UpstreamEgress; updated_at: string; actor: string | null }>(),
    env.DB.prepare(`SELECT upstream, egress, MAX(started) AS at, outcome, status FROM probes
      WHERE operation = 'L1' AND finished IS NOT NULL GROUP BY upstream, egress`)
      .all<{ upstream: string; egress: UpstreamEgress; at: string; outcome: string; status: number | null }>(),
    env.DB.prepare(`SELECT plan_id, SUM(requests) AS total, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed
      FROM request_outcomes_hourly WHERE hour >= ? GROUP BY plan_id`)
      .bind(outcomeHour(new Date(now.getTime() - DAY_MS)))
      .all<{ plan_id: string; total: number; failed: number }>()
  ]);
  const upstreamOfPlan = new Map(EXECUTION_PLANS.map(plan => [plan.id, plan.upstream.id]));
  const proxyReady = egressProxyReady(env);
  return (Object.keys(UPSTREAMS) as UpstreamId[]).map(id => {
    const selected = selections.results.find(row => row.upstream === id);
    const requests = { total: 0, failed: 0 };
    for (const row of traffic.results) {
      if (upstreamOfPlan.get(row.plan_id) !== id) continue;
      requests.total += row.total;
      requests.failed += row.failed;
    }
    const tested = Object.fromEntries(tests.results.filter(row => row.upstream === id)
      .map(row => [row.egress, { at: row.at, outcome: row.outcome, status: row.status }]));
    return {
      id, origin: UPSTREAMS[id].origin, operations: CATALOG_OPERATIONS.filter(operation => operation.connected && operation.upstream === id).length,
      egress: effectiveEgress(policy, UPSTREAMS[id].origin, false),
      seq: policy.get(UPSTREAMS[id].origin)?.seq ?? 0,
      selection: selected ? { egress: selected.selection, at: selected.updated_at, actorUserId: selected.actor } : null,
      proxyReady, tests: tested, requests
    };
  });
}
