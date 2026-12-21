import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import { HttpError } from "../errors";

/** The latest administrator change per upstream origin; a null selection restores the table default. */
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
    .prepare(
      `SELECT origin,selection,seq,changed FROM egress_changes
    WHERE seq IN (SELECT MAX(seq) FROM egress_changes GROUP BY upstream)`,
    )
    .all<{ origin: string; selection: UpstreamEgress | null; seq: number; changed: number }>();
  const policy: Policy = new Map(rows.results.map((row) => [row.origin, row]));
  if (snapshot === cached) snapshot = { until: now + POLICY_BOUND_MS, policy };
  return policy;
}

export async function switchEgress(
  db: D1Database,
  actor: string,
  id: UpstreamId,
  selection: UpstreamEgress | null,
  seq: number,
  now: number,
) {
  const u = UPSTREAMS[id];
  const result = await db
    .prepare(
      `INSERT INTO egress_changes(actor,upstream,origin,previous,selection,effective,changed)
    SELECT ?,?,?,COALESCE((SELECT selection FROM egress_changes WHERE upstream=? ORDER BY seq DESC LIMIT 1),?),?,?,?
    WHERE COALESCE((SELECT MAX(seq) FROM egress_changes WHERE upstream=?),0)=?
    AND (SELECT COUNT(*) FROM egress_changes WHERE actor=? AND changed>?)<12`,
    )
    .bind(actor, id, u.origin, id, u.egress, selection, selection ?? u.egress, now, id, seq, actor, now - 60000)
    .run();
  if (!result.meta.changes)
    throw new HttpError(409, "Refresh policy before switching", "invalid_request_error", "policy_changed");
  snapshot = undefined;
}
