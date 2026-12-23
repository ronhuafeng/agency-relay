/**
 * The member console's reads: home, the records timeline and the catalog's access facts. Each reads one
 * account, the member's own or the delegated service account's, and that account is a bound
 * parameter of every statement; the shared readers (attention, timeline) take it as their viewer.
 */
import { readAttention, type AttentionItem } from "./attention";
import { attentionCopy, attentionOrder, CONNECTION_CAUSE, type AttentionCopy } from "./attention-copy";
import { activeKeyFamilies, readMemberAccess, type MemberAccessModel, type ReadFact, type ServiceReason } from "./member-access";
import { loadTimelinePage, type TimelinePageModel } from "./timeline-data";
import type { TimelineRow } from "./timeline-rows";
import { memberLocationHref, type MemberView } from "./member-href";
import type { MemberQuery } from "./member-location";
import { SECTION } from "./sections";
import { serviceLabel } from "./client-setup";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant } from "./format";
import { KEY_CAP_RULE, keyStateWord, type KeyStateWord } from "./key-label";
import { planOkEvidence } from "./plan-labels";
import { KEY_FAMILY_CAP } from "../auth/key-state";
import type { SurfaceCreditState } from "../auth/credits";
import { CATALOG_OPERATIONS } from "../catalog/catalog";
import type { MemberCatalogService } from "./catalog-data";
import { listDelegatedServices, type ServiceContext } from "../auth/service-delegation";
import type { ConsolePrincipal } from "../auth/principal";
import { verificationSurface } from "./member-access";
import { surfaceGrant, surfaceOf } from "../plans/execution-plans";
import { HttpError } from "../errors";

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

/** Connected operations per service, as this space's catalog lists them: a service account has none that only a personal subscription serves. */
function operationCount(space: MemberSpace, surface: string): number {
  return CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === surface && !(space.service && operation.personalOnly)).length;
}

interface MemberAttentionItem extends AttentionItem { copy: AttentionCopy; action: { label: string; href: string; primary: boolean } | null }

/** The one action a member can take on an attention item in their own space. */
function memberAction(space: MemberSpace, item: AttentionItem, keys: MemberAccessModel["keys"], now: Date): MemberAttentionItem["action"] {
  const object = item.object;
  if (object.type === "credential") return space.service ? null : { label: "重新授权", href: href(space, "credentials"), primary: true };
  if (object.type === "api_keys" && item.condition === "expiring_in_use") {
    const [first] = object.ids;
    // A key that cannot be replaced says on its own row what blocks it.
    const replaceable = keys.known && keys.value.find(fact => fact.key.id === first)?.replacement.allowed;
    return { label: replaceable ? "更换密钥" : "查看密钥", href: href(space, "keys", { key: first ?? null }), primary: false };
  }
  // The keys page marks which of the keys are affected.
  if (object.type === "api_keys" || object.type === "service" && item.impact.keys !== item.impact.liveKeys) return { label: "查看密钥", href: href(space, "keys"), primary: false };
  const today = now.toISOString().slice(0, 10);
  const refusal = item.condition === "denied_today" ? { day: today, reason: item.reason! } : item.refusal;
  return refusal ? { label: "查看被拒", href: href(space, "timeline", { kind: "denials", window: refusal.day === today ? "1d" : "30d", entry: `denials:${refusal.day}:${refusal.reason}` }), primary: false } : null;
}

interface MemberServiceRow {
  id: "codex" | "grok" | "xai";
  /** The access model's reason code for this service. */
  reason: SpaceReason;
  /** How the member's live keys reach it: a team connection, their own subscription, or no live key. */
  via: string;
  state: { tone: Tone; label: string };
  caption: string;
  /** Which latest own result the caption states. */
  latest: LatestResult["state"];
  quota: SurfaceCreditState | null;
  /** The next step this row asks for, or the service's operations; null when the member has none here. */
  next: { label: string; href: string; primary: boolean } | null;
}

interface MemberKeyRow { id: string; name: string; caption: string; state: KeyStateWord }

