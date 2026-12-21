import { HttpError } from "../errors";
import { profileForSurfaceGrant } from "../plans/execution-plans";

/** The provider a credential authenticates to. */
export type CapabilitySource = "chatgpt" | "grok";

export const CAPABILITY_SOURCES: readonly CapabilitySource[] = ["chatgpt", "grok"];

/** TokenAuthority refreshes a stored token this long before it expires; the
 * console calls the same window "expiring soon". */
export const TOKEN_REFRESH_LEAD_MS = 10 * 60 * 1000;

export function isCapabilitySource(value: unknown): value is CapabilitySource {
  return value === "chatgpt" || value === "grok";
}

export type CredentialStatus =
  | "pending_credential"
  | "active"
  | "reauth_required"
  | "retiring"
  | "revoked";

/** The provider whose credentials serve a Surface, as its relay profile declares it. */
export function surfaceSource(surface: string): CapabilitySource {
  const profile = profileForSurfaceGrant(surface);
  if (!profile) throw new HttpError(400, `Unknown surface grant: ${surface}`, "invalid_request_error", "invalid_surface_grants");
  return profile.credentialSlot;
}

/**
 * What a credential's stored status permits. Every rule about `credentials.status` is
 * stated here once; the binding triggers in the schema keep their own copy.
 */

/** The credentials an operator addresses for this provider: its shared ones. */
export function sharedCredentialSql(source: CapabilitySource, alias?: string): string {
  const column = alias ? `${alias}.` : "";
  return `${column}capability_source = '${source}' AND ${column}kind = 'shared'`;
}

/**
 * Usable: may become a default, a replacement or an xAI grant target.
 * This reads metadata only; it is not a token or provider probe.
 */
export function credentialUsable(status: string | null): boolean {
  return status === "active";
}

/** The usable rule for a credential of this provider, at an atomic SQL boundary. */
export function usableCredentialSql(source: CapabilitySource, alias?: string): string {
  const column = alias ? `${alias}.` : "";
  return `${sharedCredentialSql(source, alias)} AND ${column}admission_state = 'enabled' AND ${column}status = 'active'`;
}

/** The same rule for a row already read. */
export function credentialUsableAs(source: CapabilitySource, credential: {
  status: string; kind: string; capability_source: string; admission_state: "enabled" | "paused";
} | null): boolean {
  return credential !== null && credentialUsable(credential.status) && credential.capability_source === source
    && credential.kind === "shared" && credential.admission_state === "enabled";
}

/** Serves the keys bound to it. A credential being retired keeps serving its existing bindings. */
export function credentialServes(status: string | null): boolean {
  return status === "active" || status === "retiring";
}

/** Not being retired or disconnected, so a key may newly select it and it may start retiring. */
export const ADMINISTRATIVE_TERMINAL_SQL = "status NOT IN ('revoked', 'retiring')";

export function isAdministrativeTerminal(status: string | null): boolean {
  return credentialDisconnected(status) || status === "retiring";
}

/** Selectable: a key may be bound to this credential of this provider. */
export function selectableCredentialSql(source: CapabilitySource): string {
  return `${sharedCredentialSql(source)} AND admission_state = 'enabled' AND ${ADMINISTRATIVE_TERMINAL_SQL}`;
}

/** Disconnected: its tokens are cleared, and nothing refreshes it or projects onto it. */
export function credentialDisconnected(status: string | null): boolean {
  return status === "revoked";
}

export const CREDENTIAL_CONNECTED_SQL = "status <> 'revoked'";
