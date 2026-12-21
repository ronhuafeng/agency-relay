import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import { HttpError } from "../errors";
import type { Actor } from "../auth/actor";
import { changeStatement } from "../auth/changes";
import { d1ChangeCount } from "../records";

/** The administrator's current choice per upstream origin; a null selection is the table default. */
export type Policy = Map<string, { selection: UpstreamEgress | null; seq: number; changed: number }>;

/**
 * How long an isolate keeps a policy snapshot, and so the bound within which a stored change
 * reaches every request: a change made at `changed` is in force everywhere by `changed + POLICY_BOUND_MS`.
 */
export const POLICY_BOUND_MS = 15000;

const TABLE_DEFAULT: ReadonlyMap<string, UpstreamEgress> = new Map(
  Object.values(UPSTREAMS).map(upstream => [upstream.origin, upstream.egress])
);

/**
 * Which egress a request to `origin` leaves through: the one rule the outbound fetch, the routes
 * page and the verification catalog read. A WebSocket and an origin outside the upstream table leave
 * directly (the proxy carries HTTP only, and a setting never introduces an origin); otherwise the
 * administrator's latest selection for the origin, else the table default.
 */
export function effectiveEgress(policy: Policy, origin: string, websocket: boolean): UpstreamEgress {
  const fallback = TABLE_DEFAULT.get(origin);
  return websocket || !fallback ? "direct" : policy.get(origin)?.selection ?? fallback;
}

const NO_SETTINGS: Policy = new Map();

/**
 * The same rule for one outbound request. `once` replaces the stored selection for its origin on
 * this request only. The policy is read only for an origin the rule can apply it to.
 */
export async function requestEgress(
  db: D1Database,
  origin: string,
  websocket: boolean,
  once?: { origin: string; egress: UpstreamEgress },
): Promise<UpstreamEgress> {
  const governed = !websocket && TABLE_DEFAULT.has(origin);
  const policy = governed ? await policySnapshot(db) : NO_SETTINGS;
  return effectiveEgress(
    once?.origin === origin ? new Map(policy).set(origin, { selection: once.egress, seq: 0, changed: 0 }) : policy,
    origin,
    websocket,
  );
}

// One Worker isolate serves one database, so the snapshot is isolate-wide: a hit never depends on
// the runtime handing out the same binding object per request.
let snapshot: { until: number; policy: Policy } | undefined;
export async function policySnapshot(db: D1Database, fresh = false): Promise<Policy> {
  const now = Date.now();
  const cached = snapshot;
  if (!fresh && cached && cached.until > now) return cached.policy;
  const rows = await db
    .prepare("SELECT origin, selection, seq, updated_at FROM egress_selections")
    .all<{ origin: string; selection: UpstreamEgress | null; seq: number; updated_at: string }>();
  const policy: Policy = new Map(rows.results.map((row) =>
    [row.origin, { selection: row.selection, seq: row.seq, changed: Date.parse(row.updated_at) }]));
  if (snapshot === cached) snapshot = { until: now + POLICY_BOUND_MS, policy };
  return policy;
}

/**
 * Sets (or with null restores) the egress of one upstream if `seq` is still its current version,
 * at most 12 changes per administrator per minute. The state and its change event commit together.
 */
export async function switchEgress(
  env: Pick<Env, "DB">,
  actor: Actor,
  id: UpstreamId,
  selection: UpstreamEgress | null,
  seq: number,
  now: number,
) {
  const u = UPSTREAMS[id];
  const at = new Date(now).toISOString();
  const current = await env.DB.prepare("SELECT selection, seq FROM egress_selections WHERE upstream = ?")
    .bind(id).first<{ selection: UpstreamEgress | null; seq: number }>();
  if ((current?.seq ?? 0) !== seq) throw policyChanged();
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO egress_selections (upstream, origin, selection, seq, updated_at)
    SELECT ?, ?, ?, ? + 1, ?
    WHERE COALESCE((SELECT seq FROM egress_selections WHERE upstream = ?), 0) = ?
    AND (SELECT COUNT(*) FROM control_changes WHERE actor_user_id = ? AND action IN ('egress.set', 'egress.restore') AND at > ?) < 12
    ON CONFLICT(upstream) DO UPDATE SET selection = excluded.selection, seq = excluded.seq, updated_at = excluded.updated_at`,
    ).bind(id, u.origin, selection, seq, at, id, seq, actor.userId, new Date(now - 60000).toISOString()),
    changeStatement(env, actor, {
      action: selection === null ? "egress.restore" : "egress.set",
      subjects: [["upstream", id]],
      meta: { origin: u.origin, previous: current?.selection ?? u.egress, selection, effective: selection ?? u.egress },
    }, at, { whenChanged: 1 }),
  ]);
  if (d1ChangeCount(results[0]) !== 1) throw policyChanged();
  snapshot = undefined;
}

function policyChanged(): HttpError {
  return new HttpError(409, "Refresh policy before switching", "invalid_request_error", "policy_changed");
}
