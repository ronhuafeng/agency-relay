import { CODEX_SHARED_SQL } from "../auth/credential-policy";
import type { CodexAuthRow } from "./types";
import { generateId, nowIso } from "../crypto";

export const SHARED_CODEX_AUTH_ID = "shared_default";

const CODEX_AUTH_KIND = "shared";

/** The columns of `credentials` that describe a ChatGPT connection. */
export const CODEX_AUTH_COLUMNS = "id, kind, label, upstream_email, upstream_account_id, status, admission_state, daily_usage_policy, daily_usage_revision, expires_at, last_refresh_at, created_at, updated_at";

export async function listCodexAuths(env: Env): Promise<CodexAuthRow[]> {
  const result = await env.DB.prepare(
    `SELECT ${CODEX_AUTH_COLUMNS} FROM credentials
     WHERE ${CODEX_SHARED_SQL}
     ORDER BY created_at ASC`
  ).all<CodexAuthRow>();
  return result.results ?? [];
}

export async function getCodexAuth(env: Env, authId: string): Promise<CodexAuthRow | null> {
  return env.DB.prepare(
    `SELECT ${CODEX_AUTH_COLUMNS} FROM credentials
     WHERE id = ? AND ${CODEX_SHARED_SQL}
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
       (id, capability_source, kind, label, status, created_at, updated_at)
     VALUES (?, 'chatgpt', ?, ?, ?, ?, ?)`
  ).bind(row.id, row.kind, row.label, row.status, timestamp, timestamp).run();
  return row;
}
