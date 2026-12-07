import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { base64UrlEncode, pkceChallengeS256, timingSafeEqualString } from "../crypto";
import { HttpError } from "../errors";
import { isRecord } from "../records";
import type { AppDependencies } from "../types";

// Only the hosted, preregistered SIWC integration. Discovery is never derived from a callback,
// token, member input or legacy CLI configuration. No open-source dynamic registration here.
const ISSUER = "https://auth.openai.com";
const RESOURCE = "https://api.openai.com/v1";
const ID_SCOPES = "openid profile email";
const DIRECT = "chatgpt.tokens.use.direct";
const INVOKE = "resource.invoke";
type Deps = Pick<AppDependencies, "fetch">;
type Json = Record<string, unknown>;

interface HostedSettings {
  SIWC_CLIENT_ID?: string;
  SIWC_REDIRECT_URI?: string;
  SIWC_TOKEN_AUTH_METHOD?: string;
  SIWC_CLIENT_SECRET?: string;
  SIWC_HOSTED_PLAN_APPROVED?: string;
  SIWC_PLAN_ACCOUNT_SCOPE?: string;
  CODEX_CLIENT_ID?: string;
}

export type HostedSignInConfig = {
  clientId: string;
  redirectUri: string;
  planApproved: boolean;
} & ({ tokenAuthMethod: "none" } | { tokenAuthMethod: "client_secret_basic"; clientSecret: string });

export interface HostedIdentity {
  issuer: string;
  clientId: string;
  subject: string;
  workspace: string | null;
}

export interface HostedPlanGrant {
  accessToken: string;
  refreshToken?: string;
  expiresAt: string;
}

export function readHostedSignInConfig(env: HostedSettings): HostedSignInConfig | null {
  const { SIWC_CLIENT_ID: clientId, SIWC_REDIRECT_URI: redirectUri } = env;
  if (!nonempty(clientId) || /\s/.test(clientId) || clientId === "dynamic_agent_client" ||
      clientId === env.CODEX_CLIENT_ID || !nonempty(redirectUri)) return null;
  if (!URL.canParse(redirectUri)) return null;
  const callback = new URL(redirectUri);
  if (callback.protocol !== "https:" || callback.username || callback.password || callback.hash ||
      redirectUri !== redirectUri.trim()) return null;
  // This assertion is about the approved hosted registration, not its end user's consent.
  // An unknown/multi-workspace profile must never equate an OIDC subject with a workspace.
  const planApproved = env.SIWC_HOSTED_PLAN_APPROVED === "true" && env.SIWC_PLAN_ACCOUNT_SCOPE === "personal_account";
  switch (env.SIWC_TOKEN_AUTH_METHOD) {
    case "none":
      return env.SIWC_CLIENT_SECRET ? null : { clientId, redirectUri, planApproved, tokenAuthMethod: "none" };
    case "client_secret_basic":
      return nonempty(env.SIWC_CLIENT_SECRET)
        ? { clientId, redirectUri, planApproved, tokenAuthMethod: "client_secret_basic", clientSecret: env.SIWC_CLIENT_SECRET }
        : null;
    default: return null;
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function invalid() {
  return new HttpError(502, "OpenAI returned an unverifiable authorization result", "upstream_error", "siwc_invalid_result");
}

function unavailable() {
  return new HttpError(502, "OpenAI authorization is temporarily unavailable", "upstream_error", "siwc_unavailable");
}

function needsConsent() {
  return new HttpError(401, "Authorize your ChatGPT plan again", "authentication_error", "reauth_required");
}

function endpoint(value: unknown): string {
  if (!nonempty(value) || !URL.canParse(value)) throw invalid();
  const url = new URL(value);
  if (url.origin !== ISSUER || url.username || url.password || url.hash || url.search) throw invalid();
  return url.href;
}

async function request(deps: Deps, url: string, init: RequestInit = {}) {
  try {
    return await deps.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000) });
  } catch { throw unavailable(); }
}

async function json(response: Response): Promise<Json> {
  try {
    const value: unknown = await response.json();
    if (isRecord(value)) return value;
  } catch { /* Never surface raw provider bodies or parser diagnostics. */ }
  throw invalid();
}

async function get(deps: Deps, url: string) {
  const response = await request(deps, url, { headers: { Accept: "application/json" } });
  if (response.status !== 200) throw unavailable();
  return json(response);
}

