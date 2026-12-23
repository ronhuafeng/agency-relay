/** The one owner of how the console words a retained request: its result, its charge and why it failed. */
import type { ProviderAttemptErrorCode } from "../proxy/provider-attempt";
import { formatNumber } from "./format";

/** One reason per code a Provider Attempt records; the type admits exactly the writers' codes. */
const reasons: Readonly<Record<ProviderAttemptErrorCode, string>> = {
  upstream_redirect_rejected: "记录了提供商重定向；Relay 不跟随重定向",
  provider_websocket_handshake_invalid: "记录了 WebSocket 握手不符合预期",
  provider_upstream_transport_error: "记录了提供商传输失败；未确证根因",
  client_request_aborted: "记录了客户端取消；不推测取消前任务是否完成",
  missing_egress_proxy_binding: "记录了出口代理绑定缺失；请求未发出",
  missing_egress_proxy_secret: "记录了出口代理密钥缺失；请求未发出",
  provider_response_read_failed: "记录了提供商响应读取失败",
  provider_control_response_read_failed: "记录了提供商控制响应读取失败",
  provider_control_response_too_large: "记录的提供商控制响应超出支持的大小",
  xai_file_binding_failed: "记录了文件归属保存失败",
  invalid_media_metadata: "记录的文件创建响应无法归属到调用者",
  video_start_response_invalid: "记录的视频启动响应缺少必要元数据",
  video_job_binding_failed: "记录了视频任务归属保存失败"
};

/** An upstream HTTP rejection is its own reason: a Provider Attempt records no code for it. */
const upstreamRejection = (status: number | null): string | null =>
  status !== null && status >= 400 ? `上游返回 HTTP ${status}` : null;

/** `kind` is the stable `data-outcome-reason` hook; `text` is copy. */
export type OutcomeReasonKind = "error-code" | "upstream-status" | "unrecorded";

/** The outcome columns as the request recorder writes them. */
export interface StoredOutcome {
  readonly status: "ok" | "error";
  readonly error_code: ProviderAttemptErrorCode | null;
  readonly upstream_status: number | null;
}

/** Why a retained request failed, or that no failure was recorded. */
export function outcomeReason(row: StoredOutcome): { kind: OutcomeReasonKind; text: string } {
  if (row.error_code) return {kind: "error-code", text: reasons[row.error_code]};
  const rejection = row.status === "error" ? upstreamRejection(row.upstream_status) : null;
  if (rejection) return {kind: "upstream-status", text: rejection};
  return {kind: "unrecorded", text: row.status === "error" ? "Relay 记录为失败；具体原因未记录" : "没有记录可确认的失败原因"};
}

/**
 * A request's result in one word. `accepted`: the plan settles at the response headers, so an ok
 * outcome shows only that the upstream accepted it.
 */
export function requestResult(row: { readonly status: "ok" | "error"; readonly accepted: boolean }): { tone: "ok" | "bad" | "no"; label: string } {
  if (row.status === "error") return { tone: "bad", label: "失败" };
  return row.accepted ? { tone: "no", label: "HTTP 已接受" } : { tone: "ok", label: "成功" };
}

/**
 * What a request took from the allowance: nothing (its plan never charges), the recorded receipt,
 * or unknown, because no receipt was found (null) or it could not be read.
 */
export type RequestCharge = { credits: number; confirmed: boolean } | "free" | null | "unavailable";

export function chargeText(charge: RequestCharge): string {
  if (charge === "unavailable") return "暂时无法读取回执";
  if (charge === "free") return "不计额度";
  if (!charge) return "未读到计次回执";
  return `${formatNumber(charge.credits)} credits · 放行即计${charge.confirmed ? "" : "，上游结果未确认"}`;
}
