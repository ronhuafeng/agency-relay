/**
 * A member's own retained requests: the list, one request's detail and whether it was counted
 * against the allowance. Every statement names the owning account in its WHERE clause, so another
 * account's request cannot be listed, selected, used as a cursor or charged against, whatever the
 * address asks for. Bodies, prompts and connection identities never enter this model.
 */
import { operationById, operationOfPlan } from "../catalog/catalog";
import { listExecutionPlans } from "../plans/execution-plans";
import { nonNegativeIntegerOrNull } from "../records";
import { requestOutcomeReason } from "./request-outcome";

export const MEMBER_REQUEST_PAGE_SIZE = 25;
const SURFACES: Readonly<Record<string, string>> = { codex: "Codex", grok: "Grok", xai: "xAI" };
const plans = new Map(listExecutionPlans().map(plan => [plan.id, plan]));

export interface MemberRequestQuery {
  key: string | null;
  result: "ok" | "error" | null;
  day: string | null;
  request: string | null;
  record: string | null;
  before: string | null;
  /** A catalog operation the list is narrowed to: its plans' requests. */
  op?: string | null;
}

export interface MemberRequest {
  id: string;
  at: string;
  requestId: string | null;
  operation: string;
  service: string;
  method: string | null;
  path: string | null;
  keyId: string | null;
  keyLabel: string | null;
  status: "ok" | "error" | "unknown";
  upstreamStatus: number | null;
  reason: string;
  latencyMs: number | null;
  tokens: number | null;
  /** Through the member's own subscription or a team connection; never which team connection. */
  via: "personal" | "team" | null;
}

export interface MemberRequestDetail extends MemberRequest {
  inputTokens: number | null; cachedTokens: number | null; outputTokens: number | null; reasoningTokens: number | null;
  /** The allowance admission of this request: null when it was not counted. */
  charge: { credits: number; confirmed: boolean } | null | "unavailable";
}

export interface MemberRequestPage {
  rows: MemberRequest[];
  /** The last listed record, when older records follow it. */
  next: string | null;
  detail: MemberRequestDetail | null;
  /** The owner's keys, newest first, for the key filter. */
  keys: Array<{ id: string; label: string }>;
  /** The name of the operation the list is narrowed to. */
  operation: string | null;
}

interface StoredRequest {
  id: string; request_id: string | null; plan_id: string; key_id: string | null; key_name: string | null; key_prefix: string | null;
  status: string; upstream_status: number | null; error_code: string | null; latency_ms: number | null;
  total_tokens: number | null; input_tokens: number | null; cached_input_tokens: number | null; output_tokens: number | null;
  reasoning_tokens: number | null; created_at: string; connection_kind: string | null;
}

// The owner predicate is bound first in every statement below.
const SELECTION = `SELECT a.id, a.request_id, a.plan_id, a.key_id, k.name AS key_name, k.key_prefix, a.status, a.upstream_status,
    a.error_code, a.latency_ms, a.total_tokens, a.input_tokens, a.cached_input_tokens, a.output_tokens, a.reasoning_tokens,
    a.created_at, c.kind AS connection_kind
  FROM request_audit a
  LEFT JOIN api_keys k ON k.id = a.key_id AND k.user_id = a.user_id
  LEFT JOIN credentials c ON c.id = a.credential_id
  WHERE a.user_id = ? AND a.is_probe = 0`;

