import type { PageSection } from "./admin-location";
import { memberLocationHref } from "./member-href";

export type RuntimeSection = PageSection<"runtime">;
/** A member's tool is one page of its clients; connecting one more is its only other view. */
export type RuntimeMemberSection = "setup";

export function runtimeMemberHref(id?: string, section: RuntimeMemberSection | null = null): string {
  return memberLocationHref("integrations", id ? {installation: id, section} : {});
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
  return value === "setup";
}

/** The step that ends each exception of a tool service, as the inbox and the service list name it. */
export const TOOL_NEXT_STEP = {
  write_unconfirmed: "打开服务恢复", cleanup_incomplete: "继续清理", unconfigured: "配置", credential_not_ready: "提供凭据"
} as const;

/** The one personal Runtime write: a member revokes one of their client authorizations.
 * Its address and its matcher are owned here together. */
export function runtimeClientRevokeHref(consent: string): string {
  return `/me/ui/runtime-clients/${encodeURIComponent(consent)}/revoke`;
}
export function runtimeClientRevokeCommand(pathname: string): string | null {
  return /^\/me\/ui\/runtime-clients\/([a-f0-9-]{36})\/revoke$/.exec(pathname)?.[1] ?? null;
}
