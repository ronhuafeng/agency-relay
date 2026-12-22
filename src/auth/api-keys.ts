import { keyGrantsSql, withKeyGrants } from "./key-grants";
import {
  insertBoundApiKey,
  getApiKeySurfaceCredential,
  assertCopiedBindingsUsable,
  replacementBindingsUnavailable,
  type SurfaceCredentialSelection
} from "./bindings";
import { XAI_SURFACE, hasXaiAccess, xaiAccessDenied } from "./xai-access";
import { personalCodexUnavailable } from "./personal-codex-eligibility";
import { assertIssuanceEntitlement } from "./credits";
import { defaultCredentialProbe, selectIssuanceDefaults } from "./credential-defaults";
import { generateApiKey, hmacSha256Hex, nowIso } from "../crypto";
import { d1ChangeCount } from "../records";
import { getApiKeyById, getUser } from "./access-store";
import { changeStatement, type Subject } from "./changes";
import type { Actor } from "./actor";
import { keyActorAuthority, assertKeyActorAuthority } from "./key-authority";
import { keyLifecycle, type KeyLifecycle } from "./key-state";
import { HttpError, keyNotActive, keyNotFound, userInactive, userNotFound } from "../errors";
import type { SurfaceGrant } from "../plans/execution-plans";
import type { ApiKeyRow } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EXPIRY_DAYS = 90;
const MAX_EXPIRY_DAYS = 365;

export interface PublicApiKey {
  /** Whether the key authenticates now: its revocation, expiry and owner's status. */
  lifecycle: KeyLifecycle;
  id: string;
  name: string;
  key_prefix: string;
  status: ApiKeyRow["status"];
  grants: string[];
  family_id: string | null;
  expires_at: string;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface IssuedApiKey extends PublicApiKey {
  token: string;
  user_id: string;
}

export function normalizeKeyName(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "Key name is required", "invalid_request_error", "invalid_key_name");
  }
  const name = value.trim();
  if (name.length < 1 || name.length > 64 || /[\u0000-\u001F\u007F]/.test(name)) {
    throw new HttpError(400, "Key name must be 1-64 characters without control characters", "invalid_request_error", "invalid_key_name");
  }
  return name;
}

/** The expiry a key is stored with: any parseable future instant within policy, written
 * in the one canonical form (`toISOString`) that `api_keys.expires_at` accepts. */
export function resolveKeyExpiry(value: string | null | undefined, now: Date): string {
  if (value === undefined || value === null || value.trim() === "") {
    return new Date(now.getTime() + DEFAULT_EXPIRY_DAYS * DAY_MS).toISOString();
  }
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) {
    throw new HttpError(400, "Choose a valid expiry date and time.", "invalid_request_error", "invalid_expires_at");
  }
  if (instant <= now.getTime()) {
    throw new HttpError(400, "Expiry must be in the future.", "invalid_request_error", "expiry_in_past");
  }
  if (instant > now.getTime() + MAX_EXPIRY_DAYS * DAY_MS) {
    throw new HttpError(400, "Expiry cannot be more than 365 days from issuance.", "invalid_request_error", "expiry_too_far");
  }
  return new Date(instant).toISOString();
}

function publicApiKey(row: Omit<ApiKeyRow, "key_hash">, now: Date, ownerStatus: string): PublicApiKey {
  return {
    lifecycle: keyLifecycle(row, ownerStatus, now.getTime()),
    id: row.id,
    name: row.name,
    key_prefix: row.key_prefix,
    status: row.status,
    grants: row.grants,
    family_id: row.family_id ?? null,
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    revoked_at: row.revoked_at
  };
}

