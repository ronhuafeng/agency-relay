/**
 * Credential management projection.
 * Product: docs/product/experience.md
 *
 * Pure seam: one credential row + optional oauth-started flash
 * → one management state + allowed actions for render and tests.
 */
import { formatRecentInstant } from "./format";
import { TOKEN_REFRESH_LEAD_MS, type CapabilitySource, type CredentialStatus } from "../auth/credential-policy";

export const AUTH_MANAGEMENT_STATES = ["absent", "active", "expiring_soon", "expired", "retiring", "reauth_required", "revoked", "authorizing"] as const;
export type AuthManagementState = typeof AUTH_MANAGEMENT_STATES[number];

/** Steady + authorizing operator actions (product language). */
export type AuthManagementAction =
  | "connect"
  | "refresh"
  | "reauth"
  | "logout"
  | "continue_authorize"
  | "save_redirect"
  | "cancel";

interface OAuthPendingInput {
  session_id: string;
  authorize_url: string;
}

export interface AuthManagementProjection {
  state: AuthManagementState;
  /** Administrative request admission is independent of credential health. */
  admissionState: "enabled" | "paused" | null;
  /** Actions shown as primary (filled) controls, left-to-right. */
  primaryActions: AuthManagementAction[];
  /** Secondary / outline controls. */
  secondaryActions: AuthManagementAction[];
  statusLabel: string;
  email: string | null;
  expiresAt: string | null;
  lastRefreshAt: string | null;
  label: string | null;
  /** Present only when state === authorizing. */
  authorizeUrl: string | null;
  sessionId: string | null;
  /** True when Re-auth replaces an existing bound identity (confirm copy). */
  reauthReplacesActive: boolean;
}

export interface CredentialProjectionInput {
  credential: {
    capability_source: CapabilitySource;
    status: CredentialStatus;
    admission_state: "enabled" | "paused";
    expires_at: string | null;
    last_refresh_at: string | null;
    upstream_email: string | null;
    label: string;
  };
  oauthPending?: OAuthPendingInput | null;
  nowMs: number;
}

/**
 * Project one credential into management state + actions (doc §3–4).
 * Request admission applies to ChatGPT credentials only.
 */
export function projectCredential(input: CredentialProjectionInput): AuthManagementProjection {
  const { credential } = input;
  const chatgpt = credential.capability_source === "chatgpt";
  const observe = {
    email: chatgpt ? credential.upstream_email : null,
    expiresAt: credential.expires_at,
    lastRefreshAt: credential.last_refresh_at,
    label: chatgpt ? null : credential.label
  };
  const bound = credential.status === "active" || credential.status === "reauth_required" || credential.status === "retiring";
  if (input.oauthPending?.session_id && input.oauthPending.authorize_url) {
    return { ...authorizingProjection(input.oauthPending, observe, bound), admissionState: chatgpt ? credential.admission_state : null };
  }
  const state = projectStoredState(credential.status, credential.expires_at, input.nowMs);
  return { ...withActions(state, observe, bound), admissionState: chatgpt ? credential.admission_state : null };
}

