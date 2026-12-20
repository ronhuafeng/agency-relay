import { hmacSha256Hex } from "../crypto";
import { HttpError, routeNotFound } from "../errors";
import type { AuthenticatedUser } from "../auth/types";
import type { AdmittedProviderAttempt } from "../auth/provider-attempt";
import { forwardTransparentWebSocket, ProxyUpstreamError } from "../proxy/adapter";
import type { ExecutionPlan } from "../plans/execution-plans";
import { planPathValue } from "../plans/plan-paths";
import type { AppDependencies } from "../types";
import type { FreshAccessToken } from "../auth/token-records";

type Resource = { kind: "file" | "call"; id: string };
const validId = /^[a-zA-Z0-9_-]{1,200}$/;

/** The owner-bound resource a request names. Only a plan that declares the `call_id` query may carry it. */
export function requestedResource(url: URL, plan: ExecutionPlan): Resource | undefined {
  const owned = plan.ownedResource;
  const calls = [...url.searchParams].filter(([key]) => key.toLowerCase() === "call_id");
  if (calls.length) {
    const [key, id] = calls[0]!;
    if (!owned || !("query" in owned) || calls.length !== 1 || key !== "call_id" || !validId.test(id)) throw routeNotFound();
    return { kind: "call", id };
  }
  if (!owned || "query" in owned) return undefined;
  return { kind: owned.kind, id: planPathValue(plan, url.pathname, owned.segment) };
}

async function binding(env: Env, auth: AuthenticatedUser, account: string, resource: Resource) {
  const hash = (values: string[]) => hmacSha256Hex(env.API_KEY_HASH_PEPPER, JSON.stringify(values));
  return Promise.all([
    hash(["codex-media", resource.kind, resource.id]),
    hash(["codex-owner", auth.user.id, auth.apiKey.id, account])
  ]);
}

export async function requireMediaOwner(env: Env, auth: AuthenticatedUser, account: string, resource: Resource, now: Date) {
  const [key, owner] = await binding(env, auth, account, resource);
  const match = await env.DB.prepare(
    "SELECT 1 FROM codex_media_bindings WHERE resource_hash=? AND owner_hash=? AND expires_at>?"
  ).bind(key, owner, now.getTime()).first();
  if (!match) throw routeNotFound();
}

function invalidMedia() {
  return new HttpError(502, "Invalid provider media metadata", "api_error", "invalid_media_metadata");
}

async function fileMetadata(response: Response) {
  // Bound the control envelope before releasing its signed upload URL.
  const reader = response.body?.getReader();
  if (!reader) throw invalidMedia();
  const bytes = new Uint8Array(64 * 1024);
  let length = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    if (part.value.length > bytes.length - length) {
      void reader.cancel().catch(() => undefined);
      throw invalidMedia();
    }
    bytes.set(part.value, length);
    length += part.value.length;
  }
  const body = bytes.slice(0, length);
  let id: unknown;
  try {
    id = JSON.parse(new TextDecoder().decode(body)).file_id;
  } catch {
    throw invalidMedia();
  }
  if (typeof id !== "string" || !validId.test(id)) throw invalidMedia();
  return { id, response: new Response(body, response) };
}

/** Bind the resource a successful response creates to its caller: a file by its body, a call by Location. */
export async function bindCreatedMedia(
  env: Env, auth: AuthenticatedUser, account: string, created: ExecutionPlan["createdResource"], response: Response, now: Date
) {
  if (!response.ok || !created) return response;
  let resource: Resource;
  if (created === "file") {
    const file = await fileMetadata(response);
    response = file.response;
    resource = { kind: "file", id: file.id };
  } else {
    const id = response.headers.get("location")?.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1);
    if (!id) return response;
    if (!validId.test(id)) throw invalidMedia();
    resource = { kind: "call", id };
  }
  const [key, owner] = await binding(env, auth, account, resource);
  const [, write] = await env.DB.batch([
    env.DB.prepare("DELETE FROM codex_media_bindings WHERE expires_at<=?").bind(now.getTime()),
    env.DB.prepare(`INSERT INTO codex_media_bindings VALUES (?,?,?)
      ON CONFLICT(resource_hash) DO UPDATE SET expires_at=excluded.expires_at
      WHERE owner_hash=excluded.owner_hash`).bind(key, owner, now.getTime() + 86400000)
  ]);
  if (write?.meta.changes !== 1) throw invalidMedia();
  return response;
}

/** A Codex WebSocket: authenticate the upstream handshake, then relay frames unread. */
export async function forwardCodexWebSocket(
  request: Request, target: URL, deps: AppDependencies, ctx: Pick<ExecutionContext, "waitUntil">,
  attempt: AdmittedProviderAttempt, plan: ExecutionPlan, token: FreshAccessToken
) {
  const credentials = {
    accessToken: token.access_token,
    upstreamClientIdentity: "none" as const,
    fallbackIdentityVersion: null,
    extraHeaders: token.upstream_account_id ? [["ChatGPT-Account-Id", token.upstream_account_id] as const] : []
  };
  try {
    const result = await forwardTransparentWebSocket(request, deps, target, credentials);
    const accepted = result.status === 101;
    if (plan.personalOnly && !accepted) result.headers.set("Cache-Control", "no-store");
    ctx.waitUntil(attempt.complete({
      requestStatus: accepted ? "ok" : "error",
      providerResult: accepted ? "accepted" : "rejected",
      upstreamStatus: result.status,
      errorCode: accepted ? null : "upstream_rejected"
    }));
    return result;
  } catch (error) {
    ctx.waitUntil(attempt.complete({
      requestStatus: "error", providerResult: "transport_error",
      upstreamStatus: error instanceof ProxyUpstreamError ? error.upstreamStatus : null,
      errorCode: error instanceof HttpError ? error.code ?? null : "upstream_transport_error"
    }));
    throw error;
  }
}
