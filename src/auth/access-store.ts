import type { AccountKind, UserRow, ApiKeyRow } from "./types";
import { nowIso } from "../crypto";
import { decodeKeyGrants, keyGrantsSql, withKeyGrants } from "./key-grants";

interface EndUserAuthRow {
  api_key_id: string;
  api_key_user_id: string;
  key_prefix: string;
  key_hash: string;
  api_key_status: "active" | "revoked";
  grants: string;
  expires_at: string;
  last_used_at: string | null;
  api_key_created_at: string;
  revoked_at: string | null;
  name: string;
  user_email: string | null;
  user_status: string;
  user_account_kind: AccountKind;
  user_display_name: string | null;
  user_created_at: string;
  user_updated_at: string;
}

export interface EndUserAuthCandidate {
  apiKey: ApiKeyRow;
  user: UserRow;
}

export async function getUser(env: Env, userId: string): Promise<UserRow | null> {
  return env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(userId).first<UserRow>();
}

export async function findEndUserAuthByKeyPrefix(env: Env, prefix: string): Promise<EndUserAuthCandidate | null> {
  return findEndUserAuth(env, "key_prefix", prefix);
}

/** The same key and owner read for a key already identified by id. */
export async function findEndUserAuthByKeyId(env: Env, keyId: string): Promise<EndUserAuthCandidate | null> {
  return findEndUserAuth(env, "id", keyId);
}

async function findEndUserAuth(env: Env, column: "key_prefix" | "id", value: string): Promise<EndUserAuthCandidate | null> {
  const row = await env.DB.prepare(
    `SELECT
       ak.id AS api_key_id,
       ak.user_id AS api_key_user_id,
       ak.key_prefix AS key_prefix,
       ak.key_hash AS key_hash,
       ak.status AS api_key_status,
       ${keyGrantsSql("ak.id")} AS grants,
       ak.expires_at AS expires_at,
       ak.last_used_at AS last_used_at,
       ak.created_at AS api_key_created_at,
       ak.revoked_at AS revoked_at,
       ak.name AS name,
       u.email AS user_email,
       u.status AS user_status,
       u.account_kind AS user_account_kind,
       u.display_name AS user_display_name,
       u.created_at AS user_created_at,
       u.updated_at AS user_updated_at
     FROM api_keys AS ak
     JOIN users AS u ON u.id = ak.user_id
     WHERE ak.${column} = ?
     LIMIT 1`
  ).bind(value).first<EndUserAuthRow>();
  if (!row) {
    return null;
  }
  const apiKey: ApiKeyRow = {
    id: row.api_key_id,
    user_id: row.api_key_user_id,
    key_prefix: row.key_prefix,
    key_hash: row.key_hash,
    status: row.api_key_status,
    grants: decodeKeyGrants(row.grants),
    expires_at: row.expires_at,
    last_used_at: row.last_used_at,
    created_at: row.api_key_created_at,
    revoked_at: row.revoked_at,
    name: row.name
  };
  const user: UserRow = {
    id: row.api_key_user_id,
    email: row.user_email,
    status: row.user_status,
    account_kind: row.user_account_kind,
    display_name: row.user_display_name,
    created_at: row.user_created_at,
    updated_at: row.user_updated_at
  };
  return { apiKey, user };
}

export async function touchApiKey(env: Env, keyId: string, staleBefore: Date, now = new Date()): Promise<void> {
  await env.DB.prepare(
    "UPDATE api_keys SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)"
  ).bind(nowIso(now), keyId, nowIso(staleBefore)).run();
}

export async function getApiKeyById(env: Env, keyId: string): Promise<ApiKeyRow | null> {
  const row = await env.DB.prepare(
    `SELECT id, user_id, key_prefix, key_hash, status, ${keyGrantsSql("api_keys.id")} AS grants, name, family_id,
            expires_at, last_used_at, created_at, revoked_at
     FROM api_keys WHERE id = ? LIMIT 1`
  ).bind(keyId).first<Omit<ApiKeyRow, "grants"> & { grants: string }>();
  return row ? withKeyGrants(row) : null;
}
