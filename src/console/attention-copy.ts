import type { AttentionItem } from "./attention";
import type { ConnectionTestFact } from "./connections-data";
import { capabilitySourceLabel } from "../auth/credential-policy";
import { KEY_EXPIRY_HORIZON_DAYS } from "../auth/key-state";
import { UPSTREAMS } from "../plans/upstreams";
import { actionButtonLabel, humanStatusLabel } from "./auth-management";
import { serviceLabel } from "./client-setup";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant, presentText } from "./format";
import { accountHref, adminHref, credentialHref, runtimeAdminHref } from "./ui/href";

/**
 * One attention item in words: which object, what holds, since when and why, what it affects and
 * the one action that resolves it. Pure, so the page and its tests read the same sentence.
 */
export interface AttentionCopy {
  tone: "bad" | "warn";
  object: string;
  title: string;
  detail: string | null;
  impact: string | null;
  action: { label: string; href: string } | null;
}

/** Why a team connection does not serve a member's key, in the one wording home, the catalog and the keys page use. */
export const CONNECTION_CAUSE = { paused: "管理员已暂停团队连接", unavailable: "团队连接需要管理员重新连接" } as const;

/** A test outcome in words: the one label of each probe outcome. */
export const PROBE_OUTCOME: Readonly<Record<string, string>> = {
  edge: "被上游的边缘网络拦截", denied: "上游拒绝", conditions: "需要条件", invalid: "返回内容不可用",
  timeout: "超时", transport: "连接失败", reached: "可达"
};

/** A connection test in one word of the design's connection-test family. */
export function connectionTestWord(test: Pick<ConnectionTestFact, "outcome" | "current">): { tone: "ok" | "bad" | "warn" | "no"; label: string } {
  if (test.outcome === "running") return { tone: "no", label: "测试中" };
  if (!test.current) return { tone: "no", label: test.outcome === "success" ? "通过（已过时）" : "未通过（已过时）" };
  if (test.outcome === "success") return { tone: "ok", label: "通过" };
  if (test.outcome === "conditions") return { tone: "warn", label: "需要条件" };
  return { tone: "bad", label: "未通过" };
}

function impactLine(impact: AttentionItem["impact"]): string | null {
  const parts = [impact.keys ? `${formatNumber(impact.keys)} 把密钥` : "", impact.users ? `${formatNumber(impact.users)} 个账号` : ""].filter(Boolean);
  const affects = parts.length ? `影响 ${parts.join("、")}。` : "";
  const denied = impact.denials ? `此后至少 ${formatNumber(impact.denials)} 次请求被拒。` : "";
  const services = impact.services ? `新密钥不能使用 ${impact.services.map(serviceLabel).join("、")}。` : "";
  return affects + denied + services || null;
}

