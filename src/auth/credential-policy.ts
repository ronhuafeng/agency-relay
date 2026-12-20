export const ADMINISTRATIVE_TERMINAL_SQL = "status NOT IN ('revoked', 'disabled', 'retiring')";

// Existing bindings continue to use their original connection during a partial migration.
export const CREDENTIAL_REFRESH_ALLOWED_SQL = "status NOT IN ('revoked', 'disabled')";

export function credentialDisconnected(status: string | null): boolean {
  return status === "revoked" || status === "disabled";
}

export const CODEX_SHARED_PRODUCTION_SQL = "capability_source = 'chatgpt' AND kind = 'shared' AND environment = 'production'";

export const GROK_PRODUCTION_SQL = "capability_source = 'grok' AND environment = 'production'";

export function isAdministrativeTerminal(status: string | null): boolean {
  return credentialDisconnected(status) || status === "retiring";
}
