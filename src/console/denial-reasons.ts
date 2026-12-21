/**
 * The words for a refusal before dispatch, keyed by the error code the client received. A code
 * outside this list still shows, as itself, so a new refusal is never silently merged into another.
 */
const REASONS: Readonly<Record<string, string>> = {
  invalid_api_key: "密钥已撤销",
  api_key_expired: "密钥已过期",
  scope_denied: "密钥不含这个服务",
  user_inactive: "账号已停用",
  surface_credit_exhausted: "额度用完",
  surface_disabled: "服务未对账号开放",
  credit_read_unavailable: "额度暂时无法读取",
  credit_configuration_invalid: "额度暂时无法读取",
  reauth_required: "连接需要重新连接",
  credential_inactive: "连接不可用",
  credential_paused: "连接已暂停接收请求",
  missing_credential: "绑定的连接已删除",
  codex_binding_unavailable: "密钥没有可用的 Codex 连接",
  personal_connection_required: "需要个人连接",
  personal_connection_unavailable: "个人连接不可用",
  personal_codex_unavailable: "个人连接不可用",
  xai_access_denied: "没有这条连接的 xAI 权限",
  method_not_allowed: "不支持的请求方法",
  path_not_allowed: "不支持的路径",
  query_credential_not_allowed: "地址里带有凭据",
  server_error: "Relay 内部错误"
};

export function denialReason(code: string): string {
  return Object.hasOwn(REASONS, code) ? REASONS[code]! : code;
}
