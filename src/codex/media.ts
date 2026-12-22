import { hmacSha256Hex } from "../crypto";
import { routeNotFound } from "../errors";
import type { AuthenticatedUser } from "../auth/types";
import type { ExecutionPlan } from "../plans/execution-plans";
import { planPathValue } from "../plans/plan-paths";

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

/** Binds the file an accepted file-create control response names; false when it names none or the binding fails. */
export async function bindCreatedFile(env: Env, auth: AuthenticatedUser, account: string, bytes: Uint8Array, now: Date): Promise<boolean> {
  let id: unknown;
  try {
    id = JSON.parse(new TextDecoder().decode(bytes)).file_id;
  } catch {
    return false;
  }
  if (typeof id !== "string" || !validId.test(id)) return false;
  return bind(env, auth, account, { kind: "file", id }, now);
}

/** Binds the call an accepted call-create control response's Location names; true when it names none, false when the binding fails. */
export async function bindCreatedCall(env: Env, auth: AuthenticatedUser, account: string, headers: Headers, now: Date): Promise<boolean> {
  const id = headers.get("location")?.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1);
  if (!id) return true;
  return validId.test(id) && bind(env, auth, account, { kind: "call", id }, now);
}

async function bind(env: Env, auth: AuthenticatedUser, account: string, resource: Resource, now: Date): Promise<boolean> {
  const [key, owner] = await binding(env, auth, account, resource);
  const [, write] = await env.DB.batch([
    env.DB.prepare("DELETE FROM codex_media_bindings WHERE expires_at<=?").bind(now.getTime()),
    env.DB.prepare(`INSERT INTO codex_media_bindings VALUES (?,?,?)
      ON CONFLICT(resource_hash) DO UPDATE SET expires_at=excluded.expires_at
      WHERE owner_hash=excluded.owner_hash`).bind(key, owner, now.getTime() + 86400000)
  ]);
  return write?.meta.changes === 1;
}
