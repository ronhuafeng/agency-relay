import { bytesToHex } from "../crypto";
import { HttpError } from "../errors";
import type { AuthenticatedUser } from "../auth/types";
import type { RequestContext } from "../types";

type RoutePolicyReason =
  | "method_not_allowed"
  | "path_not_allowed"
  | "query_credential_not_allowed";

const SAFE_PATH = /^\/[A-Za-z0-9._~!$&'()*+,;=:@/-]*$/;
const MAX_LOGGED_PATH_BYTES = 256;

/**
 * Logs one `route_policy_rejection` for an authenticated request the plans refuse, then throws its
 * local error; the router writes the envelope and records the denial like any other.
 */
export async function planPolicyRejection(
  request: Request,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  /** The matched plan, or null when the method and path match none on this host. */
  planId: string | null,
  reason: RoutePolicyReason,
  allow?: string
): Promise<never> {
  const url = new URL(request.url);
  const pathnameBytes = new TextEncoder().encode(url.pathname);
  const event: Record<string, unknown> = {
    event: "route_policy_rejection",
    request_id: requestContext.requestId,
    plan_id: planId,
    reason,
    method: request.method,
    pathname_sha256: await sha256Hex(pathnameBytes),
    pathname_bytes: pathnameBytes.byteLength,
    query_present: url.search.length > 0,
    user_id: auth.user.id,
    key_id: auth.apiKey.id
  };
  const mediaResource = /^\/(?:backend-api\/(?:codex\/)?|v1\/)(?:files|live|videos|realtime|messaging|estuary)\//.test(url.pathname);
  if (!mediaResource && pathnameBytes.byteLength <= MAX_LOGGED_PATH_BYTES && SAFE_PATH.test(url.pathname)) {
    event.pathname = url.pathname;
  }
  console.log(JSON.stringify(event));
  throw policyError(reason, allow);
}

export function hasReservedCredentialQuery(url: URL): boolean {
  const reserved = new Set(["key", "api_key", "access_token", "token", "authorization"]);
  for (const name of url.searchParams.keys()) {
    if (reserved.has(name.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function policyError(reason: RoutePolicyReason, allow?: string): HttpError {
  if (reason === "path_not_allowed") {
    return new HttpError(404, "The requested route was not found.", "invalid_request_error", "not_found");
  }
  if (reason === "method_not_allowed") {
    return new HttpError(405, "The request method is not allowed for this route.", "invalid_request_error", "method_not_allowed",
      allow ? { headers: new Headers({ Allow: allow }) } : {});
  }
  return new HttpError(400, "Credentials are not accepted in the query string.", "invalid_request_error", "query_credential_not_allowed");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return bytesToHex(new Uint8Array(digest));
}
