/**
 * Retained request records: the one reader of request_audit for the organization's request history,
 * its search and an owner's own request list. Read-only metadata; it never consults live routing
 * authority, and bodies, raw resource IDs, provider account IDs and key hashes never enter it.
 *
 * With an owner, the owner predicate is bound first in every statement, so another account's record
 * cannot be listed, opened, used as a cursor or charged against, whatever the filters name; and the
 * connection a record went through is never selected.
 */
import { executionPlanById, surfaceOf, type SurfaceId } from "../plans/execution-plans";
import { operationOfPlan } from "../catalog/catalog";
import { nextUtcDayStart, nonNegativeIntegerOrNull, utcDayStart } from "../records";
import { planOkEvidence } from "./plan-labels";
import { outcomeReason, type OutcomeReason, type RequestCharge } from "./request-outcome";
import { isSafePublicId } from "./public-id";
import { personLabel } from "./format";
import type { AccountKind } from "../auth/types";
import type { ProviderAttemptErrorCode } from "../proxy/provider-attempt";

const REQUEST_RECORD_PAGE_SIZE = 25;

export interface RequestRecordFilters {
  /** UTC days, inclusive. */
  readonly from?: string;
  readonly to?: string;
  /** Records of any of these plans. */
  readonly plans?: readonly string[];
  /** An account, by its ID or its mailbox. */
  readonly user?: string;
  readonly key?: string;
  readonly credential?: string;
  readonly result?: "ok" | "error";
  /** A client correlation or a record number; with `correlationOnly`, a client correlation only. */
  readonly request?: string;
  readonly correlationOnly?: boolean;
  /** The record the page continues from, in `direction` (default older). */
  readonly cursor?: string | null;
  readonly direction?: "older" | "newer";
}

export interface RequestRecord {
  id: string; at: string;
  /** The client correlation, when it is a safe public identifier. */
  requestId: string | null;
  plan: string; method: string; path: string; surface: SurfaceId;
  /** The catalog operation the plan performs. */
  operation: string;
  /** An ok outcome of a plan that settles at the response headers: the upstream accepted, nothing more. */
  accepted: boolean;
  userId: string; account: string; keyId: string; keyName: string;
  /** The shared connection; null for a member's own subscription and in an owner's own view. */
  credentialId: string | null;
  /** Through the owner's own subscription or a team connection. */
  via: "personal" | "team";
  status: "ok" | "error"; upstreamStatus: number | null; errorCode: ProviderAttemptErrorCode | null; latencyMs: number | null;
  tokens: number | null; inputTokens: number | null; cachedTokens: number | null; outputTokens: number | null; reasoningTokens: number | null; costTicks: number | null;
  /** Why it failed; null for an ok outcome. */
  failure: OutcomeReason | null;
}

export interface RequestRecordPage {
  rows: RequestRecord[];
  /** The cursors of the adjacent pages: the last and the first listed record. */
  older: string | null;
  newer: string | null;
}

/** One record by its number, with what it took from the allowance. */
export interface OpenedRequest {
  record: RequestRecord;
  charge: RequestCharge;
}

interface StoredRequest {
  id: string; request_id: string | null; plan_id: string;
  user_id: string; account_kind: AccountKind; email: string | null; display_name: string | null; key_id: string; key_name: string;
  credential_id: string | null; personal: number; status: "ok" | "error";
  upstream_status: number | null; error_code: ProviderAttemptErrorCode | null; latency_ms: number | null;
  total_tokens: number | null; input_tokens: number | null; cached_input_tokens: number | null;
  output_tokens: number | null; reasoning_tokens: number | null; provider_cost_usd_ticks: number | null; created_at: string;
}

// Explicit field allowlist. Every record names its account and key. CROSS JOIN keeps request_audit
// the driving table: an inner join lets the planner start a key filter from api_keys and scan the
// owner's records. A member's own subscription is never named.
function selection(owned: boolean): string {
  return `SELECT a.id, a.request_id, a.plan_id, a.user_id, u.account_kind, u.email, u.display_name,
  a.key_id, CASE WHEN length(k.name) > 256 THEN substr(k.name, 1, 255) || '…' ELSE k.name END AS key_name,
  ${owned ? "NULL" : "CASE WHEN p.credential_id IS NULL THEN a.credential_id END"} AS credential_id, p.credential_id IS NOT NULL AS personal,
  a.status, a.upstream_status,
  a.error_code, a.latency_ms, a.total_tokens, a.input_tokens, a.cached_input_tokens,
  a.output_tokens, a.reasoning_tokens, a.provider_cost_usd_ticks, a.created_at
  FROM request_audit a CROSS JOIN users u ON u.id = a.user_id
  CROSS JOIN api_keys k ON k.id = a.key_id AND k.user_id = a.user_id
  LEFT JOIN personal_codex_connections p ON p.credential_id = a.credential_id`;
}

