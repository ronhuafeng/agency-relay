import { base64UrlEncode, generateId, nowIso, parseOAuthCallback, pkceChallengeS256 } from "../crypto";
import { HttpError } from "../errors";
import type { AppDependencies } from "../types";
import type { CapabilitySource } from "./credential-policy";

/** Everything that differs between two providers' authorization-code flows for a public CLI client with PKCE. */
interface OAuthProvider {
  readonly id: CapabilitySource;
  readonly name: string;
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scope: string;
  readonly extraParams: Readonly<Record<string, string>>;
  readonly nonce: boolean;
}

/** The Codex CLI's public client at OpenAI. */
export const CODEX_OAUTH: OAuthProvider = {
  id: "chatgpt",
  name: "Codex",
  authorizeUrl: "https://auth.openai.com/oauth/authorize",
  tokenUrl: "https://auth.openai.com/oauth/token",
  clientId: "app_EMoamEEZ73f0CkXaXp7hrann",
  redirectUri: "http://localhost:1455/auth/callback",
  scope: "openid profile email offline_access",
  extraParams: { id_token_add_organizations: "true", codex_cli_simplified_flow: "true" },
  nonce: false
};

/** The Grok CLI's public client at xAI. */
export const GROK_OAUTH: OAuthProvider = {
  id: "grok",
  name: "Grok",
  authorizeUrl: "https://auth.x.ai/oauth2/authorize",
  tokenUrl: "https://auth.x.ai/oauth2/token",
  clientId: "b1a00492-073a-47ea-816f-4c329264a828",
  redirectUri: "http://127.0.0.1:56121/callback",
  scope: "openid profile email offline_access grok-cli:access api:access",
  extraParams: {},
  nonce: true
};

const OAUTH_PENDING_TTL_MS = 30 * 60 * 1000;

interface OAuthChallenge {
  id: string;
  state: string;
  code_verifier: string;
  redirect_uri: string;
  authorize_url: string;
  expires_at: string;
}

export interface OAuthCallbackInput {
  session_id?: string | null;
  state?: string | null;
  code?: string | null;
  callback_url?: string | null;
}

export interface OAuthCodeGrant {
  code: string;
  redirect_uri: string;
  code_verifier: string;
}

/** The fields of a token endpoint's JSON body that the relay reads, each kept only when it has its expected type. */
export interface OAuthTokenFields {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  account_id?: string;
  email?: string;
  error?: string;
}

type OAuthTokenResponse = OAuthTokenFields & { access_token: string };

/** A state, a PKCE verifier and the authorization URL that carries them. The caller decides where the challenge is kept. */
export async function createOAuthChallenge(
  provider: OAuthProvider, redirectUri = provider.redirectUri, now = new Date()
): Promise<OAuthChallenge> {
  const state = randomToken();
  const codeVerifier = randomToken();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: provider.clientId,
    redirect_uri: redirectUri,
    scope: provider.scope,
    state,
    code_challenge: await pkceChallengeS256(codeVerifier),
    code_challenge_method: "S256",
    ...provider.extraParams
  });
  if (provider.nonce) params.set("nonce", randomToken());
  return {
    id: generateId("oauth"),
    state,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    authorize_url: `${provider.authorizeUrl}?${params.toString()}`,
    expires_at: new Date(now.getTime() + OAUTH_PENDING_TTL_MS).toISOString()
  };
}

