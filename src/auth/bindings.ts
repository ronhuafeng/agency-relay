import { sharedCredentialSql, surfaceSource, usableCredentialSql } from "./credential-policy";
import { personalCodexUnavailable, personalCodexUsableSql } from "./personal-codex-eligibility";
import { xaiAccessDenied } from "./xai-access";
import { d1ChangeCount } from "../records";
import { changeStatement } from "./changes";
import { generateId, nowIso } from "../crypto";
import { HttpError, keyNotFound, userInactive, userNotFound } from "../errors";
import { getApiKeyById } from "./access-store";
import { sqlSurfaceEntitled, assertIssuanceEntitlement } from "./credits";
import { keyActorAuthority, assertKeyActorAuthority } from "./key-authority";
import type { ApiKeyRow } from "./types";
import { liveKeySql } from "./key-state";
import { PROVIDER_RELAY_PROFILES, type SurfaceGrant } from "../plans/execution-plans";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql, type Actor } from "./actor";

export interface ApiKeySurfaceCredentialRow {
  api_key_id: string;
  surface_grant: string;
  credential_id: string;
  created_at: string;
  updated_at: string;
}

export const API_KEY_SURFACE_CREDENTIAL_COLUMNS = "api_key_id, surface_grant, credential_id, created_at, updated_at";

export interface SurfaceCredentialSelection {
  surface_grant: SurfaceGrant;
  credential_id: string;
}

