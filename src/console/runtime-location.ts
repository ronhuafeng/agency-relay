import { memberLocationHref } from "./member-href";

export type RuntimeSection = "settings" | "members" | "tools" | "timeline";
export type RuntimeMemberSection = "configuration" | "clients" | "diagnostics";

export function runtimeMemberHref(id?: string, section: RuntimeMemberSection = "configuration", consent?: string): string {
  return memberLocationHref("integrations", id ? {installation: id, section: section === "configuration" ? null : section, consent: section === "clients" ? consent : null} : {});
}

/** A tool service's id, as a console page or form address names it. */
const INSTALLATION_ID = "[a-z][a-z0-9-]{0,63}";
export function isInstallationId(value: string): boolean {
  return new RegExp(`^${INSTALLATION_ID}$`).test(value);
}
/** The tool service an organization tool-service form addresses. */
export function runtimeInstallationCommand(pathname: string): string | null {
  return new RegExp(`^/admin/ui/runtime-installations/(${INSTALLATION_ID})$`).exec(pathname)?.[1] ?? null;
}

export function isRuntimeMemberSection(value: string): value is RuntimeMemberSection {
  return value === "configuration" || value === "clients" || value === "diagnostics";
}

export function isRuntimeSection(value: string): value is RuntimeSection {
  return value === "settings" || value === "members" || value === "tools" || value === "timeline";
}

/** The one personal Runtime write: a member revokes one of their client authorizations.
 * Its address and its matcher are owned here together. */
export function runtimeClientRevokeHref(consent: string): string {
  return `/me/ui/runtime-clients/${encodeURIComponent(consent)}/revoke`;
}
export function runtimeClientRevokeCommand(pathname: string): string | null {
  return /^\/me\/ui\/runtime-clients\/([a-f0-9-]{36})\/revoke$/.exec(pathname)?.[1] ?? null;
}
