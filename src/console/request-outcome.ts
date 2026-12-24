/** The one owner of how the console words a retained request: its result, its charge and why it failed. */
import type { ProviderAttemptErrorCode } from "../proxy/provider-attempt";
import { formatNumber } from "./format";

/** One reason per code a Provider Attempt records; the type admits exactly the writers' codes. */
const reasons: Readonly<Record<ProviderAttemptErrorCode, string>> = {
  upstream_redirect_rejected: "提供商返回重定向，Relay 不跟随重定向",
  provider_websocket_handshake_invalid: "WebSocket 握手不符合预期",
  provider_upstream_transport_error: "提供商传输失败，未确证根因",
  client_request_aborted: "客户端取消，不推测取消前任务是否完成",
  missing_egress_proxy_binding: "出口代理绑定缺失，请求未发出",
  missing_egress_proxy_secret: "出口代理密钥缺失，请求未发出",
  provider_response_read_failed: "提供商响应读取失败",
  provider_control_response_read_failed: "提供商控制响应读取失败",
  provider_control_response_too_large: "提供商控制响应超出支持的大小",
  xai_file_binding_failed: "文件归属保存失败",
  invalid_media_metadata: "文件创建响应无法归属到调用者",
  video_start_response_invalid: "视频启动响应缺少必要元数据",
  video_job_binding_failed: "视频任务归属保存失败"
};

/** An upstream HTTP rejection is its own reason: a Provider Attempt records no code for it. */
const upstreamRejection = (status: number | null): string | null =>
  status !== null && status >= 400 ? `上游返回 HTTP ${status}` : null;

/** `kind` is the stable `data-outcome-reason` hook; `text` is copy. */
export type OutcomeReasonKind = "error-code" | "upstream-status" | "unrecorded";

export interface OutcomeReason { readonly kind: OutcomeReasonKind; readonly text: string }

/** The outcome columns as the request recorder writes them. */
export interface StoredOutcome {
  readonly status: "ok" | "error";
  readonly error_code: ProviderAttemptErrorCode | null;
  readonly upstream_status: number | null;
}

/** Why a retained request failed. */
export function outcomeReason(row: StoredOutcome & { readonly status: "error" }): OutcomeReason {
  if (row.error_code) return {kind: "error-code", text: reasons[row.error_code]};
  const rejection = upstreamRejection(row.upstream_status);
  return rejection ? {kind: "upstream-status", text: rejection} : {kind: "unrecorded", text: "原因未记录"};
}

/**
 * A request's result in one word. `accepted`: the plan settles at the response headers, so an ok
 * outcome shows only that the upstream accepted it.
 */
export function requestResult(row: { readonly status: "ok" | "error"; readonly accepted: boolean }): { tone: "ok" | "bad" | "no"; label: string } {
  if (row.status === "error") return { tone: "bad", label: "失败" };
  return row.accepted ? { tone: "no", label: "HTTP 已接受" } : { tone: "ok", label: "成功" };
}

type RecordedOutcome = Parameters<typeof requestResult>[0] & { readonly failure: OutcomeReason | null; readonly upstreamStatus: number | null };

/** A result as a list states it: a failure by its cause. */
export function listedResult(row: RecordedOutcome): ReturnType<typeof requestResult> {
  const result = requestResult(row);
  return row.failure ? { ...result, label: row.failure.kind === "unrecorded" ? `${result.label}，${row.failure.text}` : row.failure.text } : result;
}

/** The one sentence a record opens with: its result, its cause and the upstream status it was recorded with. */
export function outcomeSentence(row: RecordedOutcome): string {
  const { failure, upstreamStatus } = row;
  if (row.status === "ok" && row.accepted) return `上游已接受${upstreamStatus === null ? "" : `（HTTP ${upstreamStatus}）`}，没有记录后续结果。`;
  // A rejection's cause already is its status.
  const upstream = failure?.kind === "upstream-status" ? "" : upstreamStatus === null ? "，没有记录上游状态" : `，上游返回 HTTP ${upstreamStatus}`;
  return failure ? `请求失败，${failure.text}${upstream}。` : `请求成功${upstream}。`;
}

/**
 * What a request took from the allowance: nothing (its plan never charges), the recorded receipt,
 * or unknown, because no receipt was found (null) or it could not be read.
 */
export type RequestCharge = { credits: number; confirmed: boolean } | "free" | null | "unavailable";

export function chargeText(charge: RequestCharge): string {
  if (charge === "unavailable") return "计次回执暂时无法读取";
  if (charge === "free") return "不计额度";
  if (!charge) return "没有找到计次回执，不确定是否已计";
  return `放行时已计 ${formatNumber(charge.credits)} credit${charge.credits === 1 ? "" : "s"}${charge.confirmed ? "" : "，上游结果未确认"}`;
}
