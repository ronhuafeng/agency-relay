import { hmacSha256Hex } from "../crypto";

const windowMs = 7 * 86_400_000;
const pageSize = 20;
const clientUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function receiptCutoff(now: Date): string {
  return new Date(now.getTime() - windowMs).toISOString();
}

/** Codex may reuse this identifier across several physical attempts. */
export async function admissionLookupHash(env: Env, owner: string, key: string, clientId: unknown): Promise<string | null> {
  if (typeof clientId !== "string" || !clientUuid.test(clientId)) return null;
  return hmacSha256Hex(env.API_KEY_HASH_PEPPER, JSON.stringify(["credit-lookup-v1", owner, key, clientId.toLowerCase()]));
}

export interface AdmissionReceipt {
  attempt_id: string;
  surface_grant: string;
  credit_charge: number;
  admitted_at: string;
  terminal_confirmed: number;
  status: string | null;
  upstream_status: number | null;
}

export async function readKeyReceipts(env: Env, owner: string, key: string, now: Date, hash: string | null, before: string | null) {
  const ownedKey = await env.DB.prepare(`SELECT name, key_prefix, EXISTS (SELECT 1 FROM api_key_surface_credentials
      WHERE api_key_id = api_keys.id AND surface_grant = 'surface:codex') AS includes_codex
    FROM api_keys WHERE id = ? AND user_id = ?`)
    .bind(key, owner).first<{ name: string | null; key_prefix: string; includes_codex: 0 | 1 }>();
  if (!ownedKey) return null;
  // An exact lookup starts at the scoped hash, including for a busy key
  // with no matching attempts. Both indexes have the same ordering suffix.
  const from = hash
    ? `credit_admission_lookups l CROSS JOIN credit_admissions c
       ON c.attempt_id = l.attempt_id AND c.admitted_at = l.admitted_at`
    : "credit_admissions c";
  const timeline = hash ? "l" : "c";
  const cursor = before ? `AND (${timeline}.admitted_at, ${timeline}.attempt_id) < (
    SELECT admitted_at, attempt_id FROM credit_admissions WHERE attempt_id = ? AND user_id = ? AND key_id = ?)` : "";
  const {results} = await env.DB.prepare(`SELECT c.attempt_id, c.surface_grant, c.credit_charge, c.admitted_at,
      c.terminal_confirmed, a.status, a.upstream_status
    FROM ${from}
    LEFT JOIN request_audit a ON a.id = c.attempt_id AND a.user_id = c.user_id AND a.key_id = c.key_id
    WHERE c.user_id = ? AND c.key_id = ? ${hash ? "AND l.lookup_hash = ?" : ""}
      AND ${timeline}.admitted_at >= ? AND ${timeline}.admitted_at <= ? ${cursor}
    ORDER BY ${timeline}.admitted_at DESC, ${timeline}.attempt_id DESC LIMIT ?`)
    .bind(owner, key, ...(hash ? [hash] : []), receiptCutoff(now), now.toISOString(),
      ...(before ? [before, owner, key] : []), pageSize + 1).all<AdmissionReceipt>();
  return {
    keyLabel: ownedKey.name || ownedKey.key_prefix,
    keyPrefix: ownedKey.key_prefix,
    includesCodex: ownedKey.includes_codex === 1,
    rows: results.slice(0, pageSize),
    next: results.length > pageSize ? results[pageSize - 1]!.attempt_id : null
  };
}
