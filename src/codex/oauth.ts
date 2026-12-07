import { addSecondsIso, base64UrlDecode, bytesToHex, generateId, nowIso, pkceChallengeS256 } from "../crypto";
import { HttpError } from "../errors";
import { deleteOAuthPendingSession, insertOAuthPendingSession, requireOAuthPendingSession } from "../auth/oauth-pending";
import type { AppDependencies } from "../types";
import type { CodexToken } from "./types";

/** OpenAI / Codex CLI OAuth (aligned with CRS / sub2api). */
export const CODEX_OAUTH_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
export const CODEX_OAUTH_DEFAULT_REDIRECT_URI = "http://localhost:1455/auth/callback";
export const CODEX_OAUTH_SCOPES = "openid profile email offline_access";
export const CODEX_OAUTH_PENDING_TTL_MS = 30 * 60 * 1000;

interface OAuthTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  account_id?: string;
  email?: string;
}

export interface CodexOAuthPendingSession {
  id: string;
  state: string;
  code_verifier: string;
  redirect_uri: string;
  authorize_url: string;
  expires_at: string;
}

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

export async function createCodexOAuthChallenge(
  env: Env, redirectUri = CODEX_OAUTH_DEFAULT_REDIRECT_URI, now = new Date()
): Promise<CodexOAuthPendingSession> {
  const stateBytes = new Uint8Array(32);
  const verifierBytes = new Uint8Array(64);
  crypto.getRandomValues(stateBytes);
  crypto.getRandomValues(verifierBytes);
  // sub2api/OpenAI: verifier as hex of 64 bytes
  const codeVerifier = bytesToHex(verifierBytes);
  const state = bytesToHex(stateBytes);
  const challenge = await pkceChallengeS256(codeVerifier);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.CODEX_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: CODEX_OAUTH_SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    id_token_add_organizations: "true",
    codex_cli_simplified_flow: "true"
  });
  const authorize_url = `${CODEX_OAUTH_AUTHORIZE_URL}?${params.toString()}`;
  const id = generateId("oauth");
  const expires_at = new Date(now.getTime() + CODEX_OAUTH_PENDING_TTL_MS).toISOString();
  return { id, state, code_verifier: codeVerifier, redirect_uri: redirectUri, authorize_url, expires_at };
}

export async function beginCodexOAuth(
  env: Env, options: { credential_account_id: string; redirect_uri?: string | null }, now = new Date()
): Promise<CodexOAuthPendingSession> {
  const pending = await createCodexOAuthChallenge(env, options.redirect_uri?.trim() || CODEX_OAUTH_DEFAULT_REDIRECT_URI, now);
  await insertOAuthPendingSession(env, {
    id: pending.id,
    provider: "codex",
    state: pending.state,
    codeVerifier: pending.code_verifier,
    redirectUri: pending.redirect_uri,
    credentialAccountId: options.credential_account_id,
    createdAt: nowIso(now),
    expiresAt: pending.expires_at
  });
  return pending;
}

export async function completeCodexOAuth(
  env: Env,
  deps: AppDependencies,
  input: {
    session_id?: string | null;
    state?: string | null;
    code?: string | null;
    callback_url?: string | null;
  },
  authId: string,
  now = new Date()
): Promise<CodexToken> {
  const pending = await requireOAuthPendingSession(env, "codex", input, authId, now);
  const exchanged = await requestCodexOAuthCode(env, deps, pending);
  const raw = exchanged.raw;
  await deleteOAuthPendingSession(env, pending.id);
  if (!exchanged.ok) {
    throw new HttpError(
      502,
      `Codex OAuth code exchange failed with status ${exchanged.status}: ${trimForError(raw)}`,
      "upstream_error",
      "codex_oauth_exchange_failed"
    );
  }
  return codexTokenFromOAuthResponse(
    authId,
    parseOAuthTokenResponse(raw),
    { auth_id: authId, access_token: "", status: "active" },
    now
  );
}

type CodexCodeExchange = { code: string; redirect_uri: string; code_verifier: string };

function requestCodexOAuthCode(env: Env, deps: AppDependencies, pending: CodexCodeExchange) {
  return postCodexOAuthToken(env, deps, new URLSearchParams({
    grant_type: "authorization_code",
    client_id: env.CODEX_CLIENT_ID,
    code: pending.code,
    redirect_uri: pending.redirect_uri,
    code_verifier: pending.code_verifier
  }));
}

/** The member route supplies a consumed, session-bound authorization challenge. */
export async function exchangePersonalCodexOAuth(
  env: Env, deps: AppDependencies, pending: CodexCodeExchange, authId: string, now: Date
): Promise<CodexToken> {
  const result = await requestCodexOAuthCode(env, deps, pending);
  if (!result.ok) {
    throw new HttpError(502, "Codex authorization failed. Start again from My subscriptions.",
      "upstream_error", "codex_oauth_exchange_failed");
  }
  return codexTokenFromOAuthResponse(authId, parseOAuthTokenResponse(result.raw),
    { auth_id: authId, access_token: "", status: "active" }, now);
}

