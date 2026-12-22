import { outcomeHour } from "../catalog/records";
import type { Subject, SubjectType } from "../auth/changes";
import { EXECUTION_PLANS } from "../plans/execution-plans";
import { operationById } from "../catalog/catalog";

/**
 * The timeline is a read over the four ledgers, not a store of its own. Changes and probes are
 * listed one by one; requests are added up per UTC day and denials per day, reason and connection,
 * so a busy day is one line. Each ledger is read through its own (object, time) index.
 */

export type TimelineKind = "change" | "probe" | "requests" | "denials";

/** Who reads: an administrator reads everything; a member reads their own account and the service accounts they manage. */
export type TimelineViewer = { role: "admin" } | { role: "member"; userIds: readonly string[] };

export interface TimelineQuery {
  subject?: Subject;
  kinds?: ReadonlySet<TimelineKind>;
  /** Inclusive start and exclusive end, ISO-8601 UTC. */
  since: string;
  until: string;
  /** At most this many changes and probes each; `more` says when either was cut. */
  limit?: number;
}

export interface ChangeEntry {
  kind: "change"; id: string; at: string; action: string; result: string;
  actor: { kind: string; userId: string | null; email: string | null; role: string | null };
  meta: Record<string, unknown>; subjects: Subject[];
}
export interface ProbeEntry {
  kind: "probe"; id: string; at: string; finished: string | null; actor: string; operation: string;
  upstream: string; connection: string; egress: string; outcome: string; status: number | null;
}
export interface RequestsEntry {
  kind: "requests"; day: string; at: string; from: string | null; to: string | null;
  total: number; failed: number; bySurface: Record<string, number>;
}
export interface DenialsEntry {
  kind: "denials"; day: string; at: string; from: string; to: string; reason: string;
  /** '' when the refusal came before a connection was chosen; '' too when the reader may not see the connection. */
  credentialId: string; count: number; users: number; keys: number;
}
/** A shared connection's system event, as a member sees it: which service it affected, not which connection. */
export interface ServiceImpactEntry {
  kind: "service_impact"; id: string; at: string; action: string; surfaceGrants: string[];
}
export type TimelineEntry = ChangeEntry | ProbeEntry | RequestsEntry | DenialsEntry | ServiceImpactEntry;

export interface Timeline {
  entries: TimelineEntry[];
  totals: { change: number; probe: number; requests: number; denials: number };
  /** More changes or probes exist in the window than were listed. */
  more: boolean;
}

const ALL_KINDS: ReadonlySet<TimelineKind> = new Set(["change", "probe", "requests", "denials"]);
const DEFAULT_LIMIT = 200;

const surfaceOf = (planId: string) => planId.slice(0, planId.indexOf("."));

/** The plans whose requests belong to an upstream origin or an operation. */
function plansOf(subject: Subject): string[] | null {
  const [type, id] = subject;
  if (type === "upstream") return EXECUTION_PLANS.filter(plan => plan.upstream.id === id).map(plan => plan.id);
  if (type === "operation") return [...(operationById(id)?.planIds ?? [])];
  return null;
}

/**
 * Whether a member may read an object's timeline: their own or a managed account, or one of
 * their keys. Everything else, connections included, reads as empty for them.
 */
async function memberMayRead(env: Pick<Env, "DB">, userIds: readonly string[], subject: Subject | undefined): Promise<boolean> {
  if (!subject) return true;
  const [type, id] = subject;
  if (type === "user") return userIds.includes(id);
  if (type === "api_key") {
    const key = await env.DB.prepare("SELECT user_id FROM api_keys WHERE id = ?").bind(id).first<{ user_id: string }>();
    return Boolean(key && userIds.includes(key.user_id));
  }
  return false;
}

