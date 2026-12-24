import { probeOutcomeAt } from "../verification/attempt";
import { connectionTestWord, PROBE_OUTCOME } from "./attention-copy";
import type { Subject } from "../auth/changes";
import { plansOf, type TimelineChange, type TimelineEntry } from "../timeline/timeline";
import { profileForSurfaceGrant, type SurfaceId } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import { operationById } from "../catalog/catalog";
import { runtimeInstallations } from "../runtime/profiles";
import { serviceLabel } from "./client-setup";
import { denialReason, denialTone } from "./denial-reasons";
import type { CreditPolicyMode } from "./ui/models";
import { creditPolicyText, formatNumber, formatRecentInstant, personLabel, spaceMixed, type PersonIdentity } from "./format";
import type { IconName } from "./ui/icon";
import { adminHref, credentialHref, runtimeAdminHref } from "./ui/href";

/**
 * The words for a recorded change: one sentence naming what changed, and who did it. Labels are
 * read now, so a renamed object reads by its current name. Accounts, keys and connections are never
 * deleted, so every one a record names has a label.
 */

export type SubjectLabels = ReadonlyMap<string, string>;
/** Where an object's page is, for an administrator: its kind's page with it selected. */
export type SubjectLinks = ReadonlyMap<string, string>;
const key = (subject: Subject) => `${subject[0]}:${subject[1]}`;
const STORED: ReadonlySet<Subject[0]> = new Set(["user", "api_key", "credential"]);

/** The current label of a subject a record names. A stored object always has one; a tool the
 * deployment does not declare has none. */
export function subjectLabel(labels: SubjectLabels, subject: Subject): string | undefined {
  const label = labels.get(key(subject));
  if (label === undefined && STORED.has(subject[0])) throw new Error(`A record names a ${subject[0]} that does not exist.`);
  return label;
}

export function serviceName(surfaceGrant: unknown): string {
  const profile = typeof surfaceGrant === "string" ? profileForSurfaceGrant(surfaceGrant) : undefined;
  return profile ? serviceLabel(profile.id) : "服务";
}

