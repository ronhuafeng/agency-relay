import { hasXaiAccess, withXaiAuthority, xaiGrantedSql, XAI_SHARED_PROVIDER_AUTHORITY, XAI_SURFACE, xaiAccessDenied } from "./xai-access";
import { nowIso } from "../crypto";
import { ADMINISTRATIVE_TERMINAL_SQL, CREDENTIAL_CONNECTED_SQL, sharedCredentialSql, credentialUsableAs, surfaceSource, usableCredentialSql } from "./credential-policy";
import type { CapabilitySource } from "./credential-policy";
import { d1ChangeCount } from "../records";
import { changeRecorded, changeStatement, credentialDefaultPolicy, type ChangeGate, type Subject } from "./changes";
import type { Actor } from "./actor";
import type { AccountKind } from "./types";
import { readTokenResult } from "./token-result";
import { tokenAuthority } from "./token-authority-stub";
import { HttpError, adminAuthRequired, credentialNotFound } from "../errors";
import { bindingTriggerError, type SurfaceCredentialSelection } from "./bindings";
import { SURFACE_GRANTS, surfaceOf, type SurfaceGrant, type SurfaceId } from "../plans/execution-plans";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql } from "./actor";

export const PROVIDER_RESOURCE_BOUNDARY =
  "Changing the credential does not move provider-owned files, responses, jobs, or histories.";

interface ServiceAvailability {
  surface: SurfaceId;
  available: boolean;
}

/** A bound key as an administrator knows it: its name and the account that holds it. */
export interface BoundKey {
  name: string;
  account_kind: AccountKind;
  email: string | null;
  display_name: string | null;
}

export interface RetirementPreview {
  credential_id: string;
  capability_source: CapabilitySource;
  status: string;
  live_keys: Array<BoundKey & { id: string; key_prefix: string; family_id: string; surface_grant: string }>;
  default_surfaces: SurfaceGrant[];
  compatible_replacements: Array<{ id: string; label: string }>;
  token_cleanup?: "cleared" | "failed" | "unknown";
  provider_resources_not_migrated: string;
  shared_provider_authority?: string;
}

export async function readServiceAvailability(env: Env, probe: UsabilityProbe): Promise<ServiceAvailability[]> {
  const selected = await readDefaultRows(env);
  const availability: ServiceAvailability[] = [];
  for (const surface of SURFACE_GRANTS) {
    const row = selected.find((candidate) => candidate.surface_grant === surface);
    availability.push({
      surface: surfaceOf(surface),
      available: row ? await rowUsable(row, probe) : false
    });
  }
  return availability;
}

export async function readAdminCredentialDefaults(env: Env, probe: UsabilityProbe) {
  const selected = await readDefaultRows(env);
  return Promise.all(SURFACE_GRANTS.map(async (surface) => {
    const row = selected.find((candidate) => candidate.surface_grant === surface);
    const credentialId = row?.credential_id ?? null;
    return withXaiAuthority({
      surface_grant: surface,
      credential_id: credentialId,
      available: row ? await rowUsable(row, probe) : false,
      provider_resources_not_migrated: PROVIDER_RESOURCE_BOUNDARY
    });
  }));
}

export async function commitCredentialDefault(
  env: Env,
  actor: Actor,
  input: { surface_grant: SurfaceGrant; credential_id: string },
  now = new Date()
): Promise<void> {
  const at = nowIso(now);
  const changed = await audited(env, actor, {
    statement: (authority) => `INSERT INTO organization_surface_credential_defaults
         (surface_grant, credential_id, created_at, updated_at)
       SELECT ?, id, ?, ?
       FROM credentials
       WHERE id = ? AND ${usableCredentialSql(surfaceSource(input.surface_grant))} AND ${authority}
       ON CONFLICT(surface_grant) DO UPDATE SET
         credential_id = excluded.credential_id,
         updated_at = excluded.updated_at`,
    bindings: [input.surface_grant, at, at, input.credential_id],
    action: "credential_default.set",
    subjects: [["policy", credentialDefaultPolicy(input.surface_grant)], ["credential", input.credential_id]],
    meta: {
      surface_grant: input.surface_grant,
      credential_id: input.credential_id
    }
  }, at);
  if (!changed) {
    throw new HttpError(409, "The credential default is not a usable credential.", "invalid_request_error", "credential_default_unavailable");
  }
}

