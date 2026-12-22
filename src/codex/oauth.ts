import { addSecondsIso, base64UrlDecode, nowIso } from "../crypto";
import { HttpError } from "../errors";
import {
  CODEX_OAUTH, completeOAuth, exchangeOAuthCode, postOAuthToken, readOAuthTokenFields,
  type OAuthCallbackInput, type OAuthCodeGrant, type OAuthTokenFields
} from "../auth/oauth";
import type { AppDependencies } from "../types";
import type { CredentialTokenRecord } from "../auth/token-records";
import { reauthRequired } from "../auth/token-result";

interface JwtClaims {
  email?: string;
  sub?: string;
  exp?: number;
  account_id?: string;
  "https://api.openai.com/auth"?: {
    chatgpt_account_id?: string;
    chatgpt_user_id?: string;
    user_id?: string;
  };
}

export async function completeCodexOAuth(
  env: Env, deps: AppDependencies, input: OAuthCallbackInput, credentialId: string, now = new Date()
): Promise<CredentialTokenRecord> {
  return firstCodexToken(credentialId, await completeOAuth(env, deps, CODEX_OAUTH, input, credentialId, now), now);
}

/** The member route supplies a consumed, session-bound authorization challenge. */
export async function exchangePersonalCodexOAuth(
  deps: AppDependencies, grant: OAuthCodeGrant, credentialId: string, now: Date
): Promise<CredentialTokenRecord> {
  return firstCodexToken(credentialId, await exchangeOAuthCode(deps, CODEX_OAUTH, grant), now);
}

function firstCodexToken(credentialId: string, response: OAuthTokenFields, now: Date): CredentialTokenRecord {
  return codexTokenFromOAuthResponse(credentialId, response, { credential_id: credentialId, capability_source: "chatgpt", access_token: "", status: "active" }, now);
}

export function personalCodexIdentity(token: CredentialTokenRecord): { subject: string; upstreamAccountId: string } | null {
  // Only use tokens received from the configured token exchange or its refresh.
  // Preserve the exact upstream user and account/workspace across reauthorization.
  const claims = codexJwtClaims(token.id_token);
  const access = codexJwtClaims(token.access_token);
  const subject = claims.user ?? claims.subject;
  const upstreamAccountId = token.upstream_account_id;
  return subject && upstreamAccountId &&
    (!claims.account_id || claims.account_id === upstreamAccountId) &&
    (!access.account_id || access.account_id === upstreamAccountId) &&
    (!claims.user || !access.user || claims.user === access.user) ? { subject, upstreamAccountId } : null;
}

export function personalCodexTokenExpiry(token: CredentialTokenRecord): number {
  const expiry = Date.parse(token.expires_at ?? "");
  const accessExpiry = codexJwtClaims(token.access_token).expiry;
  if (accessExpiry === undefined) return expiry;
  return Number.isFinite(expiry) ? Math.min(expiry, accessExpiry) : accessExpiry;
}

export async function refreshCodexToken(
  deps: AppDependencies,
  token: CredentialTokenRecord,
  now = new Date(),
  refreshReason?: "proactive_expiry"
): Promise<CredentialTokenRecord> {
  if (!token.refresh_token) throw reauthRequired();

  const grant = {
    grant_type: "refresh_token",
    client_id: CODEX_OAUTH.clientId,
    refresh_token: token.refresh_token
  };
  const body = refreshReason
    ? JSON.stringify({ ...grant, refresh_reason: refreshReason })
    : new URLSearchParams({ ...grant, scope: "openid profile email" });

  const exchanged = await postOAuthToken(deps, CODEX_OAUTH, body).catch(() => {
    throw transientRefreshFailure();
  });
  const fields = readOAuthTokenFields(exchanged.raw);
  if (!exchanged.ok && (exchanged.status === 401 || PERMANENT_REFRESH_ERRORS.includes(fields?.error?.toLowerCase() ?? ""))) {
    throw reauthRequired();
  }
  if (!exchanged.ok || !fields?.access_token) throw transientRefreshFailure();
  return codexTokenFromOAuthResponse(token.credential_id, fields, token, now);
}

function transientRefreshFailure(): HttpError {
  return new HttpError(502, "Codex token refresh failed", "upstream_error", "codex_token_refresh_failed");
}

function codexTokenFromOAuthResponse(credentialId: string, parsed: OAuthTokenFields, previous: CredentialTokenRecord, now = new Date()): CredentialTokenRecord {
  if (!parsed.access_token) {
    throw new HttpError(502, "Codex token response did not include an access token", "upstream_error", "missing_access_token");
  }

  const claims = codexJwtClaims(parsed.id_token ?? previous.id_token);

  return {
    credential_id: credentialId,
    capability_source: "chatgpt",
    access_token: parsed.access_token,
    refresh_token: parsed.refresh_token ?? previous.refresh_token,
    id_token: parsed.id_token ?? previous.id_token,
    expires_at: parsed.expires_in ? addSecondsIso(parsed.expires_in, now) : previous.expires_at,
    upstream_account_id: parsed.account_id ?? claims.account_id ?? previous.upstream_account_id,
    upstream_email: parsed.email ?? claims.email ?? previous.upstream_email,
    status: "active",
    last_refresh_at: nowIso(now)
  };
}

/** The claims of an OpenAI-issued JWT that identify the user, the ChatGPT account and the expiry. Never verifies the signature. */
export function codexJwtClaims(idToken?: string): { email?: string; account_id?: string; subject?: string; user?: string; expiry?: number } {
  if (!idToken) {
    return {};
  }
  const parts = idToken.split(".");
  if (parts.length < 2) {
    return {};
  }
  try {
    const json = new TextDecoder().decode(base64UrlDecode(parts[1]));
    const claims = JSON.parse(json) as JwtClaims;
    const auth = claims["https://api.openai.com/auth"];
    const user = auth?.chatgpt_user_id ?? auth?.user_id;
    return {
      user: typeof user === "string" && user.trim() ? user : undefined,
      expiry: typeof claims.exp === "number" && Number.isSafeInteger(claims.exp) ? claims.exp * 1000 : undefined,
      subject: typeof claims.sub === "string" && claims.sub.trim() ? claims.sub : undefined,
      email: typeof claims.email === "string" ? claims.email : undefined,
      account_id: typeof claims.account_id === "string"
        ? claims.account_id
        : typeof auth?.chatgpt_account_id === "string" ? auth.chatgpt_account_id : undefined
    };
  } catch {
    return {};
  }
}

const PERMANENT_REFRESH_ERRORS: readonly string[] = [
  "invalid_grant", "refresh_token_reused", "refresh_token_expired", "refresh_token_invalidated"
];
