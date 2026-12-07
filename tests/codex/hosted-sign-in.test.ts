import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  beginHostedSignIn, exchangeHostedSignIn, readHostedSignInConfig, refreshHostedSignIn, revokeHostedSignIn,
  type HostedIdentity
} from "../../src/codex/hosted-sign-in";

const issuer = "https://auth.openai.com";
const discoveryUrl = issuer + "/.well-known/openid-configuration";
const endpoints = {
  issuer, authorization_endpoint: issuer + "/api/accounts/authorize", token_endpoint: issuer + "/api/accounts/oauth/token",
  jwks_uri: issuer + "/.well-known/jwks.json", revocation_endpoint: issuer + "/revoke",
  revocation_endpoint_auth_methods_supported: ["none", "client_secret_basic"]
};
const settings = {
  SIWC_CLIENT_ID: "oaiapp_test", SIWC_REDIRECT_URI: "https://relay.example.test/siwc/callback",
  SIWC_TOKEN_AUTH_METHOD: "none", SIWC_HOSTED_PLAN_APPROVED: "true", SIWC_PLAN_ACCOUNT_SCOPE: "personal_account"
};
const approved = readHostedSignInConfig(settings)!;
const identityOnly = readHostedSignInConfig({ ...settings, SIWC_HOSTED_PLAN_APPROVED: undefined })!;
const identity: HostedIdentity = { issuer, clientId: settings.SIWC_CLIENT_ID, subject: "subject-a", workspace: null };
const now = new Date("2026-01-15T00:00:00.000Z");
const seconds = now.getTime() / 1000;
const attempt = { code: "example-only", nonce: "nonce-a", codeVerifier: "x".repeat(43) };
const resource = "https://api.openai.com/v1";
const planScope = "openid offline_access resource.invoke chatgpt.tokens.use.direct";
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "fixture-kid", use: "sig", alg: "RS256" };
const identityClaims = { sub: identity.subject, iss: issuer, aud: settings.SIWC_CLIENT_ID, nonce: attempt.nonce, iat: seconds, exp: seconds + 3600 };
const accessClaims = { sub: identity.subject, iss: issuer, aud: resource, client_id: settings.SIWC_CLIENT_ID, iat: seconds, exp: seconds + 50, nbf: seconds, scope: planScope };
type ObjectFields = Record<string, unknown>;

function jwt(claims: ObjectFields, header: ObjectFields = {}, signingKey = keys.privateKey) {
  const b64 = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const signed = b64({ alg: "RS256", kid: "fixture-kid", ...header }) + "." + b64(claims);
  return signed + "." + sign("RSA-SHA256", Buffer.from(signed), signingKey).toString("base64url");
}

function token(overrides: ObjectFields = {}) {
  return {
    token_type: "Bearer", scope: planScope, access_token: jwt(accessClaims), id_token: jwt(identityClaims),
    refresh_token: "test-only-replacement", expires_in: 3600, ...overrides
  };
}

function provider(options: {
  tokens?: ObjectFields; tokenStatus?: number; metadata?: ObjectFields; jwks?: ObjectFields; revocationStatus?: number; revocationBody?: string
} = {}) {
  const requests: { url: string; method: string; init: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    requests.push({ url, method: init.method ?? "GET", init });
    if (url === discoveryUrl) return Response.json(options.metadata ?? endpoints);
    if (url === endpoints.token_endpoint) return Response.json(options.tokens ?? token(), { status: options.tokenStatus ?? 200 });
    if (url === endpoints.jwks_uri) return Response.json(options.jwks ?? { keys: [jwk] });
    if (url === endpoints.revocation_endpoint) return new Response(options.revocationBody ?? null, { status: options.revocationStatus ?? 200 });
    throw Error("Unexpected network destination");
  };
  return { fetch: fetcher, requests };
}