export function personalCodexIdentity(token: CodexToken): { subject: string; accountId: string } | null {
  // Only use tokens received from the configured token exchange or its refresh.
  // Preserve the exact upstream user and account/workspace across reauthorization.
  const claims = parseJwtClaims(token.id_token);
  const access = parseJwtClaims(token.access_token);
  const subject = claims.user ?? claims.subject;
  const accountId = token.account_id;
  return subject && accountId &&
    (!claims.account_id || claims.account_id === accountId) &&
    (!access.account_id || access.account_id === accountId) &&
    (!claims.user || !access.user || claims.user === access.user) ? { subject, accountId } : null;
}

export function personalCodexTokenExpiry(token: CodexToken): number {
  const expiry = Date.parse(token.expires_at ?? "");
  const accessExpiry = parseJwtClaims(token.access_token).expiry;
  if (accessExpiry === undefined) return expiry;
  return Number.isFinite(expiry) ? Math.min(expiry, accessExpiry) : accessExpiry;
}

export async function refreshCodexToken(
  env: Env,
  deps: AppDependencies,
  token: CodexToken,
  now = new Date(),
  refreshReason?: "proactive_expiry"
): Promise<CodexToken> {
  if (!token.refresh_token) {
    throw new HttpError(401, "ChatGPT Credential Account does not have a refresh token", "authentication_error", "missing_refresh_token");
  }

  const grant = {
    grant_type: "refresh_token",
    client_id: env.CODEX_CLIENT_ID,
    refresh_token: token.refresh_token
  };
  const body = refreshReason
    ? JSON.stringify({ ...grant, refresh_reason: refreshReason })
    : new URLSearchParams({ ...grant, scope: "openid profile email" });

  const exchanged = await postCodexOAuthToken(env, deps, body);
  const raw = exchanged.raw;
  if (!exchanged.ok) {
    const code = refreshErrorCode(raw);
    if (exchanged.status === 401 || (code !== undefined && PERMANENT_REFRESH_ERRORS.includes(code))) {
      throw new HttpError(401, "ChatGPT Credential Account requires administrator reauthorization", "authentication_error", "reauth_required");
    }
    throw new HttpError(502, "Codex token refresh failed", "upstream_error", "codex_token_refresh_failed");
  }

  return codexTokenFromOAuthResponse(token.auth_id, parseOAuthTokenResponse(raw), token, now);
}

export function codexTokenFromOAuthResponse(authId: string, parsed: OAuthTokenResponse, previous: CodexToken, now = new Date()): CodexToken {
  if (!parsed.access_token) {
    throw new HttpError(502, "Codex token response did not include an access token", "upstream_error", "missing_access_token");
  }

  const claims = parseJwtClaims(parsed.id_token ?? previous.id_token);
  const expiresIn = Number.isFinite(parsed.expires_in) && parsed.expires_in && parsed.expires_in > 0 ? parsed.expires_in : undefined;

  return {
    auth_id: authId,
    access_token: parsed.access_token,
    refresh_token: parsed.refresh_token || previous.refresh_token,
    id_token: parsed.id_token || previous.id_token,
    expires_at: expiresIn ? addSecondsIso(expiresIn, now) : previous.expires_at,
    account_id: parsed.account_id ?? claims.account_id ?? previous.account_id,
    email: parsed.email ?? claims.email ?? previous.email,
    status: "active",
    last_refresh_at: nowIso(now)
  };
}

async function postCodexOAuthToken(
  env: Env,
  deps: AppDependencies,
  body: URLSearchParams | string
): Promise<{ ok: boolean; status: number; raw: string }> {
  const response = await deps.fetch(env.CODEX_OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": typeof body === "string" ? "application/json" : "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body
  });
  return { ok: response.ok, status: response.status, raw: await response.text() };
}

function parseJwtClaims(idToken?: string): { email?: string; account_id?: string; subject?: string; user?: string; expiry?: number } {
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

function parseOAuthTokenResponse(raw: string): OAuthTokenResponse {
  try {
    return JSON.parse(raw) as OAuthTokenResponse;
  } catch {
    throw new HttpError(502, "Codex token endpoint returned invalid JSON", "upstream_error", "invalid_token_response");
  }
}

const PERMANENT_REFRESH_ERRORS: readonly string[] = [
  "invalid_grant", "refresh_token_reused", "refresh_token_expired", "refresh_token_invalidated"
];

function refreshErrorCode(raw: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && "error" in parsed) {
      const error = parsed.error;
      const code = typeof error === "string" ? error
        : error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
      if (code && PERMANENT_REFRESH_ERRORS.includes(code.toLowerCase())) return code.toLowerCase();
      // Preserve legacy OAuth error_description support without disclosing it.
      if ("error_description" in parsed && typeof parsed.error_description === "string") {
        const description = parsed.error_description.toLowerCase();
        return PERMANENT_REFRESH_ERRORS.find(value => description.includes(value));
      }
    }
  } catch {
    const lower = raw.toLowerCase();
    return PERMANENT_REFRESH_ERRORS.find(value => lower.includes(value));
  }
  return undefined;
}

function trimForError(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "empty response body";
  }
  return trimmed.length > 500 ? `${trimmed.slice(0, 500)}...` : trimmed;
}


