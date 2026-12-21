/**
 * The member console's reads: home, the records timeline and the catalog's access facts. Each reads one
 * account, the member's own or the delegated service account's, and that account is a bound
 * parameter of every statement; the shared readers (attention, timeline) take it as their viewer.
 */
import { readAttention, type AttentionItem } from "./attention";
import { attentionCopy, attentionOrder, type AttentionCopy } from "./attention-copy";
import { readMemberAccess, type MemberAccessModel, type ReadFact } from "./member-access";
import { loadTimelinePage, type TimelinePageModel } from "./timeline-data";
import type { TimelineRow } from "./timeline-rows";
import { memberLocationHref, type MemberView } from "./member-href";
import type { MemberLocation } from "./member-location";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant } from "./format";
import { keyLifecycleLabel } from "./key-label";
import { KEY_FAMILY_CAP } from "../auth/bindings";
import { keyIsLive } from "../auth/key-state";
import type { SurfaceCreditState } from "../auth/credits";
import { CATALOG_OPERATIONS } from "../catalog/catalog";
import type { MemberCatalogService } from "./catalog-data";
import { listDelegatedServices, type ServiceContext } from "../auth/service-delegation";
import { CODEX_OAUTH } from "../auth/oauth";
import type { ConsolePrincipal } from "../auth/principal";
import { verificationSurface } from "./member-access";

const DAY_MS = 86_400_000;
const SERVICE_LABEL: Readonly<Record<string, string>> = { codex: "Codex", grok: "Grok", xai: "xAI" };
export const serviceLabel = (surface: string) => SERVICE_LABEL[surface] ?? surface;

/** This month's used allowance against its cap, as every member page states it. */
export function allowanceUsed(state: SurfaceCreditState): string {
  const cap = state.mode === "unlimited" ? "不限" : state.mode === "disabled" ? "已停用" : formatNumber(state.monthly_allowance ?? 0);
  return `${formatNumber(state.consumed_credits)} / ${cap}`;
}

/** Why a limited allowance admits nothing more this month, if it does not. */
export function allowanceStop(state: SurfaceCreditState): "zero-allowance" | "exhausted" | null {
  if (state.mode !== "limited" || state.remaining_credits !== 0) return null;
  return state.monthly_allowance === 0 ? "zero-allowance" : "exhausted";
}
type Tone = "ok" | "bad" | "warn" | "no";

/** Whose space is read, and the address helpers of that space. */
export interface MemberSpace {
  ownerId: string;
  principal: ConsolePrincipal;
  /** A delegated service account; absent in the member's own space. */
  service?: ServiceContext;
}
const href = <V extends MemberView>(space: MemberSpace, view: V, fields?: Parameters<typeof memberLocationHref<V>>[1]) => memberLocationHref(view, fields, space.service?.id);

/** Connected operations per service: the catalog the member's keys can reach. */
export function operationCount(surface: string): number {
  return CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === surface).length;
}

export interface MemberAttentionItem extends AttentionItem { copy: AttentionCopy; action: { label: string; href: string } | null }

/** The one action a member can take on an attention item in their own space. */
function memberAction(space: MemberSpace, item: AttentionItem, personalCodex: boolean): MemberAttentionItem["action"] {
  const object = item.object;
  if (object.type === "credential") return space.service ? null : { label: "重新连接订阅", href: href(space, "credentials") };
  if (object.type === "service") return { label: item.impact.denials ? `查看这 ${formatNumber(item.impact.denials)} 次` : "查看记录", href: href(space, "timeline", { kind: "denials", window: "1d" }) };
  if (object.type === "api_keys") {
    if (item.condition === "expiring_in_use") return { label: "更换密钥", href: href(space, "keys", { key: object.ids[0] ?? null }) };
    return { label: "查看密钥", href: href(space, "keys") };
  }
  if (item.reason === "surface_credit_exhausted" && personalCodex && !space.service) return { label: "连接个人订阅", href: href(space, "credentials") };
  return { label: "查看被拒", href: href(space, "timeline", { kind: "denials", window: "1d" }) };
}

