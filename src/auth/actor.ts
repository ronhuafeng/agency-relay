import { adminRequired } from "../errors";
import type { ConsolePrincipal } from "./principal";
import { organizationDomain } from "./principal";

/**
 * Who performs an operation: the identity its authority guard checks and its audit row records.
 * A console actor is a signed-in person; an admin_secret actor is the operator bearer, with no user.
 */
export interface Actor {
  actorKind: "console" | "admin_secret";
  email: string | null;
  userId: string | null;
  role: "admin" | "user" | null;
  requestId: string | null;
  sessionEpoch?: number;
  /** Set only by the explicit delegated service namespace, never from a request body. */
  delegatedServiceId?: string;
}

export function consoleActor(principal: ConsolePrincipal, requestId: string | null, delegatedServiceId?: string): Actor {
  return {
    actorKind: "console",
    email: principal.email,
    userId: principal.id,
    role: principal.role,
    requestId,
    sessionEpoch: principal.sessionEpoch,
    ...(delegatedServiceId === undefined ? {} : { delegatedServiceId })
  };
}

export function operatorSecretActor(requestId: string | null): Actor {
  return { actorKind: "admin_secret", email: null, userId: null, role: null, requestId };
}

/** Whether a mailbox belongs to the organization domain. Stored mailboxes are already canonical. */
export function inOrganizationDomain(env: Env, email: string | null | undefined): email is string {
  const domain = organizationDomain(env);
  return Boolean(domain && email && email.slice(email.lastIndexOf("@") + 1) === domain);
}

/**
 * The row `alias` is an organization human: an active person whose stored mailbox is in
 * the organization domain. Every statement that requires one states it with this fragment.
 * Binds one value, `organizationDomainBinding(env)`, at `domain` (a positional `?` by default).
 */
export function organizationHumanSql(alias: string, domain = "?"): string {
  return `(${alias}.account_kind = 'human' AND ${alias}.status = 'active'
    AND substr(${alias}.email, instr(${alias}.email, '@') + 1) = ${domain})`;
}

/** The organization domain as `organizationHumanSql` binds it; no domain matches no mailbox. */
export function organizationDomainBinding(env: Env): string {
  return organizationDomain(env) ?? "";
}

/**
 * The actor is, in the statement that commits, a person who is an active organization
 * administrator with the same mailbox and session epoch as the actor; an admin_secret actor
 * always is. Bind `currentAdminBindings` at the fragment's position. A statement that numbers
 * its parameters passes the number of the fragment's first one.
 */
export function currentAdminSql(first?: number): string {
  const p = (index: number) => first === undefined ? "?" : `?${first + index}`;
  return `(${p(0)} IS NULL OR EXISTS (
  SELECT 1 FROM users AS actor WHERE actor.id = ${p(1)} AND actor.role = 'admin'
    AND actor.email = ${p(2)} AND actor.console_session_epoch = ${p(3)}
    AND ${organizationHumanSql("actor", p(4))}
))`;
}

export function currentAdminBindings(env: Env, actor: Actor): unknown[] {
  if (actor.actorKind !== "admin_secret" && (!actor.userId || !inOrganizationDomain(env, actor.email))) throw adminRequired();
  return [actor.actorKind === "admin_secret" ? null : actor.userId, actor.userId, actor.email, actor.sessionEpoch ?? 0, organizationDomainBinding(env)];
}

/** After a guarded write changed nothing: rejects with admin_required unless the actor is still a current administrator. */
export async function assertCurrentAdmin(env: Env, actor: Actor): Promise<void> {
  const current = await env.DB.prepare(`SELECT ${currentAdminSql()} AS allowed`)
    .bind(...currentAdminBindings(env, actor)).first<{ allowed: number }>();
  if (current?.allowed !== 1) throw adminRequired();
}

/**
 * The person `alias` is, in the statement that commits, the console actor: active, with the
 * actor's mailbox and session epoch, in the organization domain. Bind `currentPersonBindings`.
 */
export function currentPersonSql(alias: string): string {
  return `${alias}.email = ? AND ${alias}.console_session_epoch = ? AND ${organizationHumanSql(alias)}`;
}

export function currentPersonBindings(env: Env, actor: Actor): unknown[] {
  return [actor.email, actor.sessionEpoch ?? 0, organizationDomainBinding(env)];
}
