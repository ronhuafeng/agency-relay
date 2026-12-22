export interface KeyLifecycle {
  /** paused: the key is live but its owner is disabled. unknown: the owner was not read. */
  state: "active" | "expired" | "revoked" | "paused" | "unknown";
  expiry: "future" | "elapsed";
  owner_active: boolean | null;
}

/** A live key that expires within this many days is shown, and reported, as expiring. */
export const KEY_EXPIRY_HORIZON_DAYS = 14;

/**
 * `expires_at` is stored as canonical ISO-8601 UTC (`Date#toISOString`, enforced by a
 * CHECK), so string order is instant order: this is the SQL predicate `expires_at <= ?now`.
 */
export function keyIsExpired(key: { expires_at: string }, nowMs: number): boolean {
  return key.expires_at <= new Date(nowMs).toISOString();
}

/** Mirrors key authentication; it says nothing about upstream health or credits. */
export function keyLifecycle(key: { status: "active" | "revoked"; expires_at: string }, ownerStatus: string | null | undefined, nowMs: number): KeyLifecycle {
  const expired = keyIsExpired(key, nowMs);
  const owner_active = ownerStatus == null ? null : ownerStatus === "active";
  const state = key.status === "revoked" ? "revoked"
    : expired ? "expired" : owner_active === null ? "unknown" : owner_active ? "active" : "paused";
  return { state, expiry: expired ? "elapsed" : "future", owner_active };
}

/** Issuance counts live secrets/families independently of the owner's current status. */
export function keyIsLive(key: { status: "active" | "revoked"; expires_at: string }, nowMs: number): boolean {
  return key.status === "active" && !keyIsExpired(key, nowMs);
}
