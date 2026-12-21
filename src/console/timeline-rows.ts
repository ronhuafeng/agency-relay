import type { Subject } from "../auth/changes";
import type { TimelineEntry } from "../timeline/timeline";
import { describeActor, describeChange, serviceName, type SubjectLabels } from "../timeline/describe";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant, presentText, spaceMixed } from "./format";
import type { IconName } from "./ui/icon";
import { adminHref } from "./ui/href";

/**
 * Timeline entries as the reader scans them: one row per change or test, one per day for requests
 * and one per reason for refusals, grouped under UTC days, newest first. Pure: the page, object
 * pages and the member records render these rows the same way.
 */
export interface TimelineRow {
  key: string;
  at: string;
  /** "10:00", or a span "10:00 – 11:04" for a merged row. */
  time: string;
  /** The time with its day when it is not today, for a list without day headings. */
  when: string;
  icon: IconName;
  kind: "change" | "system" | "probe" | "denials" | "requests";
  title: string;
  caption: string;
  status: { tone: "ok" | "bad" | "warn" | "no"; label: string } | null;
  /** The row's own link: to its detail, its requests or its refusals. */
  link: { label: string; href: string } | null;
  /** Rows that merge many records are set apart from single records. */
  merged: boolean;
  /** The change or test this row is, for selecting it. */
  entryId: string | null;
  /** A change's action, as a stable hook; null for every other row. */
  action: string | null;
  /** Where the row sorts: a merged row by the start of its span. */
  sortAt: string;
}

export interface TimelineDay { label: string; rows: TimelineRow[] }

export interface TimelineRowContext {
  labels: SubjectLabels;
  now: Date;
  /** A member reads their own records: no connection names, no organization links. */
  member: boolean;
  /** The address that selects one change or test; null where rows are not selectable. */
  entryHref?: (id: string) => string;
}

const hm = (iso: string) => iso.slice(11, 16);
const span = (from: string | null, to: string | null) => from && to && hm(from) !== hm(to) ? `${hm(from)} – ${hm(to)}` : hm(to ?? from ?? "");
const SURFACES: Readonly<Record<string, string>> = { codex: "Codex", grok: "Grok", xai: "xAI" };
const PROBE: Readonly<Record<string, { tone: "ok" | "bad" | "warn"; label: string }>> = {
  success: { tone: "ok", label: "通过" }, reached: { tone: "ok", label: "通过" }, conditions: { tone: "warn", label: "需要条件" },
  running: { tone: "warn", label: "进行中" }
};

/** What a change did, as a state word beside it. */
function changeStatus(entry: Extract<TimelineEntry, { kind: "change" }>): TimelineRow["status"] {
  if (entry.actor.kind === "system") {
    return entry.action === "credential.refresh_recovered" ? { tone: "ok", label: "状态变化" } : { tone: "bad", label: "状态变化" };
  }
  if (entry.result !== "ok") return { tone: "bad", label: "未生效" };
  if (entry.action === "runtime.credential.staged") return { tone: "warn", label: "等待确认" };
  return { tone: "ok", label: "已生效" };
}

export function timelineRow(entry: TimelineEntry, context: TimelineRowContext): TimelineRow {
  const row = rowOf(entry, context);
  return { ...row, action: entry.kind === "change" ? entry.action : null, title: spaceMixed(row.title), when: formatRecentInstant(row.at, context.now, ""), sortAt: row.sortAt ?? row.at };
}