/** Starts an operator's authorization for one credential and keeps the challenge until the callback returns. */
export async function beginOAuth(
  env: Env,
  provider: OAuthProvider,
  options: { credential_id: string; redirect_uri?: string | null },
  now = new Date()
): Promise<OAuthChallenge> {
  const pending = await createOAuthChallenge(provider, options.redirect_uri?.trim() || provider.redirectUri, now);
  const createdAt = nowIso(now);
  // An abandoned authorization is never read again; the next start removes it.
  await env.DB.prepare("DELETE FROM oauth_pending_sessions WHERE expires_at <= ?").bind(createdAt).run();
  await env.DB.prepare(
    `INSERT INTO oauth_pending_sessions
       (id, provider, state, code_verifier, redirect_uri,
        credential_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    pending.id,
    provider.id,
    pending.state,
    pending.code_verifier,
    pending.redirect_uri,
    options.credential_id,
    createdAt,
    pending.expires_at
  ).run();
  return pending;
}

/**
 * Exchanges the returned code for the credential the authorization was started for.
 * The pending authorization is spent once the token endpoint has answered, whatever the answer.
 */
export async function completeOAuth(
  env: Env,
  deps: AppDependencies,
  provider: OAuthProvider,
  input: OAuthCallbackInput,
  credentialId: string,
  now = new Date()
): Promise<OAuthTokenResponse> {
  const pending = await requirePendingSession(env, provider, input, credentialId, now);
  const answer = await requestCodeExchange(deps, provider, pending);
  await deletePendingSession(env, pending.id);
  return readCodeExchange(provider, answer);
}

/** Exchanges a code whose challenge the caller kept and has already consumed. */
export async function exchangeOAuthCode(
  deps: AppDependencies, provider: OAuthProvider, grant: OAuthCodeGrant
): Promise<OAuthTokenResponse> {
  return readCodeExchange(provider, await requestCodeExchange(deps, provider, grant));
}

type TokenEndpointAnswer = { ok: boolean; status: number; raw: string };

/** Posts a grant to the provider's token endpoint. A redirect is an answer, never a second destination for the grant. */
export async function postOAuthToken(
  deps: AppDependencies, provider: OAuthProvider, body: URLSearchParams | string
): Promise<TokenEndpointAnswer> {
  const response = await deps.fetch(provider.tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": typeof body === "string" ? "application/json" : "application/x-www-form-urlencoded"
    },
    body,
    redirect: "manual"
  });
  return { ok: response.ok, status: response.status, raw: await response.text() };
}

/** Null when the body is not a JSON object. */
export function readOAuthTokenFields(raw: string): OAuthTokenFields | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const body = parsed as Record<string, unknown>;
  const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
  const error = body.error && typeof body.error === "object" ? (body.error as Record<string, unknown>).code : body.error;
  return {
    access_token: text(body.access_token),
    refresh_token: text(body.refresh_token),
    id_token: text(body.id_token),
    expires_in: typeof body.expires_in === "number" && Number.isFinite(body.expires_in) && body.expires_in > 0
      ? body.expires_in : undefined,
    account_id: text(body.account_id),
    email: text(body.email),
    error: text(error)
  };
}

async function requestCodeExchange(
  deps: AppDependencies, provider: OAuthProvider, grant: OAuthCodeGrant
): Promise<TokenEndpointAnswer> {
  try {
    return await postOAuthToken(deps, provider, new URLSearchParams({
      grant_type: "authorization_code",
      client_id: provider.clientId,
      code: grant.code,
      redirect_uri: grant.redirect_uri,
      code_verifier: grant.code_verifier
    }));
  } catch {
    throw codeExchangeFailed(provider, "no answer");
  }
}

function readCodeExchange(provider: OAuthProvider, answer: TokenEndpointAnswer): OAuthTokenResponse {
  const fields = readOAuthTokenFields(answer.raw);
  if (!answer.ok || !fields?.access_token) {
    const reason = fields?.error && /^[a-z_]{1,64}$/.test(fields.error) ? ` (${fields.error})` : "";
    throw codeExchangeFailed(provider, `status ${answer.status}${reason}`);
  }
  return { ...fields, access_token: fields.access_token };
}

const exchangeFailure = (provider: OAuthProvider) => `${provider.id}_oauth_exchange_failed`;

/** The provider refused or never answered the code exchange. It runs before any token is stored, so nothing changed. */
export function isCodeExchangeFailure(error: HttpError): boolean {
  return error.code === exchangeFailure(CODEX_OAUTH) || error.code === exchangeFailure(GROK_OAUTH);
}

function codeExchangeFailed(provider: OAuthProvider, outcome: string): HttpError {
  return new HttpError(
    502,
    `${provider.name} OAuth code exchange failed with ${outcome}`,
    "upstream_error",
    exchangeFailure(provider)
  );
}

async function deletePendingSession(env: Env, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM oauth_pending_sessions WHERE id = ?").bind(id).run();
}

async function requirePendingSession(
  env: Env,
  provider: OAuthProvider,
  input: OAuthCallbackInput,
  credentialId: string,
  now: Date
): Promise<OAuthCodeGrant & { id: string }> {
  const fromCallback = parseOAuthCallback(input.callback_url);
  const code = (input.code ?? fromCallback.code)?.trim();
  const state = (input.state ?? fromCallback.state)?.trim();
  if (!code || !state) {
    throw new HttpError(400, "OAuth code and state are required (or pass callback_url)", "invalid_request_error", "missing_oauth_code");
  }
  const pending = await env.DB.prepare(
    `SELECT id, code_verifier, redirect_uri, credential_id, expires_at
     FROM oauth_pending_sessions WHERE provider = ? AND state = ? LIMIT 1`
  ).bind(provider.id, state).first<{
    id: string;
    code_verifier: string;
    redirect_uri: string;
    credential_id: string;
    expires_at: string;
  }>();
  if (!pending) {
    throw new HttpError(400, "OAuth session not found or expired", "invalid_request_error", "oauth_session_not_found");
  }
  if (Date.parse(pending.expires_at) <= now.getTime()) {
    await deletePendingSession(env, pending.id);
    throw new HttpError(400, "OAuth session expired; start again", "invalid_request_error", "oauth_session_expired");
  }
  if (input.session_id && input.session_id !== pending.id) {
    throw new HttpError(400, "OAuth session_id does not match state", "invalid_request_error", "oauth_session_mismatch");
  }
  if (pending.credential_id !== credentialId) {
    throw new HttpError(400, "OAuth session belongs to another credential", "invalid_request_error", "oauth_credential_mismatch");
  }
  return { id: pending.id, code, redirect_uri: pending.redirect_uri, code_verifier: pending.code_verifier };
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}