export async function selectIssuanceDefaults(
  env: Env,
  surfaces: readonly SurfaceGrant[],
  probe: UsabilityProbe,
  userId?: string
): Promise<SurfaceCredentialSelection[]> {
  const selected = await readDefaultRows(env);
  const selections: SurfaceCredentialSelection[] = [];
  for (const surface of surfaces) {
    const row = selected.find((candidate) => candidate.surface_grant === surface);
    if (userId && surface === XAI_SURFACE && row && !await hasXaiAccess(env, userId, row.credential_id)) throw xaiAccessDenied();
    const credentialId = row && await rowUsable(row, probe) ? row.credential_id : null;
    if (!credentialId) {
      throw new HttpError(503, "A service needed for a new key is unavailable.", "server_error", "credential_default_unavailable");
    }
    selections.push({ surface_grant: surface, credential_id: credentialId });
  }
  return selections;
}

export async function previewCredentialRetirement(env: Env, source: CapabilitySource, credentialId: string): Promise<RetirementPreview> {
  const credential = await requireSharedCredential(env, source, credentialId);
  const [liveKeys, defaultRows, replacements, cleanup] = await Promise.all([
    liveBindings(env, credentialId), readDefaultRows(env), compatibleReplacements(env, source, credentialId),
    credential.status === "revoked" ? env.DB.prepare(`
      SELECT CASE WHEN action IN ('credential.cleanup','credential.cleanup_retry') THEN json_extract(meta,'$.token_cleanup') END AS outcome
      FROM control_change_subjects s JOIN control_changes c ON c.id = s.change_id
      WHERE s.subject_type = 'credential' AND s.subject_id = ? AND action IN ('credential.disconnect','credential.force_disconnect','credential.cleanup','credential.cleanup_retry')
        AND json_extract(meta,'$.capability_source') = ?
      ORDER BY c.at DESC, c.rowid DESC LIMIT 1
    `).bind(credentialId, source).first<{outcome: string | null}>() : null
  ]);
  const defaults = defaultRows
    .filter((row) => row.credential_id === credentialId)
    .map((row) => row.surface_grant);
  const xai = source === "grok" && (defaults.includes("surface:xai") || liveKeys.some((key) => key.surface_grant === "surface:xai"));
  return {
    credential_id: credentialId,
    capability_source: source,
    status: credential.status,
    live_keys: liveKeys,
    default_surfaces: defaults,
    compatible_replacements: replacements,
    ...(credential.status === "revoked" ? { token_cleanup: cleanup?.outcome === "cleared" || cleanup?.outcome === "failed" ? cleanup.outcome : "unknown" as const } : {}),
    provider_resources_not_migrated: PROVIDER_RESOURCE_BOUNDARY,
    ...(xai ? { shared_provider_authority: XAI_SHARED_PROVIDER_AUTHORITY } : {})
  };
}

/** A migration refused because of some of the selected items, which it names. */
export class MigrationRefused extends HttpError {
  constructor(refusal: HttpError, readonly keys: readonly BoundKey[], readonly defaults: readonly SurfaceGrant[] = []) {
    super(refusal.status, refusal.message, refusal.type, refusal.code);
  }
}

