import { addSecondsIso, nowIso } from "../crypto";
import { HttpError } from "../errors";
import { GROK_OAUTH, completeOAuth, postOAuthToken, readOAuthTokenFields, type OAuthCallbackInput } from "../auth/oauth";
import type { SubscriptionCredential, SubscriptionCredentialMaterial } from "../auth/subscription-accounts";
import type { AppDependencies } from "../types";

/** The only authority whose refresh tokens a Grok connection may hold. */
const GROK_OIDC_ISSUER = new URL(GROK_OAUTH.tokenUrl).origin;

export function assertSupportedGrokOidcIssuer(issuer: string): void {
  if (issuer !== GROK_OIDC_ISSUER) {
    throw new HttpError(
      400,
      "Grok OIDC issuer is not supported",
      "invalid_request_error",
      "unsupported_grok_oidc_issuer"
    );
  }
}

export async function completeGrokOAuth(
  env: Env,
  deps: AppDependencies,
  input: OAuthCallbackInput,
  credentialAccountId: string,
  now = new Date()
): Promise<SubscriptionCredentialMaterial> {
  const token = await completeOAuth(env, deps, GROK_OAUTH, input, credentialAccountId, now);
  return {
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    id_token: token.id_token,
    expires_at: token.expires_in ? addSecondsIso(token.expires_in, now) : undefined,
    oidc_client_id: GROK_OAUTH.clientId
  };
}

export async function refreshGrokOidcToken(
  deps: AppDependencies,
  credential: SubscriptionCredential,
  now = new Date()
): Promise<SubscriptionCredential> {
  if (!credential.refresh_token || !credential.oidc_client_id) {
    throw new HttpError(
      401,
      "Grok OIDC refresh material is incomplete",
      "authentication_error",
      "missing_grok_oidc_metadata"
    );
  }

  const answer = await postOAuthToken(deps, GROK_OAUTH, new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: credential.refresh_token,
    client_id: credential.oidc_client_id
  })).catch(() => {
    throw transientRefreshFailure();
  });
  const fields = readOAuthTokenFields(answer.raw);
  if (!fields) {
    throw transientRefreshFailure();
  }
  if (fields.error === "invalid_grant" || fields.error === "invalid_client") {
    throw new HttpError(
      401,
      "Grok credential requires reauthorization",
      "authentication_error",
      fields.error
    );
  }
  if (!answer.ok || !fields.access_token) {
    throw transientRefreshFailure();
  }

  return {
    ...credential,
    access_token: fields.access_token,
    refresh_token: fields.refresh_token ?? credential.refresh_token,
    expires_at: fields.expires_in ? addSecondsIso(fields.expires_in, now) : credential.expires_at,
    status: "active",
    last_refresh_at: nowIso(now)
  };
}

function transientRefreshFailure(): HttpError {
  return new HttpError(
    502,
    "Grok token refresh failed",
    "upstream_error",
    "grok_token_refresh_failed"
  );
}
