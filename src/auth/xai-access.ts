import { OPERATOR_MUTATION_AUDIT_COLUMNS } from "../control/mutation-audit";
import { generateId, nowIso } from "../crypto";
import { HttpError, userNotFound } from "../errors";
import { d1ChangeCount } from "../records";
import { GROK_PRODUCTION_SQL } from "./credential-policy";
import type { LifecycleActor } from "./principal";
import { assertServiceAdmin, serviceAdminAuthorityBindings, serviceAdminAuthoritySql } from "./service-accounts";

export const XAI_SURFACE = "surface:xai:production";
export function xaiAccessDenied(): HttpError {
  return new HttpError(403, "Access to this shared xAI connection has not been granted.", "authentication_error", "xai_access_denied");
}

export function mapXaiBindingError(error: unknown): unknown {
  return error instanceof Error && error.message.includes("xai_access_denied") ? xaiAccessDenied() : error;
}

export async function hasXaiAccess(env: Env, userId: string, accountId: string): Promise<boolean> {
  return !!await env.DB.prepare("SELECT 1 FROM xai_connection_access WHERE user_id = ? AND account_id = ? AND granted = 1").bind(userId, accountId).first();
}

export async function listXaiAccess(env: Env, userId: string): Promise<Array<{account_id: string; label: string; granted: boolean; revision: number}>> {
  if (!await env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(userId).first()) throw userNotFound();
  const result = await env.DB.prepare(`SELECT a.id AS account_id, a.label, COALESCE(g.granted, 0) AS granted, COALESCE(g.revision, 0) AS revision
    FROM subscription_accounts a LEFT JOIN xai_connection_access g ON g.account_id = a.id AND g.user_id = ?
    WHERE (a.capability_source = 'grok' AND a.environment = 'production' AND a.status IN ('active','degraded'))
      OR g.granted = 1 ORDER BY a.label, a.id`).bind(userId).all<{account_id: string; label: string; granted: number; revision: number}>();
  return result.results.map(row => ({...row, granted: row.granted === 1}));
}

export async function setXaiAccess(env: Env, actor: LifecycleActor, input: {
  user_id: string; account_id: string; granted: boolean; expected_granted: boolean; expected_revision: number;
}, now = new Date()): Promise<void> {
  const conflict = () => new HttpError(409, "The grant or connection changed. Read current access before saving.", "invalid_request_error", "xai_access_changed");
  if (input.granted === input.expected_granted || !Number.isSafeInteger(input.expected_revision) || input.expected_revision < 0) throw conflict();
  const at = nowIso(now);
  const authority = serviceAdminAuthorityBindings(env, actor);
  // Keep revoked rows. A stale grant from before grant -> revoke must not
  // become valid again when the visible state returns to "not granted".
  const change = env.DB.prepare(`INSERT INTO xai_connection_access (user_id, account_id, updated_at, granted, revision)
    SELECT ?1, ?2, ?3, ?4, ?5 + 1
    WHERE COALESCE((SELECT revision FROM xai_connection_access WHERE user_id=?1 AND account_id=?2), 0) = ?5
      AND COALESCE((SELECT granted FROM xai_connection_access WHERE user_id=?1 AND account_id=?2), 0) = ?6
      AND (?4 = 0 OR (EXISTS (SELECT 1 FROM users WHERE id = ?1 AND status = 'active')
        AND EXISTS (SELECT 1 FROM subscription_accounts WHERE id = ?2 AND ${GROK_PRODUCTION_SQL} AND status IN ('active','degraded'))))
      AND ${serviceAdminAuthoritySql}
    ON CONFLICT(user_id, account_id) DO UPDATE SET
      updated_at = excluded.updated_at, granted = excluded.granted, revision = excluded.revision`)
    .bind(input.user_id, input.account_id, at, Number(input.granted), input.expected_revision, Number(input.expected_granted), ...authority);
  const result = await env.DB.batch([change, env.DB.prepare(`INSERT INTO operator_mutation_audit (${OPERATOR_MUTATION_AUDIT_COLUMNS})
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, 'ok', ?, ?, ? WHERE changes() = 1`)
    .bind(generateId("oma"), at, actor.kind, actor.email, actor.subject, actor.userId, actor.role,
      input.granted ? "xai_access.grant" : "xai_access.revoke", input.user_id, actor.requestId,
      JSON.stringify({account_id: input.account_id, previous_granted: input.expected_granted, granted: input.granted, revision: input.expected_revision + 1}), at)]);
  if (d1ChangeCount(result[1]) !== 1) {
    await assertServiceAdmin(env, actor);
    throw conflict();
  }
}