/** The selected keys that meet `condition` on the key `ak` of the account `u`. */
async function selectedKeys(env: Env, ids: readonly string[], condition: string, value: string): Promise<BoundKey[]> {
  return (await env.DB.prepare(`SELECT ak.name, u.account_kind, u.email, u.display_name FROM api_keys ak JOIN users u ON u.id = ak.user_id
    WHERE ak.id IN (SELECT value FROM json_each(?1)) AND ${condition} ORDER BY ak.name, ak.id`)
    .bind(JSON.stringify(ids), value).all<BoundKey>()).results;
}

export async function migrateCredentialBindings(
  env: Env,
  actor: Actor,
  input: {
    capability_source: CapabilitySource;
    credential_id: string;
    replacement_credential_id: string;
    key_ids: readonly string[];
    default_surfaces: readonly SurfaceGrant[];
  },
  now = new Date()
): Promise<{ migrated_bindings: number; migrated_defaults: number }> {
  if (input.key_ids.length === 0 && input.default_surfaces.length === 0) {
    throw new HttpError(400, "Name the bindings or defaults to move.", "invalid_request_error", "retirement_target_required");
  }
  await requireSharedCredential(env, input.capability_source, input.credential_id);
  await assertReplacement(env, input.capability_source, input.replacement_credential_id);
  const at = nowIso(now);
  if (input.credential_id === input.replacement_credential_id) {
    throw new HttpError(409, "Select a different replacement connection.", "invalid_request_error", "retirement_unchanged");
  }

  // Freeze the complete selection before the first write. An old form must
  // not retire a connection or partially migrate other rows if one key/default
  // has since moved. Each subsequent write follows a successful audit insert.
  const selected = `SELECT 1 WHERE
    EXISTS (SELECT 1 FROM credentials WHERE id = ? AND ${usableCredentialSql(input.capability_source)})
    AND EXISTS (SELECT 1 FROM credentials WHERE id = ? AND ${sharedCredentialSql(input.capability_source)} AND ${CREDENTIAL_CONNECTED_SQL})
    AND ${currentAdminSql()}
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?) k WHERE NOT EXISTS (
        SELECT 1 ${LIVE_BINDING_ROWS_SQL} AND ak.id = k.value
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM json_each(?) d WHERE NOT EXISTS (
        SELECT 1 FROM organization_surface_credential_defaults
        WHERE credential_id = ? AND surface_grant = d.value
      )
    )`;
  const selectedValues = [input.replacement_credential_id, input.credential_id, ...currentAdminBindings(env, actor),
    JSON.stringify(input.key_ids), input.credential_id, JSON.stringify(input.default_surfaces), input.credential_id];
  const meta = {capability_source: input.capability_source, replacement_credential_id: input.replacement_credential_id};
  const pair: Subject[] = [["credential", input.credential_id], ["credential", input.replacement_credential_id]];
  // A move names both connections and every key or service default it moved.
  const moved = (ids: readonly string[], idColumn: "api_key_id" | "surface_grant"): Subject[] => [
    ...pair, ...ids.map(id => idColumn === "api_key_id" ? ["api_key", id] as const : ["policy", credentialDefaultPolicy(id)] as const)
  ];
  const statements: D1PreparedStatement[] = [];
  const queueMove = (
    targetTable: "api_key_surface_credentials" | "organization_surface_credential_defaults",
    idColumn: "api_key_id" | "surface_grant",
    ids: readonly string[],
    action: string
  ) => {
    if (!ids.length) return null;
    const first = statements.length === 0;
    const index = statements.length;
    statements.push(env.DB.prepare(`${first ? `WITH selection AS MATERIALIZED (${selected})` : ""}
      UPDATE ${targetTable} SET credential_id = ?, updated_at = ?
      WHERE credential_id = ? AND ${idColumn} IN (SELECT value FROM json_each(?))
        AND ${first ? "EXISTS (SELECT 1 FROM selection)" : "changes() = 1"}`)
      .bind(...(first ? selectedValues : []), input.replacement_credential_id, at, input.credential_id, JSON.stringify(ids)));
    statements.push(auditStatement(env, actor, {action, subjects: moved(ids, idColumn), meta}, at, {whenChanged: "any", recordChanged: true}));
    return index;
  };
  const bindingsIndex = queueMove("api_key_surface_credentials", "api_key_id", input.key_ids, "credential.migrate_bindings");
  const defaultsIndex = queueMove("organization_surface_credential_defaults", "surface_grant", input.default_surfaces, "credential.migrate_defaults");
  statements.push(env.DB.prepare(`${statusSql(input.capability_source, "retiring")} AND changes() = 1`).bind(at, input.credential_id));
  statements.push(auditStatement(env, actor, {action: "credential.retire", subjects: pair, meta}, at, {whenChanged: "any"}));
  const results = await env.DB.batch(statements).catch(async error => {
    const refusal = bindingTriggerError(error);
    if (!(refusal instanceof HttpError) || refusal.code !== "xai_access_denied") throw refusal;
    throw new MigrationRefused(refusal, await selectedKeys(env, input.key_ids, `NOT ${xaiGrantedSql("ak.user_id", "?2")}
      AND EXISTS (SELECT 1 FROM api_key_surface_credentials b WHERE b.api_key_id = ak.id AND b.surface_grant = '${XAI_SURFACE}')`, input.replacement_credential_id));
  });
  const migratedBindings = bindingsIndex === null ? 0 : d1ChangeCount(results[bindingsIndex]);
  const migratedDefaults = defaultsIndex === null ? 0 : d1ChangeCount(results[defaultsIndex]);
  if (migratedBindings + migratedDefaults === 0) {
    await assertCurrentAdmin(env, actor);
    const refusal = new HttpError(409, "The selected bindings or defaults changed. Read current assignments before retrying.", "invalid_request_error", "retirement_unchanged");
    const [keys, defaults] = await Promise.all([
      selectedKeys(env, input.key_ids, "NOT (ak.status = 'active' AND EXISTS (SELECT 1 FROM api_key_surface_credentials b WHERE b.api_key_id = ak.id AND b.credential_id = ?2))", input.credential_id),
      readDefaultRows(env)
    ]);
    throw new MigrationRefused(refusal, keys, input.default_surfaces.filter(surface =>
      !defaults.some(row => row.surface_grant === surface && row.credential_id === input.credential_id)));
  }
  return { migrated_bindings: migratedBindings, migrated_defaults: migratedDefaults };
}

