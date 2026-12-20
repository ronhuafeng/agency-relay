import type { CredentialKind } from "./credential-defaults";

/**
 * What a connection's stored status permits. Every rule about `credentials.status` is
 * stated here once; the binding triggers in the schema keep their own copy.
 */

/** The connections an operator addresses as this kind: shared ChatGPT ones, or Grok ones. */
export function credentialKindSql(kind: CredentialKind, alias?: string): string {
  const column = alias ? `${alias}.` : "";
  return kind === "codex"
    ? `${column}capability_source = 'chatgpt' AND ${column}kind = 'shared'`
    : `${column}capability_source = 'grok'`;
}

export const CODEX_SHARED_SQL = credentialKindSql("codex");

export const GROK_SQL = credentialKindSql("grok");

/**
 * Usable: may become a default, a replacement or an xAI grant target.
 * This reads metadata only; it is not a token or provider probe.
 */
export function credentialUsable(status: string | null): boolean {
  return status === "active";
}

/** The usable rule for a connection of this kind, at an atomic SQL boundary. */
export function usableCredentialSql(kind: CredentialKind, alias?: string): string {
  const column = alias ? `${alias}.` : "";
  return `${credentialKindSql(kind, alias)}${kind === "codex" ? ` AND ${column}admission_state = 'enabled'` : ""} AND ${column}status = 'active'`;
}

/** The same rule for a row already read. */
export function credentialUsableAs(kind: CredentialKind, account: {
  status: string; kind?: string; capability_source?: string; admission_state?: "enabled" | "paused";
} | null): boolean {
  if (!account || !credentialUsable(account.status)) return false;
  return kind === "codex"
    ? account.kind === "shared" && account.admission_state !== "paused"
    : account.capability_source === "grok";
}

/** Serves the keys bound to it. A connection being retired keeps serving its existing bindings. */
export function credentialServes(status: string | null): boolean {
  return status === "active" || status === "retiring";
}

/** Not being retired or disconnected, so a key may newly select it and it may start retiring. */
export const ADMINISTRATIVE_TERMINAL_SQL = "status NOT IN ('revoked', 'retiring')";

export function isAdministrativeTerminal(status: string | null): boolean {
  return credentialDisconnected(status) || status === "retiring";
}

/** Selectable: a key may be bound to this connection of this kind. */
export function selectableCredentialSql(kind: CredentialKind): string {
  return `${credentialKindSql(kind)}${kind === "codex" ? " AND admission_state = 'enabled'" : ""} AND ${ADMINISTRATIVE_TERMINAL_SQL}`;
}

/** Disconnected: its tokens are cleared, and nothing refreshes it or projects onto it. */
export function credentialDisconnected(status: string | null): boolean {
  return status === "revoked";
}

export const CREDENTIAL_CONNECTED_SQL = "status <> 'revoked'";