export interface MemberHomeModel {
  attention: MemberAttentionItem[] | null;
  services: MemberServiceRow[];
  resetAt: string | null;
  keys: ReadFact<MemberKeyRow[]>;
  liveFamilies: number | null;
  familyCap: number;
  canCreate: boolean;
  recent: TimelineRow[] | null;
  /** Service accounts this member manages; null when unreadable, empty in a delegated space. */
  delegated: ServiceContext[] | null;
}

/** A disabled service account stops all its keys, whatever each service's own state is. */
type SpaceReason = ServiceReason | "owner-disabled";

/** Each reason in words: the state and, when the state does not already say it, the cause. */
const SERVICE_STATE: Readonly<Record<SpaceReason, { tone: Tone; label: string; cause: string | null }>> = {
  "owner-disabled": { tone: "no", label: "账号已停用", cause: null },
  "access-denied": { tone: "no", label: "未开通", cause: "管理员还没有授予 xAI 连接权限" },
  "personal-reauth": { tone: "warn", label: "个人订阅需重新授权", cause: null },
  paused: { tone: "bad", label: "不可用", cause: CONNECTION_CAUSE.paused },
  "binding-unavailable": { tone: "bad", label: "不可用", cause: CONNECTION_CAUSE.unavailable },
  disabled: { tone: "no", label: "未开放", cause: "这个服务没有对你开放" },
  zero: { tone: "no", label: "额度为 0", cause: "只能使用不计额度的操作" },
  exhausted: { tone: "warn", label: "额度用完", cause: null },
  capacity: { tone: "warn", label: "密钥已达上限", cause: KEY_CAP_RULE },
  "no-key": { tone: "no", label: "还没有密钥", cause: "创建一把含这个服务的密钥后即可使用" },
  expired: { tone: "warn", label: "密钥已过期", cause: null },
  "default-unavailable": { tone: "no", label: "暂不可用", cause: "新密钥没有可用的连接，需要管理员处理" },
  unknown: { tone: "no", label: "状态无法读取", cause: null },
  "default-unknown": { tone: "no", label: "状态无法读取", cause: null },
  "binding-unknown": { tone: "no", label: "状态无法读取", cause: null },
  "metadata-ready": { tone: "ok", label: "可用", cause: null }
};

function serviceReason(space: MemberSpace, fact: MemberAccessModel["surfaces"][number]): SpaceReason {
  return space.service && space.service.status !== "active" ? "owner-disabled" : fact.reason;
}

interface LatestResult { state: "failure" | "success" | "accepted" | "unknown" | "none"; text: string }

/** The latest recorded result of the owner's keys on one service, or why it cannot be told. */
function latestResult(model: MemberAccessModel, surface: string, now: Date): LatestResult {
  let ok: string | null = null, accepted = false, failed: string | null = null, unknown = !model.keys.known;
  // A revoked key's results describe a credential that no longer works: only live keys count.
  for (const item of model.keys.known ? model.keys.value.filter(fact => fact.key.status === "active") : []) {
    if (!item.tasks.known) { unknown = true; continue; }
    for (const task of item.tasks.value) {
      if (verificationSurface(task.plan_id) !== surface) continue;
      if (task.last_success_at && (!ok || task.last_success_at > ok)) { ok = task.last_success_at; accepted = planOkEvidence(task.plan_id) === "http_acceptance"; }
      if (task.last_failure_at && (!failed || task.last_failure_at > failed)) failed = task.last_failure_at;
    }
  }
  if (failed && (!ok || failed > ok)) return { state: "failure", text: `最近失败 ${formatRecentInstant(failed, now)}` };
  if (ok) return accepted ? { state: "accepted", text: `HTTP 已接受 ${formatRecentInstant(ok, now)}` } : { state: "success", text: `最近成功 ${formatRecentInstant(ok, now)}` };
  return unknown ? { state: "unknown", text: "最近结果无法读取" } : { state: "none", text: "尚无记录" };
}

