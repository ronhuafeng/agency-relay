import { HttpError } from "../errors";

/** A personal authorization follows the stable member and upstream identity, not the
 * email address or a key's former ability to use this account. Inputs are SQL
 * expressions owned by the caller, never interpolated request values. */
export function personalCodexUsableSql(accountId: string, ownerId: string, clientId: string, generation?: string): string {
  return `EXISTS (
    SELECT 1 FROM usable_personal_codex_connections pc
    WHERE pc.codex_auth_id = ${accountId} AND pc.owner_user_id = ${ownerId} AND pc.client_id = ${clientId}
      ${generation ? `AND pc.credential_generation = ${generation}` : ""}
  )`;
}

/** Same response for unknown, foreign, revoked and stale personal selections. */
export function personalCodexUnavailable(): HttpError {
  return new HttpError(403, "This personal ChatGPT connection is unavailable. Check your subscription and authorization.", "invalid_request_error", "personal_codex_unavailable");
}
