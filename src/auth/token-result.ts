import { HttpError } from "../errors";

/** An expected TokenAuthority failure, carried across the Durable Object boundary as data. */
interface TokenAuthorityError {
  status: 400 | 401 | 409 | 500 | 502;
  type: string;
  code: string;
  message: string;
}

export type TokenResult<T> = { ok: true; value: T } | { ok: false; error: TokenAuthorityError };

/** The `status:code` pairs a TokenAuthority returns as a result rather than throwing. */
const EXPECTED: ReadonlySet<string> = new Set([
  "400:missing_access_token",
  "401:missing_access_token",
  "401:missing_credential_token",
  "401:reauth_required",
  "401:credential_inactive",
  "409:credential_lifecycle_changed",
  "502:codex_token_refresh_failed",
  "502:grok_token_refresh_failed"
]);

/** Every permanent refresh failure: only a new sign-in resolves it. A provider refresh throws this or its one transient code. */
export function reauthRequired(): HttpError {
  return new HttpError(401, "Credential requires reauthorization", "authentication_error", "reauth_required");
}

/** The record changed while a refresh was in flight; the refresh result was discarded. */
export function lifecycleChanged(): HttpError {
  return new HttpError(409, "Credential changed during refresh", "authentication_error", "credential_lifecycle_changed");
}

export function tokenResultFromThrown(error: unknown): TokenAuthorityError | null {
  if (!(error instanceof HttpError) || !error.code || !EXPECTED.has(`${error.status}:${error.code}`)) return null;
  return {
    status: error.status as TokenAuthorityError["status"],
    type: error.type,
    code: error.code,
    message: error.message
  };
}

export function readTokenResult<T>(result: TokenResult<T>): T {
  if (result.ok) return result.value;
  const { status, message, type, code } = result.error;
  throw new HttpError(status, message, type, code);
}
