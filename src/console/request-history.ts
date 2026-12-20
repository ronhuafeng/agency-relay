/** Read-only projection of retained request metadata. Never consult live routing authority. */
import { executionPlanPresentation, listExecutionPlans } from "../plans/execution-plans";
import { inventoryUrl } from "./ui/href";
import { isSafePublicId } from "./public-id";
import { parseRequestHistoryQuery, type RequestHistoryQuery } from "./request-history-query";
import { nextUtcDayStart, nonNegativeIntegerOrNull, utcDayStart } from "../records";
import { adminHref } from "./ui/href";

export const REQUEST_HISTORY_PAGE_SIZE = 25;
const diagnosticUrl = "https://github.com/ronhuafeng/agency-relay/blob/main/docs/operate/debug-transport.md";
const plans = listExecutionPlans();
const safeId = (value: unknown): string | null => typeof value === "string" && isSafePublicId(value) ? value : null;

interface StoredRequest {
  id: string; request_id: string | null; plan_id: string;
  user_id: string; current_email: string | null; service_name: string | null; key_id: string | null; current_key_name: string | null;
  credential_id: string | null; status: string;
  upstream_status: number | null; error_code: string | null; latency_ms: number | null;
  total_tokens: number | null; input_tokens: number | null; cached_input_tokens: number | null;
  output_tokens: number | null; reasoning_tokens: number | null; provider_cost_usd_ticks: number | null; created_at: string;
}

// Explicit field allowlist. Bodies, raw resource IDs,
// account provider IDs, key hashes and live credentials never enter this read model.
const selection = `SELECT a.id, a.request_id, a.plan_id, a.user_id,
  CASE WHEN length(u.email) > 254 THEN substr(u.email, 1, 253) || '…' ELSE u.email END AS current_email,
  CASE WHEN u.account_kind = 'service' THEN u.display_name END AS service_name,
  a.key_id, CASE WHEN length(k.name) > 256 THEN substr(k.name, 1, 255) || '…' ELSE k.name END AS current_key_name,
  CASE WHEN c.credential_id IS NULL THEN a.credential_id END AS credential_id,
  a.status, a.upstream_status,
  a.error_code, a.latency_ms, a.total_tokens, a.input_tokens, a.cached_input_tokens,
  a.output_tokens, a.reasoning_tokens, a.provider_cost_usd_ticks, a.created_at
  FROM request_audit a LEFT JOIN users u ON u.id = a.user_id
  LEFT JOIN api_keys k ON k.id = a.key_id AND k.user_id = a.user_id
  LEFT JOIN personal_codex_connections c ON c.credential_id = a.credential_id`;

const reasons: Record<string, { reason: string; check: "key" | "person" | "diagnosis" }> = {
  invalid_api_key: { reason: "Relay 记录了密钥验证拒绝", check: "key" },
  scope_denied: { reason: "Relay 记录了服务权限拒绝", check: "key" },
  surface_not_entitled: { reason: "Relay 记录了服务未启用", check: "person" },
  surface_credit_exhausted: { reason: "Relay 记录了额度不足", check: "person" },
  missing_credential_binding: { reason: "Relay 记录了缺少固定的上游连接绑定", check: "key" },
  invalid_credential_binding: { reason: "Relay 记录了固定的上游连接绑定不可用", check: "key" },
  missing_credential: { reason: "Relay 记录了绑定的上游连接不可用", check: "key" },
  missing_credential_token: { reason: "Relay 记录了上游连接凭据缺失", check: "key" },
  reauth_required: { reason: "Relay 记录了上游连接需要重新授权", check: "key" },
  upstream_transport_failed: { reason: "记录了上游传输失败；未确证根因", check: "diagnosis" },
  provider_upstream_transport_error: { reason: "记录了提供商传输失败；未确证根因", check: "diagnosis" },
  client_request_aborted: { reason: "记录了客户端取消；不推测取消前任务是否完成", check: "diagnosis" },
  video_start_response_invalid: { reason: "记录的视频启动响应缺少必要元数据", check: "diagnosis" },
  video_job_binding_failed: { reason: "记录了视频任务归属保存失败", check: "diagnosis" },
  video_capability_missing: { reason: "记录的视频能力元数据缺失", check: "diagnosis" },
  xai_file_binding_failed: { reason: "记录了文件归属保存失败", check: "diagnosis" },
  provider_response_read_failed: { reason: "记录了提供商响应读取失败", check: "diagnosis" },
  provider_control_response_read_failed: { reason: "记录了提供商控制响应读取失败", check: "diagnosis" },
  provider_websocket_handshake_invalid: { reason: "记录了 WebSocket 握手不符合预期", check: "diagnosis" },
  response_observation_parse_failed: { reason: "记录了用量观测解析失败；不单独证明客户任务失败", check: "diagnosis" },
  response_observation_skipped: { reason: "记录了用量观测跳过；不单独证明客户任务失败", check: "diagnosis" }
};

