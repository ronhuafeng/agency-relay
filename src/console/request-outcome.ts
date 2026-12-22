/** The one owner of how the console reads a retained request's outcome and explains its failure. */
import type { ProviderAttemptErrorCode } from "../proxy/provider-attempt";
import { nonNegativeIntegerOrNull } from "../records";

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
  video_start_response_invalid: "记录的视频启动响应缺少必要元数据",
  video_job_binding_failed: "记录了视频任务归属保存失败"
};

export const recognizedErrorCode = (code: string | null): code is ProviderAttemptErrorCode => code !== null && Object.hasOwn(reasons, code);

/** An upstream HTTP rejection is its own reason: a Provider Attempt records no code for it. */
const upstreamRejection = (status: number | null): string | null =>
  status !== null && status >= 400 && status <= 599 ? `上游返回 HTTP ${status}` : null;

/** `kind` is the stable `data-outcome-reason` hook; `text` is copy. */
export type OutcomeReasonKind = "error-code" | "unrecognized-code" | "upstream-status" | "unrecorded";

function requestOutcomeReason(row: { readonly status: string; readonly errorCode: string | null; readonly upstreamStatus: number | null }): { kind: OutcomeReasonKind; text: string } {
  if (recognizedErrorCode(row.errorCode)) return {kind: "error-code", text: reasons[row.errorCode]};
  if (row.errorCode) return {kind: "unrecognized-code", text: "错误原因未能安全识别"};
  const rejection = row.status === "error" ? upstreamRejection(row.upstreamStatus) : null;
  if (rejection) return {kind: "upstream-status", text: rejection};
  return {kind: "unrecorded", text: row.status === "error" ? "Relay 记录为失败；具体原因未记录" : "没有记录可确认的失败原因"};
}

export interface RequestOutcome {
  status: "ok" | "error" | "unknown";
  /** Only a real HTTP status (100..599) the upstream returned. */
  upstreamStatus: number | null;
  reason: { kind: OutcomeReasonKind; text: string };
}

/** A retained row's outcome as every console page reads it. */
export function normalizeOutcome(row: { readonly status: string; readonly error_code: string | null; readonly upstream_status: unknown }): RequestOutcome {
  const stored = nonNegativeIntegerOrNull(row.upstream_status);
  const upstreamStatus = stored !== null && stored >= 100 && stored <= 599 ? stored : null;
  return {
    status: row.status === "ok" || row.status === "error" ? row.status : "unknown",
    upstreamStatus,
    reason: requestOutcomeReason({ status: row.status, errorCode: row.error_code, upstreamStatus })
  };
}
