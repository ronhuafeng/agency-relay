import { KEY_CAP_RULE } from "../key-label";
const callbackMismatch = "回调地址与这次登录不匹配。请重新打开登录，完成后粘贴新的回调地址。";
const exchangeFailed = "授权没有完成，请重新打开登录。";
const errors: Readonly<Record<string, string>> = {
  xai_access_denied: "账号尚未获准使用所选 xAI 连接。管理员可在「成员与服务」检查连接权限。",
  xai_access_changed: "连接或授权已变化。请查看当前状态，再决定是否更改。",
  invalid_xai_access: "请重新打开账号详情，选择要更改的 xAI 连接权限。",
  credit_defaults_changed: "组织额度已变化，这次没有保存。请先查看当前额度，再确认修改。",
  credit_policy_rejected: "这个账号的额度已变化，这次没有保存。请先查看当前额度，再确认修改。",
  service_not_found: "没有这个服务账号，或当前管理权限已改变。请返回我的空间重新查看。",
  service_owner_changed: "管理人未更新：成员、权限或分配已变化，请刷新后重新确认。",
  invalid_service_owner_selection: "请选择一位已启用的成员作为管理人，或选择移除分配。不选择则不会更改当前管理人。",
  invalid_service_owner_revision: "请重新打开管理人表单，确认当前分配。",
  service_name_conflict: "该服务名称已被使用，请使用其他名称。",
  invalid_service_name: "请填写 1 至 64 个字符的服务名称，不含控制字符。",
  service_identity_changed: "账号身份已变化，请重新查看目标后再操作。",
  human_identity_required: "只有已确认组织邮箱的成员可以登录或成为管理员。服务账号不能迁移为成员。",
  invalid_email: "请填写有效的组织邮箱。",
  invalid_email_domain: "请使用组织允许的邮箱域名。",
  email_conflict: "这个邮箱已属于另一个账号，不能合并。",
  lifecycle_rejected: "成员状态已变化，请查看当前状态后再操作。",
  last_active_admin: "必须保留至少一名可以登录的启用管理员。",
  protected_administrator: "此管理员账号受保护。降级、停用或更改登录邮箱前，需由运维人员解除保护。",
  console_identity_changed: "登录身份已经改变，请重新登录后查看当前状态。",
  key_submission_required: "请重新打开密钥表单后提交。",
  key_submission_mismatch: "这次提交已用于其他内容。请先查看当前密钥，再重新打开表单。",
  key_inventory_changed: "密钥状态已变化，这次没有创建密钥。请先查看当前密钥，再重新填写。",
  key_family_cap: `已达上限：${KEY_CAP_RULE}。过期密钥不占名额。请选一个不再使用的密钥，撤销它所有仍有效的版本。`,
  key_family_overlap: "这个密钥正在更换，新旧两个密钥都还有效。请先撤销其中一个，再继续更换。",
  surface_not_entitled: "所选服务当前没有可用额度（需要大于 0 或不限），暂时不能创建密钥。",
  invalid_key_name: "请填写 1 至 64 个字符的密钥名称。",
  missing_label: "请填写连接名称。",
  invalid_credential_label: "请填写 1 至 64 个字符的连接名称，不含控制字符。",
  missing_surface_grants: "请至少选择一项服务。",
  missing_codex_credential_id: "请为 Codex 选择上游连接。",
  missing_grok_credential_id: "请为 Grok 选择上游连接。",
  missing_xai_credential_id: "请为 xAI API 选择上游连接。",
  invalid_expires_at_utc: "请填写有效的 UTC 到期时间，或留空。",
  invalid_expires_at: "请重新选择有效期。",
  expiry_in_past: "到期时间必须晚于现在。",
  expiry_too_far: "有效期最多为一年，请重新选择。",
  invalid_monthly_allowance: "每月额度必须是大于或等于 0 的整数。",
  surface_disabled: "这个客户端没有可用额度。请检查个人额度和组织默认额度。",
  replacement_bindings_unavailable: "原绑定当前不可用或不完整，请管理员处理后重试。",
  credential_not_selectable: "这个上游连接已不可用，请重新选择。",
  credential_paused: "这个 ChatGPT 连接已暂停接收请求。请管理员恢复，或改用其他连接。",
  credential_admission_unconfirmed: "接收请求的更改结果尚未确认。请先查看当前状态，不要重复提交。",
  invalid_daily_usage_settings: "这次没有保存。请重新打开每日用量设置后再试。",
  invalid_daily_usage_percent: "上限必须是 0 到 100 的整数。",
  missing_daily_usage_default: "启用每日上限时，请填写默认每日上限。",
  invalid_daily_usage_date: "指定日期必须是 UTC 的今天或之后。",
  daily_usage_settings_changed: "连接的额度或每日用量设置已变化。请查看当前连接后再保存。",
  daily_usage_allowance_unavailable: "这次没有保存。暂时无法读取上游剩余额度，请重新打开当前连接后再试。",
  credential_binding_changed: "密钥或连接已变化，这次没有更改绑定。请先查看当前状态，再确认。",
  credential_default_unavailable: "默认上游连接当前不可用。请管理员检查上游连接和默认设置。",
  credential_disconnect_rejected: "没有断开：这条连接的状态已经变化。请查看当前连接后再操作。",
  credential_disconnect_blocked: "还有有效密钥在使用这个连接。请先迁移或撤销这些密钥，再断开。",
  missing_replacement_credential_id: "请选择兼容的替代连接。",
  missing_credential_id: "请选择上游连接。",
  retirement_target_required: "请明确选择要迁移的密钥或默认连接。",
  retirement_unchanged: "这次没有迁移任何项目。请先查看当前绑定和默认连接，再确认。",
  credential_cleanup_not_ready: "此连接尚未断开，不能清理旧凭据。请先查看当前连接。",
  key_not_active: "这个密钥已不可用，请刷新后查看当前状态。",
  key_not_found: "没有找到这个密钥，请刷新后查看当前状态。",
  user_inactive: "这个账号已停用，不能创建或更换密钥。请联系管理员。",
  admin_auth_required: "登录已过期，请重新登录后查看当前状态。",
  admin_required: "这项操作需要管理员权限，请联系管理员。",
  reauth_required: "上游授权已失效，请重新连接。",
  codex_token_refresh_failed: "刷新失败：上游服务暂时无法完成刷新。请稍后重试；页面上的连接状态不代表上游可用。",
  grok_token_refresh_failed: "刷新失败：上游服务暂时无法完成刷新。请稍后重试；页面上的连接状态不代表上游可用。",
  missing_access_token: "刷新失败：上游返回的凭据不完整。请先查看当前连接。",
  credential_inactive: "这个连接当前不可用，请查看连接状态后重新连接。",
  credential_lifecycle_changed: "连接在刷新期间发生了变化，请查看当前状态后再操作。",
  verification_forbidden: "这次测试或切换没有执行：连接、密钥绑定或登录已变化。请查看当前状态后再操作。",
  verification_busy: "测试过于频繁，或同一测试仍在进行。请稍后再试。",
  policy_changed: "出口设置已被更改，或一分钟内切换过多。请查看当前出口后再确认。",
  missing_oauth_code: callbackMismatch,
  oauth_session_not_found: callbackMismatch,
  oauth_session_expired: "这次登录已过期。请重新打开登录，完成后粘贴新的回调地址。",
  oauth_session_mismatch: callbackMismatch,
  oauth_credential_mismatch: callbackMismatch,
  chatgpt_oauth_exchange_failed: exchangeFailed,
  grok_oauth_exchange_failed: exchangeFailed,
  personal_connection_changed: "回调地址不匹配，或登录、连接已变化。请返回个人订阅重新操作。",
  personal_account_connected: "这个 ChatGPT 账号已经连接过，没有重复添加。如果它在你的个人订阅中，请对那条连接重新授权；要添加另一个账号，请先在 ChatGPT 切换登录。",
  personal_account_mismatch: "这次登录的是另一个 ChatGPT 账号，连接没有恢复。请先在 ChatGPT 切换到原来的账号，再重新授权。",
  personal_codex_identity_required: "授权没有完成：ChatGPT 没有返回可核对的账号。请重新授权。",
  confirm_required: "请先确认这次操作。"
};

