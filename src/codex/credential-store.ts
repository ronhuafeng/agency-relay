import { CREDENTIAL_REFRESH_ALLOWED_SQL, CODEX_SHARED_PRODUCTION_SQL } from "../auth/credential-policy";
import { d1ChangeCount } from "../records";
import type { CodexAuthRow } from "./types";
import { generateId, nowIso } from "../crypto";

export const SHARED_CODEX_AUTH_ID = "shared_default";

const CODEX_AUTH_KIND = "shared";

/** The columns of `credentials` that describe a ChatGPT connection. */
export const CODEX_AUTH_COLUMNS = "id, kind, label, environment, upstream_email, upstream_account_id, status, admission_state, daily_usage_policy, daily_usage_revision, expires_at, last_refresh_at, created_at, updated_at";

// One shared ChatGPT connection by id, whatever its environment.
const SHARED_CODEX = "capability_source = 'chatgpt' AND kind = 'shared'";

export async function listCodexAuths(env: Env): Promise<CodexAuthRow[]> {
  const result = await env.DB.prepare(
    `SELECT ${CODEX_AUTH_COLUMNS} FROM credentials
     WHERE ${CODEX_SHARED_PRODUCTION_SQL}
     ORDER BY created_at ASC`
  ).all<CodexAuthRow>();
  return result.results ?? [];
}

export async function getCodexAuth(env: Env, authId: string): Promise<CodexAuthRow | null> {
  return env.DB.prepare(
    `SELECT ${CODEX_AUTH_COLUMNS} FROM credentials
     WHERE id = ? AND ${CODEX_SHARED_PRODUCTION_SQL}
     LIMIT 1`
  ).bind(authId).first<CodexAuthRow>();
}

export async function createCodexAuth(
  env: Env,
  input: { label: string },
  now = new Date()
): Promise<CodexAuthRow> {
  const timestamp = nowIso(now);
  const row: CodexAuthRow = {
    id: generateId("auth"),
    kind: CODEX_AUTH_KIND,
    label: input.label.trim() || "ChatGPT",
    environment: "production",
    upstream_email: null,
    upstream_account_id: null,
    status: "pending_credential",
    admission_state: "enabled",
    expires_at: null,
    last_refresh_at: null,
    created_at: timestamp,
    updated_at: timestamp
  };
  await env.DB.prepare(
    `INSERT INTO credentials
       (id, capability_source, kind, label, environment, status, created_at, updated_at)
     VALUES (?, 'chatgpt', ?, ?, ?, ?, ?, ?)`
  ).bind(row.id, row.kind, row.label, row.environment, row.status, timestamp, timestamp).run();
  return row;
}

type CodexRefreshProjection = {
  expires_at?: string | null;
  account_id?: string | null;
  email?: string | null;
  status?: string;
  last_refresh_at?: string | null;
};

const CODEX_REFRESH_ASSIGNMENTS = `upstream_email = COALESCE(?, upstream_email),
         upstream_account_id = COALESCE(?, upstream_account_id),
         status = CASE WHEN status = 'retiring' THEN status ELSE COALESCE(?, status) END,
         expires_at = COALESCE(?, expires_at),
         last_refresh_at = COALESCE(?, last_refresh_at),
         updated_at = ?`;

function codexRefreshBindings(input: CodexRefreshProjection, now: Date, authId: string): unknown[] {
  return [
    input.email ?? null,
    input.account_id ?? null,
    input.status ?? null,
    input.expires_at ?? null,
    input.last_refresh_at ?? null,
    nowIso(now),
    authId
  ];
}

export async function updateCodexAuthAfterRefresh(
  env: Env,
  authId: string,
  input: CodexRefreshProjection,
  now = new Date()
): Promise<void> {
  await env.DB.prepare(
    `UPDATE credentials SET ${CODEX_REFRESH_ASSIGNMENTS} WHERE id = ? AND ${SHARED_CODEX}`
  ).bind(...codexRefreshBindings(input, now, authId)).run();
}

export async function readCodexAuthStatus(env: Env, authId: string): Promise<string | null> {
  const row = await env.DB.prepare(
    `SELECT status FROM credentials WHERE id = ? AND ${SHARED_CODEX}`
  ).bind(authId).first<{ status: string }>();
  return row?.status ?? null;
}

/** Refresh projection. An administrative terminal status is authoritative and is not rewritten. */
export async function projectCodexRefreshIfMutable(
  env: Env,
  authId: string,
  input: CodexRefreshProjection,
  now = new Date()
): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE credentials SET ${CODEX_REFRESH_ASSIGNMENTS}
     WHERE id = ? AND ${SHARED_CODEX} AND ${CREDENTIAL_REFRESH_ALLOWED_SQL}`
  ).bind(...codexRefreshBindings(input, now, authId)).run();
  return d1ChangeCount(result) > 0;
}

export async function markCodexAuthReauthRequiredIfMutable(env: Env, authId: string, now = new Date()): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE credentials SET status = CASE WHEN status = 'retiring' THEN status ELSE 'reauth_required' END, updated_at = ?
     WHERE id = ? AND ${SHARED_CODEX} AND ${CREDENTIAL_REFRESH_ALLOWED_SQL}`
  ).bind(nowIso(now), authId).run();
  return d1ChangeCount(result) > 0;
}
