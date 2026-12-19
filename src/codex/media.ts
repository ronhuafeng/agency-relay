import { hmacSha256Hex } from "../crypto";
import { HttpError, routeNotFound } from "../errors";
import type { AuthenticatedUser } from "../auth/types";
import type { AdmittedProviderAttempt } from "../auth/provider-attempt";
import { forwardTransparentProxy, forwardTransparentWebSocket, ProxyUpstreamError } from "../proxy/adapter";
import type { ExecutionPlan } from "../plans/execution-plans";
import type { ExecutionDependencies } from "../types";

type Resource = { kind: "file" | "call"; id: string };
const validId = /^[a-zA-Z0-9_-]{1,200}$/;

export function requestedResource(url: URL, plan: string): Resource | undefined {
  const calls = [...url.searchParams].filter(([key]) => key.toLowerCase() === "call_id");
  if (calls.length && plan !== "codex.realtime_websocket") {
    throw routeNotFound();
  }
  if (calls.length) {
    const [key, id] = calls[0]!;
    if (calls.length !== 1 || key !== "call_id" || !validId.test(id)) throw routeNotFound();
    return { kind: "call", id };
  }
  if (plan === "codex.hangup") return { kind: "call", id: url.pathname.split("/").at(-2)! };
  if (plan === "codex.live_sideband") return { kind: "call", id: url.pathname.split("/").at(-1)! };
  if (plan === "codex.files_uploaded") return { kind: "file", id: url.pathname.split("/").at(-2)! };
  return undefined;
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

export async function bindCreatedMedia(env: Env, auth: AuthenticatedUser, account: string, plan: string, response: Response, now: Date) {
  if (!response.ok) return response;
  let resource: Resource;
  if (plan === "codex.files_create") {
    const file = await fileMetadata(response);
    response = file.response;
    resource = { kind: "file", id: file.id };
  } else if (plan === "codex.realtime_calls" || plan === "codex.live") {
    const id = response.headers.get("location")?.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1);
    if (!id) return response;
    if (!validId.test(id)) throw invalidMedia();
    resource = { kind: "call", id };
  } else {
    return response;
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

export async function forwardCodexDirect(
  request: Request, deps: ExecutionDependencies, ctx: Pick<ExecutionContext, "waitUntil">,
  attempt: AdmittedProviderAttempt, plan: ExecutionPlan, serverToken: string | null
) {
  const url = new URL(request.url);
  const chatgpt = plan.id === "codex.responses_websocket" || plan.id === "codex.remote_socket";
  if (!chatgpt) url.pathname = url.pathname.replace(/^\/backend-api\/codex\//, "/v1/");
  const credentials = {
    baseUrl: chatgpt ? "https://chatgpt.com"
      : plan.id === "codex.cloud_models" ? "https://codex-cloud-backend.chatgpt.com"
      : plan.id === "codex.turn_costs" ? "https://api.chatgpt.com"
      : "https://api.openai.com",
    accessToken: serverToken ?? attempt.credential.accessToken,
    upstreamClientIdentity: "none" as const,
    fallbackIdentityVersion: null,
    extraHeaders: !serverToken && attempt.credential.accountId
      ? [["ChatGPT-Account-Id", attempt.credential.accountId] as const] : []
  };
  try {
    const target = new Request(url, request);
    const socket = plan.upgrade === "websocket";
    const result = socket
      ? await forwardTransparentWebSocket(target, deps, credentials)
      : await forwardTransparentProxy(target, deps, credentials, target.body);
    const accepted = socket ? result.status === 101 : result.ok;
    if (plan.personalOnly && result.status !== 101) result.headers.set("Cache-Control", "no-store");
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