export interface RequestHistoryRecord {
  id: string; href: string; at: string; requestId: string | null; plan: string | null;
  service: string; path: string | null; catalogMethod: string | null;
  userId: string | null; currentEmail: string | null; serviceName: string | null; keyId: string | null; currentKeyName: string | null;
  credentialKey: string | null; credentialId: string | null; status: "ok" | "error" | "unknown"; upstreamStatus: number | null;
  errorCode: string | null; unrecognizedError: boolean; latencyMs: number | null;
  tokens: number | null; inputTokens: number | null; cachedTokens: number | null; outputTokens: number | null; reasoningTokens: number | null; costTicks: number | null;
  reason: string; check: { href: string; label: string };
}

function project(row: StoredRequest, baseUrl: string): RequestHistoryRecord {
  const id = safeId(row.id) ?? "", plan = safeId(row.plan_id), userId = safeId(row.user_id), keyId = safeId(row.key_id);
  const credentialId = safeId(row.credential_id);
  const catalog = plans.find(candidate => candidate.id === plan);
  const recognized = row.error_code ? reasons[row.error_code] : undefined;
  const personUrl = userId ? adminHref("people", {person: userId}) : null;
  const check = recognized?.check === "key" && personUrl && keyId
    ? { href: `${personUrl}&key=${encodeURIComponent(keyId)}`, label: "核对当前密钥状态" }
    : recognized?.check === "person" && personUrl
      ? { href: personUrl, label: "核对当前账号与服务额度" }
      : { href: diagnosticUrl, label: "查看只读诊断说明" };
  const upstreamStatus = nonNegativeIntegerOrNull(row.upstream_status);
  return {
    id, href: inventoryUrl(baseUrl, { record: id }, "request-detail"), at: row.created_at, requestId: safeId(row.request_id), plan,
    service: catalog ? executionPlanPresentation(catalog.id).usageLabel : "历史服务（当前目录无标签）",
    path: catalog ? catalog.path : null,
    catalogMethod: catalog?.method ?? null, userId, currentEmail: row.current_email, serviceName: row.service_name,
    keyId, currentKeyName: row.current_key_name,
    credentialKey: credentialId && plan?.startsWith("codex.") ? `chatgpt:${credentialId}`
      : credentialId && plan?.startsWith("grok.") ? `grok:${credentialId}` : null,
    credentialId,
    status: row.status === "ok" || row.status === "error" ? row.status : "unknown",
    upstreamStatus: upstreamStatus !== null && upstreamStatus >= 100 && upstreamStatus <= 599 ? upstreamStatus : null,
    errorCode: recognized ? row.error_code : null, unrecognizedError: Boolean(row.error_code && !recognized), latencyMs: nonNegativeIntegerOrNull(row.latency_ms),
    tokens: nonNegativeIntegerOrNull(row.total_tokens), inputTokens: nonNegativeIntegerOrNull(row.input_tokens), cachedTokens: nonNegativeIntegerOrNull(row.cached_input_tokens), outputTokens: nonNegativeIntegerOrNull(row.output_tokens), reasoningTokens: nonNegativeIntegerOrNull(row.reasoning_tokens), costTicks: nonNegativeIntegerOrNull(row.provider_cost_usd_ticks),
    reason: recognized?.reason ?? (row.error_code ? "错误原因未能安全识别" : row.status === "error" ? "Relay 记录为失败；具体原因未记录" : "没有记录可确认的失败原因"), check
  };
}

export interface RequestHistoryModel {
  query: RequestHistoryQuery; listUrl: string; retentionDays: number | null;
  rows: RequestHistoryRecord[]; detail: RequestHistoryRecord | null;
  detailAdmission: {credit_charge: number} | null | "unavailable";
  previousUrl: string | null; nextUrl: string | null;
  services: Array<{ id: string; label: string }>;
}