function disconnectBlocked(): HttpError {
  return new HttpError(409, "Disconnect is blocked while live keys still use this credential.", "invalid_request_error", "credential_disconnect_blocked");
}

export async function disconnectCredential(
  env: Env,
  actor: Actor,
  /** `never_authorized`: only a connection still waiting for its first authorization, which has never served a key. */
  input: { capability_source: CapabilitySource; credential_id: string; force?: boolean; never_authorized?: boolean },
  cleanup: () => Promise<void>,
  now = new Date()
): Promise<{ completion: "complete" | "partial"; d1_status: "revoked"; token_cleanup: "cleared" | "failed"; recovery?: "retry_cleanup"; live_bindings: number }> {
  if (input.force && actor.actorKind !== "admin_secret") {
    throw adminAuthRequired();
  }
  await requireSharedCredential(env, input.capability_source, input.credential_id);
  const live = await liveBindings(env, input.credential_id);
  if (!input.force && live.length > 0) {
    throw disconnectBlocked();
  }
  const at = nowIso(now);
  const bindingGuard = `${input.never_authorized ? "AND status = 'pending_credential'" : ""} ${input.force ? "" : `AND NOT EXISTS (SELECT 1 ${LIVE_BINDING_ROWS_SQL})`}`;
  const changedStatus = await audited(env, actor, {
    statement: (authority) => `${statusSql(input.capability_source, "revoked")} ${bindingGuard} AND ${authority}`,
    bindings: [at, input.credential_id, ...(input.force ? [] : [input.credential_id])],
    action: input.force ? "credential.force_disconnect" : "credential.disconnect",
    subjects: [["credential", input.credential_id]],
    meta: {
      capability_source: input.capability_source,
      live_bindings: live.length,
      force: input.force === true
    }
  }, at);
  if (!changedStatus) {
    const credential = await requireSharedCredential(env, input.capability_source, input.credential_id);
    if (credential.status !== "revoked") {
      if (!input.force && (await liveBindings(env, input.credential_id)).length > 0) {
        throw disconnectBlocked();
      }
      throw new HttpError(409, "The credential was not disconnected.", "invalid_request_error", "credential_disconnect_rejected");
    }
  }
  await assertCurrentAdmin(env, actor);
  const outcome = await recordCredentialCleanup(env, actor, input, cleanup, at, "credential.cleanup");
  return { ...outcome, d1_status: "revoked", live_bindings: live.length,
    ...(outcome.token_cleanup === "failed" ? { recovery: "retry_cleanup" as const } : {}) };
}

