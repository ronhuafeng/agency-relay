import { selectableCredentialSql, sharedCredentialSql, surfaceSource, usableCredentialSql } from "./credential-policy";
import { CODEX_OAUTH } from "./oauth";
import { personalCodexUnavailable, personalCodexUsableSql } from "./personal-codex-eligibility";
import { mapXaiBindingError, xaiAccessDenied } from "./xai-access";
import { d1ChangeCount } from "../records";
import { operatorAuditStatement } from "./audit";
import { generateId, nowIso } from "../crypto";
import { HttpError, userInactive } from "../errors";
import { sqlSurfaceEntitled, assertIssuanceEntitlement } from "./credits";
import { keyIsLive } from "./key-state";
import { keyActorAuthority, assertKeyActorAuthority } from "./key-authority";
import type { ApiKeyRow } from "./types";
import { PROVIDER_RELAY_PROFILES } from "../plans/execution-plans";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql, type Actor } from "./actor";

export interface ApiKeySurfaceCredentialRow {
  api_key_id: string;
  surface_grant: string;
  credential_id: string;
  created_at: string;
  updated_at: string;
}

export const API_KEY_SURFACE_CREDENTIAL_COLUMNS = "api_key_id, surface_grant, credential_id, created_at, updated_at";

export type SurfaceCredentialSelection =
  | { surface_grant: "surface:codex"; credential_id: string }
  | {
      surface_grant: "surface:grok" | "surface:xai";
      credential_id: string;
    };

