import type { RequestContext } from "../types";

/**
 * Counts an identified key's refusals before dispatch in `admission_denials`. One isolate adds up
 * the refusals of each (day, key, service, connection, reason) and writes them at most once per
 * window, so a client retrying a dead key does not turn each retry into a write. A count lost with
 * its isolate is not recovered, so a stored count is a lower bound: the console says "at least".
 * A write never changes the response the client already has.
 */
export const DENIAL_WINDOW_MS = 5000;

interface PendingDenial {
  day: string; keyId: string; userId: string; surfaceGrant: string; credentialId: string; reason: string;
  denials: number; firstAt: string; lastAt: string;
}

const pending = new Map<string, PendingDenial>();
let flushing: Promise<void> | undefined;

export function recordDenial(
  env: Pick<Env, "DB">,
  ctx: Pick<ExecutionContext, "waitUntil">,
  context: RequestContext,
  reason: string,
  at: Date,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
): void {
  const key = context.identified;
  if (!key || context.dispatched) return;
  const iso = at.toISOString();
  const row = {
    day: iso.slice(0, 10), keyId: key.keyId, userId: key.userId, surfaceGrant: key.surfaceGrant,
    credentialId: context.credential?.id ?? "", reason
  };
  const id = JSON.stringify([row.day, row.keyId, row.surfaceGrant, row.credentialId, row.reason]);
  const current = pending.get(id);
  if (current) {
    current.denials += 1;
    current.lastAt = iso;
  } else {
    pending.set(id, { ...row, denials: 1, firstAt: iso, lastAt: iso });
  }
  if (flushing) return;
  const flush = wait(DENIAL_WINDOW_MS).then(() => writeDenials(env)).finally(() => {
    if (flushing === flush) flushing = undefined;
  });
  flushing = flush;
  ctx.waitUntil(flush);
}

async function writeDenials(env: Pick<Env, "DB">): Promise<void> {
  const rows = [...pending.values()];
  pending.clear();
  if (!rows.length) return;
  try {
    await env.DB.batch(rows.map(row => env.DB.prepare(`INSERT INTO admission_denials
        (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (day, key_id, surface_grant, credential_id, reason) DO UPDATE SET
        denials = denials + excluded.denials,
        first_at = min(first_at, excluded.first_at),
        last_at = max(last_at, excluded.last_at)`)
      .bind(row.day, row.keyId, row.userId, row.surfaceGrant, row.credentialId, row.reason, row.denials, row.firstAt, row.lastAt)));
  } catch {
    console.error(JSON.stringify({ event: "admission_denials_write_failed", groups: rows.length }));
  }
}