async function discovery(deps: Deps) {
  const metadata = await get(deps, ISSUER + "/.well-known/openid-configuration");
  if (metadata.issuer !== ISSUER) throw invalid();
  return {
    authorize: endpoint(metadata.authorization_endpoint), token: endpoint(metadata.token_endpoint),
    jwks: endpoint(metadata.jwks_uri), revocation: metadata.revocation_endpoint,
    revocationAuthMethods: metadata.revocation_endpoint_auth_methods_supported
  };
}

function randomSecret() {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
}

export async function beginHostedSignIn(config: HostedSignInConfig, deps: Deps) {
  const url = new URL((await discovery(deps)).authorize);
  const [state, nonce, codeVerifier] = [randomSecret(), randomSecret(), randomSecret()];
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: "code",
    state, nonce, code_challenge: await pkceChallengeS256(codeVerifier), code_challenge_method: "S256",
    scope: config.planApproved ? ID_SCOPES + " offline_access " + INVOKE + " " + DIRECT : ID_SCOPES,
    ...(config.planApproved ? { resource: RESOURCE } : {})
  }).toString();
  // Only authorizeUrl leaves the server. Caller binds the rest to one current login, one use.
  return { authorizeUrl: url.href, state, nonce, codeVerifier };
}

function clientRequest(config: HostedSignInConfig, fields: Record<string, string>): RequestInit {
  const headers = new Headers({ Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" });
  if (config.tokenAuthMethod === "client_secret_basic") {
    const component = (s: string) => new URLSearchParams({ v: s }).toString().slice(2);
    headers.set("Authorization", "Basic " + btoa(component(config.clientId) + ":" + component(config.clientSecret)));
  }
  return { method: "POST", headers, body: new URLSearchParams({ ...fields, client_id: config.clientId }) };
}

async function tokenRequest(deps: Deps, url: string, config: HostedSignInConfig, fields: Record<string, string>) {
  const response = await request(deps, url, clientRequest(config, fields));
  if (response.status === 200) return json(response);
  if (response.status === 400 || response.status === 401) {
    const error = (await json(response)).error;
    const code = isRecord(error) ? error.code : error;
    if (fields.grant_type === "refresh_token" && typeof code === "string" && [
      "invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
      "refresh_token_invalidated", "refresh_token_reused"
    ].includes(code)) throw needsConsent();
  }
  throw unavailable();
}

async function issuerKeys(deps: Deps, url: string) {
  const jwks = await get(deps, url);
  if (!Array.isArray(jwks.keys) || !jwks.keys.every(k => isRecord(k) && nonempty(k.kty) && !Object.hasOwn(k, "d"))) throw invalid();
  return createLocalJWKSet({ keys: jwks.keys } as JSONWebKeySet);
}

type IssuerKeys = Awaited<ReturnType<typeof issuerKeys>>;

async function verifiedJwt(token: unknown, keys: IssuerKeys, now: Date): Promise<Json> {
  // Closed RS256 profile with only the keys fetched from issuer discovery. No header URL fetch.
  try {
    if (typeof token !== "string") throw invalid();
    const { payload, protectedHeader } = await jwtVerify(token, keys, {
      algorithms: ["RS256"], issuer: ISSUER, currentDate: now, clockTolerance: 5,
      requiredClaims: ["exp", "iat", "iss", "sub", "aud"]
    });
    const seconds = now.getTime() / 1000;
    if (!nonempty(protectedHeader.kid) || !nonempty(payload.sub) ||
        !numericDate(payload.iat) || payload.iat > seconds + 5 ||
        !numericDate(payload.exp) || payload.exp <= seconds || payload.exp <= payload.iat) throw invalid();
    return payload;
  } catch { throw invalid(); }
}

function numericDate(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function granted(scope: unknown) {
  return typeof scope === "string" ? scope.split(" ") : [];
}

async function planGrant(raw: Json, identity: HostedIdentity, jwks: IssuerKeys, now: Date): Promise<HostedPlanGrant | null> {
  const scopes = granted(raw.scope);
  if (!scopes.includes(DIRECT) || !scopes.includes(INVOKE)) return null;
  if (!nonempty(raw.access_token) || typeof raw.token_type !== "string" || raw.token_type.toLowerCase() !== "bearer" ||
      !numericDate(raw.expires_in) || raw.expires_in <= 0) throw invalid();
  const access = await verifiedJwt(raw.access_token, jwks, now);
  const accessScopes = granted(access.scope);
  if (access.aud !== RESOURCE || access.client_id !== identity.clientId || access.sub !== identity.subject ||
      !accessScopes.includes(DIRECT) || !accessScopes.includes(INVOKE) || !numericDate(access.exp)) throw invalid();
  const expiresAt = new Date(Math.min(access.exp, now.getTime() / 1000 + raw.expires_in) * 1000);
  if (!Number.isFinite(expiresAt.getTime())) throw invalid();
  const refreshAllowed = scopes.includes("offline_access") && accessScopes.includes("offline_access");
  if (refreshAllowed && !nonempty(raw.refresh_token)) throw invalid();
  return {
    accessToken: raw.access_token, expiresAt: expiresAt.toISOString(),
    ...(refreshAllowed ? { refreshToken: raw.refresh_token as string } : {})
  };
}

export async function exchangeHostedSignIn(config: HostedSignInConfig, deps: Deps,
  attempt: { code: string; nonce: string; codeVerifier: string }, now = new Date()
): Promise<{ identity: HostedIdentity; grant: HostedPlanGrant | null }> {
  if (!nonempty(attempt.code) || !nonempty(attempt.nonce) || !/^[A-Za-z0-9._~-]{43,128}$/.test(attempt.codeVerifier)) throw invalid();
  const meta = await discovery(deps);
  // Finish metadata/key reads before spending a single-use code or rotating refresh token.
  const jwks = await issuerKeys(deps, meta.jwks);
  const raw = await tokenRequest(deps, meta.token, config, {
    grant_type: "authorization_code", code: attempt.code, redirect_uri: config.redirectUri,
    code_verifier: attempt.codeVerifier, ...(config.planApproved ? { resource: RESOURCE } : {})
  });
  const claims = await verifiedJwt(raw.id_token, jwks, now);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (aud.some(a => !nonempty(a)) || !aud.includes(config.clientId) ||
      (claims.sid !== undefined && !nonempty(claims.sid)) ||
      ((aud.length > 1 || claims.azp !== undefined) && claims.azp !== config.clientId) ||
      !nonempty(claims.nonce) || !timingSafeEqualString(claims.nonce, attempt.nonce) || !nonempty(claims.sub)) throw invalid();
  const identity = { issuer: ISSUER, clientId: config.clientId, subject: claims.sub, workspace: null };
  return { identity, grant: config.planApproved ? await planGrant(raw, identity, jwks, now) : null };
}

function matchesRegistration(config: HostedSignInConfig, identity: HostedIdentity) {
  return identity.issuer === ISSUER && identity.clientId === config.clientId && nonempty(identity.subject) &&
    identity.workspace === null;
}

export async function refreshHostedSignIn(config: HostedSignInConfig, deps: Deps, identity: HostedIdentity,
  refreshToken: string, now = new Date()): Promise<HostedPlanGrant> {
  if (!config.planApproved || !matchesRegistration(config, identity) || !nonempty(refreshToken)) throw needsConsent();
  const meta = await discovery(deps);
  // Finish metadata/key reads before spending a single-use code or rotating refresh token.
  const jwks = await issuerKeys(deps, meta.jwks);
  const raw = await tokenRequest(deps, meta.token, config, {
    grant_type: "refresh_token", resource: RESOURCE, refresh_token: refreshToken
  });
  const grant = await planGrant(raw, identity, jwks, now);
  if (!grant) throw needsConsent();
  // Never keep using the old rotating refresh token when the grant changes.
  return grant;
}

export async function revokeHostedSignIn(config: HostedSignInConfig, deps: Deps, identity: HostedIdentity,
  refreshToken: string): Promise<void> {
  if (!matchesRegistration(config, identity) || !nonempty(refreshToken)) throw invalid();
  const meta = await discovery(deps);
  const url = endpoint(meta.revocation);
  // Only use the registered method at a revocation endpoint that supports it.
  const methods = meta.revocationAuthMethods;
  if ((methods !== undefined && (!Array.isArray(methods) || !methods.includes(config.tokenAuthMethod))) ||
      (methods === undefined && config.tokenAuthMethod !== "none")) throw unavailable();
  const response = await request(deps, url, clientRequest(config, { token: refreshToken, token_type_hint: "refresh_token" }));
  if (response.status !== 200) throw unavailable();
  // The published successful revocation response is empty; never confirm an HTML error page.
  try { if ((await response.text()) === "") return; } catch { /* unconfirmed */ }
  throw unavailable();
}
