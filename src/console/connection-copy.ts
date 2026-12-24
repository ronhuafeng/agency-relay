import type { AttentionItem } from "./attention";
import { attentionCopy, connectionTestWord, PROBE_OUTCOME } from "./attention-copy";
import { capabilitySourceLabel, type CapabilitySource } from "../auth/credential-policy";
import { PRODUCT_ACCESS } from "./client-setup";
import { connectionServices, type ConnectionDetailFacts, type ConnectionSummary } from "./connections-data";
import { formatNumber, formatRecentInstant, presentText, spaceMixed } from "./format";

/** What the connection pages say about one shared connection, as pure sentences. */

/** "Grok 和 xAI API". */
export const serviceList = (source: CapabilitySource) => connectionServices(source).map(service => PRODUCT_ACCESS[service].label).join(" 和 ");
export const kindLabel = (source: CapabilitySource) => `${capabilitySourceLabel(source)} 连接`;

export interface ConnectionNote {
  readonly tone: "bad" | "warn";
  readonly text: string;
}

/**
 * What currently stops or threatens the connection, and whom it leaves without service. `only`: no
 * other connection serves any key for its services, so the sentence is about every key.
 */
export function connectionNote(item: AttentionItem, connection: { readonly source: CapabilitySource; readonly only: boolean; readonly keys: number }, now: Date): ConnectionNote {
  const { tone } = attentionCopy(item, now);
  const since = item.since ? formatRecentInstant(item.since, now) : null;
  const denied = item.impact.denials ? `，之后至少 ${formatNumber(item.impact.denials)} 次请求被拒` : "";
  const services = serviceList(connection.source);
  const blocked = (until: string) => connection.only ? `${until}前，任何密钥都不能使用 ${services}。`
    : connection.keys ? `${until}前，绑定它的 ${formatNumber(connection.keys)} 把密钥不能使用 ${services}。` : "";
  switch (item.condition) {
    case "reauth_required": return { tone, text: `${since ? item.cause?.actorKind === "system" ? `${since} 自动刷新被上游拒绝` : `${since} 起需要重新连接` : "需要重新连接"}${denied}。${blocked("重新连接")}` };
    case "expired": return { tone, text: `${since ? `授权在 ${since} 到期` : "授权已到期"}，自动刷新没有续上${denied}。先刷新连接，仍不行再重新连接。` };
    case "refresh_failing": return { tone, text: `${since ? `${since} 起` : ""}自动刷新失败，当前授权到期前仍可服务。` };
    case "paused": return { tone, text: `${since ? `${since} 起` : "已"}暂停接收请求${denied}。${blocked("恢复")}` };
    case "retiring": return { tone, text: `${since ? `${since} 开始退役` : "正在退役"}，不再接受新绑定。${connection.keys ? "已绑定的密钥可以继续使用，直到迁移、撤销或断开。" : ""}` };
    default: return { tone, text: "还没有完成授权，这条连接不服务任何请求。" };
  }
}

/**
 * When it last served and what its latest test found, leaving out what nothing recorded.
 * `waits`: what must happen before it serves again; null while it serves.
 */
export function requestEvidence(facts: ConnectionDetailFacts, waits: "恢复" | "完成授权" | null, now: Date): string {
  const { lastOk, test } = facts.summary;
  const at = test ? formatRecentInstant(test.at, now) : "";
  const word = test ? connectionTestWord(test) : null;
  const reason = test ? PROBE_OUTCOME[test.outcome] ?? test.outcome : "";
  const result = !test || !word ? facts.testTarget ? "还没有测试过" : ""
    : test.outcome === "running" ? `${at} 开始的连接测试还没有结果`
    : test.outcome === "success" ? `连接测试在 ${at} 通过${test.current ? "" : "，之后连接或出口有变化"}`
    // A broken connection fails its test for the reason its note already gives.
    : waits ? `${at} 的连接测试${test.outcome === "denied" ? "也被上游拒绝" : `也未通过（${reason}）`}`
    : `${at} 的连接测试未通过（${reason}）${test.current ? "" : "，之后连接或出口有变化"}`;
  // A test goes through real admission: the connection must serve before the reader's own key matters.
  const blocked = !facts.testBlocked ? "" : waits ? `${waits}后才能${test ? "再" : ""}测试` : facts.testBlocked;
  return `${[lastOk ? `最近一次成功请求在 ${formatRecentInstant(lastOk, now)}` : "30 天内没有成功请求", result, blocked].filter(Boolean).join("，")}。`;
}