export function requestHistoryFilterOptions(env: Env): Pick<RequestHistoryModel, "retentionDays" | "services"> {
  const retention = Number(env.REQUEST_AUDIT_RETENTION_DAYS);
  return {retentionDays: Number.isInteger(retention) && retention >= 1 && retention <= 3650 ? retention : null,
    services: plans.map(plan => ({id: plan.id, label: `${executionPlanPresentation(plan.id).usageLabel} · ${plan.method} ${plan.path}`}))};
}

async function requestAdmission(env: Env, row: StoredRequest) {
  return env.DB.prepare(`SELECT credit_charge FROM credit_admissions
    WHERE attempt_id = ? AND user_id = ? AND key_id IS ? AND plan_id = ? LIMIT 1`)
    .bind(row.id, row.user_id, row.key_id, row.plan_id).first<{credit_charge: number}>();
}

export async function readRequestHistory(env: Env, url: URL): Promise<RequestHistoryModel> {
  const query = parseRequestHistoryQuery(url);
  const listUrl = inventoryUrl(`${url.pathname}${url.search}`, { record: null });
  const base: RequestHistoryModel = { query, listUrl, ...requestHistoryFilterOptions(env), rows: [], detail: null, detailAdmission: null, previousUrl: null, nextUrl: null };
  const where: string[] = [], values: unknown[] = [];
  const filter = (sql: string, value: unknown) => { where.push(sql); values.push(value); };
  if (query.from) filter("a.created_at >= ?", utcDayStart(query.from));
  if (query.to) filter("a.created_at < ?", nextUtcDayStart(query.to));
  if (query.plan) filter("a.plan_id = ?", query.plan);
  if (query.user) { where.push("(a.user_id = ? OR u.email = ?)"); values.push(query.user, query.user); }
  if (query.result === "unknown") where.push("a.status NOT IN ('ok', 'error')");
  else if (query.result) filter("a.status = ?", query.result);
  if (query.recordId) filter("a.id = ?", query.recordId);
  if (query.request) {
    if (query.requestType === "correlation") filter("a.request_id = ?", query.request);
    else { where.push("(a.request_id = ? OR a.id = ?)"); values.push(query.request, query.request); }
  }
  const newer = query.direction === "newer";
  // The leading inclusive bound is implied by the keyset comparison. It lets the time index
  // seek to the cursor; the OR alone makes every later page walk from the newest record.
  if (query.cursor) { where.push(`a.created_at ${newer ? ">=" : "<="} ? AND (a.created_at ${newer ? ">" : "<"} ? OR (a.created_at = ? AND a.id ${newer ? ">" : "<"} ?))`); values.push(query.cursor.at, query.cursor.at, query.cursor.at, query.cursor.id); }
  const [result, selected] = await Promise.all([
    env.DB.prepare(`${selection} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY a.created_at ${newer ? "ASC" : "DESC"}, a.id ${newer ? "ASC" : "DESC"} LIMIT ?`).bind(...values, REQUEST_HISTORY_PAGE_SIZE + 1).all<StoredRequest>(),
    query.record ? env.DB.prepare(`${selection} WHERE a.id = ? LIMIT 1`).bind(query.record).first<StoredRequest>() : Promise.resolve(null)
  ]);
  const detailAdmission = selected ? await requestAdmission(env, selected).catch(() => "unavailable" as const) : null;
  const stored = result.results ?? [];
  const hasMore = stored.length > REQUEST_HISTORY_PAGE_SIZE;
  const rows = stored.slice(0, REQUEST_HISTORY_PAGE_SIZE).map(row => project(row, listUrl));
  if (newer) rows.reverse();
  const pageUrl = (row: RequestHistoryRecord, direction: "older" | "newer") => inventoryUrl(listUrl, { audit_cursor: btoa(JSON.stringify([row.at, row.id])).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""), audit_direction: direction });
  return { ...base, rows, detailAdmission, detail: selected ? project(selected, listUrl) : null,
    previousUrl: rows.length && (newer ? hasMore : query.cursor) ? pageUrl(rows[0]!, "newer") : null,
    nextUrl: rows.length && (newer ? query.cursor : hasMore) ? pageUrl(rows.at(-1)!, "older") : null };
}
