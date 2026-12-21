import { d1ChangeCount } from "../records";
import { changeStatement, type Subject } from "./changes";
import { nowIso } from "../crypto";
import { HttpError, serviceNotFound } from "../errors";
import type { ConsolePrincipal } from "./principal";
import { keyActorAuthority } from "./key-authority";
import { assertCurrentAdmin, consoleActor, currentAdminBindings, currentAdminSql, currentPersonBindings, currentPersonSql, organizationDomainBinding, organizationHumanSql, type Actor } from "./actor";

export interface ServiceContext { id: string; display_name: string; status: string }
/** ServiceContext columns when the users table is aliased as service. */
export const SERVICE_CONTEXT_COLUMNS = "service.id, service.display_name, service.status";
export interface ServiceOwner { owner_user_id: string | null; owner_email: string | null; owner_status: string | null; revision: number }
function ownerUnchanged(): HttpError {
  return new HttpError(409, "Owner assignment was not changed. Review current administrator, service, owner and revision.", "invalid_request_error", "service_owner_changed");
}
export async function delegatedService(env: Env, principal: ConsolePrincipal, id: string): Promise<ServiceContext> {
  const guard = keyActorAuthority(env, consoleActor(principal, null, id), id);
  const service = await env.DB.prepare(`SELECT id, display_name, status FROM users WHERE id = ? AND account_kind = 'service' AND ${guard.sql}`)
    .bind(id, ...guard.values).first<ServiceContext>();
  if (!service) throw serviceNotFound();
  return service;
}
export async function listDelegatedServices(env: Env, principal: ConsolePrincipal): Promise<ServiceContext[]> {
  // This is the assigned service list, even for admins; independent admin access
  // remains available from People without dumping the organization into /me.
  const result = await env.DB.prepare(`SELECT ${SERVICE_CONTEXT_COLUMNS} FROM service_account_owners AS d
    JOIN users AS service ON service.id = d.service_user_id JOIN users AS actor ON actor.id = d.owner_user_id
    WHERE actor.id = ? AND ${currentPersonSql("actor")} AND service.account_kind = 'service'
    ORDER BY service.display_name, service.id`).bind(principal.id, ...currentPersonBindings(env, consoleActor(principal, null))).all<ServiceContext>();
  return result.results ?? [];
}
export async function readServiceOwner(env: Env, id: string): Promise<ServiceOwner> {
  return await env.DB.prepare(`SELECT d.owner_user_id, human.email AS owner_email, human.status AS owner_status, d.revision
    FROM service_account_owners AS d LEFT JOIN users AS human ON human.id = d.owner_user_id WHERE d.service_user_id = ?`)
    .bind(id).first<ServiceOwner>() ?? {owner_user_id: null, owner_email: null, owner_status: null, revision: 0};
}
/** The people an owner assignment would currently accept: organization humans. */
export async function listServiceOwnerCandidates(env: Env): Promise<Array<{id: string; email: string}>> {
  const result = await env.DB.prepare(`SELECT id, email FROM users AS human WHERE ${organizationHumanSql("human")} ORDER BY email`)
    .bind(organizationDomainBinding(env)).all<{id: string; email: string}>();
  return result.results ?? [];
}
/** Optimistic relation version prevents stale admin forms overwriting transfers,
 * including remove/reassign ABA. No service-owned data changes in this batch. */
export async function commitServiceOwner(env: Env, actor: Actor, id: string,
  input: {owner_user_id: string | null; expected_revision: number}, now = new Date()): Promise<ServiceOwner> {
  if (!Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0) throw new HttpError(400, "Reopen the owner form.", "invalid_request_error", "invalid_service_owner_revision");
  const previous = await readServiceOwner(env,id);
  // Bind the audit snapshot to the reviewed version. The committing predicate
  // below then rejects any intervening transfer, including a guessed next version.
  if (previous.revision !== input.expected_revision) throw ownerUnchanged();
  const at = nowIso(now);
  const results = await env.DB.batch([
    env.DB.prepare(`INSERT INTO service_account_owners (service_user_id, owner_user_id, revision, updated_at)
      SELECT ?, ?, ? + 1, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND account_kind = 'service')
        AND COALESCE((SELECT revision FROM service_account_owners WHERE service_user_id = ?), 0) = ?
        AND (? IS NULL OR EXISTS (SELECT 1 FROM users AS human WHERE human.id = ? AND ${organizationHumanSql("human")}))
        AND ${currentAdminSql()}
      ON CONFLICT(service_user_id) DO UPDATE SET owner_user_id = excluded.owner_user_id,
        revision = excluded.revision, updated_at = excluded.updated_at`)
      .bind(id, input.owner_user_id, input.expected_revision, at, id, id, input.expected_revision,
        input.owner_user_id, input.owner_user_id, organizationDomainBinding(env), ...currentAdminBindings(env, actor)),
    changeStatement(env, actor, {
      action: "service.owner.change",
      subjects: [["user", id], ...ownerSubjects(previous.owner_user_id, input.owner_user_id)],
      meta: {previous_owner_user_id: previous.owner_user_id, owner_user_id: input.owner_user_id, previous_revision: input.expected_revision, revision: input.expected_revision + 1, credentials_unchanged: true}
    }, at, {whenChanged: 1})
  ]);
  if (d1ChangeCount(results[1]) !== 1) {
    await assertCurrentAdmin(env, actor);
    throw ownerUnchanged();
  }
  return {owner_user_id: input.owner_user_id, owner_email: null, owner_status: null, revision: input.expected_revision + 1};
}

/** The previous and the new owner of a service account, when it has them. */
function ownerSubjects(...owners: Array<string | null>): Subject[] {
  return owners.filter((owner): owner is string => owner !== null).map(owner => ["user", owner] as const);
}
