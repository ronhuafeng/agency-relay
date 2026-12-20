import { currentPersonBindings, currentPersonSql, type Actor } from "./actor";
import { HttpError, serviceNotFound } from "../errors";

/**
 * Current console authority at the same SQL boundary as the key change: the actor owns the
 * key's account or is an administrator; for a delegated service, the actor is its assigned
 * owner or an administrator.
 */
export function keyActorAuthority(env: Env, actor: Actor, ownerId: string): { sql: string; values: unknown[] } {
  if (actor.actorKind === "admin_secret") return { sql: "1", values: [] };
  const delegated = actor.delegatedServiceId !== undefined;
  return {
    sql: `EXISTS (SELECT 1 FROM users AS key_actor
      WHERE key_actor.id = ? AND ${currentPersonSql("key_actor")}
        AND ${delegated ? `EXISTS (SELECT 1 FROM users AS service
          WHERE service.id = ? AND service.id = ? AND service.account_kind = 'service'
            AND (key_actor.role = 'admin' OR EXISTS (SELECT 1 FROM service_account_owners AS delegation
              WHERE delegation.service_user_id = service.id AND delegation.owner_user_id = key_actor.id)))`
          : `(key_actor.id = ? OR key_actor.role = 'admin')`})`,
    values: [actor.userId, ...currentPersonBindings(env, actor), ownerId, ...(delegated ? [actor.delegatedServiceId] : [])]
  };
}
export async function assertKeyActorAuthority(env: Env, actor: Actor, ownerId: string): Promise<void> {
  const guard = keyActorAuthority(env, actor, ownerId);
  const result = await env.DB.prepare(`SELECT ${guard.sql} AS allowed`).bind(...guard.values).first<{allowed: number}>();
  if (result?.allowed !== 1 && actor.delegatedServiceId) throw serviceNotFound();
  if (result?.allowed !== 1) throw new HttpError(403, "Console authority changed before the key operation.", "authentication_error", "console_identity_changed");
}