export async function listMemberKeys(env: Env, userId: string, now = new Date()): Promise<PublicApiKey[]> {
  const result = await env.DB.prepare(
    `SELECT k.id, k.user_id, k.key_prefix, k.status, ${keyGrantsSql("k.id")} AS grants, k.name, k.family_id, k.expires_at,
            k.last_used_at, k.created_at, k.revoked_at, u.status AS owner_status
     FROM api_keys AS k JOIN users AS u ON u.id = k.user_id
     WHERE k.user_id = ?
     ORDER BY k.created_at, k.id`
  ).bind(userId).all<Omit<ApiKeyRow, "key_hash" | "grants"> & { grants: string; owner_status: string }>();
  return (result.results ?? []).map(row => publicApiKey(withKeyGrants(row), now, row.owner_status));
}

/**
 * The one preflight before a new key's default connections are probed: an owner who could
 * not hold the key is told so without a TokenAuthority read. It is advisory; the commit's
 * conditional insert decides, and explains its own rejection.
 */
export async function assertIssuanceAdmissible(env: Env, userId: string, grants: readonly string[], now: Date): Promise<void> {
  const user = await getUser(env, userId);
  if (!user) throw userNotFound();
  if (user.status !== "active") throw userInactive();
  await assertIssuanceEntitlement(env, userId, grants, now);
}

/**
 * Issues a key to `ownerId` for exact surface grants. Each grant binds the organization default
 * unless the caller names its bindings; only the owner's own console session may name its personal
 * ChatGPT connection for Codex.
 */
export async function issueApiKey(
  env: Env,
  actor: Actor,
  ownerId: string,
  input: {
    name: unknown;
    grants: readonly SurfaceGrant[];
    expires_at?: string | null;
    credential_bindings?: readonly SurfaceCredentialSelection[];
    personal_codex_id?: string | null;
  },
  now = new Date(),
  issuanceId?: string,
  submissionFingerprint?: string
): Promise<IssuedApiKey> {
  const grants = [...input.grants];
  if (grants.length === 0) {
    throw new HttpError(400, "Choose at least one surface.", "invalid_request_error", "missing_surface_grants");
  }
  const personal = input.personal_codex_id;
  if (personal != null && (!personal || !grants.includes("surface:codex"))) {
    throw new HttpError(400, "Select Codex to use a personal ChatGPT connection.", "invalid_request_error", "invalid_personal_codex_selection");
  }
  if (personal != null && (actor.actorKind !== "console" || actor.userId !== ownerId || actor.delegatedServiceId !== undefined)) {
    throw personalCodexUnavailable();
  }
  const name = normalizeKeyName(input.name);
  const expiresAt = resolveKeyExpiry(input.expires_at, now);
  await assertIssuanceAdmissible(env, ownerId, grants, now);
  const defaults = personal == null ? grants : grants.filter(surface => surface !== "surface:codex");
  const selections = input.credential_bindings ? [...input.credential_bindings]
    : defaults.length ? await selectIssuanceDefaults(env, defaults, defaultCredentialProbe(env), ownerId) : [];
  if (personal != null) selections.push({ surface_grant: "surface:codex", credential_id: personal });
  return commitIssuedKey(env, actor, {
    user_id: ownerId,
    name,
    grants,
    expires_at: expiresAt,
    selections,
    personal_codex_id: personal ?? undefined,
    action: "key.create",
    key_id: issuanceId,
    meta: submissionFingerprint ? { member_submission_fingerprint: submissionFingerprint } : undefined
  }, now);
}

/**
 * Creates a replacement without touching the existing key: an expired source stays expired and a
 * live one needs separate revocation. `ownerId` scopes the key to its owner; null is the
 * administrator's unscoped address.
 */
export async function replaceApiKey(
  env: Env,
  actor: Actor,
  ownerId: string | null,
  keyId: string,
  expiresAt: string | null | undefined,
  now = new Date(),
  issuanceId?: string,
  submissionFingerprint?: string
): Promise<{ replacement: IssuedApiKey; previous: PublicApiKey; old_key_remains_active: boolean }> {
  const existing = await addressedKey(env, ownerId, keyId);
  if (existing.status !== "active") {
    throw keyNotActive();
  }
  const replacement = await commitReplacement(env, actor, existing, expiresAt, now, issuanceId, submissionFingerprint);
  // The replacement committed only while its owner was active.
  const previous = publicApiKey(existing, now, "active");
  return { replacement, previous, old_key_remains_active: previous.lifecycle.state === "active" };
}