export async function readTimeline(env: Pick<Env, "DB">, viewer: TimelineViewer, query: TimelineQuery): Promise<Timeline> {
  const kinds = query.kinds ?? ALL_KINDS;
  const limit = query.limit ?? DEFAULT_LIMIT;
  const member = viewer.role === "member" ? viewer.userIds : null;
  const empty: Timeline = { entries: [], totals: { change: 0, probe: 0, requests: 0, denials: 0 }, more: false };
  if (member && (!member.length || !await memberMayRead(env, member, query.subject))) return empty;
  // A member without a named object reads their accounts.
  const scope: { users?: readonly string[]; subject?: Subject } = member && !query.subject ? { users: member } : { subject: query.subject };

  const [changes, impacts, probes, requests, denials] = await Promise.all([
    kinds.has("change") ? readChanges(env, scope, query, limit) : null,
    kinds.has("change") && member ? readServiceImpacts(env, member, query, limit) : null,
    kinds.has("probe") && !member ? readProbes(env, scope.subject, query, limit) : null,
    kinds.has("requests") ? readRequests(env, scope, query) : null,
    kinds.has("denials") ? readDenials(env, scope, query, Boolean(member)) : null
  ]);
  const entries: TimelineEntry[] = [
    ...(changes?.entries ?? []), ...(impacts ?? []), ...(probes?.entries ?? []), ...(requests ?? []), ...(denials ?? [])
  ].sort((a, b) => b.at.localeCompare(a.at));
  return {
    entries,
    totals: {
      change: (changes?.entries.length ?? 0) + (impacts?.length ?? 0),
      probe: probes?.entries.length ?? 0,
      requests: (requests ?? []).reduce((sum, entry) => sum + entry.total, 0),
      denials: (denials ?? []).reduce((sum, entry) => sum + entry.count, 0)
    },
    more: Boolean(changes?.more || probes?.more)
  };
}

interface ChangeRow {
  id: string; at: string; action: string; result: string; actor_kind: string; actor_user_id: string | null;
  actor_email: string | null; actor_role: string | null; meta: string | null; subjects: string;
}

function changeEntry(row: ChangeRow): ChangeEntry {
  let meta: Record<string, unknown> = {};
  try {
    const parsed: unknown = row.meta ? JSON.parse(row.meta) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed as Record<string, unknown>;
  } catch { /* details that are not an object are not shown */ }
  return {
    kind: "change", id: row.id, at: row.at, action: row.action, result: row.result,
    actor: { kind: row.actor_kind, userId: row.actor_user_id, email: row.actor_email, role: row.actor_role },
    meta, subjects: JSON.parse(row.subjects) as Subject[]
  };
}

const CHANGE_COLUMNS = "c.id, c.at, c.action, c.result, c.actor_kind, c.actor_user_id, c.actor_email, c.actor_role, c.meta, c.subjects";

async function readChanges(env: Pick<Env, "DB">, scope: { users?: readonly string[]; subject?: Subject }, query: TimelineQuery, limit: number) {
  const window = [query.since, query.until];
  const statement = scope.subject
    ? env.DB.prepare(`SELECT ${CHANGE_COLUMNS} FROM control_change_subjects s JOIN control_changes c ON c.id = s.change_id
        WHERE s.subject_type = ? AND s.subject_id = ? AND s.at >= ? AND s.at < ? ORDER BY s.at DESC LIMIT ?`)
      .bind(scope.subject[0], scope.subject[1], ...window, limit + 1)
    : scope.users
      ? env.DB.prepare(`SELECT DISTINCT ${CHANGE_COLUMNS} FROM control_change_subjects s JOIN control_changes c ON c.id = s.change_id
          WHERE s.subject_type = 'user' AND s.subject_id IN (SELECT value FROM json_each(?)) AND s.at >= ? AND s.at < ?
          ORDER BY c.at DESC LIMIT ?`).bind(JSON.stringify(scope.users), ...window, limit + 1)
      : env.DB.prepare(`SELECT ${CHANGE_COLUMNS} FROM control_changes c WHERE c.at >= ? AND c.at < ? ORDER BY c.at DESC LIMIT ?`)
        .bind(...window, limit + 1);
  const rows = (await statement.all<ChangeRow>()).results;
  return { entries: rows.slice(0, limit).map(changeEntry), more: rows.length > limit };
}

