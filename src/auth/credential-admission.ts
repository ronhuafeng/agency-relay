import { sharedCredentialSql } from "./credential-policy";
import { d1ChangeCount } from "../records";
import { operatorAuditStatement, type OperatorActor } from "../control/mutation-audit";
import { nowIso } from "../crypto";
import { HttpError, credentialNotFound } from "../errors";
import { notifyCredentialChange } from "../control/credential-notifications";
import { CREDENTIAL_COLUMNS, type CredentialRow } from "./credentials";
import { assertServiceAdmin, serviceAdminAuthorityBindings, serviceAdminAuthoritySql } from "./service-accounts";

/** Set administrative admission only. Provider writes own credential health.
 * The mutation, success audit and authoritative readback share one D1 batch.
 * Repeated set-state commands are safe; each accepted command is audited.
 */
export async function commitCredentialAdmission(
  env: Env,
  actor: OperatorActor,
  credentialId: string,
  admissionState: CredentialRow["admission_state"],
  now = new Date()
): Promise<CredentialRow> {
  const authority = serviceAdminAuthorityBindings(env, actor);
  const at = nowIso(now);
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE credentials SET admission_state = ?
      WHERE id = ? AND ${sharedCredentialSql("chatgpt")} AND ${serviceAdminAuthoritySql}`)
      .bind(admissionState, credentialId, ...authority),
    operatorAuditStatement(env, actor, {
      action: admissionState === "paused" ? "credential.chatgpt_pause" : "credential.chatgpt_resume",
      targetType: "credential",
      targetId: credentialId,
      meta: { admission_state: admissionState }
    }, at, { whenChanged: 1 }),
    env.DB.prepare(`SELECT ${CREDENTIAL_COLUMNS} FROM credentials
      WHERE id = ? AND ${sharedCredentialSql("chatgpt")} AND ${serviceAdminAuthoritySql}`)
      .bind(credentialId, ...authority)
  ]);
  if (d1ChangeCount(results[0]) !== 1 || d1ChangeCount(results[1]) !== 1) {
    await assertServiceAdmin(env, actor);
    throw credentialNotFound();
  }
  const credential = results[2]?.results?.[0] as CredentialRow | undefined;
  if (!credential || credential.admission_state !== admissionState) {
    throw new HttpError(503, "Read the credential's current admission state before retrying.", "server_error", "credential_admission_unconfirmed");
  }
  await notifyCredentialChange(env);
  return credential;
}