function project(row: StoredRequest): MemberRequest {
  const plan = plans.get(row.plan_id);
  const operation = operationOfPlan(row.plan_id);
  const stored = nonNegativeIntegerOrNull(row.upstream_status);
  const upstreamStatus = stored !== null && stored >= 100 && stored <= 599 ? stored : null;
  const surface = row.plan_id.slice(0, row.plan_id.indexOf("."));
  return {
    id: row.id, at: row.created_at, requestId: row.request_id,
    operation: operation?.name ?? "历史操作（当前目录没有）", service: SURFACES[surface] ?? surface,
    method: plan?.method ?? null, path: plan?.path ?? null,
    keyId: row.key_id, keyLabel: row.key_id ? row.key_name ?? row.key_prefix ?? "已删除的密钥" : null,
    status: row.status === "ok" || row.status === "error" ? row.status : "unknown", upstreamStatus,
    reason: requestOutcomeReason({ status: row.status, errorCode: row.error_code, upstreamStatus }).text,
    latencyMs: nonNegativeIntegerOrNull(row.latency_ms), tokens: nonNegativeIntegerOrNull(row.total_tokens),
    via: row.connection_kind === "personal" ? "personal" : row.connection_kind ? "team" : null
  };
}

const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString();

export async function readMemberRequests(env: Pick<Env, "DB">, ownerId: string, query: MemberRequestQuery): Promise<MemberRequestPage> {
  const where: string[] = [], values: unknown[] = [ownerId];
  if (query.key) { where.push("a.key_id = ?"); values.push(query.key); }
  if (query.result === "ok") where.push("a.status = 'ok'");
  if (query.result === "error") where.push("a.status <> 'ok'");
  if (query.day) { where.push("a.created_at >= ? AND a.created_at < ?"); values.push(`${query.day}T00:00:00.000Z`, nextDay(query.day)); }
  if (query.op) { where.push("a.plan_id IN (SELECT value FROM json_each(?))"); values.push(JSON.stringify(operationById(query.op)?.planIds ?? [])); }
  if (query.request) { where.push("(a.request_id = ? OR a.id = ?)"); values.push(query.request, query.request); }
  // The cursor is one of the owner's own records; another account's record id matches nothing.
  if (query.before) { where.push("(a.created_at, a.id) < (SELECT created_at, id FROM request_audit WHERE id = ? AND user_id = ?)"); values.push(query.before, ownerId); }
  const [list, selected, keys] = await Promise.all([
    env.DB.prepare(`${SELECTION}${where.map(clause => ` AND ${clause}`).join("")} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`)
      .bind(...values, MEMBER_REQUEST_PAGE_SIZE + 1).all<StoredRequest>(),
    query.record ? env.DB.prepare(`${SELECTION} AND a.id = ? LIMIT 1`).bind(ownerId, query.record).first<StoredRequest>() : Promise.resolve(null),
    env.DB.prepare("SELECT id, name, key_prefix FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC")
      .bind(ownerId).all<{ id: string; name: string | null; key_prefix: string }>()
  ]);
  const charge = selected ? await env.DB.prepare("SELECT credit_charge, terminal_confirmed FROM credit_admissions WHERE attempt_id = ? AND user_id = ? LIMIT 1")
    .bind(selected.id, ownerId).first<{ credit_charge: number; terminal_confirmed: number }>()
    .then(row => row ? { credits: row.credit_charge, confirmed: row.terminal_confirmed === 1 } : null)
    .catch(() => "unavailable" as const) : null;
  const stored = list.results;
  const rows = stored.slice(0, MEMBER_REQUEST_PAGE_SIZE).map(project);
  return {
    rows,
    next: stored.length > MEMBER_REQUEST_PAGE_SIZE ? rows.at(-1)!.id : null,
    detail: selected ? {
      ...project(selected), inputTokens: nonNegativeIntegerOrNull(selected.input_tokens), cachedTokens: nonNegativeIntegerOrNull(selected.cached_input_tokens),
      outputTokens: nonNegativeIntegerOrNull(selected.output_tokens), reasoningTokens: nonNegativeIntegerOrNull(selected.reasoning_tokens), charge
    } : null,
    keys: keys.results.map(key => ({ id: key.id, label: key.name ? `${key.name} · ${key.key_prefix}` : key.key_prefix })),
    operation: query.op ? operationById(query.op)?.name ?? query.op : null
  };
}