export async function insertBoundApiKey(
  env: Env,
  input: {
    user_id: string;
    key_id?: string;
    actor: Actor;
    key_prefix: string;
    key_hash: string;
    scopes: string[];
    expires_at: string;
    name?: string | null;
    family_id?: string;
    selections?: readonly SurfaceCredentialSelection[];
    personal_codex_id?: string;
    copy_bindings_from_api_key_id?: string;
    audit: (keyId: string) => D1PreparedStatement;
  },
  now = new Date()
): Promise<ApiKeyRow> {
  const personalOwner = interactiveOwner(input.actor, input.user_id);
  const personal = input.personal_codex_id;
  if (personal !== undefined && (!personalOwner || input.copy_bindings_from_api_key_id
    || !input.scopes.includes("surface:codex")
    || !input.selections?.some(s => s.surface_grant === "surface:codex" && s.credential_id === personal))) {
    throw personalCodexUnavailable();
  }
  // A key's grants are its binding rows: a new key binds every grant it is issued with.
  if (input.copy_bindings_from_api_key_id === undefined) assertCompleteCredentialSelections(input.scopes, input.selections ?? []);
  for (const selection of input.selections ?? []) {
    if (personal !== undefined && selection.surface_grant === "surface:codex" && selection.credential_id === personal) continue;
    await assertCredentialCompatible(
      env,
      selection.surface_grant,
      selection.credential_id
    );
  }
  const timestamp = nowIso(now);
  const row: ApiKeyRow = {
    id: input.key_id ?? generateId("key"),
    user_id: input.user_id,
    key_prefix: input.key_prefix,
    key_hash: input.key_hash,
    status: "active",
    scopes: [...input.scopes].sort(),
    name: input.name ?? null,
    family_id: "",
    expires_at: input.expires_at,
    last_used_at: null,
    created_at: timestamp,
    revoked_at: null
  };
  row.family_id = input.family_id || `family:${row.id}`;
  const grants = JSON.stringify(row.scopes);
  const snapshot = await liveKeySnapshot(env, row.user_id, now);
  const copySource = input.copy_bindings_from_api_key_id;
  const client = personal !== undefined || copySource ? CODEX_OAUTH.clientId : null;
  const sharedCodex = personal === undefined && !copySource
    ? input.selections?.find(s => s.surface_grant === "surface:codex")?.credential_id : undefined;
  // A shared selection is never upgraded to personal authority, even if the
  // row for the observed ID changes between preflight and the write.
  const selectedCodexGuard = personal !== undefined ? personalCodexUsableSql("?", "?", "?")
    : sharedCodex !== undefined ? `EXISTS (SELECT 1 FROM credentials WHERE id=? AND ${sharedCredentialSql("chatgpt")})` : "1";
  const copyGuard = copySource ? copiedBindingsUsableSql() : "1";
  const authority = keyActorAuthority(env, input.actor, row.user_id);
  const insert = env.DB.prepare(
      `INSERT INTO api_keys
         (id, user_id, key_prefix, key_hash, name, family_id, expires_at,
          last_used_at, created_at, revoked_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL
       WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND status = 'active')
         AND ${authority.sql}
         AND (? IS NULL OR EXISTS (
           SELECT 1 FROM api_keys AS source
           WHERE source.id = ? AND source.user_id = ? AND source.status = 'active'
         ))
         AND ${selectedCodexGuard}
         AND ${copyGuard}
         AND EXISTS (
           SELECT 1 FROM (SELECT ? AS payload) AS observed
           WHERE NOT EXISTS (
             SELECT 1 FROM api_keys AS current
             WHERE current.user_id = ? AND current.status = 'active'
               AND NOT EXISTS (
                 SELECT 1 FROM json_each(observed.payload) AS captured
                 WHERE json_extract(captured.value, '$.id') = current.id
                   AND json_extract(captured.value, '$.family_id') IS current.family_id
                   AND json_extract(captured.value, '$.expires_at') IS current.expires_at
               )
           )
           AND NOT EXISTS (
             SELECT 1 FROM json_each(observed.payload) AS captured
             WHERE NOT EXISTS (
               SELECT 1 FROM api_keys AS current
               WHERE current.user_id = ? AND current.status = 'active'
                 AND current.id = json_extract(captured.value, '$.id')
             )
           )
           AND (
             EXISTS (SELECT 1 FROM json_each(observed.payload) AS captured
               WHERE json_extract(captured.value, '$.live') = 1
                 AND json_extract(captured.value, '$.family_id') = ?)
             OR (SELECT COUNT(DISTINCT json_extract(captured.value, '$.family_id'))
                 FROM json_each(observed.payload) AS captured
                 WHERE json_extract(captured.value, '$.live') = 1) < ${KEY_FAMILY_CAP}
           )
           AND (SELECT COUNT(*) FROM json_each(observed.payload) AS captured
                WHERE json_extract(captured.value, '$.live') = 1
                  AND json_extract(captured.value, '$.family_id') = ?) < ${FAMILY_LIVE_SECRET_CAP}
         )
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?) AS surface
           WHERE NOT ${sqlSurfaceEntitled("surface.value")}
         )`
    ).bind(
      row.id, row.user_id, row.key_prefix, row.key_hash, row.name ?? null,
      row.family_id, row.expires_at, row.created_at,
      row.user_id,
      ...authority.values,
      input.copy_bindings_from_api_key_id ?? null, input.copy_bindings_from_api_key_id ?? null, row.user_id,
      ...(personal !== undefined ? [personal, personalOwner, client] : sharedCodex !== undefined ? [sharedCodex] : []),
      ...(copySource ? copiedBindingsValues(copySource, grants, personalOwner) : []),
      JSON.stringify(snapshot), row.user_id, row.user_id, row.family_id, row.family_id,
      grants, row.user_id
    );
  const statements: D1PreparedStatement[] = [insert, input.audit(row.id)];

  if (input.copy_bindings_from_api_key_id) {
    statements.push(env.DB.prepare(
      `INSERT INTO api_key_surface_credentials
         (api_key_id, surface_grant, credential_id, created_at, updated_at)
       SELECT ?, surface_grant, credential_id, ?, ?
       FROM api_key_surface_credentials
       WHERE api_key_id = ? AND surface_grant IN (SELECT value FROM json_each(?))
         AND changes() = 1`
    ).bind(row.id, timestamp, timestamp, input.copy_bindings_from_api_key_id, grants));
  } else {
    for (const selection of input.selections ?? []) {
      statements.push(env.DB.prepare(
        `INSERT INTO api_key_surface_credentials
           (api_key_id, surface_grant, credential_id, created_at, updated_at)
         SELECT ?, ?, ?, ?, ? WHERE changes() = 1`
      ).bind(
        row.id,
        selection.surface_grant,
        selection.credential_id,
        timestamp,
        timestamp
      ));
    }
  }
  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch (error) {
    if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
      await assertKeyActorAuthority(env, input.actor, row.user_id);
      throw await explainIssueRejection(env, row, input.actor, input.copy_bindings_from_api_key_id, personal);
    }
    throw mapKeyWriteError(error);
  }
  if (d1ChangeCount(results[0]) !== 1) {
    await assertKeyActorAuthority(env, input.actor, row.user_id);
    throw await explainIssueRejection(env, row, input.actor, input.copy_bindings_from_api_key_id, personal);
  }
  return row;
}