export function consoleErrorMessage(code: string | null): string {
  const message = code && Object.hasOwn(errors, code) ? errors[code] : undefined;
  return message ?? "这次操作没有执行。请检查填写的内容和当前状态，再提交。";
}
/** The rendered copy plus a stable code for `data-error-code`; tests assert the code, not the sentence. */
export function consoleError(code: string | null | undefined): {readonly message: string; readonly error_code: string} {
  return {message: consoleErrorMessage(code ?? null), error_code: code ?? "unknown"};
}
export function consoleErrorCode(value: unknown): unknown {
  return value && typeof value === "object" && "error" in value && value.error && typeof value.error === "object" && "code" in value.error ? value.error.code : null;
}

/** What a denied request says about its session: the login ended, or this login may not do it. */
export type ConsoleDenial = "login" | "authority";
export function consoleDenialReason(status: number, code: unknown): ConsoleDenial {
  return status === 401 || status === 403 && (code === "admin_auth_required" || code === "console_identity_changed") ? "login" : "authority";
}

export function readConsoleRejection(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("error" in value)) return null;
  const error = value.error;
  if (typeof error !== "object" || error === null || !("message" in error) || typeof error.message !== "string") return null;
  return consoleErrorMessage("code" in error && typeof error.code === "string" ? error.code : null);
}
