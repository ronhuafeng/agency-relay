/**
 * Shared parsing of a pasted provider session artifact. Codex and Grok sessions both carry their
 * tokens either at the top level or in a `tokens` object; each importer owns its own format.
 */
import { HttpError } from "./errors";
import { firstString } from "./records";

const ACCESS_TOKEN_CLOCK_SKEW_MS = 120_000;

export function rejectExpiredAccessToken(expiresAt: string, now: Date): void {
  const expMs = Date.parse(expiresAt);
  if (Number.isFinite(expMs) && expMs <= now.getTime() - ACCESS_TOKEN_CLOCK_SKEW_MS) {
    throw new HttpError(400, `access_token expired at ${expiresAt}`, "invalid_request_error", "access_token_expired");
  }
}

export function requireSessionText(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) {
    throw new HttpError(400, "Session content is empty", "invalid_request_error", "empty_session");
  }
  return trimmed;
}

export function sessionRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object") {
    throw new HttpError(400, "Session must be a JSON object", "invalid_request_error", "invalid_session_json");
  }
  return value as Record<string, unknown>;
}

export function requireSessionAccessToken(raw: Record<string, unknown>, tokens: Record<string, unknown>): string {
  const accessToken = firstString(tokens.access_token, tokens.accessToken, raw.access_token, raw.accessToken, raw.token);
  if (!accessToken) {
    throw new HttpError(400, "Session missing access_token", "invalid_request_error", "missing_access_token");
  }
  return accessToken;
}

export function sessionRefreshToken(raw: Record<string, unknown>, tokens: Record<string, unknown>): string | undefined {
  return firstString(tokens.refresh_token, tokens.refreshToken, raw.refresh_token, raw.refreshToken) || undefined;
}

export function warnMissingSessionRefreshToken(warnings: string[], refreshToken: string | undefined): void {
  if (!refreshToken) warnings.push("No refresh_token in session; automatic refresh unavailable until re-auth");
}

export function sessionExpiry(raw: Record<string, unknown>, tokens: Record<string, unknown>): string | undefined {
  return firstString(tokens.expires_at, tokens.expiresAt, raw.expires_at, raw.expiresAt) || undefined;
}