/** `member`: the reader is a member, who sees a shared connection as 团队连接, never by its name. */
export async function readSubjects(env: Pick<Env, "DB" | "RUNTIME_MCP_ORIGIN" | "CONSOLE_HOST">, subjects: readonly Subject[], member = false): Promise<{ labels: SubjectLabels; links: SubjectLinks }> {
  const ids = (type: Subject[0]) => JSON.stringify([...new Set(subjects.filter(s => s[0] === type).map(s => s[1]))]);
  const [users, keys, credentials, installations] = await Promise.all([
    env.DB.prepare(`SELECT id, account_kind, email, display_name FROM users WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("user")).all<PersonIdentity & { id: string }>(),
    env.DB.prepare(`SELECT id, user_id, name AS label FROM api_keys WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("api_key")).all<{ id: string; user_id: string; label: string }>(),
    env.DB.prepare(`SELECT id, label, kind, capability_source FROM credentials WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("credential")).all<{ id: string; label: string; kind: "shared" | "personal"; capability_source: string }>(),
    env.DB.prepare(`SELECT id, label FROM runtime_installations WHERE id IN (SELECT value FROM json_each(?))`).bind(ids("tool")).all<{ id: string; label: string }>()
  ]);
  const labels = new Map<string, string>();
  const links = new Map<string, string>();
  for (const row of users.results) {
    labels.set(`user:${row.id}`, personLabel(row));
    links.set(`user:${row.id}`, adminHref("people", { person: row.id }));
  }
  for (const row of keys.results) {
    labels.set(`api_key:${row.id}`, row.label);
    links.set(`api_key:${row.id}`, adminHref("people", { person: row.user_id, key: row.id }));
  }
  for (const row of credentials.results) {
    labels.set(`credential:${row.id}`, member && row.kind === "shared" ? "团队连接" : row.label);
    links.set(`credential:${row.id}`, credentialHref(row.capability_source, row.id));
  }
  for (const row of installations.results) labels.set(`tool:${row.id}`, row.label);
  // A declared service has a page; one not configured yet has only its declared name.
  let tools: { id: string; label: string }[] = [];
  try { tools = runtimeInstallations(env as Env); } catch { /* an invalid declaration names no tool */ }
  for (const subject of subjects) {
    const [type, id] = subject;
    if (type === "tool") { const tool = tools.find(t => t.id === id); if (tool) { if (!labels.has(key(subject))) labels.set(key(subject), tool.label); links.set(key(subject), runtimeAdminHref(id)); } }
    if (type === "upstream" && Object.hasOwn(UPSTREAMS, id)) { labels.set(key(subject), UPSTREAMS[id as UpstreamId].label); links.set(key(subject), adminHref("catalog", { by: "source" })); }
    if (type === "operation") { const operation = operationById(id); if (operation) { labels.set(key(subject), operation.name); links.set(key(subject), adminHref("catalog", { op: id })); } }
    if (type === "policy") {
      const credit = id.startsWith("credit_default:");
      labels.set(key(subject), `${serviceName(id.slice(id.indexOf(":") + 1))} ${credit ? "组织默认额度" : "新密钥的默认连接"}`);
      links.set(key(subject), credit ? adminHref("people") : adminHref("credentials"));
    }
  }
  return { labels, links };
}

/**
 * The label of the subject of a type the change's sentence is about. A migration also names the
 * replacement connection, and stored subjects keep no order, so its recorded id tells them apart.
 * A tool the deployment no longer declares has no label; it reads as `unlabeled`.
 */
function named(change: TimelineChange, labels: SubjectLabels, type: Subject[0], unlabeled?: string, own?: Own): string {
  const subject = change.subjects.find(s => s[0] === type && s[1] !== change.meta.replacement_credential_id);
  if (!subject) throw new Error(`A ${change.action} record names no ${type}.`);
  if (own && own.scope[0] === type && own.scope[1] === subject[1]) return `${OWN}${own.pronoun(type)}${OWN}`;
  const label = subjectLabel(labels, subject) ?? unlabeled;
  if (label === undefined) throw new Error(`A ${change.action} record names a ${type} that has no label.`);
  return label;
}

const possessive = (name: string) => `${name}的`;
/** A recorded allowance policy; an organization default is a monthly number and records no mode. */
const allowance = (mode: unknown, monthly: unknown) => creditPolicyText((mode ?? "limited") as CreditPolicyMode, monthly as number | null);

/**
 * On an object's own page the object is implied, so its records do not name it: the mention becomes
 * a short pronoun, or nothing, and a leading mention goes with its 的. A rename keeps the name, which
 * is what changed.
 */
const OWN = "\u0000";
const GAP = "\u0001";
interface Own { scope: Subject; pronoun: (type: Subject[0]) => string }
const RENAMES: ReadonlySet<string> = new Set(["service.rename", "runtime.rename", "key.rename"]);
const PRONOUN: Partial<Record<Subject[0], string>> = { api_key: "密钥", tool: "服务" };
/** Where the sentence's other words need the object, these name it as the page's own. */
const PRONOUN_BY_ACTION: Readonly<Record<string, string>> = {
  "key.credential_binding.set": "这条连接", "credential_default.set": "这条连接",
  "credential.migrate_bindings": "这条连接", "credential.migrate_defaults": "这条连接"
};

function elide(text: string): string {
  return text
    .replace(new RegExp(`^\\s*${OWN}[^${OWN}]*${OWN}\\s*(的\\s*)?`), "")
    .replace(new RegExp(`\\s*${OWN}([^${OWN}]*)${OWN}\\s*(的\\s*)?`, "g"), (_match, pronoun: string, of?: string) => pronoun ? `${pronoun}${of ? "的" : GAP}` : GAP)
    .replace(new RegExp(`([A-Za-z0-9.@_-])${GAP}(?=[A-Za-z0-9])`, "g"), "$1 ")
    .replaceAll(GAP, "")
    .trim();
}

/** One sentence for the change: the object first, then what happened to it. On the object's own page (`scope`), without the object. */
export function describeChange(change: TimelineChange, labels: SubjectLabels, scope?: Subject): string {
  if (!scope || RENAMES.has(change.action)) return spaceMixed(sentence(change, labels));
  const own: Own = { scope, pronoun: type => (type === "credential" ? PRONOUN_BY_ACTION[change.action] : undefined) ?? PRONOUN[type] ?? "" };
  return spaceMixed(elide(sentence(change, labels, own)));
}

function sentence(change: TimelineChange, labels: SubjectLabels, own?: Own): string {
  const user = () => named(change, labels, "user", undefined, own);
  const keyName = () => named(change, labels, "api_key", undefined, own);
  const apiKey = () => { const name = keyName(); return name.startsWith(OWN) ? name : `密钥「${name}」`; };
  const credential = () => named(change, labels, "credential", undefined, own);
  const tool = () => named(change, labels, "tool", "工具服务", own);
  const upstream = () => named(change, labels, "upstream");
  const meta = change.meta;
  const service = serviceName(meta.surface_grant);
  const egress = (value: unknown) => value === "proxy" ? "代理" : value === "direct" ? "直连" : "默认";
  switch (change.action) {
    case "user.create": return `添加成员 ${user()}`;
    case "user.jit": return `${user()}首次登录，自动加入组织`;
    case "user.enable": return `启用账号 ${user()}`;
    case "user.disable": return `停用账号 ${user()}`;
    case "user.promote": return `${user()}设为管理员`;
    case "user.demote": return `${user()}改为成员`;
    case "user.email": return `更改 ${user()}的邮箱`;
    case "user.admin_protect": return `保护管理员 ${user()}`;
    case "user.admin_unprotect": return `取消保护管理员 ${user()}`;
    case "service.create": return `创建服务账号 ${user()}`;
    case "service.rename": return `服务账号改名为${user()}`;
    case "service.owner.change": return `更改服务账号 ${user()}的管理人`;
    case "key.create": return `${possessive(user())}${apiKey()}已创建`;
    case "key.replace.create": return `${user()}更换${apiKey()}`;
    case "key.rename": return `${apiKey()}改名`;
    case "key.revoke": return `撤销${apiKey()}`;
    case "key.revoke_all": return `撤销 ${user()}的全部密钥`;
    case "key.credential_binding.set": return `${apiKey()}的 ${service} 改用${credential()}`;
    case "credit_policy.set": return `${possessive(user())} ${service} 额度改为${allowance(meta.mode, meta.monthly_allowance)}`;
    case "credit_policy.delete": return `${possessive(user())} ${service} 额度恢复组织默认`;
    case "credit_default.set": return `${service} 组织默认额度改为${allowance(null, meta.monthly_allowance)}`;
    case "credential_default.set": return `${service} 新密钥的默认连接改为${credential()}`;
    case "xai_access.grant": return `授予 ${user()} ${credential()}的 xAI 连接权限`;
    case "xai_access.revoke": return `收回 ${user()} ${credential()}的 xAI 连接权限`;
    case "credential.reauth_required": return `${credential()}转为需要重新连接`;
    case "credential.refresh_failed": return `${credential()}自动刷新失败`;
    case "credential.refresh_recovered": return `${credential()}自动刷新恢复`;
    case "credential.chatgpt_create": case "credential.grok_create": return `添加上游连接 ${credential()}`;
    case "credential.chatgpt_oauth_start": case "credential.grok_oauth_start": return `开始连接 ${credential()}`;
    case "credential.chatgpt_refresh": case "credential.grok_refresh": return `刷新连接 ${credential()}`;
    case "credential.chatgpt_oauth_complete": case "credential.grok_oauth_complete": return `${credential()}完成授权`;
    case "credential.chatgpt_import": case "credential.grok_import": return `导入 ${credential()}`;
    case "credential.chatgpt_pause": return `${credential()}暂停接收请求`;
    case "credential.chatgpt_resume": return `${credential()}恢复接收请求`;
    case "credential.chatgpt_daily_usage": return `更新 ${credential()}的每日用量设置`;
    case "credential.retire": return `${credential()}开始退役`;
    case "credential.disconnect": return `断开 ${credential()}`;
    case "credential.force_disconnect": return `强制断开 ${credential()}`;
    case "credential.cleanup": return `清理 ${credential()}的旧凭据`;
    case "credential.cleanup_retry": return `重试清理 ${credential()}的旧凭据`;
    case "credential.migrate_bindings": return `把密钥从${credential()}迁走`;
    case "credential.migrate_defaults": return `把默认连接从${credential()}迁走`;
    case "personal_codex.connect": return `${user()}连接个人 ChatGPT`;
    case "personal_codex.reconnect": return `${user()}重新授权个人 ChatGPT`;
    case "personal_codex.disconnect": return `${user()}断开个人 ChatGPT`;
    case "egress.set": return `${upstream()}的出口改为${egress(meta.selection)}`;
    case "egress.restore": return `${upstream()}的出口恢复默认（${egress(meta.effective)}）`;
    case "runtime.configure": return `配置 ${tool()}`;
    case "runtime.enable": return `启用 ${tool()}`;
    case "runtime.disable": return `停用 ${tool()}`;
    case "runtime.retire": return `退役 ${tool()}`;
    case "runtime.path": return `更改 ${tool()}的地址`;
    case "runtime.rename": return `${tool()}改名`;
    case "runtime.tools": return `更新 ${tool()}的工具选择`;
    case "runtime.credential.staged": return `${tool()}提交凭据写入`;
    case "runtime.credential.bound": return `${tool()}凭据写入完成`;
    case "runtime.credential.aborted": return `${tool()}放弃凭据写入`;
    case "runtime.cleanup.completed": return `${tool()}完成凭据清理`;
    case "runtime.access.granted": return `授予 ${user()} ${tool()}的使用资格`;
    case "runtime.access.revoked": return `撤回 ${user()} ${tool()}的使用资格`;
    default: throw new Error(`A change record names an action no code writes: ${change.action}.`);
  }
}

/**
 * What an email, manager, xAI permission or allowance change recorded before and after it. A record
 * without the earlier value states none, and a member is not told who else managed a service account.
 */
export function changeValues(change: TimelineChange, labels: SubjectLabels, member: boolean): Array<[string, string]> {
  const { meta } = change;
  const values = (before: string, after: string): Array<[string, string]> => [["变化", `${before} → ${after}`]];
  switch (change.action) {
    case "user.email": return meta.previous_email === undefined ? [] : values(String(meta.previous_email), String(meta.email));
    case "service.owner.change": {
      if (member || meta.previous_owner_user_id === undefined) return [];
      const manager = (id: unknown) => typeof id === "string" ? subjectLabel(labels, ["user", id])! : "未分配";
      return values(manager(meta.previous_owner_user_id), manager(meta.owner_user_id));
    }
    case "xai_access.grant": case "xai_access.revoke": {
      if (meta.previous_granted === undefined) return [];
      const access = (granted: unknown) => granted ? "已授予" : "未授予";
      return [...values(access(meta.previous_granted), access(meta.granted)), ["权限版本", String(meta.revision)]];
    }
    case "credit_policy.set": return meta.previous_mode === undefined ? []
      : values(meta.previous_mode === null ? "组织默认" : allowance(meta.previous_mode, meta.previous_monthly_allowance), allowance(meta.mode, meta.monthly_allowance));
    // Without a personal policy there was nothing to change; an earlier record did not say which policy it removed.
    case "credit_policy.delete": return meta.previous_mode == null ? [] : values(allowance(meta.previous_mode, meta.previous_monthly_allowance), "组织默认");
    case "credit_default.set": return meta.previous_monthly_allowance === undefined ? [] : values(allowance(null, meta.previous_monthly_allowance), allowance(null, meta.monthly_allowance));
    default: return [];
  }
}

/** Who made the change, with the role they held. In the account's own space or on its page (`scope`), its own changes read as 本人操作. */
export function describeActor(change: TimelineChange, labels: SubjectLabels, scope?: Subject): string {
  const { actor } = change;
  const name = rowActor(change, labels, scope);
  return actor.kind === "console" && actor.role === "admin" && name !== OWN_ACTION ? `${name}（管理员）` : name;
}

const OWN_ACTION = "本人操作";

/** Who made the change, beside a sentence: the role stays with the opened entry, and a sentence that already names the actor (`title`) does not repeat them. */
function rowActor(change: TimelineChange, labels: SubjectLabels, scope?: Subject, title = ""): string {
  const { actor } = change;
  if (actor.kind === "system") return change.action === "credential.refresh_failed" || change.action === "credential.reauth_required" ? "系统，自动刷新被上游拒绝" : "系统";
  if (actor.kind === "admin_secret") return "运维接口";
  if (scope?.[0] === "user" && scope[1] === actor.userId) return OWN_ACTION;
  const name = subjectLabel(labels, ["user", actor.userId])!;
  return change.subjects.find(([type]) => type === "user")?.[1] === actor.userId && title.includes(name) ? OWN_ACTION : name;
}

/** Every subject the changes name and every actor, for one label read. */
export function labelSubjects(changes: readonly TimelineChange[]): Subject[] {
  return changes.flatMap(change => [...change.subjects, ...(change.actor.kind === "console" ? [["user", change.actor.userId] as Subject] : [])]);
}

/**
 * Timeline entries as the reader scans them: a UTC day states its requests in its own heading, and
 * under it stand its events, one row per change or test and one per reason for refusals, newest
 * first. Pure: the page, object pages and the member records render these rows the same way.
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
  /** Set when the event is an exception: broken or refused by the provider, or a limit reached. */
  tone: "bad" | "warn" | null;
  /** Who did it, or whom it concerned. */
  caption: string;
  /** Where the row's sentence leads: the requests it counts. */
  link: { label: string; href: string } | null;
  /** The change, test or member's refusal group this row is, for selecting it. */
  entryId: string | null;
  /** A change's action, as a stable hook; null for every other row. */
  action: string | null;
  /** Where the row sorts: a merged row by the start of its span. */
  sortAt: string;
}

/** A day's requests: one sentence for its heading, and what of each service when there were several. */
interface DayRequests {
  at: string;
  text: string;
  services: string;
  /** The records it counts, or null when the request list cannot filter by the object. */
  link: { label: string; href: string } | null;
}

export interface TimelineDay { label: string; requests?: DayRequests | null; rows: TimelineRow[] }

interface TimelineRowContext {
  labels: SubjectLabels;
  now: Date;
  /** A member reads their own records: no connection names, and a refusal of theirs is an exception that opens. */
  member: boolean;
  /** Where one UTC day's requests are listed. */
  requestsLink: (day: string) => DayRequests["link"];
  /** The object whose own page or space this is: its rows do not name it. */
  scope?: Subject;
}

const REQUEST_FILTER: Partial<Record<Subject[0], string>> = { user: "audit_user", api_key: "audit_key", credential: "audit_credential" };
/** The administrator's request list for one day of an object's requests, or null when no filter lists what its days count. */
export function requestRecordsLink(subject: Subject | undefined, day: string): DayRequests["link"] {
  const field = subject && REQUEST_FILTER[subject[0]];
  const plans = subject && !field ? plansOf(subject) : null;
  const filter = !subject ? {} : field ? { [field]: subject[1] } : plans?.length === 1 ? { audit_plan: plans[0]! } : null;
  return filter && { label: "在请求记录中查看", href: adminHref("requests", { ...filter, audit_from: day, audit_to: day }) };
}

const hm = (iso: string) => iso.slice(11, 16);
/** The UTC times a merged entry covers. */
export const timeSpan = (from: string, to: string): string => hm(from) === hm(to) ? hm(to) : `${hm(from)} – ${hm(to)}`;

/** A change in one sentence. One that did not take effect says so. */
function changeTitle(change: TimelineChange, labels: SubjectLabels, scope?: Subject): Pick<TimelineRow, "title" | "tone"> {
  const title = describeChange(change, labels, scope);
  if (change.result !== "ok") return { title: `${title}，未生效`, tone: "bad" };
  return { title, tone: change.actor.kind === "system" && change.action !== "credential.refresh_recovered" ? "bad" : null };
}

type Probe = Extract<TimelineEntry, { kind: "probe" }>;

/** A connection or origin test in one sentence, with the reason it did not pass. */
export function describeProbe(probe: Probe, labels: SubjectLabels, now: Date, scope?: Subject): Pick<TimelineRow, "title" | "tone"> & { reason: string | null } {
  const origin = probe.operation === "L1";
  const own = !origin && scope?.[0] === "credential" && scope[1] === probe.connection;
  const target = origin ? UPSTREAMS[probe.upstream as UpstreamId].label : own ? "" : subjectLabel(labels, ["credential", probe.connection])!;
  const test = spaceMixed(`${target}${origin ? "出口测试" : target.endsWith("连接") ? "测试" : "连接测试"}`);
  const outcome = probeOutcomeAt(probe, now);
  const { tone, label } = connectionTestWord({ outcome: outcome === "reached" ? "success" : outcome, current: true });
  if (tone === "ok") return { title: `${test}通过`, tone: null, reason: null };
  if (tone === "no") return { title: `${test}进行中`, tone: null, reason: null };
  return tone === "warn" ? { title: `${test}未通过，${label}`, tone, reason: label } : { title: `${test}未通过`, tone, reason: PROBE_OUTCOME[outcome] ?? outcome };
}

const serviceNames = (surfaceGrants: readonly string[]) => surfaceGrants.map(serviceName).join("、");

function timelineRow(entry: Exclude<TimelineEntry, { kind: "requests" }>, context: TimelineRowContext): TimelineRow {
  const { labels, scope } = context;
  const base = { at: entry.at, time: hm(entry.at), when: formatRecentInstant(entry.at, context.now, ""), sortAt: entry.at, link: null, action: null };
  switch (entry.kind) {
    case "change": {
      const system = entry.actor.kind === "system", title = changeTitle(entry, labels, scope);
      return { ...base, ...title, key: entry.id, icon: system ? "system" : "edit", kind: system ? "system" : "change",
        caption: rowActor(entry, labels, scope, title.title), entryId: entry.id, action: entry.action };
    }
    case "service_impact": {
      const services = serviceNames(entry.surfaceGrants);
      const title = entry.action === "credential.refresh_recovered" ? `${services} 的团队连接恢复`
        : entry.action === "credential.reauth_required" ? `${services} 暂时不可用，团队连接需要管理员重新连接` : `${services} 的团队连接自动刷新失败`;
      return { ...base, key: entry.id, icon: "system", kind: "system", title: spaceMixed(title), tone: entry.action === "credential.refresh_recovered" ? null : "bad", caption: "", entryId: null };
    }
    case "probe": {
      const { title, tone } = describeProbe(entry, labels, context.now, scope);
      return { ...base, key: entry.id, icon: "probe", kind: "probe", title, tone,
        caption: `${subjectLabel(labels, ["user", entry.actor])!}，经${entry.egress === "proxy" ? "代理" : "直连"}出口`, entryId: entry.id };
    }
    case "denials": {
      const merged = { ...base, sortAt: entry.from, time: timeSpan(entry.from, entry.to), icon: "revoke", kind: "denials" } as const;
      const count = `至少 ${formatNumber(entry.count)} 次`, reason = denialReason(entry.reason);
      if (context.member) {
        const id = `denials:${entry.day}:${entry.reason}`;
        return { ...merged, key: id, title: spaceMixed(`${count} ${serviceNames(entry.surfaceGrants)} 请求被拒，${reason}`), tone: denialTone(entry.reason), caption: "", entryId: id };
      }
      // On the connection's, account's or key's own page, the count of itself is not news.
      const where = entry.credentialId && scope?.[0] !== "credential" ? subjectLabel(labels, ["credential", entry.credentialId])! : null;
      const keys = `${formatNumber(entry.keys)} 把密钥`;
      const who = scope?.[0] === "api_key" ? null : scope?.[0] === "user" ? keys : `${formatNumber(entry.users)} 个账号的 ${keys}`;
      return { ...merged, key: `denials:${entry.day}:${entry.reason}:${entry.credentialId}`, title: `${count}请求被拒，${reason}`, tone: null,
        caption: [where, who].filter(Boolean).join("，"), entryId: null };
    }
  }
}

function dayRequests(entry: Extract<TimelineEntry, { kind: "requests" }>, context: TimelineRowContext): DayRequests {
  const services = (Object.entries(entry.bySurface) as Array<[SurfaceId, number]>).sort((a, b) => b[1] - a[1]);
  const only = services.length === 1 ? `${serviceLabel(services[0]![0])} ` : "";
  return {
    at: entry.at,
    text: `${formatNumber(entry.total)} 次${only && ` ${only}`}请求${entry.failed ? `，${formatNumber(entry.failed)} 次失败` : ""}`,
    services: only ? "" : services.map(([surface, n]) => `${serviceLabel(surface)} ${formatNumber(n)} 次`).join("，"),
    link: context.requestsLink(entry.day)
  };
}

/** Entries grouped under their UTC day, newest day first; today's heading says so. */
export function timelineDays(entries: readonly TimelineEntry[], context: TimelineRowContext): TimelineDay[] {
  const today = context.now.toISOString().slice(0, 10);
  const days = new Map<string, TimelineDay>();
  for (const entry of entries) {
    const day = entry.at.slice(0, 10);
    const group = days.get(day) ?? { label: day === today ? `今天 ${day.slice(5)} UTC` : day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day, requests: null, rows: [] };
    days.set(day, entry.kind === "requests" ? { ...group, requests: dayRequests(entry, context) } : { ...group, rows: [...group.rows, timelineRow(entry, context)] });
  }
  return [...days].sort((a, b) => b[0].localeCompare(a[0]))
    .map(([, group]) => ({ ...group, rows: group.rows.sort((a, b) => b.sortAt.localeCompare(a.sortAt)) }));
}

/** The latest records as one list without day headings, newest first by the time each shows: there a day's requests are a row too. */
export function recentRows(days: readonly TimelineDay[], now: Date): TimelineRow[] {
  return days.flatMap(({ label, requests, rows }): TimelineRow[] => requests ? [...rows, {
    key: `requests:${label}`, at: requests.at, time: hm(requests.at), when: formatRecentInstant(requests.at, now, ""), sortAt: requests.at, icon: "requests", kind: "requests",
    title: requests.text, tone: null, caption: requests.services, link: requests.link, entryId: null, action: null
  }] : rows).sort((a, b) => b.at.localeCompare(a.at));
}
