/**
 * The `credentials` table: one row per Credential. D1 holds non-secret current state only;
 * TokenAuthority Durable Objects hold the encrypted tokens.
 */
import { generateId, nowIso } from "../crypto";
import { HttpError, credentialNotFound } from "../errors";
import { sharedCredentialSql } from "./credential-policy";

/** The provider a credential authenticates to. */
export type CapabilitySource = "chatgpt" | "grok";

export const CAPABILITY_SOURCES: readonly CapabilitySource[] = ["chatgpt", "grok"];

export function isCapabilitySource(value: unknown): value is CapabilitySource {
  return value === "chatgpt" || value === "grok";
}

export type CredentialStatus =
  | "pending_credential"
  | "active"
  | "reauth_required"
  | "retiring"
  | "revoked";

export interface CredentialRow {
  id: string;
  capability_source: CapabilitySource;
  kind: "shared" | "personal";
  label: string;
  status: CredentialStatus;
  admission_state: "enabled" | "paused";
  upstream_email: string | null;
  /** The provider's own id for the account, once a token has reported one. */
  upstream_account_id: string | null;
  daily_usage_policy: string | null;
  daily_usage_revision: number;
  expires_at: string | null;
  last_refresh_at: string | null;
  created_at: string;
  updated_at: string;
}

export const CREDENTIAL_COLUMNS = "id, capability_source, kind, label, status, admission_state, upstream_email, upstream_account_id, daily_usage_policy, daily_usage_revision, expires_at, last_refresh_at, created_at, updated_at";

/** What the operator API returns for a credential. Admission applies to ChatGPT credentials only. */
export function publicCredential(row: CredentialRow) {
  return {
    id: row.id,
    capability_source: row.capability_source,
    kind: row.kind,
    label: row.label,
    status: row.status,
    ...(row.capability_source === "chatgpt" ? { admission_state: row.admission_state } : {}),
    upstream_email: row.upstream_email,
    upstream_account_id: row.upstream_account_id,
    expires_at: row.expires_at,
    last_refresh_at: row.last_refresh_at,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

/** The shared credentials, ChatGPT first, each provider oldest first. Personal credentials belong to their members. */
export async function listCredentials(env: Env, source?: CapabilitySource): Promise<CredentialRow[]> {
  const sources = source ? [source] : CAPABILITY_SOURCES;
  const result = await env.DB.prepare(
    `SELECT ${CREDENTIAL_COLUMNS} FROM credentials WHERE ${sources.map(item => `(${sharedCredentialSql(item)})`).join(" OR ")}
     ORDER BY capability_source = 'grok', created_at ASC`
  ).all<CredentialRow>();
  return result.results ?? [];
}

/** Reads a shared credential of this provider. Another provider's id names no credential here. */
export async function getCredential(env: Env, source: CapabilitySource, id: string): Promise<CredentialRow | null> {
  return env.DB.prepare(`SELECT ${CREDENTIAL_COLUMNS} FROM credentials WHERE id = ? AND ${sharedCredentialSql(source)} LIMIT 1`)
    .bind(id).first<CredentialRow>();
}

export async function requireCredential(env: Env, source: CapabilitySource, id: string): Promise<CredentialRow> {
  const row = await getCredential(env, source, id);
  if (!row) throw credentialNotFound();
  return row;
}

/** The provider of a shared credential, or null when the id names none. */
export async function sharedCredentialSource(env: Env, id: string): Promise<CapabilitySource | null> {
  const row = await env.DB.prepare("SELECT capability_source FROM credentials WHERE id = ? AND kind = 'shared'")
    .bind(id).first<{ capability_source: CapabilitySource }>();
  return row?.capability_source ?? null;
}

/** Creates a shared credential without token material: pending, and not usable until connected. */
export async function createCredential(
  env: Env,
  source: CapabilitySource,
  input: { label: string },
  now = new Date()
): Promise<CredentialRow> {
  const id = generateId("credential");
  const ts = nowIso(now);
  await env.DB.prepare(
    `INSERT INTO credentials (id, capability_source, kind, label, status, created_at, updated_at)
     VALUES (?, ?, 'shared', ?, 'pending_credential', ?, ?)`
  ).bind(id, source, input.label.trim() || (source === "chatgpt" ? "ChatGPT" : "Grok"), ts, ts).run();
  const row = await getCredential(env, source, id);
  if (!row) throw new HttpError(500, "Failed to create the credential", "server_error", "credential_create_failed");
  return row;
}