export async function insertBoundApiKey(
  env: Env,
  input: {
    user_id: string;
    key_id?: string;
    actor: Actor;
    key_prefix: string;
    key_hash: string;
    grants: string[];
    expires_at: string;
    name: string;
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
    || !input.grants.includes("surface:codex")
    || !input.selections?.some(s => s.surface_grant === "surface:codex" && s.credential_id === personal))) {
    throw personalCodexUnavailable();
  }
  // A key's grants are its binding rows: a new key binds every grant it is issued with.
  if (input.copy_bindings_from_api_key_id === undefined) assertCompleteCredentialSelections(input.grants, input.selections ?? []);
  const timestamp = nowIso(now);
  const row: ApiKeyRow = {
    id: input.key_id ?? generateId("key"),
    user_id: input.user_id,
    key_prefix: input.key_prefix,
    key_hash: input.key_hash,
    status: "active",
    grants: [...input.grants].sort(),
    name: input.name,
    family_id: "",
    expires_at: input.expires_at,
    last_used_at: null,
    created_at: timestamp,
    revoked_at: null
  };
  row.family_id = input.family_id || `family:${row.id}`;
  const grants = JSON.stringify(row.grants);
  const copySource = input.copy_bindings_from_api_key_id;
  const sharedCodex = personal === undefined && !copySource
    ? input.selections?.find(s => s.surface_grant === "surface:codex")?.credential_id : undefined;
  // A shared selection is never upgraded to personal authority, even if the
  // row for the observed ID changes between preflight and the write.
  const selectedCodexGuard = personal !== undefined ? personalCodexUsableSql("?", "?")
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
         AND ${liveCapacitySql()}
         AND NOT EXISTS (
           SELECT 1 FROM json_each(?) AS surface
           WHERE NOT ${sqlSurfaceEntitled("surface.value")}
         )`
    ).bind(
      row.id, row.user_id, row.key_prefix, row.key_hash, row.name,
      row.family_id, row.expires_at, row.created_at,
      row.user_id,
      ...authority.values,
      input.copy_bindings_from_api_key_id ?? null, input.copy_bindings_from_api_key_id ?? null, row.user_id,
      ...(personal !== undefined ? [personal, personalOwner] : sharedCodex !== undefined ? [sharedCodex] : []),
      ...(copySource ? copiedBindingsValues(copySource, grants, personalOwner) : []),
      ...liveCapacityValues(row.user_id, row.family_id, timestamp),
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
  const explain = async () => {
    await assertKeyActorAuthority(env, input.actor, row.user_id);
    return explainIssueRejection(env, row, input.actor, input.selections ?? [], input.copy_bindings_from_api_key_id, personal);
  };
  let results: D1Result[];
  try {
    results = await env.DB.batch(statements);
  } catch (error) {
    // A binding to a credential of another provider, or to none, fails its foreign key.
    if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) throw await explain();
    throw bindingTriggerError(error);
  }
  if (d1ChangeCount(results[0]) !== 1) throw await explain();
  return row;
}

/** Exactly one credential selection for every grant, and none for another surface. */
function assertCompleteCredentialSelections(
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
        )) OR (required_surface.value = 'surface:codex' AND ${personalCodexUsableSql("binding.credential_id", "?")})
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

export async function assertCopiedBindingsUsable(env: Env, sourceId: string, grants: readonly string[], actor: Actor, ownerId: string): Promise<void> {
  const result = await env.DB.prepare(`SELECT ${copiedBindingsUsableSql()} AS allowed`)
    .bind(...copiedBindingsValues(sourceId, JSON.stringify(grants), interactiveOwner(actor, ownerId))).first<{allowed: number}>();
  if (result?.allowed !== 1) throw replacementBindingsUnavailable();
}

function copiedBindingsValues(sourceId: string, grants: string, owner: string | null): unknown[] {
  return [grants, sourceId, grants, grants, sourceId, owner];
}

export function replacementBindingsUnavailable(): HttpError {
  return new HttpError(409, "The source key needs complete, compatible and usable credential bindings.", "invalid_request_error", "replacement_bindings_unavailable");
}

/** An owner holds at most this many key families with a live secret. */
export const KEY_FAMILY_CAP = 5;
/** A family holds at most this many live secrets: the key and its pending replacement. */
const FAMILY_LIVE_SECRET_CAP = 2;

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

/** The owner's live keys: binds the owner, then now. */
const LIVE_KEY_SQL = `user_id = ? AND ${liveKeySql("api_keys")}`;

/** The issuance statement's capacity condition: one more live secret in the family fits
 * both limits. Read in the committing statement, so concurrent issuance cannot exceed them. */
function liveCapacitySql(): string {
  return `(EXISTS (SELECT 1 FROM api_keys WHERE ${LIVE_KEY_SQL} AND family_id = ?)
      OR (SELECT COUNT(DISTINCT family_id) FROM api_keys WHERE ${LIVE_KEY_SQL}) < ${KEY_FAMILY_CAP})
    AND (SELECT COUNT(*) FROM api_keys WHERE ${LIVE_KEY_SQL} AND family_id = ?) < ${FAMILY_LIVE_SECRET_CAP}`;
}

function liveCapacityValues(userId: string, familyId: string, now: string): unknown[] {
  return [userId, now, familyId, userId, now, userId, now, familyId];
}

async function liveKeyFamilies(env: Env, userId: string, now: string): Promise<string[]> {
  const rows = await env.DB.prepare(`SELECT family_id FROM api_keys WHERE ${LIVE_KEY_SQL}`).bind(userId, now).all<{ family_id: string }>();
  return (rows.results ?? []).map(row => row.family_id);
}

async function explainIssueRejection(env: Env, row: ApiKeyRow, actor: Actor, selections: readonly SurfaceCredentialSelection[], sourceId?: string, personal?: string): Promise<Error> {
  if (personal !== undefined) {
    const grant = await env.DB.prepare(`SELECT ${personalCodexUsableSql("?", "?")} AS allowed`)
      .bind(personal, interactiveOwner(actor, row.user_id)).first<{allowed: number}>();
    if (grant?.allowed !== 1) return personalCodexUnavailable();
  }
  for (const selection of selections) {
    if (selection.credential_id !== personal && !await credentialCompatible(env, selection)) return incompatibleCredential(selection);
  }
  const user = await env.DB.prepare("SELECT status FROM users WHERE id = ?").bind(row.user_id).first<{ status: string }>();
  if (!user) return userNotFound();
  if (user.status !== "active") return userInactive();
  if (sourceId) {
    const source = await env.DB.prepare("SELECT user_id, status FROM api_keys WHERE id = ?").bind(sourceId).first<{ user_id: string; status: string }>();
    if (!source || source.user_id !== row.user_id || source.status !== "active") {
      return new HttpError(409, "The source key is no longer active.", "invalid_request_error", "key_not_active");
    }
    try { await assertCopiedBindingsUsable(env, sourceId, row.grants, actor, row.user_id); }
    catch (error) { return error instanceof Error ? error : new Error("Replacement bindings unavailable"); }
  }
  const blocker = keyCapacityBlocker(await liveKeyFamilies(env, row.user_id, row.created_at), row.family_id ?? null);
  if (blocker === "key_family_overlap") {
    return new HttpError(409, "Finish or cancel the current replacement before starting another.", "invalid_request_error", "key_family_overlap");
  }
  if (blocker === "key_family_cap") {
    return new HttpError(409, "This credential already has five live key families.", "invalid_request_error", "key_family_cap");
  }
  try { await assertIssuanceEntitlement(env, row.user_id, row.grants, new Date(row.created_at)); }
  catch (error) { return error instanceof Error ? error : new Error("Issuance entitlement unavailable"); }
  return new HttpError(409, "Key inventory changed. Read current keys before submitting again.", "invalid_request_error", "key_inventory_changed");
}

/** The binding triggers in the schema own which credential a key may be bound to (not paused, retiring
 * or disconnected; a personal connection only on its owner's key; an xAI team only with a grant).
 * This is the one mapping of what they raise; any other error is returned unchanged. */
export function bindingTriggerError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("personal_codex_unavailable")) return personalCodexUnavailable();
  if (message.includes("xai_access_denied")) return xaiAccessDenied();
  if (message.includes("credential_not_selectable")) {
    return new HttpError(409, "That credential is paused, retiring or disconnected.", "invalid_request_error", "credential_not_selectable");
  }
  return error;
}

/** A shared credential of the provider that serves the surface. Both facts are fixed when the credential is created. */
async function credentialCompatible(env: Env, selection: SurfaceCredentialSelection): Promise<boolean> {
  return await env.DB.prepare(`SELECT 1 FROM credentials WHERE id = ? AND ${sharedCredentialSql(surfaceSource(selection.surface_grant))}`)
    .bind(selection.credential_id).first() !== null;
}

function incompatibleCredential(selection: SurfaceCredentialSelection): HttpError {
  const source = surfaceSource(selection.surface_grant);
  return new HttpError(400, `${source === "chatgpt" ? "ChatGPT" : "Grok"} credential is incompatible`, "invalid_request_error", "invalid_credential");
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

/** Rebinds one surface of an active key to a compatible shared credential. The commit decides; a
 * refused commit is then explained from current state. */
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
  const timestamp = nowIso(now);
  const authority = currentAdminBindings(env, actor);
  // The key holds the grant only if it has this binding row; a rebinding never adds a grant.
  const results = await env.DB.batch([env.DB.prepare(
    `UPDATE api_key_surface_credentials SET credential_id = ?, updated_at = ?
     WHERE api_key_id = ? AND surface_grant = ?
       AND EXISTS (SELECT 1 FROM api_keys AS k WHERE k.id = api_key_surface_credentials.api_key_id AND k.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM credentials AS ca
                       WHERE ca.id = api_key_surface_credentials.credential_id AND ca.kind = 'personal')
       AND EXISTS (SELECT 1 FROM credentials WHERE id = ? AND ${sharedCredentialSql(surfaceSource(input.surface_grant))})
       AND ${currentAdminSql()}`
  ).bind(
    input.credential_id,
    timestamp,
    input.api_key_id,
    input.surface_grant,
    input.credential_id,
    ...authority
  ), changeStatement(env, actor, {
    action: "key.credential_binding.set",
    subjects: [["api_key", input.api_key_id], ["credential", input.credential_id]],
    meta: {api_key_id: input.api_key_id, surface_grant: input.surface_grant, credential_id: input.credential_id}
  }, timestamp, {whenChanged: 1})]).catch(error => { throw bindingTriggerError(error); });
  if (d1ChangeCount(results[0]) !== 1) {
    await assertCurrentAdmin(env, actor);
    const key = await getApiKeyById(env, input.api_key_id);
    if (!key) throw keyNotFound();
    if (key.status !== "active") throw new HttpError(409, "Only an active key can be rebound", "invalid_request_error", "key_not_active");
    if (!key.grants.includes(input.surface_grant)) {
      throw new HttpError(400, "API key does not grant this Surface", "invalid_request_error", "surface_not_granted");
    }
    if (!await credentialCompatible(env, input)) throw incompatibleCredential(input);
    // Otherwise the current binding is a personal connection, or the key changed after the commit.
    throw new HttpError(409, "The key or credential changed. Read its current state before changing a binding.", "invalid_request_error", "credential_binding_changed");
  }
  const row = await getApiKeySurfaceCredential(env, input.api_key_id, input.surface_grant);
  if (!row) {
    throw new HttpError(500, "Credential binding was not persisted", "server_error", "credential_binding_failed");
  }
  return row;
}
