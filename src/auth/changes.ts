import type { Actor } from "./actor";
import { generateId } from "../crypto";
import { d1ChangeCount } from "../records";

/**
 * The closed set of objects a change can name: an account (person or service account), a key, a
 * connection (shared or personal), an upstream origin, an operation, a tool service, and an
 * organization policy such as a service's default connection or default credits.
 */
export type SubjectType = "user" | "api_key" | "credential" | "upstream" | "operation" | "tool" | "policy";
export type Subject = readonly [SubjectType, string];

export interface ChangeEntry {
  action: string;
  /**
   * Every object the change touches. The owner of a named key or personal connection is added at
   * commit, so a change to a key is also found on its account's timeline.
   */
  subjects: readonly Subject[];
  /** Details of the change. Secret-bearing and non-scalar fields are not stored. */
  meta?: Record<string, unknown> | null;
  result?: "ok" | "error";
}

export interface ChangeGate {
  /**
   * The change row exists only if the statement before it in the same batch changed this many
   * rows; "any" means at least one. Without it the row is unconditional.
   */
  whenChanged?: number | "any";
  /** Store that statement's row count in the details as `changed`. */
  recordChanged?: boolean;
  /** Record the role a console actor holds at commit, not the one its session saw. */
  currentRole?: boolean;
  /** A further condition the row is written under, evaluated at commit. */
  onlyIf?: { sql: string; values: readonly unknown[] };
}

/** A policy subject id: the organization default connection or credits of one service. */
export const credentialDefaultPolicy = (surfaceGrant: string) => `credential_default:${surfaceGrant}`;
export const creditDefaultPolicy = (surfaceGrant: string) => `credit_default:${surfaceGrant}`;

const COLUMNS = "id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, request_id, meta, subjects";

// The named objects plus their owners, as one JSON array of [type, id] pairs. An owner is looked up
// only for the kinds of object named, so a change that names no key never reads the keys table.
// A subject type outside the closed set fails the subjects table's CHECK and with it the batch.
function subjectsSql(subjects: readonly Subject[]): string {
  const types = new Set(subjects.map(([type]) => type));
  return `WITH named(t, i) AS (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)
  ), objects(t, i) AS (
    SELECT t, i FROM named${types.has("api_key") ? `
    UNION SELECT 'user', k.user_id FROM api_keys k JOIN named n ON n.t = 'api_key' AND k.id = n.i` : ""}${types.has("credential") ? `
    UNION SELECT 'user', p.owner_user_id FROM personal_codex_connections p JOIN named n ON n.t = 'credential' AND p.credential_id = n.i` : ""}
  )`;
}

/**
 * Whether a change statement wrote its row. D1 counts every row a statement writes, the subject
 * rows its trigger adds included, so a recorded change reports more than one.
 */
export const changeRecorded = (result: unknown): boolean => d1ChangeCount(result) > 0;

/** The only writer of `control_changes` for a person or the operator. Batch it directly after the change it records. */
export function changeStatement(
  env: Pick<Env, "DB">,
  actor: Actor,
  entry: ChangeEntry,
  at: string,
  gate: ChangeGate = {}
): D1PreparedStatement {
  const role = gate.currentRole && actor.actorKind === "console" ? "(SELECT role FROM users WHERE id = ?)" : "?";
  return prepareChange(env, {
    actorKind: actor.actorKind, email: actor.email, userId: actor.userId, requestId: actor.requestId,
    role: { sql: role, value: gate.currentRole && actor.actorKind === "console" ? actor.userId : actor.role }
  }, entry, at, gate);
}

/** A change the relay made on its own, such as a connection needing reauthorization. */
export function systemChangeStatement(env: Pick<Env, "DB">, entry: ChangeEntry, at: string, gate: ChangeGate = {}): D1PreparedStatement {
  return prepareChange(env, {
    actorKind: "system", email: null, userId: null, requestId: null, role: { sql: "?", value: null }
  }, entry, at, gate);
}

function prepareChange(
  env: Pick<Env, "DB">,
  actor: { actorKind: string; email: string | null; userId: string | null; requestId: string | null; role: { sql: string; value: string | null } },
  entry: ChangeEntry,
  at: string,
  gate: ChangeGate
): D1PreparedStatement {
  const { whenChanged } = gate;
  if (typeof whenChanged === "number" && (!Number.isSafeInteger(whenChanged) || whenChanged < 1)) {
    throw new TypeError("A change gate needs a positive row count");
  }
  if (entry.subjects.length === 0) throw new TypeError("A change names at least one object");
  const meta = gate.recordChanged ? "json_set(?, '$.changed', changes())" : "?";
  const values = `?, ?, ?, ?, ?, ${actor.role.sql}, ?, ?, ?, ${meta}, (SELECT json_group_array(json_array(t, i)) FROM objects)`;
  const details = entry.meta == null && !gate.recordChanged ? null : JSON.stringify(sanitizeMutationMeta(entry.meta ?? {}));
  const conditions = [
    ...(whenChanged === undefined ? [] : [`changes() ${whenChanged === "any" ? "> 0" : `= ${whenChanged}`}`]),
    ...(gate.onlyIf ? [gate.onlyIf.sql] : [])
  ];
  const condition = conditions.length ? ` WHERE ${conditions.join(" AND ")}` : "";
  return env.DB.prepare(`${subjectsSql(entry.subjects)} INSERT INTO control_changes (${COLUMNS}) SELECT ${values}${condition}`).bind(
    JSON.stringify(entry.subjects),
    generateId("chg"),
    at,
    actor.actorKind,
    actor.email,
    actor.userId,
    actor.role.value,
    entry.action,
    entry.result ?? "ok",
    actor.requestId,
    details,
    ...(gate.onlyIf?.values ?? [])
  );
}

const MUTATION_META_FORBIDDEN_KEYS = new Set([
  "token",
  "api_key",
  "plaintext",
  "access_token",
  "refresh_token",
  "id_token",
  "admin_secret",
  "password",
  "secret",
  "key_hash"
]);

/** Names an outcome of clearing stored tokens ("cleared" or "failed"), never a token. */
const TOKEN_CLEANUP_OUTCOME = "token_cleanup";

function sanitizeMutationMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    const lower = key.toLowerCase();
    if (MUTATION_META_FORBIDDEN_KEYS.has(lower)
      || (lower !== TOKEN_CLEANUP_OUTCOME && (lower.includes("token") || lower.includes("secret")))) {
      continue;
    }
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
      out[key] = value;
    } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      out[key] = value;
    }
  }
  return out;
}