/**
 * System events on the shared connections a member's keys are bound to, without the connection:
 * a member learns that a service was affected and when, not which team connection or why.
 */
async function readServiceImpacts(env: Pick<Env, "DB">, userIds: readonly string[], query: TimelineQuery, limit: number): Promise<ServiceImpactEntry[]> {
  const rows = (await env.DB.prepare(`
    WITH bound AS (
      SELECT DISTINCT b.credential_id, b.surface_grant FROM api_keys k
      JOIN api_key_surface_credentials b ON b.api_key_id = k.id
      JOIN credentials cr ON cr.id = b.credential_id AND cr.kind = 'shared'
      WHERE k.user_id IN (SELECT value FROM json_each(?)) AND k.revoked_at IS NULL
    )
    SELECT c.id, c.at, c.action, json_group_array(DISTINCT bound.surface_grant) AS surfaces
    FROM bound JOIN control_change_subjects s ON s.subject_type = 'credential' AND s.subject_id = bound.credential_id
    JOIN control_changes c ON c.id = s.change_id AND c.actor_kind = 'system'
    WHERE s.at >= ? AND s.at < ? GROUP BY c.id ORDER BY c.at DESC LIMIT ?`)
    .bind(JSON.stringify(userIds), query.since, query.until, limit)
    .all<{ id: string; at: string; action: string; surfaces: string }>()).results;
  return rows.map(row => ({ kind: "service_impact", id: row.id, at: row.at, action: row.action, surfaceGrants: (JSON.parse(row.surfaces) as string[]).sort() }));
}

interface ProbeRow {
  id: string; started: string; finished: string | null; actor: string; operation: string; upstream: string;
  connection: string; egress: string; outcome: string; status: number | null;
}

async function readProbes(env: Pick<Env, "DB">, subject: Subject | undefined, query: TimelineQuery, limit: number) {
  const column: Partial<Record<SubjectType, string>> = { credential: "connection", upstream: "upstream", operation: "operation" };
  if (subject && !column[subject[0]]) return { entries: [], more: false };
  const filter = subject ? `${column[subject[0]]} = ? AND ` : "";
  const rows = (await env.DB.prepare(`SELECT id, started, finished, actor, operation, upstream, connection, egress, outcome, status
      FROM probes WHERE ${filter}started >= ? AND started < ? ORDER BY started DESC LIMIT ?`)
    .bind(...(subject ? [subject[1]] : []), query.since, query.until, limit + 1).all<ProbeRow>()).results;
  return {
    entries: rows.slice(0, limit).map((row): ProbeEntry => ({
      kind: "probe", id: row.id, at: row.started, finished: row.finished, actor: row.actor, operation: row.operation,
      upstream: row.upstream, connection: row.connection, egress: row.egress, outcome: row.outcome, status: row.status
    })),
    more: rows.length > limit
  };
}

/** The request outcome filter for a scope, or null when the scope has no requests (a tool, a policy). */
function requestFilter(scope: { users?: readonly string[]; subject?: Subject }): { sql: string; values: unknown[] } | null {
  if (scope.users) return { sql: "user_id IN (SELECT value FROM json_each(?))", values: [JSON.stringify(scope.users)] };
  if (!scope.subject) return { sql: "1", values: [] };
  const [type, id] = scope.subject;
  if (type === "user") return { sql: "user_id = ?", values: [id] };
  if (type === "api_key") return { sql: "key_id = ?", values: [id] };
  if (type === "credential") return { sql: "credential_id = ?", values: [id] };
  const plans = plansOf(scope.subject);
  return plans ? { sql: "plan_id IN (SELECT value FROM json_each(?))", values: [JSON.stringify(plans)] } : null;
}

