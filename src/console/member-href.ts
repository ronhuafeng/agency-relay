import { bytesToHex } from "../crypto";

/** The public key id also locates the metadata-only result of this one-time issuance. */
export async function memberSubmissionKeyId(actorId: string, submissionId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${actorId}\0${submissionId}`));
  return "key_ui_" + bytesToHex(new Uint8Array(digest));
}

/** Stable personal HTML locations, including for administrators. /me remains JSON. */
export function memberHref(view: "home" | "keys" | "usage" | "quota" | "setup" | "integrations" | "subscriptions", key?: string, serviceId?: string): string {
  const query = new URLSearchParams({ area: "me", view });
  if (key !== undefined) query.set("key", key);
  if (serviceId) { query.delete("area"); return `/me/service-accounts/${encodeURIComponent(serviceId)}?${query}`; }
  return `/admin?${query}`;
}

export function memberReceiptsHref(keyId: string, serviceId?: string, match = "recent", before?: string): string {
  const query = new URLSearchParams({ receipts: match });
  if (before) query.set("before", before);
  return memberHref("keys", keyId, serviceId) + "&" + query;
}