export async function retryCredentialCleanup(
  env: Env,
  actor: Actor,
  input: { capability_source: CapabilitySource; credential_id: string },
  cleanup: () => Promise<void>,
  now = new Date()
): Promise<{ completion: "complete" | "partial"; d1_status: string; token_cleanup: "cleared" | "failed" }> {
  const credential = await requireSharedCredential(env, input.capability_source, input.credential_id);
  if (credential.status !== "revoked") {
    throw new HttpError(409, "Cleanup can only continue a credential that is already disconnected.", "invalid_request_error", "credential_cleanup_not_ready");
  }
  const at = nowIso(now);
  // TokenAuthority is a separate store: authorize immediately before starting
  // cleanup and record its actual outcome, without claiming a cross-store batch.
  await assertCurrentAdmin(env, actor);
  const outcome = await recordCredentialCleanup(env, actor, input, cleanup, at, "credential.cleanup_retry");
  const after = outcome.completion === "complete" ? await requireSharedCredential(env, input.capability_source, input.credential_id) : credential;
  return { ...outcome, d1_status: after.status };
}

export function defaultCredentialProbe(env: Env): UsabilityProbe {
  return async (_source, credentialId) => {
    readTokenResult(await tokenAuthority(env, credentialId).fresh());
  };
}

type UsabilityProbe = (source: CapabilitySource, credentialId: string) => Promise<void>;

interface DefaultRow {
  surface_grant: SurfaceGrant;
  credential_id: string;
  status: string;
  kind: string;
  capability_source: string;
  admission_state: "enabled" | "paused";
}

/** The stored default credential of each configured surface, without usability. */
export async function listCredentialDefaults(env: Env): Promise<Array<{surface_grant: string; credential_id: string}>> {
  return (await readDefaultRows(env)).map(({surface_grant, credential_id}) => ({surface_grant, credential_id}));
}

async function readDefaultRows(env: Env): Promise<DefaultRow[]> {
  const result = await env.DB.prepare(
    `SELECT d.surface_grant, d.credential_id, c.status, c.kind, c.capability_source, c.admission_state
     FROM organization_surface_credential_defaults AS d
     JOIN credentials AS c ON c.id = d.credential_id`
  ).all<DefaultRow>();
  return result.results ?? [];
}

async function rowUsable(row: DefaultRow, probe: UsabilityProbe): Promise<boolean> {
  const source = surfaceSource(row.surface_grant);
  if (!credentialUsableAs(source, row)) return false;
  try {
    await probe(source, row.credential_id);
    return true;
  } catch {
    return false;
  }
}

/** The provider that serves a surface. */
function statusSql(source: CapabilitySource, status: "retiring" | "revoked"): string {
  return `UPDATE credentials
    SET status = '${status}', updated_at = ?
    WHERE id = ? AND ${sharedCredentialSql(source)} AND ${status === "retiring" ? ADMINISTRATIVE_TERMINAL_SQL : CREDENTIAL_CONNECTED_SQL}`;
}