/** Where the owner's unexpired keys reach one service: a team connection, which is never named to a
 * member, and their own subscriptions by the name they see on their subscriptions page. */
interface Reach { team: boolean; personal: string[]; /** Their own subscription must be authorized again before it serves. */ personalReauth: boolean }

/** Null when no such key includes the service, `unknown` when the keys or their connection could not be read. */
function reachOf(model: MemberAccessModel, surface: string): Reach | "unknown" | null {
  if (!model.keys.known) return "unknown";
  const bindings = model.keys.value.filter(item => item.key.lifecycle.state === "active" || item.key.lifecycle.state === "paused")
    .flatMap(item => item.bindings.filter(binding => binding.surface === surface));
  if (!bindings.length) return null;
  if (bindings.some(binding => binding.state === "unknown" && binding.via === null)) return "unknown";
  const personal = bindings.flatMap(binding => binding.via && binding.via !== "team" ? [{ label: binding.via.personal, state: binding.state }] : []);
  return {
    team: bindings.some(binding => binding.via === "team"), personal: [...new Set(personal.map(entry => entry.label))].sort(),
    personalReauth: personal.length > 0 && personal.every(entry => entry.state === "personal-reauth")
  };
}

function viaText(reach: Reach | "unknown" | null): string {
  if (reach === "unknown") return "连接暂时无法读取";
  if (!reach) return "没有有效密钥";
  return `经${[reach.team ? "团队连接" : "", reach.personal.length ? "个人订阅" : ""].filter(Boolean).join("与") || "未绑定的连接"}`;
}

function serviceRows(space: MemberSpace, model: MemberAccessModel, now: Date): MemberServiceRow[] {
  return model.surfaces.map(fact => {
    const reason = serviceReason(space, fact), { cause, ...state } = SERVICE_STATE[reason];
    const reach = reachOf(model, fact.id);
    const quota = fact.quota.known ? fact.quota.value : null;
    const latest = latestResult(model, fact.id, now);
    const why = reason === "zero" && !reach ? "需要管理员开通额度后才能创建密钥" : reason === "exhausted" && quota ? `${quota.reset_at.slice(0, 10)} 重置` : cause;
    const usable = reach !== null && reason !== "owner-disabled";
    // The newest expired key that can be replaced keeps its name and services; without one, a new key does.
    const expired = reason === "expired" && model.keys.known
      ? model.keys.value.filter(item => item.key.lifecycle.state === "expired" && item.replacement.allowed && item.key.grants.includes(surfaceGrant(fact.id))).at(-1) : undefined;
    const next = reason === "personal-reauth" ? { label: "重新授权", href: href(space, "credentials"), primary: true }
      : expired ? { label: "更换密钥", href: href(space, "keys", { key: expired.key.id }), primary: true }
      : reason === "no-key" || reason === "expired" ? { label: "创建密钥", href: `${href(space, "keys", { client: fact.id })}#member-key-form`, primary: true }
      : reach === "unknown" || reason === "unknown" || reason === "default-unknown" || reason === "binding-unknown" ? { label: "重新读取", href: href(space, "home"), primary: false }
      : usable ? { label: `${formatNumber(operationCount(space, fact.id))} 个操作`, href: href(space, "catalog", { surface: fact.id }), primary: false } : null;
    return { id: fact.id, reason, via: viaText(reason === "owner-disabled" ? null : reach), state, caption: [why, usable ? latest.text : null].filter(Boolean).join(" · "), latest: latest.state, quota, next };
  });
}

function keyRows(model: MemberAccessModel, now: Date): ReadFact<MemberKeyRow[]> {
  if (!model.keys.known) return { known: false };
  return { known: true, value: model.keys.value.filter(item => item.key.lifecycle.state === "active").map(({ key }) => {
    const services = key.grants.map(grant => serviceLabel(surfaceOf(grant))).join("、") || "没有服务";
    const used = key.last_used_at ? `最近使用 ${formatRecentInstant(key.last_used_at, now)}` : "尚未使用";
    return {
      id: key.id, name: key.name,
      caption: `${services} · ${key.expires_at.slice(0, 10)} 到期 · ${used}`,
      state: keyStateWord(key.lifecycle, key.expires_at, now.getTime())
    };
  }) };
}