describe("hosted Sign in with ChatGPT", () => {
  it("requires an exact preconfigured hosted client with explicit token authentication and a separately approved account profile", () => {
    for (const invalid of [
      { SIWC_CLIENT_ID: "dynamic_agent_client" }, { CODEX_CLIENT_ID: settings.SIWC_CLIENT_ID },
      { SIWC_REDIRECT_URI: "http://127.0.0.1/callback" }, { SIWC_TOKEN_AUTH_METHOD: undefined },
      { SIWC_TOKEN_AUTH_METHOD: "client_secret_basic" }, { SIWC_TOKEN_AUTH_METHOD: "client_secret_post" },
      { SIWC_CLIENT_SECRET: "test-only" }
    ]) expect(readHostedSignInConfig({ ...settings, ...invalid })).toBeNull();
    expect(approved.planApproved).toBe(true);
    expect(identityOnly.planApproved).toBe(false);
    expect(readHostedSignInConfig({ ...settings, SIWC_PLAN_ACCOUNT_SCOPE: "workspace" })?.planApproved).toBe(false);
  });

  it("constructs fresh independent state, nonce and S256 challenge; only the approved registration requests plan consent", async () => {
    const first = await beginHostedSignIn(approved, provider());
    const second = await beginHostedSignIn(identityOnly, provider());
    const destination = new URL(first.authorizeUrl);
    const params = destination.searchParams;
    expect(destination.origin + destination.pathname).toBe(endpoints.authorization_endpoint);
    expect(params.get("client_id")).toBe(settings.SIWC_CLIENT_ID);
    expect(params.get("redirect_uri")).toBe(settings.SIWC_REDIRECT_URI);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge") === createHash("sha256").update(first.codeVerifier).digest("base64url")).toBe(true);
    expect(new Set([first.state, first.nonce, first.codeVerifier, second.state, second.nonce, second.codeVerifier]).size).toBe(6);
    expect(params.get("state") === first.state && params.get("nonce") === first.nonce).toBe(true);
    expect([...params.values()].includes(first.codeVerifier)).toBe(false);
    expect(params.get("scope")?.split(" ")).toEqual(expect.arrayContaining(["offline_access", "chatgpt.tokens.use.direct", "resource.invoke"]));
    expect(params.get("resource")).toBe(resource);
    const limited = new URL(second.authorizeUrl).searchParams;
    expect(limited.get("scope")?.split(" ").sort()).toEqual(["email", "openid", "profile"]);
    expect(limited.has("resource")).toBe(false);
  });

  it("never sends a code, verifier, refresh token or secret to a different authority or follows a provider redirect", async () => {
    const deps = provider({ metadata: { ...endpoints, token_endpoint: "https://wrong.example.test/token" } });
    await expect(exchangeHostedSignIn(approved, deps, attempt, now)).rejects.toMatchObject({ code: "siwc_invalid_result" });
    expect(deps.requests.map(r => r.url)).toEqual([discoveryUrl]);
    expect(deps.requests[0].init.redirect).toBe("error");
    const ordinary = provider();
    await refreshHostedSignIn(approved, ordinary, identity, "test-only-old", now);
    expect(ordinary.requests.every(r => r.init.redirect === "error")).toBe(true);
  });

  it("exchanges the exact code + PKCE on the backend, authenticating only by the registered method", async () => {
    for (const config of [approved, readHostedSignInConfig({ ...settings, SIWC_TOKEN_AUTH_METHOD: "client_secret_basic", SIWC_CLIENT_SECRET: "demo: +/" })!]) {
      const deps = provider();
      const result = await exchangeHostedSignIn(config, deps, attempt, now);
      expect(result.identity).toEqual(identity);
      expect(Boolean(result.grant?.accessToken)).toBe(true);
      expect(result.grant?.refreshToken === "test-only-replacement").toBe(true);
      expect(result.grant?.expiresAt).toBe("2026-01-15T00:00:50.000Z"); // shorter signed token wins
      const { init, method } = deps.requests.find(r => r.url === endpoints.token_endpoint)!;
      const headers = new Headers(init.headers);
      const body = new URLSearchParams(String(init.body));
      expect(method).toBe("POST");
      expect(body.get("grant_type")).toBe("authorization_code");
      expect(body.get("code") === attempt.code && body.get("code_verifier") === attempt.codeVerifier).toBe(true);
      expect(body.get("redirect_uri")).toBe(settings.SIWC_REDIRECT_URI);
      expect(body.get("client_id")).toBe(settings.SIWC_CLIENT_ID);
      expect(body.get("resource")).toBe(resource);
      expect(body.has("client_secret")).toBe(false);
      const basic = headers.get("authorization");
      if (config.tokenAuthMethod === "none") expect(basic === null).toBe(true);
      else expect(basic === "Basic " + Buffer.from("oaiapp_test:demo%3A+%2B%2F").toString("base64")).toBe(true);
    }
  });

  it("returns no plan credentials for identity-only registrations or consent without both direct resource scopes", async () => {
    for (const [config, scope] of [[identityOnly, planScope], [approved, "openid"], [approved, "resource.invoke"], [approved, "chatgpt.tokens.use.direct"]] as const) {
      const outcome = await exchangeHostedSignIn(config, provider({ tokens: token({ scope }) }), attempt, now);
      expect(outcome.identity).toEqual(identity);
      expect(outcome.grant === null).toBe(true);
    }
  });

  it("does not retain a refresh token returned without both grants of offline_access", async () => {
    const direct = "resource.invoke chatgpt.tokens.use.direct";
    const { grant } = await exchangeHostedSignIn(approved, provider({ tokens: token({ scope: direct, access_token: jwt({ ...accessClaims, scope: direct }) }) }), attempt, now);
    expect(Boolean(grant?.accessToken) && grant?.refreshToken === undefined).toBe(true);
  });

  it.each([
    ["wrong signer", jwt(identityClaims, {}, otherKeys.privateKey)],
    ["unapproved algorithm", jwt(identityClaims, { alg: "HS256" })],
    ["wrong issuer", jwt({ ...identityClaims, iss: "https://another.example.test" })],
    ["wrong nonce", jwt({ ...identityClaims, nonce: "nonce-b" })],
    ["wrong public client", jwt({ ...identityClaims, aud: "oaiapp_other" })],
    ["ambiguous authorized party", jwt({ ...identityClaims, aud: [settings.SIWC_CLIENT_ID, "another"] })],
    ["invalid authorized party", jwt({ ...identityClaims, azp: "another" })],
    ["empty subject", jwt({ ...identityClaims, sub: " " })],
    ["invalid optional session id", jwt({ ...identityClaims, sid: 42 })],
    ["missing issued time", jwt({ ...identityClaims, iat: undefined })],
    ["expired identity", jwt({ ...identityClaims, iat: seconds - 90, exp: seconds })],
    ["future token", jwt({ ...identityClaims, nbf: seconds + 30 })]
  ])("refuses ID token with %s even when access was granted", async (_reason, id_token) => {
    await expect(exchangeHostedSignIn(approved, provider({ tokens: token({ id_token }) }), attempt, now)).rejects.toMatchObject({ code: "siwc_invalid_result" });
  });

  it.each([
    ["wrong signer", jwt(accessClaims, {}, otherKeys.privateKey)], ["opaque token", "opaque"],
    ["wrong resource", jwt({ ...accessClaims, aud: settings.SIWC_CLIENT_ID })],
    ["foreign registration", jwt({ ...accessClaims, client_id: "oaiapp_other" })],
    ["foreign subject", jwt({ ...accessClaims, sub: "subject-b" })],
    ["unsigned permission upgrade", jwt({ ...accessClaims, scope: "openid resource.invoke" })]
  ])("rejects a claimed grant not backed by the expected signed access token: %s", async (_reason, access_token) => {
    const deps = provider({ tokens: token({ access_token }) });
    await expect(exchangeHostedSignIn(approved, deps, attempt, now)).rejects.toMatchObject({ code: "siwc_invalid_result" });
  });

  it("refreshes exactly this registration, checks the new grant against the original subject and uses the replacement", async () => {
    const deps = provider({ tokens: token({ id_token: undefined }) }); // no new login or nonce required
    const result = await refreshHostedSignIn(approved, deps, identity, "test-only-old", now);
    expect(result.refreshToken === "test-only-replacement").toBe(true);
    const form = new URLSearchParams(String(deps.requests.find(r => r.url === endpoints.token_endpoint)!.init.body));
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token") === "test-only-old").toBe(true);
    expect(form.get("client_id")).toBe(settings.SIWC_CLIENT_ID);
    expect(form.get("resource")).toBe(resource);
    expect(form.has("scope")).toBe(false);
    await expect(refreshHostedSignIn(approved, provider(), { ...identity, subject: "other" }, "old", now)).rejects.toMatchObject({ code: "siwc_invalid_result" });
    const wrongProfile = provider();
    await expect(refreshHostedSignIn(approved, wrongProfile, { ...identity, workspace: "unverified" }, "old", now)).rejects.toMatchObject({ code: "reauth_required" });
    expect(wrongProfile.requests).toHaveLength(0);
    await expect(refreshHostedSignIn(approved, provider({ tokens: token({ scope: "openid" }) }), identity, "old", now)).rejects.toMatchObject({ code: "reauth_required" });
  });

  it("separates withdrawn authorization from provider outages without echoing provider error text", async () => {
    for (const [tokenStatus, error, code] of [[400, "invalid_grant", "reauth_required"], [401, "invalid_client", "siwc_unavailable"], [503, "temporary", "siwc_unavailable"]] as const) {
      const deps = provider({ tokenStatus, tokens: { error, error_description: "sensitive-sentinel" } });
      const outcome = refreshHostedSignIn(approved, deps, identity, "old", now);
      await expect(outcome).rejects.toMatchObject({ code });
      await expect(outcome).rejects.not.toThrow("sensitive-sentinel");
    }
  });

  it("only confirms revocation for this registration on the discovered provider endpoint returning 200", async () => {
    const deps = provider();
    await revokeHostedSignIn(approved, deps, identity, "test-only-old");
    const { init, method } = deps.requests.find(r => r.url === endpoints.revocation_endpoint)!;
    const form = new URLSearchParams(String(init.body));
    expect(method).toBe("POST");
    expect(form.get("token_type_hint")).toBe("refresh_token");
    expect(form.get("token") === "test-only-old" && form.get("client_id") === settings.SIWC_CLIENT_ID).toBe(true);
    const rejected = provider();
    await expect(revokeHostedSignIn(approved, rejected, { ...identity, clientId: "oaiapp_other" }, "old")).rejects.toMatchObject({ code: "siwc_invalid_result" });
    expect(rejected.requests).toHaveLength(0);
    for (const failed of [{ revocationStatus: 503 }, { revocationBody: "<html>Not signed in</html>" }]) {
      await expect(revokeHostedSignIn(approved, provider(failed), identity, "old")).rejects.toMatchObject({ code: "siwc_unavailable" });
    }
  });
});
