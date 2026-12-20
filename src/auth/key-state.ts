import { parseIsoMillis } from "../crypto";

export interface KeyLifecycle {
  /** paused: the key is live but its owner is disabled. unknown: the owner was not read. */
  state: "active" | "expired" | "revoked" | "paused" | "unknown";
  expiry: "future" | "elapsed" | "unrecognized";
  owner_active: boolean | null;
}

export function keyIsExpired(key: { expires_at: string }, nowMs: number): boolean {
  const expiry = parseIsoMillis(key.expires_at);
  return expiry !== undefined && expiry <= nowMs;
}

/** Mirrors key authentication; it says nothing about upstream health or credits. */
export function keyLifecycle(key: { status: "active" | "revoked"; expires_at: string }, ownerStatus: string | null | undefined, nowMs: number): KeyLifecycle {
  const expired = keyIsExpired(key, nowMs);
  const expiry = parseIsoMillis(key.expires_at) === undefined ? "unrecognized" : expired ? "elapsed" : "future";
  const owner_active = ownerStatus == null ? null : ownerStatus === "active";
  const state = key.status === "revoked" ? "revoked"
    : expired ? "expired" : owner_active === null ? "unknown" : owner_active ? "active" : "paused";
  return { state, expiry, owner_active };
}

/** Issuance counts live secrets/families independently of the owner's current status. */
export function keyIsLive(key: { status: "active" | "revoked"; expires_at: string }, nowMs: number): boolean {
  return key.status === "active" && !keyIsExpired(key, nowMs);
}
