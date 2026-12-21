import { hmacSha256Hex } from "../crypto";

const windowMs = 7 * 86_400_000;
const clientUuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function receiptCutoff(now: Date): string {
  return new Date(now.getTime() - windowMs).toISOString();
}

/** Codex may reuse this identifier across several physical attempts. */
export async function admissionLookupHash(env: Env, owner: string, key: string, clientId: unknown): Promise<string | null> {
  if (typeof clientId !== "string" || !clientUuid.test(clientId)) return null;
  return hmacSha256Hex(env.API_KEY_HASH_PEPPER, JSON.stringify(["credit-lookup-v1", owner, key, clientId.toLowerCase()]));
}
