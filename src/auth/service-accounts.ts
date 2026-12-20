import { generateId, nowIso } from "../crypto";
import { HttpError } from "../errors";
import { d1ChangeCount } from "../records";
import { getUser } from "./access-store";
import { operatorAuditStatement } from "./audit";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql, type Actor } from "./actor";
import { CREDIT_SURFACE_GRANTS } from "./credits";
import type { UserRow } from "./types";

export function normalizeServiceName(value: unknown): string {
  if (typeof value !== "string") throw invalidName();
  const name = value.trim();
  if (!name || [...name].length > 64 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)) throw invalidName();
  return name;
}
function invalidName(): HttpError {
  return new HttpError(400, "Enter a service name of 1–64 characters without control characters.", "invalid_request_error", "invalid_service_name");
}

// The unique index arbitrates competing writes in the same transaction as
// policy and audit. Unrelated constraint failures must still abort normally.
function handleServiceNameError(error: unknown): never {
  if (error instanceof Error && error.message.includes("UNIQUE constraint failed")
      && error.message.includes("users_service_name_unique")) {
    throw new HttpError(409, "This service name is already in use.", "invalid_request_error", "service_name_conflict");
  }
  throw error;
}

function audit(env: Env, actor: Actor, id: string, action: string, meta: Record<string, unknown>, at: string, changes: number): D1PreparedStatement {
  return operatorAuditStatement(env, actor, { action, targetType: "user", targetId: id, meta }, at, { whenChanged: changes });
}
async function rejected(env: Env, actor: Actor): Promise<never> {
  await assertCurrentAdmin(env, actor);
  throw new HttpError(409, "The account changed. Review its current identity before trying again.", "invalid_request_error", "service_identity_changed");
}

/** Creation initializes every surface as Disabled. */
export async function commitServiceAccount(env: Env, actor: Actor, displayName: unknown, now = new Date()): Promise<UserRow> {
  const name = normalizeServiceName(displayName);
  const id = generateId("usr");
  const at = nowIso(now);
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO users (id, email, role, status, account_kind, display_name, created_at, updated_at)
      SELECT ?, NULL, 'user', 'active', 'service', ?, ?, ? WHERE ${currentAdminSql()}`)
      .bind(id, name, at, at, ...currentAdminBindings(env, actor)),
    // One policy row per surface, in one statement. If identity insertion was rejected, no
    // policy or success audit can commit. An exception rolls back the whole batch.
    env.DB.prepare(`INSERT INTO user_surface_credit_policies (user_id, surface_grant, mode, created_at, updated_at)
      SELECT ?, value, 'disabled', ?, ? FROM json_each(?) WHERE changes() = 1`)
      .bind(id, at, at, JSON.stringify(CREDIT_SURFACE_GRANTS)),
    audit(env, actor, id, "service.create", { account_kind: "service", display_name: name, policy: "disabled" }, at, CREDIT_SURFACE_GRANTS.length)
  ]).catch(handleServiceNameError);
  if (d1ChangeCount(results[2]) !== 1) return rejected(env, actor);
  return { id, email: null, role: "user", status: "active", account_kind: "service", display_name: name, created_at: at, updated_at: at };
}

export async function commitServiceName(env: Env, actor: Actor, id: string, displayName: unknown, now = new Date()): Promise<UserRow> {
  const name = normalizeServiceName(displayName);
  const at = nowIso(now);
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE users SET display_name = ?, updated_at = ? WHERE id = ? AND account_kind = 'service' AND ${currentAdminSql()}`)
      .bind(name, at, id, ...currentAdminBindings(env, actor)),
    audit(env, actor, id, "service.rename", { display_name: name }, at, 1)
  ]).catch(handleServiceNameError);
  if (d1ChangeCount(results[1]) !== 1) return rejected(env, actor);
  return (await getUser(env, id))!;
}

