import { KEY_EXPIRY_HORIZON_DAYS, type KeyLifecycle } from "../auth/key-state";
import { formatNumber } from "./format";

const DAY_MS = 86_400_000;

export interface KeyStateWord {
  readonly tone: "ok" | "warn" | "bad" | "no";
  readonly label: string;
  /** The lifecycle state, for `data-key-state`. */
  readonly hook: KeyLifecycle["state"];
}

/**
 * The word for a key's state on every console page: its lifecycle, and for a live key that
 * expires within the horizon, how many days remain.
 */
export function keyStateWord(lifecycle: Pick<KeyLifecycle, "state">, expiresAt: string, nowMs: number): KeyStateWord {
  const hook = lifecycle.state;
  switch (hook) {
    case "revoked": return { tone: "no", label: "已撤销", hook };
    case "expired": return { tone: "bad", label: "已过期", hook };
    case "paused": return { tone: "no", label: "已暂停 — 账号已停用", hook };
    case "unknown": return { tone: "no", label: "账号未加载", hook };
    case "active": {
      const days = Math.ceil((Date.parse(expiresAt) - nowMs) / DAY_MS);
      return days <= KEY_EXPIRY_HORIZON_DAYS ? { tone: "warn", label: `${formatNumber(Math.max(days, 0))} 天后到期`, hook } : { tone: "ok", label: "有效", hook };
    }
  }
}
