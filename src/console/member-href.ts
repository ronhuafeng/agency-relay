/** Stable personal HTML locations, including for administrators. /me remains JSON. */
export function memberHref(view: "home" | "keys" | "usage" | "quota" | "setup" | "integrations", key?: string, serviceId?: string): string {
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