export interface MemberServiceRow {
  id: "codex" | "grok" | "xai";
  /** The access model's reason code for this service. */
  reason: string;
  /** How the member's live keys reach it: a team connection, their own subscription, or no live key. */
  via: string | null;
  state: { tone: Tone; label: string };
  caption: string;
  quota: SurfaceCreditState | null;
  /** The next step this row asks for, or the service's operations. */
  next: { label: string; href: string; primary: boolean };
}

export interface MemberKeyRow { id: string; name: string; caption: string; state: { tone: Tone; label: string } }

export interface MemberHomeModel {
  attention: MemberAttentionItem[] | null;
  services: MemberServiceRow[];
  resetAt: string | null;
  keys: ReadFact<MemberKeyRow[]>;
  liveFamilies: number;
  familyCap: number;
  canCreate: boolean;
  recent: TimelineRow[] | null;
  /** Service accounts this member manages; null when unreadable, empty in a delegated space. */
  delegated: ServiceContext[] | null;
}

const BLOCKED: Readonly<Record<string, { tone: Tone; label: string; caption: string }>> = {
  "access-denied": { tone: "no", label: "未开通", caption: "管理员还没有授予 xAI 连接权限" },
  unknown: { tone: "no", label: "状态无法读取", caption: "稍后重新读取" },
  disabled: { tone: "no", label: "未开放", caption: "这个服务没有对你开放" },
  zero: { tone: "no", label: "额度为 0", caption: "只能使用不计额度的操作" },
  capacity: { tone: "warn", label: "密钥已达上限", caption: `最多 ${KEY_FAMILY_CAP} 把有效密钥` },
  "no-key": { tone: "no", label: "还没有密钥", caption: "创建一把含这个服务的密钥后即可使用" },
  "default-unavailable": { tone: "no", label: "暂不可用", caption: "新密钥没有可用的连接，需要管理员处理" },
  "default-unknown": { tone: "no", label: "状态无法读取", caption: "稍后重新读取" },
  expired: { tone: "warn", label: "密钥已失效", caption: "创建一把新密钥后继续使用" },
  "binding-unavailable": { tone: "bad", label: "不可用", caption: "密钥绑定的连接需要管理员处理" },
  "binding-unknown": { tone: "no", label: "状态无法读取", caption: "稍后重新读取" }
};

/** The latest recorded result of the owner's keys on one service, or why it cannot be told. */
function latestResult(model: MemberAccessModel, surface: string, now: Date): string {
  let ok: string | null = null, failed: string | null = null, unknown = !model.keys.known;
  // A revoked key's results describe a credential that no longer works: only live keys count.
  for (const item of model.keys.known ? model.keys.value.filter(fact => fact.key.status === "active") : []) {
    if (!item.tasks.known) { unknown = true; continue; }
    for (const task of item.tasks.value) {
      if (verificationSurface(task.plan_id) !== surface) continue;
      if (task.last_success_at && (!ok || task.last_success_at > ok)) ok = task.last_success_at;
      if (task.last_failure_at && (!failed || task.last_failure_at > failed)) failed = task.last_failure_at;
    }
  }
  if (failed && (!ok || failed > ok)) return `最近失败 ${formatRecentInstant(failed, now)}`;
  if (ok) return `最近成功 ${formatRecentInstant(ok, now)}`;
  return unknown ? "最近结果无法读取" : "尚无请求";
}

/** Where the owner's live keys reach one service: a team connection, their own subscriptions by name. */
interface Reach { team: boolean; personal: string[] }

/** A service's state now and why, from the access facts every member page reads. */
function serviceState(model: MemberAccessModel, attention: readonly AttentionItem[], fact: MemberAccessModel["surfaces"][number]) {
  const unavailable = attention.some(item => item.object.type === "service" && item.object.id === fact.id);
  const personalReauth = model.keys.known && model.keys.value.some(item => item.key.lifecycle.state === "active"
    && item.bindings.some(binding => binding.surface === fact.id && binding.state === "personal-reauth"));
  const state: { tone: Tone; label: string } = unavailable ? { tone: "bad", label: "不可用" }
    : personalReauth ? { tone: "warn", label: "个人订阅需重新授权" }
    : fact.reason === "exhausted" ? { tone: "warn", label: "额度用完" }
    : fact.reason === "metadata-ready" ? { tone: "ok", label: "可用" }
    : { tone: BLOCKED[fact.reason]!.tone, label: BLOCKED[fact.reason]!.label };
  return { unavailable, personalReauth, state };
}

