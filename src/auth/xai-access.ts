import { changeRecorded, changeStatement } from "./changes";
import type { Actor } from "./actor";
import { nowIso } from "../crypto";
import { HttpError, userNotFound } from "../errors";
import { ADMINISTRATIVE_TERMINAL_SQL, credentialUsableAs, sharedCredentialSql, usableCredentialSql, type CredentialStatus } from "./credential-policy";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql } from "./actor";

export const XAI_SURFACE = "surface:xai";

/** The one statement of what the xAI surface delegates, wherever a response describes it. */
export const XAI_SHARED_PROVIDER_AUTHORITY =
  "The xAI surface delegates the bound connection's shared provider team and requires a separate grant on that connection. It does not isolate those team resources.";
/** A surface row as a response describes it: the xAI row also states the shared provider authority it delegates. */
export function withXaiAuthority<T extends { surface_grant: string }>(value: T): T & { shared_provider_authority?: string } {
  return value.surface_grant === XAI_SURFACE ? { ...value, shared_provider_authority: XAI_SHARED_PROVIDER_AUTHORITY } : value;
}

export function xaiAccessDenied(): HttpError {
  return new HttpError(403, "Access to this shared xAI connection has not been granted.", "authentication_error", "xai_access_denied");
}

/** The xAI grant rule at an SQL boundary. Inputs are SQL expressions owned by the caller, never request values. */
export function xaiGrantedSql(userId: string, credentialId: string): string {
  return `EXISTS (SELECT 1 FROM xai_connection_access xg
    WHERE xg.user_id = ${userId} AND xg.credential_id = ${credentialId} AND xg.granted = 1)`;
}

export async function hasXaiAccess(env: Env, userId: string, credentialId: string): Promise<boolean> {
  return !!await env.DB.prepare(`SELECT 1 WHERE ${xaiGrantedSql("?", "?")}`).bind(userId, credentialId).first();
}

export interface XaiConnectionAccess {
  credential_id: string; label: string; status: CredentialStatus;
  /** A new grant needs a usable connection; an existing one can always be revoked. */
  usable: boolean;
  granted: boolean; revision: number;
}

/** Every shared xAI connection that is not being retired, and any other this user still has a grant on. */
export async function listXaiAccess(env: Env, userId: string): Promise<XaiConnectionAccess[]> {
  if (!await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(userId).first()) throw userNotFound();
  const result = await env.DB.prepare(`SELECT a.id AS credential_id, a.label, a.status, a.kind, a.capability_source, a.admission_state, COALESCE(g.granted, 0) AS granted, COALESCE(g.revision, 0) AS revision
    FROM credentials a LEFT JOIN xai_connection_access g ON g.credential_id = a.id AND g.user_id = ?
    WHERE (${sharedCredentialSql("grok", "a")} AND a.${ADMINISTRATIVE_TERMINAL_SQL})
      OR g.granted = 1 ORDER BY a.label, a.id`).bind(userId).all<{credential_id: string; label: string; status: CredentialStatus; kind: string;
      capability_source: string; admission_state: "enabled" | "paused"; granted: number; revision: number}>();
  return result.results.map(({credential_id, label, status, granted, revision, ...connection}) =>
    ({credential_id, label, status, usable: credentialUsableAs("grok", {status, ...connection}), granted: granted === 1, revision}));
}

export async function setXaiAccess(env: Env, actor: Actor, input: {
  user_id: string; credential_id: string; granted: boolean; expected_granted: boolean; expected_revision: number;
}, now = new Date()): Promise<void> {
  const conflict = () => new HttpError(409, "The grant or connection changed. Read current access before saving.", "invalid_request_error", "xai_access_changed");
  if (input.granted === input.expected_granted || !Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0) throw conflict();
  const at = nowIso(now);
  const authority = currentAdminBindings(env, actor);
  // Keep revoked rows. A stale grant from before grant -> revoke must not
  // become valid again when the visible state returns to "not granted".
  const change = env.DB.prepare(`INSERT INTO xai_connection_access (user_id, credential_id, updated_at, granted, revision)
    SELECT ?1, ?2, ?3, ?4, ?5 + 1
    WHERE COALESCE((SELECT revision FROM xai_connection_access WHERE user_id=?1 AND credential_id=?2), 0) = ?5
      AND COALESCE((SELECT granted FROM xai_connection_access WHERE user_id=?1 AND credential_id=?2), 0) = ?6
      AND (?4 = 0 OR (EXISTS (SELECT 1 FROM users WHERE id = ?1 AND status = 'active')
        AND EXISTS (SELECT 1 FROM credentials WHERE id = ?2 AND ${usableCredentialSql("grok")})))
      AND ${currentAdminSql()}
    ON CONFLICT(user_id, credential_id) DO UPDATE SET
      updated_at = excluded.updated_at, granted = excluded.granted, revision = excluded.revision`)
    .bind(input.user_id, input.credential_id, at, Number(input.granted), input.expected_revision, Number(input.expected_granted), ...authority);
  const result = await env.DB.batch([change, changeStatement(env, actor, {
    action: input.granted ? "xai_access.grant" : "xai_access.revoke",
    subjects: [["user", input.user_id], ["credential", input.credential_id]],
    meta: {credential_id: input.credential_id, previous_granted: input.expected_granted, granted: input.granted, revision: input.expected_revision + 1}
  }, at, {whenChanged: 1})]);
  if (!changeRecorded(result[1])) {
    await assertCurrentAdmin(env, actor);
    throw conflict();
  }
}
