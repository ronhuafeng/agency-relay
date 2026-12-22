import type { RuntimeSection } from "../runtime-location";
import type { ConsoleSection } from "../sections";
import { adminLocationSearch, ADMIN_FIELDS, isRangedView, type AdminField, type AdminQuery, type DashboardViewField, type DashboardViewKey, type PageSection } from "../admin-location";
import { memberLocationHref } from "../member-href";
import { serviceDocumentId } from "../return-target";

/** Organization console addresses, written by the page grammar (admin-location.ts) that
 * reads them back. Callers pass raw values; React and escapeHtml encode the href. */

/** An organization console page with the given fields; absent ones are omitted. */
export function adminHref<V extends DashboardViewKey>(view: V, fields: { readonly [F in DashboardViewField<V>]?: AdminQuery[F] | null } = {}, anchor: ConsoleSection | "" = ""): string {
  const query: Partial<Record<AdminField, string>> = {};
  for (const [field, value] of Object.entries(fields) as [AdminField, string | null | undefined][]) if (value !== null && value !== undefined) query[field] = value;
  return `/admin${adminLocationSearch(view, query)}${anchor ? `#${anchor}` : ""}`;
}

/** The current page (a location the console wrote) with some fields changed; null removes one. */
export function inventoryUrl(base: string, changes: { readonly [F in AdminField]?: string | null } = {}, anchor: ConsoleSection | "" = ""): string {
  const url = new URL(base, "https://dashboard.invalid");
  const query: Partial<Record<AdminField, string>> = {};
  for (const field of ADMIN_FIELDS) {
    const value = field in changes ? changes[field] : url.searchParams.get(field);
    if (value !== null && value !== undefined) query[field] = value;
  }
  return `${url.pathname}${adminLocationSearch(url.searchParams.get("view") as DashboardViewKey, query)}${anchor ? `#${anchor}` : ""}`;
}

/** A usage page (organization, personal or a delegated service's) with its range or search
 * changed, written by the grammar of the area the page belongs to. */
export function usageHref(base: string, changes: { readonly range?: string | null; readonly q?: string | null }, anchor: ConsoleSection | "" = ""): string {
  const url = new URL(base, "https://dashboard.invalid");
  const service = serviceDocumentId(url.pathname);
  if (service === null && url.searchParams.get("area") !== "me") return inventoryUrl(base, changes, anchor);
  const value = (field: "range" | "q") => field in changes ? changes[field] : url.searchParams.get(field);
  return `${memberLocationHref("usage", {range: value("range"), q: value("q")}, service === null ? undefined : decodeURIComponent(service))}${anchor ? `#${anchor}` : ""}`;
}

/** The selected credential of the credential workspace, keeping its search. */
export function credentialDashboardUrl(currentUrl: string, credential: string): string {
  const selected = new URL(currentUrl, "https://dashboard.invalid").searchParams.get("credential");
  return inventoryUrl(currentUrl, { credential, task: null, ...(selected !== credential ? { page: null } : {}) });
}

/** One connection's page on one of its tabs; the default tab (impact) is not written. */
export function credentialHref(source: string, credentialId: string, section: PageSection<"credentials"> = "impact"): string {
  return adminHref("credentials", {credential: `${source}:${credentialId}`, section: section === "impact" ? null : section});
}

/** One account's page on one of its tabs; the default tab (credits) is not written. */
export function accountHref(person: string, section: PageSection<"people"> = "credits"): string {
  return adminHref("people", {person, section: section === "credits" ? null : section});
}

/** A page as navigation opens it: a ranged page keeps the current range, default 7d. */
export function viewHref(view: DashboardViewKey, range?: string): string {
  if (!isRangedView(view)) return adminHref(view);
  return adminHref(view, {range: range === "1d" || range === "7d" || range === "30d" ? range : "7d"});
}

/** A tool service page: one installation's section, its member search and page. */
export function runtimeAdminHref(id?: string, section: RuntimeSection = "settings", search = "", page = 1): string {
  return adminHref("runtime", {installation: id, section: section === "settings" ? null : section, q: search || null, page: page > 1 ? String(page) : null});
}
