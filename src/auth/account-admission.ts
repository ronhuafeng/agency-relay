import { CODEX_SHARED_SQL } from "./credential-policy";
import { d1ChangeCount } from "../records";
import { operatorAuditStatement, type OperatorActor } from "../control/mutation-audit";
import { nowIso } from "../crypto";
import { HttpError, codexAuthNotFound } from "../errors";
import { notifyCredentialChange } from "../control/credential-notifications";
import type { CodexAuthRow } from "../codex/types";
import { CODEX_AUTH_COLUMNS } from "../codex/credential-store";
import { assertServiceAdmin, serviceAdminAuthorityBindings, serviceAdminAuthoritySql } from "./service-accounts";

/** Set administrative admission only. Provider writes own credential health.
 * The mutation, success audit and authoritative readback share one D1 batch.
 * Repeated set-state commands are safe; each accepted command is audited.
 */
export async function commitCodexAdmission(
  env: Env,
  actor: OperatorActor,
  authId: string,
  admissionState: CodexAuthRow["admission_state"],
  now = new Date()
): Promise<CodexAuthRow> {
  const authority = serviceAdminAuthorityBindings(env, actor);
  const at = nowIso(now);
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE credentials SET admission_state = ?
      WHERE id = ? AND ${CODEX_SHARED_SQL} AND ${serviceAdminAuthoritySql}`)
      .bind(admissionState, authId, ...authority),
    operatorAuditStatement(env, actor, {
      action: admissionState === "paused" ? "credential.codex_pause" : "credential.codex_resume",
      targetType: "credential",
      targetId: authId,
      meta: { admission_state: admissionState }
    }, at, { whenChanged: 1 }),
    env.DB.prepare(`SELECT ${CODEX_AUTH_COLUMNS} FROM credentials
      WHERE id = ? AND ${CODEX_SHARED_SQL} AND ${serviceAdminAuthoritySql}`)
      .bind(authId, ...authority)
  ]);
  if (d1ChangeCount(results[0]) !== 1 || d1ChangeCount(results[1]) !== 1) {
    await assertServiceAdmin(env, actor);
    throw codexAuthNotFound();
  }
  const auth = results[2]?.results?.[0] as CodexAuthRow | undefined;
  if (!auth || auth.admission_state !== admissionState) {
    throw new HttpError(503, "Read the account's current admission state before retrying.", "server_error", "credential_admission_unconfirmed");
  }
  await notifyCredentialChange(env);
  return auth;
}