/** The first day of the next UTC month: when a monthly allowance resets. */
function nextMonth(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export function attentionCopy(item: AttentionItem, now: Date, member = false): AttentionCopy {
  const at = (value: string | null) => value ? formatRecentInstant(value, now) : null;
  const since = at(item.since);
  const object = item.object;
  switch (object.type) {
    case "credential": {
      const name = object.personal ? `个人订阅 · ${presentText(object.label)}` : `上游连接 · ${presentText(object.label)}（${capabilitySourceLabel(object.source)}）`;
      const href = member ? null : credentialHref(object.source, object.id);
      const reconnect = href ? { label: "重新连接", href } : null;
      const open = href ? { label: "查看连接", href } : null;
      const systemCause = item.cause?.actorKind === "system";
      switch (item.condition) {
        case "reauth_required": return { tone: "bad", object: name, title: object.personal ? "需要重新授权" : humanStatusLabel("reauth_required"), impact: impactLine(item.impact), action: reconnect,
          detail: since ? systemCause ? `${since} 自动刷新被上游拒绝，连接转为需要${object.personal ? "重新授权" : "重新连接"}。` : `${since} 起需要${object.personal ? "重新授权" : "重新连接"}。` : null };
        case "expired": return { tone: "bad", object: name, title: humanStatusLabel("expired"), impact: impactLine(item.impact), action: reconnect,
          detail: since ? `${since} 到期，自动刷新没有续上。` : null };
        case "refresh_failing": return { tone: "warn", object: name, title: "自动刷新持续失败", impact: impactLine(item.impact), action: open,
          detail: since ? `${since} 起自动刷新失败；当前授权到期前仍可服务。` : null };
        case "paused": return { tone: "bad", object: name, title: "已暂停接收请求", impact: impactLine(item.impact), action: open,
          detail: since ? `${since} 起暂停，绑定它的密钥的请求被拒。` : null };
        case "retiring": {
          const { keys, defaults } = item.impact;
          return { tone: "warn", object: name, title: humanStatusLabel("retiring"), impact: impactLine(item.impact),
            action: href ? { label: keys || defaults ? "继续迁移" : actionButtonLabel("logout"), href } : null,
            detail: since ? `${since} 开始退役。${keys ? "仍有密钥绑定它。" : defaults ? "没有密钥再绑定它，但它仍是新密钥的默认连接。" : "没有密钥再绑定它。"}` : null };
        }
        default: return { tone: "bad", object: name, title: humanStatusLabel("absent"), impact: impactLine(item.impact), action: href ? { label: "继续授权", href } : null,
          detail: "添加后还没有完成授权，这条连接不服务任何请求。" };
      }
    }
    case "service": {
      const name = `服务 · ${serviceLabel(object.id)}`;
      if (item.condition === "service_unavailable") {
        const cause = CONNECTION_CAUSE[item.reason === "paused" ? "paused" : "unavailable"];
        const { keys = 0, liveKeys = 0, denials } = item.impact;
        // Another key still works: the title counts the blocked ones and the cause moves to the detail.
        const partial = keys < liveKeys;
        return { tone: partial ? "warn" : "bad", object: name, action: null,
          title: partial ? `${formatNumber(liveKeys)} 把密钥中的 ${formatNumber(keys)} 把不可用` : cause,
          detail: `${since ? `${since} 起` : ""}${partial ? cause : "不可用"}${denials ? `，此后至少 ${formatNumber(denials)} 次请求被拒` : ""}。`,
          impact: "这不是你的密钥或客户端的问题，不需要更换密钥。管理员恢复连接后自动可用。" };
      }
      if (item.condition === "no_connection") return { tone: "bad", object: name, title: "没有可供新密钥使用的上游连接", impact: null,
        detail: "新建或更换密钥时，这个服务无法绑定连接。", action: { label: "添加上游连接", href: adminHref("credentials", { task: "add-credential" }) } };
      return { tone: "bad", object: name, title: "没有可用的新密钥默认连接", impact: null,
        detail: "新建或更换密钥时，这个服务无法绑定连接。", action: { label: "设置默认连接", href: adminHref("credentials", {}, "issuance-defaults") } };
    }
    case "tool": {
      const name = `工具服务 · ${presentText(object.label)}`;
      const href = runtimeAdminHref(object.id);
      switch (item.condition) {
        case "write_unconfirmed": return { tone: "warn", object: name, title: "凭据写入结果未确认", action: { label: "打开服务恢复", href },
          detail: `${since ? `${since} ` : ""}提交的凭据写入没有确认结果，服务当前无法调用。`, impact: "不要重新提交凭据。在服务恢复里放弃这次写入或继续清理。" };
        case "cleanup_incomplete": return { tone: "warn", object: name, title: "凭据清理未完成", action: { label: "继续清理", href },
          detail: `${since ? `${since} ` : ""}换下的旧凭据还没有清理完成。`, impact: null };
        case "unconfigured": return { tone: "warn", object: name, title: "尚未配置", action: { label: "配置", href },
          detail: "这个工具服务已部署，但还没有配置。", impact: null };
        default: return { tone: "warn", object: name, title: "凭据未就绪", action: { label: "提供凭据", href },
          detail: "服务已启用，但没有可用的凭据，调用会失败。", impact: null };
      }
    }
    case "upstream": {
      const name = `上游来源 · ${UPSTREAMS[object.id].label}`;
      const href = adminHref("catalog", { by: "source" });
      if (item.condition === "proxy_not_ready") return { tone: "bad", object: name, title: "代理出口未就绪", impact: null,
        detail: "这个来源的请求经代理出口离开，但代理没有配置，请求会失败。", action: { label: "查看出口", href } };
      return { tone: "warn", object: name, title: "经当前出口的测试未通过", impact: null,
        detail: `${since ? `${since} ` : ""}测试结果：${PROBE_OUTCOME[item.reason ?? ""] ?? item.reason ?? "未通过"}。`, action: { label: "重新测试", href } };
    }
    case "users": {
      if (item.condition === "no_manager") return { tone: "warn", object: `服务账号 · ${formatNumber(object.ids.length)} 个`, title: "没有可用的管理人", impact: null,
        detail: "管理人未设置或已停用，没有人能在成员端管理它们的密钥。", action: { label: "指定管理人", href: adminHref("people", { kind: "service" }) } };
      const [only, ...others] = object.ids;
      // A member's own space has one account, so the refused services are what the item is about.
      return deniedCopy(item, !member ? `${formatNumber(object.ids.length)} 个账号` : item.impact.services ? `服务 · ${item.impact.services.map(serviceLabel).join("、")}` : "账号", now, member,
        only && !others.length ? { label: "查看账号", href: accountHref(only) } : { label: `查看 ${formatNumber(object.ids.length)} 个账号`, href: DENIED_TODAY });
    }
    case "api_keys": {
      const name = `${formatNumber(object.ids.length)} 把密钥`;
      if (item.condition === "expiring_in_use") {
        const first = item.impact.earliest!;
        return { tone: "warn", object: name, title: `${KEY_EXPIRY_HORIZON_DAYS} 天内到期，近 7 天仍在使用`,
          detail: `最早：${member ? "" : `${presentText(first.owner)} 的 `}${presentText(first.name)}，${first.expiresAt.slice(0, 10)} 到期。`,
          impact: member ? "到期后请求会被拒。" : "到期后请求会被拒。由持有人或管理员更换密钥。",
          action: member ? null : { label: "查看密钥", href: adminHref("people", { person: first.userId, key: first.id }) } };
      }
      return deniedCopy(item, name, now, member, { label: "查看账号", href: DENIED_TODAY });
    }
  }
}

/** The accounts refused today, each with its count and reasons. */
const DENIED_TODAY = adminHref("people", { kind: "denied" });

function deniedCopy(item: AttentionItem, object: string, now: Date, member: boolean, action: NonNullable<AttentionCopy["action"]>): AttentionCopy {
  const reason = denialReason(item.reason ?? "");
  const credit = item.reason === "surface_credit_exhausted";
  return {
    tone: "warn", object, title: `今天因${item.impact.services && !member ? ` ${item.impact.services.map(serviceLabel).join("、")} ` : ""}${reason}被拒`,
    detail: `最早 ${item.since ? formatRecentInstant(item.since, now) : "今天"}，至少 ${formatNumber(item.impact.denials ?? 0)} 次。`,
    impact: credit ? `额度在 ${nextMonth(now)} 00:00 UTC 重置；${member ? "需要更多额度请联系管理员。" : "提高个人额度后立即生效。"}` : null,
    action: member ? null : action
  };
}

/** Bad before warn; within a tone, the most recent first. */
export function attentionOrder(a: AttentionItem & { copy: AttentionCopy }, b: AttentionItem & { copy: AttentionCopy }): number {
  if (a.copy.tone !== b.copy.tone) return a.copy.tone === "bad" ? -1 : 1;
  return (b.since ?? "").localeCompare(a.since ?? "");
}
