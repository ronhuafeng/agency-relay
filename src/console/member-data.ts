/**
 * The member console's reads: the access facts home and the catalog state, and the records timeline. Each reads one
 * account, the member's own or the delegated service account's, and that account is a bound
 * parameter of every statement; the shared readers (attention, timeline) take it as their viewer.
 */
import { CONNECTION_CAUSE } from "./attention-copy";
import { readMemberAccess, type MemberAccessModel, type ServiceReason } from "./member-access";
import { loadTimelinePage, type TimelinePageModel } from "./timeline-data";
import { memberLocationHref, memberViewTitle, type MemberView } from "./member-href";
import type { MemberQuery } from "./member-location";
import { serviceLabel } from "./client-setup";
import { denialReason } from "./denial-reasons";
import { formatNumber } from "./format";
import { KEY_CAP_RULE } from "./key-label";
import { liveKeySql } from "../auth/key-state";
import type { SurfaceCreditState } from "../auth/credits";
import type { MemberCatalogService } from "./catalog-data";
import type { ServiceContext } from "../auth/service-delegation";
import type { ConsolePrincipal } from "../auth/principal";
import { surfaceOf } from "../plans/execution-plans";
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
/** An address in the owner's space. */
export const href = <V extends MemberView>(space: MemberSpace, view: V, fields?: Parameters<typeof memberLocationHref<V>>[1]) => memberLocationHref(view, fields, space.service?.id);

/** A disabled service account stops all its keys, whatever each service's own state is. */
export type SpaceReason = ServiceReason | "owner-disabled";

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

export function serviceReason(space: MemberSpace, fact: MemberAccessModel["surfaces"][number]): SpaceReason {
  return space.service && space.service.status !== "active" ? "owner-disabled" : fact.reason;
}

/** Where the owner's unexpired keys reach one service: a team connection, which is never named to a
 * member, and their own subscriptions by the name they see on their subscriptions page. */
interface Reach { team: boolean; personal: string[]; /** Their own subscription must be authorized again before it serves. */ personalReauth: boolean }

/** Null when no such key includes the service, `unknown` when the keys or their connection could not be read. */
export function reachOf(model: MemberAccessModel, surface: string): Reach | "unknown" | null {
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

/** The access facts of the space's owner, which the home's service rows and the catalog's 现在 column both state. */
export function readServiceAccess(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberAccessModel> {
  const personal = space.service ? Promise.resolve(false)
    : env.DB.prepare("SELECT 1 FROM usable_personal_codex_connections WHERE owner_user_id=? LIMIT 1").bind(space.ownerId).first().then(Boolean);
  return readMemberAccess(env, space.ownerId, now, personal, degraded, space.service ? "administrator" : "owner");
}

/** Where one day of the owner's requests is listed, narrowed to the timeline's key when it has one. */
export const requestsLink = (space: MemberSpace, key?: string) => (day: string) => ({ label: `在${memberViewTitle("requests", Boolean(space.service))}中查看`, href: href(space, "requests", { key, day }) });

export interface MemberDenialDetail {
  reason: string; code: string;
  /** Every service the group refused: one connection can serve several. */
  services: string; day: string; count: number; from: string; to: string;
  keys: Array<{ label: string; count: number }>;
  /** Every refused key was revoked, or replaced by a version still live, after its last refusal of the group. */
  keysSettled: boolean;
}

export interface MemberTimelineModel {
  timeline: TimelinePageModel;
  /** The selected refusal group, explained beside the list. */
  denial: MemberDenialDetail | null;
  keys: Array<{ id: string; label: string }>;
}

/** The owner's keys, newest first, as a record list's key filter offers them; a repeated name carries its prefix. */
export async function readOwnerKeyChoices(env: Env, ownerId: string): Promise<Array<{ id: string; label: string }>> {
  const keys = await env.DB.prepare("SELECT id, name, key_prefix FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC").bind(ownerId)
    .all<{ id: string; name: string; key_prefix: string }>();
  const repeated = (name: string) => keys.results.filter(key => key.name === name).length > 1;
  return keys.results.map(key => ({ id: key.id, label: repeated(key.name) ? `${key.name}（${key.key_prefix}）` : key.name }));
}

export async function loadMemberTimeline(env: Env, space: MemberSpace, query: MemberQuery, now: Date): Promise<MemberTimelineModel> {
  const viewer = { role: "member" as const, userIds: [space.ownerId] };
  const selectsDenial = query.entry?.startsWith("denials:") ?? false;
  const [timeline, keys] = await Promise.all([
    loadTimelinePage(env, viewer, {
      subject: query.key ? ["api_key", query.key] : undefined, kind: query.kind, window: query.window,
      entry: selectsDenial ? undefined : query.entry, requestsLink: requestsLink(space, query.key)
    }, now),
    readOwnerKeyChoices(env, space.ownerId)
  ]);
  const [, day, reason] = selectsDenial ? query.entry!.split(":") : [];
  return {
    timeline,
    denial: day && reason ? await readDenialDetail(env, space.ownerId, day, reason, query.key ?? null, now) : null,
    keys
  };
}

/** One day's refusals for one reason, the owner's keys only. */
async function readDenialDetail(env: Env, ownerId: string, day: string, reason: string, key: string | null, now: Date): Promise<MemberDenialDetail | null> {
  const rows = (await env.DB.prepare(`SELECT d.key_id, k.name, json_group_array(DISTINCT d.surface_grant) AS surfaces, SUM(d.denials) AS n,
      MIN(d.first_at) AS first, MAX(d.last_at) AS last,
      k.revoked_at, (SELECT MAX(v.created_at) FROM api_keys v WHERE v.family_id = k.family_id AND v.id <> k.id AND ${liveKeySql("v")}) AS replaced_at
    FROM admission_denials d JOIN api_keys k ON k.id = d.key_id AND k.user_id = d.user_id
    WHERE d.user_id = ? AND d.day = ? AND d.reason = ?${key ? " AND d.key_id = ?" : ""} GROUP BY d.key_id ORDER BY n DESC`)
    .bind(now.toISOString(), ownerId, day, reason, ...(key ? [key] : []))
    .all<{ key_id: string; name: string; surfaces: string; n: number; first: string; last: string; revoked_at: string | null; replaced_at: string | null }>()).results;
  if (!rows.length) return null;
  return {
    reason: denialReason(reason), code: reason, services: [...new Set(rows.flatMap(row => JSON.parse(row.surfaces) as string[]))].sort().map(grant => serviceLabel(surfaceOf(grant))).join("、"),
    day, count: rows.reduce((sum, row) => sum + row.n, 0),
    from: rows.map(row => row.first).sort()[0]!, to: rows.map(row => row.last).sort().at(-1)!,
    keys: rows.map(row => ({ label: row.name, count: row.n })), keysSettled: rows.every(row => [row.revoked_at, row.replaced_at].some(at => at !== null && at > row.last))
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