/** The access facts of the space's owner, which the home's service rows and the catalog's 现在 column both state. */
function readServiceAccess(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberAccessModel> {
  const personal = space.service ? Promise.resolve(false)
    : env.DB.prepare("SELECT 1 FROM usable_personal_codex_connections WHERE owner_user_id=? LIMIT 1").bind(space.ownerId).first().then(Boolean);
  return readMemberAccess(env, space.ownerId, now, personal, degraded);
}

const RECENT_ROWS = 4;

export async function loadMemberHome(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberHomeModel> {
  const viewer = { role: "member" as const, userIds: [space.ownerId] };
  const [model, attention, recent, delegated] = await Promise.all([
    readServiceAccess(env, space, now, degraded),
    readAttention(env, viewer, now).catch((error: unknown) => { degraded("attention", error); return null; }),
    loadTimelinePage(env, viewer, { window: "7d", limit: RECENT_ROWS }, now).catch((error: unknown) => { degraded("timeline", error); return null; }),
    space.service ? Promise.resolve([]) : listDelegatedServices(env, space.principal).catch((error: unknown) => { degraded("delegated_services", error); return null; })
  ]);
  const items = attention ? attention.items.map(item => ({ ...item, copy: attentionCopy(item, now, true) })).sort(attentionOrder)
    .map(item => ({ ...item, action: memberAction(space, item, model.keys, now) })) : null;
  return {
    attention: items,
    services: serviceRows(space, model, now),
    resetAt: model.surfaces.flatMap(fact => fact.quota.known ? [fact.quota.value.reset_at] : [])[0] ?? null,
    keys: keyRows(model, now), liveFamilies: activeKeyFamilies(model.keys), familyCap: KEY_FAMILY_CAP,
    canCreate: model.canCreate && space.service?.status !== "disabled",
    // The timeline sorts a merged row by its start and shows its span; this list shows when each row last happened.
    recent: recent ? memberRows(space, recent.days.flatMap(day => day.rows)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, RECENT_ROWS) : null,
    delegated
  };
}

/** Member timeline rows carry member links: a day of requests opens that day in the request list,
 * a group of refusals opens its explanation. */
function memberRows(space: MemberSpace, rows: readonly TimelineRow[], query: MemberQuery = {}): TimelineRow[] {
  return rows.map(row => {
    if (row.kind === "requests") {
      const day = row.key.slice("requests:".length);
      return { ...row, link: { label: "在我的请求中查看", href: href(space, "requests", { key: query.key, day }) } };
    }
    if (row.kind === "denials") {
      const entry = row.key.replace(/:$/, "");
      return { ...row, entryId: entry, link: { label: "为什么被拒", href: `${href(space, "timeline", { key: query.key, kind: query.kind, window: query.window, entry })}#${SECTION.timelineDetail}` } };
    }
    return row;
  });
}

export interface MemberDenialDetail {
  reason: string; code: string;
  /** Every service the group refused: one connection can serve several. */
  services: string; count: number; from: string; to: string;
  keys: Array<{ label: string; count: number }>;
}

export interface MemberTimelineModel {
  timeline: TimelinePageModel;
  /** The selected refusal group, explained beside the list. */
  denial: MemberDenialDetail | null;
  keys: Array<{ id: string; label: string }>;
}

/** The owner's keys, newest first, as a record list's key filter offers them. */
export async function readOwnerKeyChoices(env: Env, ownerId: string): Promise<Array<{ id: string; label: string }>> {
  const keys = await env.DB.prepare("SELECT id, name, key_prefix FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC").bind(ownerId)
    .all<{ id: string; name: string; key_prefix: string }>();
  return keys.results.map(key => ({ id: key.id, label: `${key.name} · ${key.key_prefix}` }));
}

export async function loadMemberTimeline(env: Env, space: MemberSpace, query: MemberQuery, now: Date): Promise<MemberTimelineModel> {
  const viewer = { role: "member" as const, userIds: [space.ownerId] };
  const selectsDenial = query.entry?.startsWith("denials:") ?? false;
  const [timeline, keys] = await Promise.all([
    loadTimelinePage(env, viewer, {
      subject: query.key ? ["api_key", query.key] : undefined, kind: query.kind, window: query.window,
      entry: selectsDenial ? undefined : query.entry
    }, now),
    readOwnerKeyChoices(env, space.ownerId)
  ]);
  const days = timeline.days.map(day => ({ ...day, rows: memberRows(space, day.rows, query) }));
  const [, day, reason] = selectsDenial ? query.entry!.split(":") : [];
  return {
    timeline: { ...timeline, days },
    denial: day && reason ? await readDenialDetail(env, space.ownerId, day, reason, query.key ?? null) : null,
    keys
  };
}

/** One day's refusals for one reason, the owner's keys only. */
async function readDenialDetail(env: Env, ownerId: string, day: string, reason: string, key: string | null): Promise<MemberDenialDetail | null> {
  const rows = (await env.DB.prepare(`SELECT d.key_id, k.name, json_group_array(DISTINCT d.surface_grant) AS surfaces, SUM(d.denials) AS n,
      MIN(d.first_at) AS first, MAX(d.last_at) AS last
    FROM admission_denials d JOIN api_keys k ON k.id = d.key_id AND k.user_id = d.user_id
    WHERE d.user_id = ? AND d.day = ? AND d.reason = ?${key ? " AND d.key_id = ?" : ""} GROUP BY d.key_id ORDER BY n DESC`)
    .bind(ownerId, day, reason, ...(key ? [key] : []))
    .all<{ key_id: string; name: string; surfaces: string; n: number; first: string; last: string }>()).results;
  if (!rows.length) return null;
  return {
    reason: denialReason(reason), code: reason, services: [...new Set(rows.flatMap(row => JSON.parse(row.surfaces) as string[]))].sort().map(grant => serviceLabel(surfaceOf(grant))).join("、"),
    count: rows.reduce((sum, row) => sum + row.n, 0),
    from: rows.map(row => row.first).sort()[0]!, to: rows.map(row => row.last).sort().at(-1)!,
    keys: rows.map(row => ({ label: row.name, count: row.n }))
  };
}

/**
 * What each service the owner's live keys reach lets them do now, for the catalog's 现在 column:
 * the same facts as the home's service rows. A zero-charge operation stays usable when only the
 * allowance stops the others, as credit admission lets it through. Without the keys and their
 * connections there is no such list, so failing to read them fails the page instead of claiming none.
 */
export async function loadMemberCatalogAccess(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberCatalogService[]> {
  const model = await readServiceAccess(env, space, now, degraded);
  return model.surfaces.flatMap(fact => {
    const reach = reachOf(model, fact.id);
    if (reach === "unknown") throw new HttpError(503, "The keys' connections could not be read.", "server_error", "member_access_unavailable");
    if (!reach) return [];
    const code = serviceReason(space, fact), { cause, ...state } = SERVICE_STATE[code];
    const quota = fact.quota.known ? fact.quota.value : null;
    const spent = `本月 ${serviceLabel(fact.id)} 额度${quota ? ` ${formatNumber(quota.monthly_allowance ?? 0)}` : ""} 已用完${quota ? `，${quota.reset_at.slice(0, 10)} 重置` : ""}`;
    const charged = { code, ...state, cause: code === "exhausted" ? spent : cause };
    const allowanceOnly = (code === "exhausted" || code === "zero") && fact.existing.known && fact.existing.value.metadataReady > 0;
    return [{
      id: fact.id, charged, free: allowanceOnly ? { code: "metadata-ready", ...SERVICE_STATE["metadata-ready"] } : charged,
      personalBlocked: reach.personalReauth ? { code: "personal-reauth", ...SERVICE_STATE["personal-reauth"] } : null,
      team: reach.team, personal: reach.personal
    }];
  });
}
