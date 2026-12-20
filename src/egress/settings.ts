import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import { HttpError } from "../errors";

export type Policy = Map<string, { selection: UpstreamEgress | null; seq: number }>;
const snapshots = new WeakMap<D1Database, { until: number; policy: Policy }>();
export async function policySnapshot(db: D1Database, fresh = false): Promise<Policy> {
  const now = Date.now();
  const cached = snapshots.get(db);
  if (!fresh && cached && cached.until > now) return cached.policy;
  const rows = await db
    .prepare(
      `SELECT origin,selection,seq FROM egress_changes
    WHERE seq IN (SELECT MAX(seq) FROM egress_changes GROUP BY upstream)`,
    )
    .all<{ origin: string; selection: UpstreamEgress | null; seq: number }>();
  const policy: Policy = new Map(rows.results.map((row) => [row.origin, row]));
  if (snapshots.get(db) === cached) snapshots.set(db, { until: now + 15000, policy });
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
  snapshots.delete(db);
}