/** Exactly one credential selection for every grant, and none for another surface. */
export function assertCompleteCredentialSelections(
  grants: readonly string[],
  selections: readonly SurfaceCredentialSelection[]
): void {
  const selected = selections.map((selection) => selection.surface_grant);
  const unique = new Set<string>(selected);
  if (unique.size !== selected.length
    || selected.length !== grants.length
    || grants.some((grant) => !unique.has(grant))) {
    throw new HttpError(
      400,
      "Provide exactly one credential binding for every Surface Grant",
      "invalid_request_error",
      "invalid_credential_bindings"
    );
  }
}

/** The surfaces a Grok credential serves, as an SQL list. */
const GROK_SERVED_SURFACES_SQL = Object.values(PROVIDER_RELAY_PROFILES)
  .filter(profile => profile.credentialSlot === "grok").map(profile => `'${profile.surfaceGrant}'`).join(",");

/** A replacement copies its source's surface set exactly: the source still holds every
 * requested surface, each through a current, compatible and usable binding, and no
 * other. A key's surfaces are its binding rows, so a source whose bindings changed
 * after the read is rejected rather than issuing a different key. */
function copiedBindingsUsableSql(): string {
  return `json_array_length(?) > 0
  AND NOT EXISTS (
    SELECT 1 FROM api_key_surface_credentials AS held
    WHERE held.api_key_id = ? AND held.surface_grant NOT IN (SELECT value FROM json_each(?))
  )
  AND NOT EXISTS (
    SELECT 1 FROM json_each(?) AS required_surface
    WHERE NOT EXISTS (
      SELECT 1 FROM api_key_surface_credentials AS binding
      WHERE binding.api_key_id = ? AND binding.surface_grant = required_surface.value
        AND ((required_surface.value = 'surface:codex' AND EXISTS (
          SELECT 1 FROM credentials AS credential WHERE credential.id = binding.credential_id
            AND ${usableCredentialSql("chatgpt", "credential")}
        )) OR (required_surface.value = 'surface:codex' AND ${personalCodexUsableSql("binding.credential_id", "?", "?")})
        OR (required_surface.value IN (${GROK_SERVED_SURFACES_SQL}) AND EXISTS (
          SELECT 1 FROM credentials AS credential WHERE credential.id = binding.credential_id
            AND ${usableCredentialSql("grok", "credential")}
        )))
    )
  )`;
}

// The ordinary key-authority guard separately verifies the exact actor's email,
// session epoch and current active status at the same committing boundary.
function interactiveOwner(actor: Actor, ownerId: string): string | null {
  return actor.actorKind === "console" && actor.userId === ownerId && actor.delegatedServiceId === undefined
    && Number.isSafeInteger(actor.sessionEpoch) ? ownerId : null;
}

export async function assertCopiedBindingsUsable(env: Env, sourceId: string, scopes: readonly string[], actor: Actor, ownerId: string): Promise<void> {
  const result = await env.DB.prepare(`SELECT ${copiedBindingsUsableSql()} AS allowed`)
    .bind(...copiedBindingsValues(sourceId, JSON.stringify(scopes), interactiveOwner(actor, ownerId))).first<{allowed: number}>();
  if (result?.allowed !== 1) throw replacementBindingsUnavailable();
}

function copiedBindingsValues(sourceId: string, grants: string, owner: string | null): unknown[] {
  return [grants, sourceId, grants, grants, sourceId, owner, CODEX_OAUTH.clientId];
}

export function replacementBindingsUnavailable(): HttpError {
  return new HttpError(409, "The source key needs complete, compatible and usable credential bindings.", "invalid_request_error", "replacement_bindings_unavailable");
}

