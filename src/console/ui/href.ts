import type { DashboardViewKey } from "../admin-location";

/** Dashboard addresses. Callers pass raw query strings. React and escapeHtml encode them. */
export const DASHBOARD_PEOPLE_PAGE_SIZE = 20;
export const DASHBOARD_PEOPLE_PAGE_SIZES = [10, 20, 40] as const;

export function inventoryUrl(base: string, changes: Record<string, string | null> = {}, anchor = ""): string {
  const url = new URL(base, "https://dashboard.invalid");
  for (const [field, value] of Object.entries(changes)) {
    if (value === null) url.searchParams.delete(field);
    else url.searchParams.set(field, value);
  }
  const view = url.searchParams.get("view");
  if (view !== "overview" && view !== "usage") url.searchParams.delete("range");
  const query = [...url.searchParams].map(([field, value]) => `${encodeURIComponent(field)}=${encodeURIComponent(value)}`).join("&");
  return `${url.pathname}?${query}${anchor ? `#${anchor}` : ""}`;
}

export function credentialDashboardUrl(currentUrl: string, credential: string): string {
  const selected = new URL(currentUrl, "https://dashboard.invalid").searchParams.get("credential");
  return inventoryUrl(currentUrl, { view: "credentials", credential, task: null, ...(selected !== credential ? { page: null } : {}) });
}

/** An organization console page. Fields are written in the given order and follow the
 * page grammar (admin-location.ts) that reads them back; absent ones are omitted. */
export function adminHref(view: DashboardViewKey, fields: Readonly<Record<string, string | null | undefined>> = {}, anchor = ""): string {
  const query = Object.entries(fields).flatMap(([field, value]) => value === null || value === undefined ? [] : [`&${field}=${encodeURIComponent(value)}`]).join("");
  return `/admin?view=${view}${query}${anchor ? `#${anchor}` : ""}`;
}

/** One credential's detail in the credential workspace. */
export function credentialHref(source: string, credentialId: string, anchor = ""): string {
  return adminHref("credentials", {credential: `${source}:${credentialId}`}, anchor);
}

export function viewHref(view: DashboardViewKey, range?: string): string {
  if (view !== "overview" && view !== "usage") return adminHref(view);
  return adminHref(view, {range: range === "1d" || range === "7d" || range === "30d" ? range : "7d"});
}
