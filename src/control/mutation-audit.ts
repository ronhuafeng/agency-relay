import type { AdminIdentity } from "../auth/authenticate";
import { generateId } from "../crypto";

/** Who performs an operator mutation: the identity its authority guard checks and its audit row records. */
export interface OperatorActor {
  actorKind: "access" | "admin_secret";
  email: string | null;
  subject: string | null;
  userId: string | null;
  role: "admin" | "user" | null;
  requestId: string | null;
  sessionEpoch?: number;
}

export function operatorActor(input: { actor: AdminIdentity; requestId: string | null }): OperatorActor {
  return {
    actorKind: input.actor.actorKind === "console" ? "access" : "admin_secret",
    email: input.actor.email,
    subject: input.actor.subject,
    userId: input.actor.userId ?? null,
    role: input.actor.role === "admin" || input.actor.role === "user" ? input.actor.role : null,
    requestId: input.requestId,
    sessionEpoch: input.actor.sessionEpoch
  };
}

export interface OperatorAuditEntry {
  action: string;
  targetType: string;
  targetId: string;
  /** Details of the change. Secret-bearing and non-scalar fields are not stored. */
  meta?: Record<string, unknown> | null;
  result?: "ok" | "error";
}

export interface OperatorAuditGate {
  /**
   * The audit row exists only if the statement before it in the same batch changed
   * this many rows; "any" means at least one. Without it the row is unconditional.
   */
  whenChanged?: number | "any";
  /** Store that statement's row count in the details as `changed`. */
  recordChanged?: boolean;
  /** Record the role an access actor holds at commit, not the one its session saw. */
  currentRole?: boolean;
}

const COLUMNS = "id, at, actor_kind, actor_email, actor_subject, actor_user_id, actor_role, action, target_type, target_id, result, request_id, meta";

/** The only writer of `operator_mutation_audit`. Batch it directly after the change it records. */
export function operatorAuditStatement(
  env: Env,
  actor: OperatorActor,
  entry: OperatorAuditEntry,
  at: string,
  gate: OperatorAuditGate = {}
): D1PreparedStatement {
  const { whenChanged } = gate;
  if (typeof whenChanged === "number" && (!Number.isSafeInteger(whenChanged) || whenChanged < 1)) {
    throw new TypeError("An audit gate needs a positive row count");
  }
  const role = gate.currentRole && actor.actorKind === "access" ? "(SELECT role FROM users WHERE id = ?)" : "?";
  const meta = gate.recordChanged ? "json_set(?, '$.changed', changes())" : "?";
  const values = `?, ?, ?, ?, ?, ?, ${role}, ?, ?, ?, ?, ?, ${meta}`;
  const details = entry.meta == null && !gate.recordChanged ? null : JSON.stringify(sanitizeMutationMeta(entry.meta ?? {}));
  return env.DB.prepare(whenChanged === undefined
    ? `INSERT INTO operator_mutation_audit (${COLUMNS}) VALUES (${values})`
    : `INSERT INTO operator_mutation_audit (${COLUMNS}) SELECT ${values} WHERE changes() ${whenChanged === "any" ? "> 0" : `= ${whenChanged}`}`
  ).bind(
    generateId("oma"),
    at,
    actor.actorKind,
    actor.email,
    actor.subject,
    actor.userId,
    gate.currentRole && actor.actorKind === "access" ? actor.userId : actor.role,
    entry.action,
    entry.targetType,
    entry.targetId,
    entry.result ?? "ok",
    actor.requestId,
    details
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
