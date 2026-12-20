/**
 * Parse Grok / xAI CLI-style session artifacts into storeable Grok token material.
 */
import { GROK_OAUTH } from "../auth/oauth";
import { assertSupportedGrokOidcIssuer } from "./oauth";
import { asRecord, firstString, looksLikeJson } from "../records";
import { HttpError, requiredTrimmedString } from "../errors";
import { rejectExpiredAccessToken, requireSessionAccessToken, requireSessionText, sessionExpiry, sessionRecord, sessionRefreshToken, warnMissingSessionRefreshToken } from "../session-import";
import type { GrokTokenMaterial } from "../auth/token-records";

export interface ParsedGrokSession extends GrokTokenMaterial {
  oidc_client_id: string;
  import_source: "grok_session" | "access_token_only";
  warnings: string[];
}

export function parseGrokSessionArtifact(content: string, now = new Date()): ParsedGrokSession {
  const trimmed = requireSessionText(content);

  if (!looksLikeJson(trimmed) && !trimmed.includes("\n")) {
    return {
      access_token: trimmed,
      oidc_client_id: GROK_OAUTH.clientId,
      import_source: "access_token_only",
      warnings: ["Imported as access token only; refresh needs refresh_token + OIDC client"]
    };
  }

  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    throw new HttpError(400, "Could not parse Grok session JSON", "invalid_request_error", "invalid_session_json");
  }
  if (Array.isArray(value)) {
    value = value[0];
  }
  const raw = sessionRecord(value);
  const tokens = asRecord(raw.tokens) ?? asRecord(raw.credentials) ?? {};
  const warnings: string[] = [];
  const access_token = requireSessionAccessToken(raw, tokens);
  const refresh_token = sessionRefreshToken(raw, tokens);

  const oidc_client_id = firstString(
    raw.client_id,
    raw.clientId,
    raw.oidc_client_id,
    tokens.client_id
  ) || GROK_OAUTH.clientId;

  const issuer = firstString(raw.oidc_issuer, raw.issuer, raw.iss);
  if (issuer) assertSupportedGrokOidcIssuer(issuer);

  let expires_at = sessionExpiry(raw, tokens);
  if (expires_at) rejectExpiredAccessToken(expires_at, now);

  warnMissingSessionRefreshToken(warnings, refresh_token);

  return {
    access_token,
    refresh_token,
    id_token: firstString(tokens.id_token, tokens.idToken, raw.id_token) || undefined,
    expires_at,
    email: firstString(raw.email) || undefined,
    account_ref: firstString(raw.account_ref, raw.sub, raw.team_id) || undefined,
    oidc_client_id,
    import_source: "grok_session",
    warnings
  };
}



/** Validates operator-supplied Grok token fields. Refresh material is all or nothing. */
export function normalizeGrokImport(input: Record<string, unknown>): GrokTokenMaterial {
  const access_token = requiredTrimmedString(input, "access_token");
  const refresh_token = optionalString(input, "refresh_token");
  const oidc_issuer = optionalString(input, "oidc_issuer");
  const oidc_client_id = optionalString(input, "oidc_client_id");
  const hasAnyRefreshMaterial = Boolean(refresh_token || oidc_issuer || oidc_client_id);
  const hasCompleteRefreshMaterial = Boolean(refresh_token && oidc_issuer && oidc_client_id);
  if (hasAnyRefreshMaterial && !hasCompleteRefreshMaterial) {
    throw new HttpError(
      400,
      "Grok OIDC refresh requires refresh_token, oidc_issuer, and oidc_client_id",
      "invalid_request_error",
      "incomplete_grok_oidc_refresh_material"
    );
  }
  if (oidc_issuer) {
    assertSupportedGrokOidcIssuer(oidc_issuer);
  }
  return {
    access_token,
    refresh_token,
    oidc_client_id,
    expires_at: optionalString(input, "expires_at"),
    account_ref: optionalString(input, "upstream_account_id")
  };
}

function optionalString(input: Record<string, unknown>, field: string): string | undefined {
  return firstString(input[field]) || undefined;
}
