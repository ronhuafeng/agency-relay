import { findEndUserAuthByKeyPrefix, touchApiKey, type EndUserAuthCandidate } from "./access-store";
import { HttpError, adminAuthRequired, invalidApiKey, userInactive } from "../errors";
import { hmacSha256Hex, keyPrefix, parseIsoMillis, timingSafeEqualHex, timingSafeEqualString } from "../crypto";
import { ISSUABLE_SURFACE_GRANTS } from "../plans/execution-plans";
import type { AuthenticatedUser } from "./types";
import { keyIsExpired } from "./key-state";
import { operatorSecretActor, type Actor } from "./actor";
import { readConsoleSessionPrincipal } from "./console-session";
import type { ConsolePrincipal } from "./principal";

export interface EndUserAuthorization {
  /** Exact surface grant required by the resolved Execution Plan. */
  requiredSurfaceGrant: string;
  /** Told whose key this is as soon as its secret matches, before any other check can refuse it. */
  onIdentified?: (key: { keyId: string; userId: string }) => void;
}

const API_KEY_TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export function requireOperator(request: Request, env: Env, requestId: string): Actor {
  const candidate = bearerToken(request) ?? "";
  if (env.ADMIN_SECRET && candidate && timingSafeEqualString(candidate, env.ADMIN_SECRET)) {
    return operatorSecretActor(requestId);
  }
  throw adminAuthRequired();
}

export async function verifyConsoleAccess(request: Request, env: Env, now = new Date()): Promise<ConsolePrincipal | null> {
  return readConsoleSessionPrincipal(env, request, now);
}

export async function authenticateEndUser(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  authorization: EndUserAuthorization,
  now = new Date()
): Promise<AuthenticatedUser> {
  const plaintext = bearerToken(request);
  if (!plaintext) {
    throw new HttpError(401, "Missing bearer token", "authentication_error", "missing_bearer_token");
  }
  const candidate = await findEndUserAuthByKeyPrefix(env, keyPrefix(plaintext));
  if (!candidate) {
    throw invalidApiKey();
  }

  const actualHash = await hmacSha256Hex(env.API_KEY_HASH_PEPPER, plaintext);
  if (!timingSafeEqualHex(actualHash, candidate.apiKey.key_hash)) {
    throw invalidApiKey();
  }
  authorization.onIdentified?.({ keyId: candidate.apiKey.id, userId: candidate.apiKey.user_id });

  const { user } = assertKeyAdmits(candidate, authorization.requiredSurfaceGrant, now);

  const lastUsedAt = parseIsoMillis(candidate.apiKey.last_used_at);
  const staleBefore = new Date(now.getTime() - API_KEY_TOUCH_INTERVAL_MS);
  if (lastUsedAt === undefined || lastUsedAt < staleBefore.getTime()) {
    ctx.waitUntil(
      touchApiKey(env, candidate.apiKey.id, staleBefore, now).catch(() => {
        console.error(JSON.stringify({ event: "api_key_touch_failed" }));
      })
    );
  }
  return { user, apiKey: candidate.apiKey };
}

/**
 * Whether a stored key admits a request on `surfaceGrant` now: it is active and unexpired, carries
 * the grant, and its owner is active. Authentication applies this after matching the secret;
 * console verification applies it to the actor's own key, which it never holds in plaintext.
 */
export function assertKeyAdmits<K extends Pick<EndUserAuthCandidate["apiKey"], "status" | "expires_at" | "grants">>(
  candidate: { apiKey: K; user: EndUserAuthCandidate["user"] },
  surfaceGrant: string,
  now: Date
): { apiKey: K; user: NonNullable<EndUserAuthCandidate["user"]> } {
  if (candidate.apiKey.status !== "active") {
    throw invalidApiKey();
  }
  if (keyIsExpired(candidate.apiKey, now.getTime())) {
    throw new HttpError(401, "API key expired", "authentication_error", "api_key_expired");
  }
  if (!candidate.apiKey.grants.includes(surfaceGrant)) {
    throw new HttpError(403, "API key scope denied", "authentication_error", "scope_denied");
  }
  const user = candidate.user;
  if (!user || user.status !== "active") {
    throw userInactive();
  }
  return { user, apiKey: candidate.apiKey };
}

/** Validate grants for new key issuance — surface+env only, non-empty. */
export function assertIssuableSurfaceGrants(grants: string[]): string[] {
  if (grants.length === 0) {
    throw new HttpError(
      400,
      "Surface grants must be a non-empty list of surface:<surface> grants",
      "invalid_request_error",
      "missing_surface_grants"
    );
  }
  for (const grant of grants) {
    if (!ISSUABLE_SURFACE_GRANTS.has(grant)) {
      throw new HttpError(
        400,
        `Invalid or non-issuable grant: ${grant}`,
        "invalid_request_error",
        "invalid_surface_grants"
      );
    }
  }
  return grants;
}

function bearerToken(request: Request): string | undefined {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1]?.trim() || undefined;
}
