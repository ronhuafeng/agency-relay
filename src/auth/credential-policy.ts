export const ADMINISTRATIVE_TERMINAL_SQL = "status NOT IN ('revoked', 'disabled', 'retiring')";

// Existing bindings continue to use their original connection during a partial migration.
export const CREDENTIAL_REFRESH_ALLOWED_SQL = "status NOT IN ('revoked', 'disabled')";

export function credentialDisconnected(status: string | null): boolean {
  return status === "revoked" || status === "disabled";
}

export const CODEX_SHARED_SQL = "capability_source = 'chatgpt' AND kind = 'shared'";

export const GROK_SQL = "capability_source = 'grok'";

export function isAdministrativeTerminal(status: string | null): boolean {
  return credentialDisconnected(status) || status === "retiring";
}