/** One line under a connection's state in the list. */
export interface ConnectionException {
  readonly kind: "paused" | "refresh_failing" | "limit" | "test";
  readonly tone: "bad" | "warn";
  readonly label: string;
  readonly detail: string | null;
  readonly since: string | null;
}

/** "04:43 UTC 起，至少 26 次请求被拒"; null when neither is recorded. */
export function sinceLine(item: AttentionItem | undefined, now: Date): string | null {
  if (!item) return null;
  return [item.since ? `${formatRecentInstant(item.since, now)} 起` : "", item.impact.denials ? `至少 ${formatNumber(item.impact.denials)} 次请求被拒` : ""].filter(Boolean).join("，") || null;
}

/** The condition that the connection's own state word names; the others hold beside it. */
export function stateCondition(summary: ConnectionSummary | undefined): AttentionItem | undefined {
  return summary?.conditions.find(item => item.condition !== "paused" && item.condition !== "refresh_failing");
}

/** Everything that currently differs from serving, beside the state word: worst first, then most recent. */
export function connectionExceptions(summary: ConnectionSummary | undefined, limitReached: boolean, now: Date): ConnectionException[] {
  const items: ConnectionException[] = [];
  for (const item of summary?.conditions ?? []) {
    if (item.condition === "paused" || item.condition === "refresh_failing") {
      const { tone, title } = attentionCopy(item, now);
      items.push({ kind: item.condition, tone, label: title, detail: sinceLine(item, now), since: item.since });
    }
  }
  if (limitReached) items.push({ kind: "limit", ...DAILY_LIMIT_REACHED, since: null });
  const test = summary?.test;
  const word = test?.current ? connectionTestWord(test) : null;
  // A connection that already stopped serving fails its test for the same reason.
  if (test && word && (word.tone === "bad" || word.tone === "warn") && !stateCondition(summary)) {
    items.push({ kind: "test", tone: word.tone, label: `连接测试${word.label}`, since: test.at,
      detail: word.tone === "bad" ? `${formatRecentInstant(test.at, now)}，${PROBE_OUTCOME[test.outcome] ?? test.outcome}` : formatRecentInstant(test.at, now) });
  }
  return items.sort(byUrgency);
}

/** A used-up daily limit, as the list, the head and the 每日用量 tab say it. */
export const DAILY_LIMIT_REACHED = { tone: "warn", label: "今日已达上限", detail: "消耗额度的请求被拒，次日 00:00 UTC 重新计算" } as const;

type Urgency = { readonly tone: "bad" | "warn"; readonly since: string | null };
export function byUrgency(a: Urgency, b: Urgency): number {
  return a.tone === b.tone ? (b.since ?? "").localeCompare(a.since ?? "") : a.tone === "bad" ? -1 : 1;
}

/** Whether a new key can use a service, and what to do when it cannot. */
export function defaultOutcome(source: CapabilitySource, options: readonly DefaultOption[], currentId: string | null, usable: boolean, xai: boolean): { readonly usable: boolean; readonly text: string | null; readonly add: boolean } {
  if (usable) return { usable, text: xai ? "获授权的账号可以使用" : null, add: false };
  const current = options.find(option => option.id === currentId);
  const name = (option: DefaultOption) => presentText(option.label);
  const eligible = options.some(option => option.defaultEligible);
  const restorable = options.filter(option => !option.defaultEligible && !["retiring", "revoked"].includes(option.state));
  const add = !eligible && !restorable.length;
  if (current) {
    const cause = current.paused ? "已暂停接收请求" : current.statusLabel;
    return { usable, add, text: spaceMixed(eligible || !restorable.includes(current) ? `${name(current)}${cause}` : `${name(current)}恢复后不用再设置`) };
  }
  return { usable, add, text: eligible ? currentId ? "原来的默认连接无法读取，需要重新选择" : "选择一条默认连接后就能使用"
    : restorable.length === 1 ? spaceMixed(`${name(restorable[0]!)}恢复后还要在这里设置`) : restorable.length ? `先恢复一条 ${kindLabel(source)}，再在这里设置` : null };
}
interface DefaultOption { readonly id: string; readonly label: string; readonly state: string; readonly statusLabel: string; readonly paused: boolean; readonly defaultEligible: boolean }
