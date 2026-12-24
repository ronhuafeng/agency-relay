/**
 * The words for a refusal before dispatch, keyed by the error code the client received: its reason,
 * and for a member what it means and what they can do. Every refusal Relay itself can make before
 * dispatch has its words here. A code outside this list still shows, as itself, so a new refusal is
 * never silently merged into another; HTTP status codes and provider codes are never translated.
 */
interface DenialWords {
  readonly reason: string;
  /** What it means and what to do about it. 这个服务 stands for the services that were refused. */
  readonly help?: string;
  /** Who changes it: the member with an action, or an administrator; absent when neither does. */
  readonly next?: { readonly text: string; readonly action?: undefined } | { readonly action: { readonly label: string; readonly view: "keys" | "credentials" } };
}

const KEYS = { action: { label: "密钥与客户端", view: "keys" } } as const;
const ADMINISTRATOR = { text: "由管理员处理后自动恢复，不需要更换密钥。" } as const;
const PERSONAL = {
  reason: "个人连接不可用", help: "你的个人订阅现在不可用，重新授权后恢复。",
  next: { action: { label: "重新授权个人订阅", view: "credentials" } }
} as const;

const UNUSABLE = { reason: "连接不可用", help: "密钥使用的连接现在不可用，需要管理员处理。", next: ADMINISTRATOR } as const;
const REFRESH = { reason: "连接刷新失败", help: "密钥使用的连接暂时无法刷新，请稍后重试。持续失败时，个人订阅请重新授权，团队连接请告诉管理员。" } as const;

const DENIALS: Readonly<Record<string, DenialWords>> = {
  invalid_api_key: { reason: "密钥已撤销", help: "这把密钥已撤销，不会恢复。创建一把新密钥。", next: KEYS },
  api_key_expired: { reason: "密钥已过期", help: "这把密钥已过期。更换密钥后，在使用它的地方换上新密钥。", next: KEYS },
  scope_denied: { reason: "密钥不含这个服务", help: "这把密钥不含这个服务。换用含这个服务的密钥，或创建一把新密钥。", next: KEYS },
  user_inactive: { reason: "账号已停用", help: "账号已停用。只有管理员能重新启用。", next: ADMINISTRATOR },
  surface_credit_exhausted: {
    reason: "额度用完", help: "请管理员提高额度，提高后立即生效。",
    next: { text: "这个服务的所有连接都计入额度，个人订阅也一样。被拒的请求没有到达上游，不计额度。" }
  },
  surface_disabled: { reason: "服务未对账号开放", help: "这个服务没有对你开放。请求在到达上游前被 Relay 拒绝。", next: ADMINISTRATOR },
  credit_read_unavailable: { reason: "额度暂时无法读取" },
  credit_configuration_invalid: { reason: "额度暂时无法读取" },
  reauth_required: { reason: "连接需要重新连接", help: "密钥使用的连接需要重新连接：个人订阅由你重新授权，团队连接由管理员处理。这不是密钥或客户端的问题。" },
  credential_inactive: UNUSABLE,
  credential_paused: { reason: "连接已暂停接收请求", help: "密钥使用的连接已暂停接收请求，需要管理员恢复。", next: ADMINISTRATOR },
  credential_binding_unavailable: { reason: "密钥绑定的连接已变化" },
  credential_lifecycle_changed: { reason: "连接在刷新期间已变化" },
  missing_credential_token: UNUSABLE,
  codex_token_refresh_failed: REFRESH,
  grok_token_refresh_failed: REFRESH,
  subscription_daily_usage_exhausted: { reason: "连接今日已达上限", help: "密钥使用的连接今天已达到每日上限。上限按 UTC 日计算，不是你的额度。" },
  subscription_daily_usage_unavailable: { reason: "连接的每日用量暂时无法读取" },
  upstream_identity_unavailable: { reason: "客户端版本暂时无法读取" },
  personal_connection_required: {
    reason: "需要个人连接", help: "这个操作只能经你自己的个人订阅调用。",
    next: { action: { label: "个人订阅", view: "credentials" } }
  },
  personal_connection_unavailable: PERSONAL,
  personal_codex_unavailable: PERSONAL,
  xai_access_denied: { reason: "没有这条连接的 xAI 权限", help: "你的账号没有密钥所用 xAI 连接的权限，需要管理员授予。", next: ADMINISTRATOR },
  method_not_allowed: { reason: "不支持的请求方法", help: "客户端对这个路径用了不支持的请求方法。请更正客户端的请求。" },
  not_found: { reason: "路径或对象不存在" },
  video_job_not_found: { reason: "视频任务不存在", help: "这个视频任务不存在，或不属于你的账号。请核对客户端使用的任务 ID。" },
  xai_file_not_found: { reason: "xAI 文件不存在", help: "这个文件不存在、已过期，或不属于你的账号。请核对客户端使用的文件 ID。" },
  invalid_voice_setting: { reason: "语音设置请求不正确" },
  remote_token_required: { reason: "缺少远程控制令牌" },
  client_request_aborted: { reason: "客户端已取消请求" },
  query_credential_not_allowed: { reason: "地址里带有凭据" },
  server_error: { reason: "Relay 内部错误" }
};

export function denialWords(code: string): DenialWords {
  return Object.hasOwn(DENIALS, code) ? DENIALS[code]! : { reason: code };
}

/** Something is broken or stopped: the connection, or Relay itself. Every other refusal is a limit, a setting, a passing condition or the request itself. */
const BROKEN: ReadonlySet<string> = new Set(["reauth_required", "credential_inactive", "credential_paused", "missing_credential_token",
  "codex_token_refresh_failed", "grok_token_refresh_failed", "personal_connection_unavailable", "personal_codex_unavailable", "server_error"]);
export const denialTone = (code: string): "bad" | "warn" => BROKEN.has(code) ? "bad" : "warn";

export const denialReason = (code: string): string => denialWords(code).reason;