function serviceRows(space: MemberSpace, model: MemberAccessModel, attention: readonly AttentionItem[], reach: ReadonlyMap<string, Reach>, now: Date): MemberServiceRow[] {
  return model.surfaces.map(fact => {
    const { unavailable, personalReauth, state } = serviceState(model, attention, fact);
    const quota = fact.quota.known ? fact.quota.value : null;
    const last = latestResult(model, fact.id, now);
    const caption = unavailable ? `管理员需要重新连接 · ${last}` : personalReauth ? last
      : fact.reason === "exhausted" ? quota ? `${quota.reset_at.slice(0, 10)} 重置 · ${last}` : last
      : fact.reason === "metadata-ready" ? last : BLOCKED[fact.reason]!.caption;
    const kinds = reach.get(fact.id);
    const through = !kinds ? null : kinds.team && kinds.personal.length ? "团队连接与个人订阅" : kinds.personal.length ? "个人订阅" : "团队连接";
    const operations = operationCount(fact.id);
    const canIssue = model.canCreate && fact.selectable && space.service?.status !== "disabled";
    const next = personalReauth && !space.service ? { label: "重新授权", href: href(space, "credentials"), primary: true }
      : (fact.reason === "no-key" || fact.reason === "expired") && canIssue ? { label: "创建密钥", href: `${href(space, "keys", { client: fact.id })}#member-key-form`, primary: true }
      : { label: `${formatNumber(operations)} 个操作`, href: href(space, "catalog"), primary: false };
    return { id: fact.id, reason: unavailable ? "binding-unavailable" : fact.reason, via: through, state, caption, quota, next };
  });
}

function keyRows(model: MemberAccessModel, now: Date): ReadFact<MemberKeyRow[]> {
  if (!model.keys.known) return { known: false };
  return { known: true, value: model.keys.value.filter(item => item.key.lifecycle.state === "active").map(({ key }) => {
    const days = Math.ceil((Date.parse(key.expires_at) - now.getTime()) / DAY_MS);
    const services = key.scopes.map(scope => serviceLabel(scope.split(":")[1] ?? scope)).join("、") || "没有服务";
    const used = key.last_used_at ? `最近使用 ${formatRecentInstant(key.last_used_at, now)}` : "尚未使用";
    return {
      id: key.id, name: key.name ?? key.key_prefix,
      caption: `${services} · ${key.expires_at.slice(0, 10)} 到期 · ${used}`,
      state: days <= 14 ? { tone: "warn", label: `${formatNumber(Math.max(days, 0))} 天后到期` } : { tone: "ok", label: keyLifecycleLabel(key.lifecycle) }
    };
  }) };
}

/** Where the owner's live keys reach each service. A shared connection is never named to a member;
 * their own subscription is, by the name they see on their subscriptions page. */
async function readReach(env: Env, ownerId: string, now: Date): Promise<Map<string, Reach>> {
  const rows = (await env.DB.prepare(`SELECT DISTINCT b.surface_grant, c.kind, CASE WHEN c.kind = 'personal' THEN c.label END AS label FROM api_keys k
      JOIN api_key_surface_credentials b ON b.api_key_id = k.id JOIN credentials c ON c.id = b.credential_id
    WHERE k.user_id = ? AND k.status = 'active' AND k.expires_at > ? ORDER BY label`).bind(ownerId, now.toISOString()).all<{ surface_grant: string; kind: string; label: string | null }>()).results;
  const reach = new Map<string, Reach>();
  for (const row of rows) {
    const surface = row.surface_grant.split(":")[1] ?? row.surface_grant;
    const entry = reach.get(surface) ?? { team: false, personal: [] };
    if (row.kind === "personal") entry.personal.push(row.label ?? "个人订阅");
    else entry.team = true;
    reach.set(surface, entry);
  }
  return reach;
}

/** The access facts, open attention and reach of the space's owner: what the home's service rows and
 * the catalog's 现在 column both state. */