async function requireSharedCredential(env: Env, source: CapabilitySource, credentialId: string): Promise<{ id: string; status: string }> {
  const row = await env.DB.prepare(`SELECT id, status FROM credentials WHERE id = ? AND ${sharedCredentialSql(source)}`).bind(credentialId).first<{ id: string; status: string }>();
  if (!row) throw credentialNotFound();
  return row;
}

async function assertReplacement(env: Env, source: CapabilitySource, credentialId: string): Promise<void> {
  await requireSharedCredential(env, source, credentialId);
  const row = await env.DB.prepare(`SELECT id FROM credentials WHERE id = ? AND ${usableCredentialSql(source)}`)
    .bind(credentialId).first();
  if (!row) {
    throw new HttpError(409, "The replacement credential is not usable.", "invalid_request_error", "credential_replacement_unusable");
  }
}

async function compatibleReplacements(env: Env, source: CapabilitySource, credentialId: string): Promise<Array<{ id: string; label: string }>> {
  const sql = `SELECT id, label FROM credentials
       WHERE id <> ? AND ${usableCredentialSql(source)}
       ORDER BY id`;
  const result = await env.DB.prepare(sql).bind(credentialId).all<{ id: string; label: string }>();
  return result.results ?? [];
}

const LIVE_BINDING_ROWS_SQL = `FROM api_key_surface_credentials AS b
     JOIN api_keys AS ak ON ak.id = b.api_key_id
     JOIN users AS u ON u.id = ak.user_id
     WHERE ak.status = 'active' AND b.credential_id = ?`;

async function liveBindings(env: Env, credentialId: string): Promise<RetirementPreview["live_keys"]> {
  const result = await env.DB.prepare(
    `SELECT ak.id, ak.name, ak.key_prefix, ak.family_id, b.surface_grant, u.account_kind, u.email, u.display_name
     ${LIVE_BINDING_ROWS_SQL}
     ORDER BY ak.id, b.surface_grant`
  ).bind(credentialId).all<RetirementPreview["live_keys"][number]>();
  return result.results ?? [];
}

async function audited(
  env: Env,
  actor: Actor,
  input: { statement: (authority: string) => string; bindings: unknown[]; action: string; subjects: readonly Subject[]; meta: Record<string, string | number | boolean | null> },
  at: string
): Promise<boolean> {
  const results = await env.DB.batch([
    env.DB.prepare(input.statement(currentAdminSql())).bind(...input.bindings, ...currentAdminBindings(env, actor)),
    auditStatement(env, actor, input, at, {whenChanged: "any"})
  ]);
  const committed = changeRecorded(results[1]);
  if (!committed) await assertCurrentAdmin(env, actor);
  return committed;
}

function auditStatement(
  env: Env,
  actor: Actor,
  input: { action: string; subjects: readonly Subject[]; meta: Record<string, string | number | boolean | null>; result?: "ok" | "error" },
  at: string,
  gate?: ChangeGate
): D1PreparedStatement {
  return changeStatement(env, actor, {
    action: input.action, subjects: input.subjects, meta: input.meta, result: input.result
  }, at, gate);
}

async function recordCredentialCleanup(
  env: Env, actor: Actor, input: { capability_source: CapabilitySource; credential_id: string },
  cleanup: () => Promise<void>, at: string, action: "credential.cleanup" | "credential.cleanup_retry"
) {
  let cleared = true;
  try {
    await cleanup();
  } catch {
    cleared = false;
  }
  const token_cleanup = cleared ? "cleared" as const : "failed" as const;
  await auditStatement(env, actor, { action, subjects: [["credential", input.credential_id]],
    result: cleared ? "ok" : "error", meta: { capability_source: input.capability_source, token_cleanup } }, at).run();
  return { completion: cleared ? "complete" as const : "partial" as const, token_cleanup };
}