export async function renameMemberKey(
  env: Env,
  actor: Actor,
  userId: string,
  keyId: string,
  name: unknown,
  now = new Date()
): Promise<PublicApiKey> {
  const existing = await addressedKey(env, userId, keyId);
  const nextName = normalizeKeyName(name);
  const guard = keyActorAuthority(env, actor, userId);
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE api_keys SET name = ? WHERE id = ? AND user_id = ? AND ${guard.sql}`).bind(nextName, existing.id, userId, ...guard.values),
    auditStatement(env, actor, "key.rename", [["api_key", existing.id]], {
      user_id: userId,
      key_prefix: existing.key_prefix,
      name: nextName
    }, now),
    env.DB.prepare("SELECT status FROM users WHERE id = ?").bind(userId)
  ]);
  if (d1ChangeCount(results[0]) !== 1) {
    await assertKeyActorAuthority(env, actor, userId);
    throw new HttpError(409, "Key name was not changed.", "invalid_request_error", "key_rename_rejected");
  }
  // The committed UPDATE owns only name. A concurrent last-used touch (or a
  // later rename) must not turn this acknowledged transaction into a rejection.
  // Accounts are never deleted: the key's owner always has a status.
  const owner = (results[2]!.results![0] as { status: string }).status;
  return publicApiKey({ ...existing, name: nextName }, now, owner);
}

/** Revokes one key; `ownerId` as for `replaceApiKey`. Revoking a revoked key reports it unchanged. */
export async function revokeApiKey(
  env: Env,
  actor: Actor,
  ownerId: string | null,
  keyId: string,
  now = new Date()
): Promise<{ id: string; revoked: true; already_revoked: boolean; key_prefix: string }> {
  return revokeKey(env, actor, await addressedKey(env, ownerId, keyId), now);
}

export async function revokeAllMemberKeys(
  env: Env,
  actor: Actor,
  userId: string,
  now = new Date()
): Promise<{ revoked: number }> {
  const at = nowIso(now);
  const guard = keyActorAuthority(env, actor, userId);
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND ${guard.sql}`
    ).bind(at, userId, ...guard.values),
    auditStatement(env, actor, "key.revoke_all", [["user", userId]], { user_id: userId }, now)
  ]);
  const revoked = d1ChangeCount(results[0]);
  if (revoked === 0) await assertKeyActorAuthority(env, actor, userId);
  return { revoked };
}

export async function commitIssuedKey(
  env: Env,
  actor: Actor,
  input: {
    user_id: string;
    key_id?: string;
    name: string;
    grants: string[];
    expires_at: string;
    family_id?: string;
    selections?: readonly SurfaceCredentialSelection[];
    personal_codex_id?: string;
    copy_bindings_from_api_key_id?: string;
    action: "key.create" | "key.replace.create";
    meta?: Record<string, string | number | boolean | null>;
  },
  now = new Date()
): Promise<IssuedApiKey> {
  const grants = input.grants;
  if (input.copy_bindings_from_api_key_id) {
    await assertCopiedBindingsUsable(env, input.copy_bindings_from_api_key_id, grants, actor, input.user_id);
    if (grants.includes(XAI_SURFACE)) {
      const binding = await getApiKeySurfaceCredential(env, input.copy_bindings_from_api_key_id, XAI_SURFACE);
      if (!binding || !await hasXaiAccess(env, input.user_id, binding.credential_id)) throw xaiAccessDenied();
    }
  }
  const { plaintext, prefix } = generateApiKey();
  const row = await insertBoundApiKey(env, {
    user_id: input.user_id,
    key_id: input.key_id,
    actor,
    key_prefix: prefix,
    key_hash: await hmacSha256Hex(env.API_KEY_HASH_PEPPER, plaintext),
    grants,
    name: input.name,
    family_id: input.family_id,
    expires_at: input.expires_at,
    selections: input.selections,
    personal_codex_id: input.personal_codex_id,
    copy_bindings_from_api_key_id: input.copy_bindings_from_api_key_id,
    audit: (keyId) => auditStatement(env, actor, input.action, [
      ["api_key", keyId],
      ...(input.copy_bindings_from_api_key_id ? [["api_key", input.copy_bindings_from_api_key_id] as const] : []),
      ...(input.selections ?? []).map(selection => ["credential", selection.credential_id] as const)
    ], {
      user_id: input.user_id,
      key_prefix: prefix,
      surface_grants: grants.join(","),
      expires_at: input.expires_at,
      ...(input.meta ?? {})
    }, now)
  }, now);
  return { ...publicApiKey(row, now, "active"), token: plaintext, user_id: row.user_id };
}