async function readRequests(env: Pick<Env, "DB">, scope: { users?: readonly string[]; subject?: Subject }, query: TimelineQuery): Promise<RequestsEntry[]> {
  const filter = requestFilter(scope);
  if (!filter) return [];
  // The whole organization's day totals come from the daily aggregate, without request times.
  const whole = !scope.users && !scope.subject;
  const rows = (await (whole
    ? env.DB.prepare(`SELECT day, plan_id, SUM(requests) AS total, SUM(CASE WHEN status = 'ok' THEN 0 ELSE requests END) AS failed,
          NULL AS first, NULL AS last FROM request_audit_daily WHERE day >= ? AND day < ? GROUP BY day, plan_id`)
      .bind(query.since.slice(0, 10), dayAfter(query.until))
    // One object's requests come from the hourly outcomes, in the window's whole hours.
    : env.DB.prepare(`SELECT substr(hour, 1, 10) AS day, plan_id, SUM(requests) AS total,
          SUM(CASE WHEN status = 'ok' THEN 0 ELSE requests END) AS failed, MIN(first_at) AS first, MAX(last_at) AS last
        FROM request_outcomes_hourly WHERE ${filter.sql} AND hour >= ? AND hour < ? GROUP BY day, plan_id`)
      .bind(...filter.values, outcomeHour(query.since), outcomeHour(query.until))
  ).all<{ day: string; plan_id: string; total: number; failed: number; first: string | null; last: string | null }>()).results;
  const days = new Map<string, RequestsEntry>();
  for (const row of rows) {
    const entry = days.get(row.day) ?? { kind: "requests", day: row.day, at: "", from: row.first, to: row.last, total: 0, failed: 0, bySurface: {} };
    entry.total += row.total;
    entry.failed += row.failed;
    const surface = surfaceOf(row.plan_id);
    entry.bySurface[surface] = (entry.bySurface[surface] ?? 0) + row.total;
    if (row.first && (!entry.from || row.first < entry.from)) entry.from = row.first;
    if (row.last && (!entry.to || row.last > entry.to)) entry.to = row.last;
    days.set(row.day, entry);
  }
  // A day without request times sorts at its end, or at the window's end for today.
  return [...days.values()].map(entry => ({ ...entry, at: entry.to ?? minIso(`${entry.day}T23:59:59.999Z`, query.until) }));
}

function denialFilter(scope: { users?: readonly string[]; subject?: Subject }): { sql: string; values: unknown[] } | null {
  if (scope.users) return { sql: "user_id IN (SELECT value FROM json_each(?))", values: [JSON.stringify(scope.users)] };
  if (!scope.subject) return { sql: "1", values: [] };
  const [type, id] = scope.subject;
  if (type === "user") return { sql: "user_id = ?", values: [id] };
  if (type === "api_key") return { sql: "key_id = ?", values: [id] };
  if (type === "credential") return { sql: "credential_id = ?", values: [id] };
  return null;
}

async function readDenials(env: Pick<Env, "DB">, scope: { users?: readonly string[]; subject?: Subject }, query: TimelineQuery, member: boolean): Promise<DenialsEntry[]> {
  const filter = denialFilter(scope);
  if (!filter) return [];
  const rows = (await env.DB.prepare(`SELECT day, reason, credential_id, SUM(denials) AS count, MIN(first_at) AS first, MAX(last_at) AS last,
      COUNT(DISTINCT user_id) AS users, COUNT(DISTINCT key_id) AS keys
    FROM admission_denials WHERE ${filter.sql} AND last_at >= ? AND first_at < ?
    GROUP BY day, reason, credential_id`)
    .bind(...filter.values, query.since, query.until)
    .all<{ day: string; reason: string; credential_id: string; count: number; first: string; last: string; users: number; keys: number }>()).results;
  return rows.map(row => ({
    kind: "denials", day: row.day, at: row.last, from: row.first, to: row.last, reason: row.reason,
    credentialId: member ? "" : row.credential_id, count: row.count, users: row.users, keys: row.keys
  }));
}

function dayAfter(iso: string): string {
  return new Date(Date.parse(`${iso.slice(0, 10)}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

const minIso = (a: string, b: string) => a < b ? a : b;