function rowOf(entry: TimelineEntry, context: TimelineRowContext): Omit<TimelineRow, "when" | "sortAt" | "action"> & { sortAt?: string } {
  const { labels } = context;
  const label = (subject: Subject, fallback: string) => labels.get(`${subject[0]}:${subject[1]}`) ?? fallback;
  switch (entry.kind) {
    case "change": {
      const system = entry.actor.kind === "system";
      return {
        key: entry.id, at: entry.at, time: hm(entry.at), icon: system ? "system" : "edit", kind: system ? "system" : "change",
        title: describeChange(entry, labels), caption: describeActor(entry, labels), status: changeStatus(entry),
        link: null, merged: false, entryId: entry.id
      };
    }
    case "service_impact": {
      const services = entry.surfaceGrants.map(serviceName).join("、");
      const title = entry.action === "credential.refresh_recovered" ? `${services} 的团队连接恢复`
        : entry.action === "credential.reauth_required" ? `${services} 暂时不可用：团队连接需要管理员重新连接`
        : entry.action === "credential.refresh_failed" ? `${services} 的团队连接自动刷新失败` : `${services} 的团队连接状态变化`;
      return {
        key: entry.id, at: entry.at, time: hm(entry.at), icon: "system", kind: "system", title, caption: "系统",
        status: entry.action === "credential.refresh_recovered" ? { tone: "ok", label: "恢复" } : { tone: "bad", label: "状态变化" },
        link: null, merged: false, entryId: null
      };
    }
    case "probe": {
      const origin = entry.operation === "L1";
      const target = origin ? UPSTREAMS[entry.upstream as UpstreamId]?.label ?? "上游来源" : label(["credential", entry.connection], "一条连接");
      const status = entry.finished === null ? PROBE.running! : PROBE[entry.outcome] ?? { tone: "bad" as const, label: "未通过" };
      return {
        key: entry.id, at: entry.at, time: hm(entry.at), icon: "probe", kind: "probe",
        title: `${target}${origin ? "出口测试" : target.endsWith("连接") ? "测试" : "连接测试"}${status.label === "通过" ? "通过" : status.label === "进行中" ? "进行中" : "未通过"}`,
        caption: `${label(["user", entry.actor], "已删除的账号")} · 经${entry.egress === "proxy" ? "代理" : "直连"}出口`,
        status, link: null, merged: false, entryId: entry.id
      };
    }
    case "denials": {
      const where = entry.credentialId && !context.member ? label(["credential", entry.credentialId], "已删除的连接") : null;
      const who = context.member ? [] : [`${formatNumber(entry.users)} 个账号`, `${formatNumber(entry.keys)} 把密钥`];
      return {
        key: `denials:${entry.day}:${entry.reason}:${entry.credentialId}`, at: entry.at, sortAt: entry.from, time: span(entry.from, entry.to), icon: "revoke", kind: "denials",
        title: `至少 ${formatNumber(entry.count)} 次请求被拒 · ${denialReason(entry.reason)}`,
        caption: [where, who.join("、")].filter(Boolean).join(" · ") || `${formatNumber(entry.keys)} 把密钥`,
        status: null, merged: true, entryId: null,
        link: context.member ? null : { label: "展开", href: adminHref("timeline", { kind_filter: "denials", window: "1d", ...(entry.credentialId ? { subject: `credential:${entry.credentialId}` } : {}) }) }
      };
    }
    case "requests": {
      const bySurface = Object.entries(entry.bySurface).sort((a, b) => b[1] - a[1]).map(([surface, n]) => `${SURFACES[surface] ?? surface} ${formatNumber(n)}`).join(" · ");
      return {
        key: `requests:${entry.day}`, at: entry.at, sortAt: entry.from ?? `${entry.day}T00:00:00.000Z`, time: entry.from ? span(entry.from, entry.to) : "全天", icon: "requests", kind: "requests",
        title: `${formatNumber(entry.total)} 次请求，${formatNumber(entry.failed)} 次失败`, caption: presentText(bySurface),
        status: null, merged: true, entryId: null,
        link: context.member ? null : { label: "在请求记录中查看", href: adminHref("requests", { audit_from: entry.day, audit_to: entry.day }) }
      };
    }
  }
}

/** Rows grouped under their UTC day, newest day first; today's heading says so. */
export function timelineDays(entries: readonly TimelineEntry[], context: TimelineRowContext): TimelineDay[] {
  const today = context.now.toISOString().slice(0, 10);
  const days = new Map<string, TimelineRow[]>();
  for (const entry of entries) {
    const row = timelineRow(entry, context);
    const day = row.at.slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  return [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([day, rows]) => ({
    label: day === today ? `今天 · ${day.slice(5)} UTC` : day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day,
    rows: rows.sort((a, b) => b.sortAt.localeCompare(a.sortAt))
  }));
}