export async function commitReplacement(
  env: Env,
  actor: Actor,
  existing: ApiKeyRow,
  expiresAt: string | null | undefined,
  now = new Date(),
  issuanceId?: string,
  submissionFingerprint?: string
): Promise<IssuedApiKey> {
  // A key's surfaces are its binding rows; a source without any has nothing to copy.
  if (existing.grants.length === 0) throw replacementBindingsUnavailable();
  return commitIssuedKey(env, actor, {
    user_id: existing.user_id,
    name: existing.name,
    grants: existing.grants,
    expires_at: resolveKeyExpiry(expiresAt, now),
    family_id: existing.family_id,
    copy_bindings_from_api_key_id: existing.id,
    key_id: issuanceId,
    action: "key.replace.create",
    meta: {
      ...(submissionFingerprint ? {member_submission_fingerprint: submissionFingerprint} : {}),
      previous_key_id: existing.id,
      previous_key_prefix: existing.key_prefix,
      old_key_remains_active: keyLifecycle(existing, "active", now.getTime()).state === "active"
    }
  }, now);
}

export async function revokeKey(
  env: Env,
  actor: Actor,
  existing: ApiKeyRow,
  now = new Date()
): Promise<{ id: string; revoked: true; already_revoked: boolean; key_prefix: string }> {
  const at = nowIso(now);
  const guard = keyActorAuthority(env, actor, existing.user_id);
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND ${guard.sql}`
    ).bind(at, existing.id, existing.user_id, ...guard.values),
    auditStatement(env, actor, "key.revoke", [["api_key", existing.id]], {
      user_id: existing.user_id,
      key_prefix: existing.key_prefix,
      previous_status: existing.status,
      already_revoked: false
    }, now)
  ]);
  if (d1ChangeCount(results[0]) === 1) {
    return { id: existing.id, revoked: true, already_revoked: false, key_prefix: existing.key_prefix };
  }
  await assertKeyActorAuthority(env, actor, existing.user_id);
  const current = await getApiKeyById(env, existing.id);
  if (!current || current.user_id !== existing.user_id) {
    throw keyNotFound();
  }
  if (current.status !== "revoked") {
    throw new HttpError(409, "Key revocation was rejected.", "invalid_request_error", "key_revoke_rejected");
  }
  return { id: current.id, revoked: true, already_revoked: true, key_prefix: current.key_prefix };
}

async function addressedKey(env: Env, ownerId: string | null, keyId: string): Promise<ApiKeyRow> {
  const key = await getApiKeyById(env, keyId);
  if (!key || (ownerId !== null && key.user_id !== ownerId)) {
    throw keyNotFound();
  }
  return key;
}

/**
 * The row is written only if the write before it changed a row, with the role a console actor
 * holds at commit. Issuance chains the statements after it on this row's change count, so an
 * unconditional row would let a refused key's batch commit.
 */
function auditStatement(
  env: Env,
  actor: Actor,
  action: string,
  subjects: readonly Subject[],
  meta: Record<string, string | number | boolean | null>,
  now: Date
): D1PreparedStatement {
  return changeStatement(env, actor, { action, subjects, meta }, nowIso(now),
    { whenChanged: "any", recordChanged: true, currentRole: true });
}