/** An owner holds at most this many key families with a live secret. */
export const KEY_FAMILY_CAP = 5;
/** A family holds at most this many live secrets: the key and its pending replacement. */
export const FAMILY_LIVE_SECRET_CAP = 2;

/** The capacity rule that refuses one more live secret in `familyId` (null: a new
 * key, which starts its own family), given the family of every live key the owner
 * holds. The issuance statement above enforces the same limits atomically; this
 * explains or previews its decision. */
export function keyCapacityBlocker(liveFamilies: readonly string[], familyId: string | null): "key_family_overlap" | "key_family_cap" | null {
  const sameFamily = familyId === null ? 0 : liveFamilies.filter(id => id === familyId).length;
  if (sameFamily >= FAMILY_LIVE_SECRET_CAP) return "key_family_overlap";
  if (sameFamily === 0 && new Set(liveFamilies).size >= KEY_FAMILY_CAP) return "key_family_cap";
  return null;
}

interface KeyCapacityRow { id: string; family_id: string; expires_at: string }
/** Use the authentication parser, not SQLite's narrower date parser. No secrets. */
async function liveKeySnapshot(env: Env, userId: string, now: Date): Promise<Array<KeyCapacityRow & {live: boolean}>> {
  const rows = await env.DB.prepare("SELECT id, family_id, expires_at FROM api_keys WHERE user_id = ? AND status = 'active'")
    .bind(userId).all<KeyCapacityRow>();
  return (rows.results ?? []).map(row => ({...row, live: keyIsLive({status: "active", expires_at: row.expires_at}, now.getTime())}));
}

async function explainIssueRejection(env: Env, row: ApiKeyRow, actor: Actor, sourceId?: string, personal?: string): Promise<Error> {
  if (personal !== undefined) {
    const grant = await env.DB.prepare(`SELECT ${personalCodexUsableSql("?", "?", "?")} AS allowed`)
      .bind(personal, interactiveOwner(actor, row.user_id), CODEX_OAUTH.clientId).first<{allowed: number}>();
    if (grant?.allowed !== 1) return personalCodexUnavailable();
  }
  const user = await env.DB.prepare("SELECT status FROM users WHERE id = ?").bind(row.user_id).first<{ status: string }>();
  if (!user || user.status !== "active") {
    return userInactive();
  }
  if (sourceId) {
    const source = await env.DB.prepare("SELECT user_id, status FROM api_keys WHERE id = ?").bind(sourceId).first<{ user_id: string; status: string }>();
    if (!source || source.user_id !== row.user_id || source.status !== "active") {
      return new HttpError(409, "The source key is no longer active.", "invalid_request_error", "key_not_active");
    }
    try { await assertCopiedBindingsUsable(env, sourceId, row.scopes, actor, row.user_id); }
    catch (error) { return error instanceof Error ? error : new Error("Replacement bindings unavailable"); }
  }
  const live = (await liveKeySnapshot(env, row.user_id, new Date(row.created_at))).filter(key => key.live);
  const blocker = keyCapacityBlocker(live.map(key => key.family_id), row.family_id ?? null);
  if (blocker === "key_family_overlap") {
    return new HttpError(409, "Finish or cancel the current replacement before starting another.", "invalid_request_error", "key_family_overlap");
  }
  if (blocker === "key_family_cap") {
    return new HttpError(409, "This credential already has five live key families.", "invalid_request_error", "key_family_cap");
  }
  try { await assertIssuanceEntitlement(env, row.user_id, row.scopes, new Date(row.created_at)); }
  catch (error) { return error instanceof Error ? error : new Error("Issuance entitlement unavailable"); }
  return new HttpError(409, "Key inventory changed. Read current keys before submitting again.", "invalid_request_error", "key_inventory_changed");
}

export function mapKeyWriteError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error("Key write failed");
  const message = error.message;
  if (message.includes("personal_codex_unavailable")) return personalCodexUnavailable();
  if (message.includes("xai_access_denied")) return xaiAccessDenied();
  if (message.includes("credential_not_selectable")) {
    return new HttpError(409, "That credential can no longer be selected.", "invalid_request_error", "credential_not_selectable");
  }
  return error;
}

