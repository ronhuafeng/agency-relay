import type { AttentionItem } from "./attention";
import type { ConnectionTestFact } from "./connections-data";
import { capabilitySourceLabel } from "../auth/credential-policy";
import { KEY_EXPIRY_HORIZON_DAYS } from "../auth/key-state";
import { UPSTREAMS } from "../plans/upstreams";
import { actionButtonLabel, humanStatusLabel } from "./auth-management";
import { serviceLabel } from "./client-setup";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant, presentText, spaceMixed } from "./format";
import { TOOL_NEXT_STEP } from "./runtime-location";
import { accountHref, adminHref, credentialHref, runtimeAdminHref } from "./ui/href";

/**
 * One of the organization's attention items in words: what holds, what it costs, why or the way out, and the one action
 * that resolves it. Pure, so the page and its tests read the same sentence.
 */
export interface AttentionCopy {
  tone: "bad" | "warn";
  /** The object and what holds, in one sentence. */
  headline: string;
  /** What holds, for a place that already names the object. */
  title: string;
  /** What kind of object it is, where the reader has only its name. */
  source: string | null;
  /** What it costs: the affected keys and refusals, or what no longer works. */
  impact: string | null;
  /** Its cause and when it began, or the way out. */
  detail: string | null;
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

const list = (names: readonly string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join("、")}和 ${names.at(-1)}`;

/** Whom a connection's condition affects, how often they were refused since, and what new keys lack. */
function impactLine({ keys, users, denials, services }: AttentionItem["impact"]): string | null {
  const affected = keys ? `${users ? `${formatNumber(users)} 个账号的 ` : ""}${formatNumber(keys)} 把密钥受影响` : "";
  const denied = denials ? `已有至少 ${formatNumber(denials)} 次请求被拒` : "";
  const refused = [affected, denied].filter(Boolean).join("，");
  return [refused, services ? `新密钥不能使用 ${list(services.map(serviceLabel))}` : ""].filter(Boolean).map(sentence => `${spaceMixed(sentence)}。`).join("") || null;
}

/** The first day of the next UTC month: when the monthly allowance of that instant resets. */
export function allowanceReset(at: Date): string {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

type Copy = Omit<AttentionCopy, "headline" | "source"> & { headline?: string; source?: string | null };

export function attentionCopy(item: AttentionItem, now: Date): AttentionCopy {
  const { object } = item;
  const copy: Copy = object.type === "credential" ? connectionCopy(item, object, now)
    : object.type === "service" ? serviceCopy(item)
    : object.type === "tool" ? toolCopy(item, object, now)
    : object.type === "upstream" ? upstreamCopy(item, object, now)
    : object.type === "users" ? accountCopy(item, object, now) : keyCopy(item, object, now);
  const name = object.type === "credential" || object.type === "tool" ? presentText(object.label)
    : object.type === "service" ? serviceLabel(object.id) : object.type === "upstream" ? UPSTREAMS[object.id].label : "";
  return { ...copy, source: copy.source ?? null, headline: spaceMixed(copy.headline ?? `${name}${copy.title}`) };
}

type ObjectOf<T extends AttentionItem["object"]["type"]> = Extract<AttentionItem["object"], { type: T }>;
const since = (item: AttentionItem, now: Date, words: (at: string) => string) => item.since ? words(formatRecentInstant(item.since, now)) : "";

function connectionCopy(item: AttentionItem, object: ObjectOf<"credential">, now: Date): Copy {
  const provider = capabilitySourceLabel(object.source);
  // A name two connections share is told apart by the identifier the connection list shows.
  const source = `${provider} 连接${object.sameName ? `（${object.id.slice(-6)}）` : ""}`;
  const step = (label: string) => ({ label, href: credentialHref(object.source, object.id) });
  const impact = impactLine(item.impact);
  switch (item.condition) {
    case "reauth_required": return { tone: "bad", title: humanStatusLabel("reauth_required"), impact, action: step("重新连接"),
      // The refusal names the provider itself.
      ...(item.cause?.actorKind === "system" && item.since ? { source: object.sameName ? source : null, detail: since(item, now, at => `${at} 自动刷新被 ${provider} 拒绝。`) }
        : { source, detail: since(item, now, at => `${at} 起不可用。`) || null }) };
    case "expired": return { tone: "bad", title: humanStatusLabel("expired"), source, impact, action: step(actionButtonLabel("refresh")),
      detail: since(item, now, at => `${at} 到期，自动刷新没有续上。`) || null };
    case "refresh_failing": return { tone: "warn", title: "自动刷新持续失败", source, impact, action: step("查看连接"),
      detail: since(item, now, at => `${at} 起失败，当前授权到期前仍可服务。`) || null };
    case "paused": return { tone: "bad", title: "已暂停接收请求", source, impact, action: step("查看连接"),
      detail: since(item, now, at => `${at} 起暂停，恢复接收后密钥不用更换。`) || null };
    case "retiring": {
      const { keys, defaults } = item.impact;
      return { tone: "warn", title: humanStatusLabel("retiring"), source, impact, action: step(keys || defaults ? "继续迁移" : actionButtonLabel("logout")),
        detail: since(item, now, at => `${at} 开始退役。${keys ? "仍有密钥绑定它。" : defaults ? "没有密钥再绑定它，但它仍是新密钥的默认连接。" : "没有密钥再绑定它。"}`) || null };
    }
    default: return { tone: "bad", title: humanStatusLabel("absent"), source, action: step("继续授权"),
      impact: "这条连接还不服务任何请求。", detail: "添加后还没有完成授权。" };
  }
}

function serviceCopy(item: AttentionItem): Copy {
  const impact = "新建或更换密钥时，这个服务无法绑定连接。";
  return item.condition === "no_connection"
    ? { tone: "bad", title: "没有可供新密钥使用的上游连接", impact, detail: "添加并授权一条上游连接后恢复。", action: { label: "添加上游连接", href: adminHref("credentials", { task: "add-credential" }) } }
    : { tone: "bad", title: "没有可用的新密钥默认连接", impact, detail: "选择一条可用的连接作为默认后恢复。", action: { label: "设置默认连接", href: adminHref("credentials", {}, "issuance-defaults") } };
}

function toolCopy(item: AttentionItem, object: ObjectOf<"tool">, now: Date): Copy {
  const href = runtimeAdminHref(object.id), of = (title: string) => ({ title, headline: `${presentText(object.label)}的${title}` });
  switch (item.condition) {
    case "write_unconfirmed": return { tone: "warn", ...of("凭据写入结果未确认"), impact: "服务当前无法调用。", action: { label: TOOL_NEXT_STEP.write_unconfirmed, href },
      detail: `${since(item, now, at => `${at} 提交的写入没有确认结果。`)}不要重新提交凭据，在服务恢复里放弃这次写入或继续清理。` };
    case "cleanup_incomplete": return { tone: "warn", ...of("凭据清理未完成"), impact: "换下的旧凭据还没有清理完成。", action: { label: TOOL_NEXT_STEP.cleanup_incomplete, href },
      detail: since(item, now, at => `${at} 开始清理。`) || null };
    case "unconfigured": return { tone: "warn", title: "尚未配置", impact: "这个工具服务已部署，但还不能使用。", detail: null, action: { label: TOOL_NEXT_STEP.unconfigured, href } };
    default: return { tone: "warn", ...of("凭据未就绪"), impact: "服务已启用，但没有可用的凭据，调用会失败。", detail: null, action: { label: TOOL_NEXT_STEP.credential_not_ready, href } };
  }
}

function upstreamCopy(item: AttentionItem, object: ObjectOf<"upstream">, now: Date): Copy {
  const href = adminHref("catalog", { by: "source" }), name = UPSTREAMS[object.id].label;
  if (item.condition === "proxy_not_ready") return { tone: "bad", title: "代理出口未就绪", headline: `${name} 的代理出口未就绪`,
    impact: "发往这个来源的请求会失败。", detail: "请求经代理出口离开，但代理没有配置。", action: { label: "查看出口", href } };
  return { tone: "warn", title: "经当前出口的测试未通过", impact: `测试结果：${PROBE_OUTCOME[item.reason ?? ""] ?? item.reason ?? "未通过"}。`,
    detail: since(item, now, at => `${at} 测试，之后没有通过的记录。`) || null, action: { label: "重新测试", href } };
}

function accountCopy(item: AttentionItem, object: ObjectOf<"users">, now: Date): Copy {
  const count = formatNumber(object.ids.length);
  if (item.condition === "no_manager") return { tone: "warn", title: "没有可用的管理人", headline: `${count} 个服务账号没有可用的管理人`,
    impact: "没有人能在成员端管理它们的密钥。", detail: "管理人未设置或已停用。", action: { label: "指定管理人", href: adminHref("people", { kind: "service" }) } };
  const services = list((item.impact.services ?? []).map(serviceLabel));
  const title = item.reason === "surface_credit_exhausted" ? `本月的 ${services} 额度已用完`
    : item.reason === "surface_disabled" ? `没有开放 ${services}` : "已停用，仍在发送请求";
  const detail = item.reason === "surface_credit_exhausted" ? `${allowanceReset(now)} 重置，提高个人额度后立即恢复。`
    : item.reason === "surface_disabled" ? "开放后恢复。" : null;
  const [only, ...others] = object.ids;
  return { tone: "warn", title, headline: `${object.label === undefined ? `${count} 个账号` : presentText(object.label)}${title}`,
    impact: refusedToday(item, now), detail,
    action: only && !others.length ? { label: "查看账号", href: accountHref(only) } : { label: `查看 ${count} 个账号`, href: DENIED_TODAY } };
}

function keyCopy(item: AttentionItem, object: ObjectOf<"api_keys">, now: Date): Copy {
  const count = formatNumber(object.ids.length);
  if (item.condition !== "expiring_in_use") {
    const title = `${denialReason(item.reason ?? "")}，仍在使用`;
    return { tone: "warn", title, headline: `${count} 把${title}`, impact: refusedToday(item, now),
      // A revoked key has no next version: what still uses it needs another key.
      detail: item.reason === "invalid_api_key" ? "撤销的密钥不会恢复，在使用它的地方换上有效的密钥。" : "更换密钥后，在使用它的地方换上新密钥。", action: { label: "查看账号", href: DENIED_TODAY } };
  }
  const first = item.impact.earliest!, day = first.expiresAt.slice(0, 10), several = object.ids.length > 1;
  const days = Math.max(0, Math.ceil((Date.parse(first.expiresAt) - now.getTime()) / 86_400_000));
  const title = several ? `${KEY_EXPIRY_HORIZON_DAYS} 天内到期` : `将在 ${formatNumber(days)} 天后到期`;
  const owner = presentText(first.owner), key = `「${presentText(first.name)}」`;
  return { tone: "warn", title, headline: several ? `${count} 把密钥将在 ${title}` : `密钥${key}${title}`,
    impact: "近 7 天仍在使用，到期后请求会被拒。",
    detail: `${several ? spaceMixed(`最早的是${owner}的${key}，`) : ""}${day} 到期。${several ? "由持有人或管理员更换。" : `由持有人 ${owner} 或管理员更换。`}`,
    action: { label: "查看密钥", href: adminHref("people", { person: first.userId, key: first.id }) } };
}

/** The accounts refused today, each with its count and reasons. */
const DENIED_TODAY = adminHref("people", { kind: "denied" });

const refusedToday = (item: AttentionItem, now: Date) =>
  `今天 ${since(item, now, at => `${at} 起`)}至少 ${formatNumber(item.impact.denials ?? 0)} 次请求被拒。`;

/** Bad before warn; within a tone, the most recent first. */
export function attentionOrder(a: AttentionItem & { copy: AttentionCopy }, b: AttentionItem & { copy: AttentionCopy }): number {
  if (a.copy.tone !== b.copy.tone) return a.copy.tone === "bad" ? -1 : 1;
  return (b.since ?? "").localeCompare(a.since ?? "");
}