async function readServiceFacts(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void) {
  const viewer = { role: "member" as const, userIds: [space.ownerId] };
  const personal = space.service ? Promise.resolve(false)
    : env.DB.prepare("SELECT 1 FROM usable_personal_codex_connections WHERE owner_user_id=? AND client_id=? LIMIT 1").bind(space.ownerId, CODEX_OAUTH.clientId).first().then(Boolean);
  const [model, attention, reach] = await Promise.all([
    readMemberAccess(env, space.ownerId, now, personal, degraded),
    readAttention(env, viewer, now).catch((error: unknown) => { degraded("attention", error); return null; }),
    readReach(env, space.ownerId, now).catch((error: unknown) => { degraded("connections", error); return new Map<string, Reach>(); })
  ]);
  return { model, attention, reach };
}

const RECENT_ROWS = 4;

export async function loadMemberHome(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberHomeModel> {
  const viewer = { role: "member" as const, userIds: [space.ownerId] };
  const [{ model, attention, reach }, recent, delegated] = await Promise.all([
    readServiceFacts(env, space, now, degraded),
    loadTimelinePage(env, viewer, { window: "7d", limit: RECENT_ROWS }, now).catch((error: unknown) => { degraded("timeline", error); return null; }),
    space.service ? Promise.resolve([]) : listDelegatedServices(env, space.principal).catch((error: unknown) => { degraded("delegated_services", error); return null; })
  ]);
  const items = attention ? attention.items.map(item => ({ ...item, copy: attentionCopy(item, now, true) })).sort(attentionOrder)
    .map(item => ({ ...item, action: memberAction(space, item, model.personalCodex) })) : null;
  const live = model.keys.known ? new Set(model.keys.value.filter(item => keyIsLive(item.key, now.getTime())).map(item => item.key.family_id ?? item.key.id)).size : 0;
  return {
    attention: items,
    services: serviceRows(space, model, attention?.items ?? [], reach, now),
    resetAt: model.surfaces.flatMap(fact => fact.quota.known ? [fact.quota.value.reset_at] : [])[0] ?? null,
    keys: keyRows(model, now), liveFamilies: live, familyCap: KEY_FAMILY_CAP,
    canCreate: model.canCreate && space.service?.status !== "disabled",
    recent: recent ? memberRows(space, recent.days.flatMap(day => day.rows)).slice(0, RECENT_ROWS) : null,
    delegated
  };
}

/** Member timeline rows carry member links: a day of requests opens that day in the request list,
 * a group of refusals opens its explanation. */
function memberRows(space: MemberSpace, rows: readonly TimelineRow[], key?: string | null, windowKind?: Pick<MemberLocation, "kind" | "window">): TimelineRow[] {
  return rows.map(row => {
    if (row.kind === "requests") {
      const day = row.key.slice("requests:".length);
      return { ...row, link: { label: "在我的请求中查看", href: href(space, "requests", { key: key ?? null, day }) } };
    }
    if (row.kind === "denials") {
      const entry = row.key.replace(/:$/, "");
      return { ...row, entryId: entry, link: { label: "为什么被拒", href: href(space, "timeline", { key: key ?? null, kind: windowKind?.kind ?? null, window: windowKind?.window ?? null, entry }) } };
    }
    return row;
  });
}

export interface MemberDenialDetail {
  reason: string; code: string; surface: string; count: number; from: string; to: string;
  keys: Array<{ label: string; count: number }>;
}

export interface MemberTimelineModel {
  timeline: TimelinePageModel;
  /** The refusal group explained beside the list: the selected one, or else the latest in the window. */
  denial: MemberDenialDetail | null;
  denialEntry: string | null;
  keys: Array<{ id: string; label: string }>;
}

export async function loadMemberTimeline(env: Env, space: MemberSpace, location: MemberLocation, now: Date): Promise<MemberTimelineModel> {
  const viewer = { role: "member" as const, userIds: [space.ownerId] };
  const selectsDenial = location.entry?.startsWith("denials:") ?? false;
  const [timeline, keys] = await Promise.all([
    loadTimelinePage(env, viewer, {
      subject: location.key ? ["api_key", location.key] : undefined, kind: location.kind ?? undefined, window: location.window,
      entry: selectsDenial ? undefined : location.entry ?? undefined
    }, now),
    env.DB.prepare("SELECT id, name, key_prefix FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC").bind(space.ownerId)
      .all<{ id: string; name: string | null; key_prefix: string }>().then(result => result.results)
  ]);
  const days = timeline.days.map(day => ({ ...day, rows: memberRows(space, day.rows, location.key, location) }));
  const latest = days.flatMap(day => day.rows).filter(row => row.kind === "denials").sort((a, b) => b.at.localeCompare(a.at))[0];
  const denialEntry = selectsDenial ? location.entry : location.entry ? null : latest?.entryId ?? null;
  const [, day, reason] = denialEntry?.split(":") ?? [];
  return {
    timeline: { ...timeline, days },
    denial: day && reason ? await readDenialDetail(env, space.ownerId, day, reason, location.key) : null,
    denialEntry,
    keys: keys.map(key => ({ id: key.id, label: key.name ? `${key.name} · ${key.key_prefix}` : key.key_prefix }))
  };
}

/** One day's refusals for one reason, the owner's keys only. */
async function readDenialDetail(env: Env, ownerId: string, day: string, reason: string, key: string | null): Promise<MemberDenialDetail | null> {
  const rows = (await env.DB.prepare(`SELECT d.key_id, k.name, k.key_prefix, MAX(d.surface_grant) AS surface_grant, SUM(d.denials) AS n,
      MIN(d.first_at) AS first, MAX(d.last_at) AS last
    FROM admission_denials d LEFT JOIN api_keys k ON k.id = d.key_id AND k.user_id = d.user_id
    WHERE d.user_id = ? AND d.day = ? AND d.reason = ?${key ? " AND d.key_id = ?" : ""} GROUP BY d.key_id ORDER BY n DESC`)
    .bind(ownerId, day, reason, ...(key ? [key] : []))
    .all<{ key_id: string; name: string | null; key_prefix: string | null; surface_grant: string; n: number; first: string; last: string }>()).results;
  if (!rows.length) return null;
  return {
    reason: denialReason(reason), code: reason, surface: serviceLabel(rows[0]!.surface_grant.split(":")[1] ?? ""),
    count: rows.reduce((sum, row) => sum + row.n, 0),
    from: rows.map(row => row.first).sort()[0]!, to: rows.map(row => row.last).sort().at(-1)!,
    keys: rows.map(row => ({ label: row.name ?? row.key_prefix ?? "已删除的密钥", count: row.n }))
  };
}

/**
 * What each service the owner's live keys reach lets them do now, for the catalog's 现在 column:
 * the same facts as the home's service rows. A zero-charge operation stays usable when only the
 * allowance stops the others, as credit admission lets it through.
 */
export async function loadMemberCatalogAccess(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberCatalogService[]> {
  const { model, attention, reach } = await readServiceFacts(env, space, now, degraded);
  return model.surfaces.flatMap(fact => {
    const keys = reach.get(fact.id);
    if (!keys) return [];
    const { unavailable, personalReauth, state } = serviceState(model, attention?.items ?? [], fact);
    const name = serviceLabel(fact.id);
    const quota = fact.quota.known ? fact.quota.value : null;
    const cause = unavailable ? `${name} 的团队连接需要管理员重新连接`
      : personalReauth ? "你的个人订阅需要重新授权"
      : fact.reason === "exhausted" ? quota ? `本月 ${name} 额度 ${formatNumber(quota.monthly_allowance ?? 0)} 已用完，${quota.reset_at.slice(0, 10)} 重置` : `本月 ${name} 额度已用完`
      : fact.reason === "metadata-ready" ? null : BLOCKED[fact.reason]!.caption;
    const charged = { code: unavailable ? "binding-unavailable" : personalReauth ? "personal-reauth" : fact.reason, ...state, cause };
    const ready = fact.existing.known && fact.existing.value.metadataReady > 0;
    const allowanceOnly = (fact.reason === "exhausted" || fact.reason === "zero") && !unavailable && !personalReauth && ready;
    return [{ id: fact.id, charged, free: allowanceOnly ? { code: "metadata-ready", tone: "ok" as const, label: "可用", cause: null } : charged, team: keys.team, personal: keys.personal, personalReauth }];
  });
}