export async function getApiKeySurfaceCredential(
  env: Env,
  apiKeyId: string,
  surfaceGrant: string
): Promise<ApiKeySurfaceCredentialRow | null> {
  return env.DB.prepare(
    `SELECT ${API_KEY_SURFACE_CREDENTIAL_COLUMNS}
     FROM api_key_surface_credentials
     WHERE api_key_id = ? AND surface_grant = ?
     LIMIT 1`
  ).bind(apiKeyId, surfaceGrant).first<ApiKeySurfaceCredentialRow>();
}

export async function listApiKeySurfaceCredentials(
  env: Env,
  apiKeyId?: string
): Promise<ApiKeySurfaceCredentialRow[]> {
  // This is an organization operator inventory. Personal connections are read
  // through the owner namespace, not this inventory or the operator's key view.
  const sql = `SELECT ${API_KEY_SURFACE_CREDENTIAL_COLUMNS} FROM api_key_surface_credentials b
    WHERE NOT EXISTS (SELECT 1 FROM credentials a WHERE a.id=b.credential_id AND a.kind='personal')`;
  const statement = apiKeyId ? env.DB.prepare(`${sql} AND b.api_key_id=? ORDER BY surface_grant`).bind(apiKeyId)
    : env.DB.prepare(`${sql} ORDER BY api_key_id, surface_grant`);
  const result = await statement.all<ApiKeySurfaceCredentialRow>();
  return result.results ?? [];
}

export async function replaceApiKeySurfaceCredential(
  env: Env,
  input: {
    api_key_id: string;
    surface_grant: SurfaceCredentialSelection["surface_grant"];
    credential_id: string;
  },
  actor: Actor,
  now = new Date()
): Promise<ApiKeySurfaceCredentialRow> {
  await assertCredentialCompatible(env, input.surface_grant, input.credential_id);
  const timestamp = nowIso(now);
  const credential = `EXISTS (SELECT 1 FROM credentials WHERE id = ? AND ${selectableCredentialSql(surfaceSource(input.surface_grant))})`;
  const authority = currentAdminBindings(env, actor);
  // The key holds the grant only if it has this binding row; a rebinding never adds a grant.
  const results = await env.DB.batch([env.DB.prepare(
    `UPDATE api_key_surface_credentials SET credential_id = ?, updated_at = ?
     WHERE api_key_id = ? AND surface_grant = ?
       AND EXISTS (SELECT 1 FROM api_keys AS k WHERE k.id = api_key_surface_credentials.api_key_id AND k.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM credentials AS ca
                       WHERE ca.id = api_key_surface_credentials.credential_id AND ca.kind = 'personal')
       AND ${credential} AND ${currentAdminSql()}`
  ).bind(
    input.credential_id,
    timestamp,
    input.api_key_id,
    input.surface_grant,
    input.credential_id,
    ...authority
  ), operatorAuditStatement(env, actor, {
    action: "key.credential_binding.set",
    targetType: "api_key_surface_credential",
    targetId: `${input.api_key_id}:${input.surface_grant}`,
    meta: {api_key_id: input.api_key_id, surface_grant: input.surface_grant, credential_id: input.credential_id}
  }, timestamp, {whenChanged: 1})]).catch(error => { throw mapXaiBindingError(error); });
  if (d1ChangeCount(results[0]) !== 1) {
    await assertCurrentAdmin(env, actor);
    throw new HttpError(409, "The key or credential changed. Read its current state before changing a binding.", "invalid_request_error", "credential_binding_changed");
  }
  const row = await getApiKeySurfaceCredential(env, input.api_key_id, input.surface_grant);
  if (!row) {
    throw new HttpError(500, "Credential binding was not persisted", "server_error", "credential_binding_failed");
  }
  return row;
}

export async function assertCredentialCompatible(
  env: Env,
  surfaceGrant: SurfaceCredentialSelection["surface_grant"],
  credentialId: string
): Promise<void> {
  const source = surfaceSource(surfaceGrant);
  const row = await env.DB.prepare(`SELECT id FROM credentials WHERE id = ? AND ${selectableCredentialSql(source)} LIMIT 1`)
    .bind(credentialId).first();
  if (!row) {
    throw new HttpError(400, `${source === "chatgpt" ? "ChatGPT" : "Grok"} credential is incompatible`, "invalid_request_error", "invalid_credential");
  }
}
