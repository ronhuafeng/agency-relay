import { keyLifecycle, type KeyLifecycle } from "../auth/key-state";
export { keyIsExpired } from "../auth/key-state";

/** The wording of a key's lifecycle state on every console page. */
export function keyLifecycleLabel(lifecycle: Pick<KeyLifecycle, "state" | "owner_active">): string {
  switch (lifecycle.state) {
    case "revoked": return "已撤销";
    case "expired": return "已过期";
    case "paused": return lifecycle.owner_active ? "已暂停" : "已暂停 — 账号已停用";
    case "unknown": return "账号未加载";
    case "active": return "有效";
    case "inactive": return "不可用";
  }
}

export function keyStateLabel(
  key: { readonly status: string; readonly expires_at: string },
  person: { readonly status: string } | undefined,
  nowMs: number
): string {
  return keyLifecycleLabel(keyLifecycle(key, person?.status, nowMs));
}