/** Actions allowed for a steady (non-authorizing) management state — doc §4. */
export function actionsForState(state: AuthManagementState): {
  primaryActions: AuthManagementAction[];
  secondaryActions: AuthManagementAction[];
} {
  switch (state) {
    case "absent":
      return { primaryActions: ["connect"], secondaryActions: ["logout"] };
    case "revoked":
      return { primaryActions: ["connect"], secondaryActions: [] };
    case "active":
    case "expiring_soon":
    case "expired":
    case "retiring":
      return { primaryActions: ["refresh"], secondaryActions: ["reauth", "logout"] };
    case "reauth_required":
      return { primaryActions: ["reauth"], secondaryActions: ["logout"] };
    case "authorizing":
      return {
        primaryActions: ["continue_authorize", "save_redirect"],
        secondaryActions: ["cancel"]
      };
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export function projectStoredState(
  status: CredentialStatus,
  expiresAt: string | null,
  nowMs: number
): AuthManagementState {
  switch (status) {
    case "pending_credential":
      return "absent";
    case "revoked":
    case "retiring":
    case "reauth_required":
      return status;
    case "active": {
      const expiry = expiresAt ? Date.parse(expiresAt) : NaN;
      if (Number.isFinite(expiry)) {
        if (expiry <= nowMs) return "expired";
        if (expiry - nowMs <= TOKEN_REFRESH_LEAD_MS) return "expiring_soon";
      }
      return "active";
    }
  }
}

function authorizingProjection(
  pending: OAuthPendingInput,
  observe: Pick<AuthManagementProjection, "email" | "expiresAt" | "lastRefreshAt" | "label">,
  reauthReplacesActive: boolean
): AuthManagementProjection {
  const actions = actionsForState("authorizing");
  const rawLabel = reauthReplacesActive ? "re-authorizing" : "connecting";
  return {
    state: "authorizing",
    admissionState: null,
    primaryActions: actions.primaryActions,
    secondaryActions: actions.secondaryActions,
    statusLabel: humanStatusLabel("authorizing", rawLabel),
    email: observe.email,
    expiresAt: observe.expiresAt,
    lastRefreshAt: observe.lastRefreshAt,
    label: observe.label,
    authorizeUrl: pending.authorize_url,
    sessionId: pending.session_id,
    reauthReplacesActive
  };
}

function withActions(
  state: AuthManagementState,
  observe: Pick<AuthManagementProjection, "email" | "expiresAt" | "lastRefreshAt" | "label">,
  reauthReplacesActive: boolean
): AuthManagementProjection {
  const actions = actionsForState(state);
  return {
    state,
    admissionState: null,
    primaryActions: actions.primaryActions,
    secondaryActions: actions.secondaryActions,
    statusLabel: humanStatusLabel(state),
    email: observe.email,
    expiresAt: observe.expiresAt,
    lastRefreshAt: observe.lastRefreshAt,
    label: observe.label,
    authorizeUrl: null,
    sessionId: null,
    reauthReplacesActive
  };
}

/** The one word for each connection state, on every console page. */
export function humanStatusLabel(state: AuthManagementState, raw: string = state): string {
  switch (state) {
    case "absent":
      return "授权未完成";
    case "active":
      return "已连接";
    case "expiring_soon":
      return "即将过期";
    case "expired":
      return "授权已到期";
    case "retiring":
      return "退役中";
    case "reauth_required":
      return "需要重新连接";
    case "revoked":
      return "已断开";
    case "authorizing":
      return raw === "re-authorizing" ? "正在完成重新连接" : "等待登录";
    default:
      return raw || state;
  }
}

/** Operator-facing button labels (product language only). */
export function actionButtonLabel(action: AuthManagementAction): string {
  switch (action) {
    case "connect":
      return "连接";
    case "refresh":
      return "刷新连接";
    case "reauth":
      return "重新连接";
    case "logout":
      return "断开";
    case "continue_authorize":
      return "打开登录";
    case "save_redirect":
      return "保存回调地址";
    case "cancel":
      return "取消";
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

/**
 * Operator guidance only for states that need action (shown as card body callout).
 * Steady connection/expiry states rely on status, date and primary button.
 * Authorizing is guided by the OAuth strip, not a separate callout.
 */
export function operatorHintForState(state: AuthManagementState): string | null {
  switch (state) {
    case "absent":
    case "revoked":
    case "active":
    case "expiring_soon":
    case "expired":
    case "retiring":
    case "authorizing":
      return null;
    case "reauth_required":
      return "请重新登录。登录完成前，客户端不能使用这个连接。";
    default:
      return null;
  }
}

/**
 * How long the stored authorization lasts, for a connection that holds one. The page and the status
 * push write the same sentence. `renews`: nothing says that the automatic refresh is failing.
 */
export function authorizationEvidence(
  authorization: { readonly state: AuthManagementState; readonly lastRefreshAt: string | null; readonly expiresAt: string | null }, renews: boolean, now: Date
): string {
  const { state, lastRefreshAt, expiresAt } = authorization;
  if (!["active", "expiring_soon", "expired", "retiring"].includes(state)) return "";
  const refreshed = lastRefreshAt ? `在 ${formatRecentInstant(lastRefreshAt, now)} 刷新` : "";
  const expiry = expiresAt ? `${state === "expired" ? "已在 " : refreshed ? "" : "在 "}${formatRecentInstant(expiresAt, now)} 到期` : "";
  const renewal = expiry && renews && (state === "active" || state === "expiring_soon") ? "到期前自动刷新" : "";
  const clauses = [refreshed, expiry, renewal].filter(Boolean);
  return clauses.length ? `授权${clauses.join("，")}。` : "";
}

/** Status text tone classes. Warning is not a failure. */
export type StatusTone = "ok" | "warn" | "bad" | "neutral";

export function statusToneForState(state: AuthManagementState): StatusTone {
  switch (state) {
    case "active":
      return "ok";
    case "expiring_soon":
    case "retiring":
      return "warn";
    case "reauth_required":
    case "expired":
      return "bad";
    case "absent":
    case "revoked":
    case "authorizing":
      return "neutral";
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}