function project(row: StoredRequest): RequestRecord {
  const plan = executionPlanById(row.plan_id)!;
  return {
    id: row.id, at: row.created_at, requestId: row.request_id !== null && isSafePublicId(row.request_id) ? row.request_id : null,
    plan: plan.id, method: plan.method, path: plan.path, surface: surfaceOf(plan.surfaceGrant),
    operation: operationOfPlan(plan.id)!.name,
    accepted: row.status === "ok" && planOkEvidence(plan.id) === "http_acceptance",
    userId: row.user_id, account: personLabel(row), keyId: row.key_id, keyName: row.key_name,
    credentialId: row.credential_id, via: row.personal ? "personal" : "team",
    status: row.status, upstreamStatus: row.upstream_status, errorCode: row.error_code, latencyMs: nonNegativeIntegerOrNull(row.latency_ms),
    tokens: nonNegativeIntegerOrNull(row.total_tokens), inputTokens: nonNegativeIntegerOrNull(row.input_tokens), cachedTokens: nonNegativeIntegerOrNull(row.cached_input_tokens),
    outputTokens: nonNegativeIntegerOrNull(row.output_tokens), reasoningTokens: nonNegativeIntegerOrNull(row.reasoning_tokens), costTicks: nonNegativeIntegerOrNull(row.provider_cost_usd_ticks),
    failure: row.status === "error" ? outcomeReason({ ...row, status: row.status }) : null
  };
}

/** A receipt counts only for the same attempt, account, key and plan as the selected record. A plan
 * that never charges writes none. */
async function readCharge(env: Pick<Env, "DB">, selected: StoredRequest): Promise<RequestCharge> {
  if (executionPlanById(selected.plan_id)!.creditCharge === 0) return "free";
  try {
    const row = await env.DB.prepare(`SELECT credit_charge, terminal_confirmed FROM credit_admissions
      WHERE attempt_id = ? AND user_id = ? AND key_id IS ? AND plan_id = ? LIMIT 1`)
      .bind(selected.id, selected.user_id, selected.key_id, selected.plan_id).first<{ credit_charge: number; terminal_confirmed: number }>();
    return row ? { credits: row.credit_charge, confirmed: row.terminal_confirmed === 1 } : null;
  } catch {
    return "unavailable";
  }
}

/** `ownerId`: an owner's own records. Absent: every account's. */
interface RequestRecordScope { readonly ownerId?: string }

/** The scope's clause, bound first. A connection test is not an owner's request. */
function owned({ ownerId }: RequestRecordScope): { where: string[]; values: unknown[] } {
  return ownerId === undefined ? { where: [], values: [] } : { where: ["a.user_id = ? AND a.is_probe = 0"], values: [ownerId] };
}

/** The record with this number, read whatever a list's filters are; null when the scope has none. */
export async function readRequestRecord(env: Pick<Env, "DB">, scope: RequestRecordScope, id: string): Promise<OpenedRequest | null> {
  const { where, values } = owned(scope);
  const selected = await env.DB.prepare(`${selection(scope.ownerId !== undefined)} WHERE ${[...where, "a.id = ?"].join(" AND ")} LIMIT 1`)
    .bind(...values, id).first<StoredRequest>();
  return selected ? { record: project(selected), charge: await readCharge(env, selected) } : null;
}

export async function readRequestRecords(env: Pick<Env, "DB">, scope: RequestRecordScope, filters: RequestRecordFilters): Promise<RequestRecordPage> {
  const owner = scope.ownerId;
  const ownerValues = owner === undefined ? [] : [owner];
  const { where, values } = owned(scope);
  const filter = (sql: string, ...bound: unknown[]) => { where.push(sql); values.push(...bound); };
  if (filters.from) filter("a.created_at >= ?", utcDayStart(filters.from));
  if (filters.to) filter("a.created_at < ?", nextUtcDayStart(filters.to));
  if (filters.plans) filter("a.plan_id IN (SELECT value FROM json_each(?))", JSON.stringify(filters.plans));
  if (filters.user) filter("(a.user_id = ? OR u.email = ?)", filters.user, filters.user);
  if (filters.key) filter("a.key_id = ?", filters.key);
  if (filters.credential) filter("a.credential_id = ?", filters.credential);
  if (filters.result) filter("a.status = ?", filters.result);
  if (filters.request) {
    if (filters.correlationOnly) filter("a.request_id = ?", filters.request);
    else filter("(a.request_id = ? OR a.id = ?)", filters.request, filters.request);
  // The totals beside the list count no connection test, so it holds none; its identifier still finds one.
  } else if (owner === undefined) filter("a.is_probe = 0");
  const newer = filters.direction === "newer";
  if (filters.cursor) {
    // The cursor is a record in the same scope; any other identifier matches nothing. The leading
    // inclusive bound lets the time index seek to it.
    const op = newer ? ">" : "<";
    const cursor = (columns: string) => `(SELECT ${columns} FROM request_audit WHERE id = ?${owner === undefined ? "" : " AND user_id = ?"})`;
    filter(`a.created_at ${op}= ${cursor("created_at")} AND (a.created_at, a.id) ${op} ${cursor("created_at, id")}`,
      filters.cursor, ...ownerValues, filters.cursor, ...ownerValues);
  }
  const order = newer ? "ASC" : "DESC";
  const stored = (await env.DB.prepare(`${selection(owner !== undefined)}${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY a.created_at ${order}, a.id ${order} LIMIT ?`)
    .bind(...values, REQUEST_RECORD_PAGE_SIZE + 1).all<StoredRequest>()).results;
  const hasMore = stored.length > REQUEST_RECORD_PAGE_SIZE;
  const rows = stored.slice(0, REQUEST_RECORD_PAGE_SIZE).map(project);
  if (newer) rows.reverse();
  return {
    rows,
    older: rows.length && (newer ? filters.cursor : hasMore) ? rows.at(-1)!.id : null,
    newer: rows.length && (newer ? hasMore : filters.cursor) ? rows[0]!.id : null
  };
}
