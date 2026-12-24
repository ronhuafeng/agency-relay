/**
 * The member home: which services work now and, for each that does not, why and what follows. The
 * page has no separate list of things to do. Each attention item stands in the row of the service
 * or key it concerns, and one that concerns no single row stands under the page's head.
 */
import { listDelegatedServices, type ServiceContext } from "../auth/service-delegation";
import type { SurfaceCreditState } from "../auth/credits";
import { surfaceGrant, surfaceOf, type SurfaceId } from "../plans/execution-plans";
import { readAttention, type AttentionItem } from "./attention";
import { CONNECTION_CAUSE } from "./attention-copy";
import { humanStatusLabel } from "./auth-management";
import { serviceLabel } from "./client-setup";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant } from "./format";
import { KEY_CAP_RULE, keyStateWord, type KeyStateWord } from "./key-label";
import { verificationSurface, type MemberAccessModel, type MemberKeyFact, type ReadFact } from "./member-access";
import { allowanceStop, href, reachOf, readServiceAccess, requestsLink, serviceReason, type MemberSpace, type SpaceReason } from "./member-data";
import { planOkEvidence } from "./plan-labels";
import { loadTimelinePage } from "./timeline-data";
import { recentRows, type TimelineRow } from "./timeline-rows";

export interface Step { label: string; href: string }
/** A sentence with its links in place; words kept `together` do not break across lines. */
export type Phrase = ReadonlyArray<string | Step | { together: string }>;

/** One thing that holds for a service now: the state, since when and how often it refused, and what follows for the reader. */
export interface ServiceState {
  /** The attention item it states, if one does. */
  item: string | null;
  /** `quiet`: the reader has nothing here and can do nothing. `plain`: an ordinary sentence. */
  tone: "bad" | "warn" | "plain" | "quiet";
  title: string;
  detail: Phrase | null;
  note: string | null;
}

export interface MemberServiceRow {
  id: SurfaceId;
  /** The access model's reason code for this service. */
  reason: SpaceReason;
  /** The service in the catalog; null when no live key is known to reach it. */
  href: string | null;
  states: ServiceState[];
  /** Null when it could not be read. */
  quota: SurfaceCreditState | null;
  /** Null when no unexpired key reaches the service, so there is no result to expect. */
  latest: LatestResult | null;
}

export interface MemberKeyRow {
  id: string;
  name: string;
  state: KeyStateWord;
  services: string;
  /** The UTC date it expires. */
  expires: string;
  /** The attention item it carries: it expires soon and was used in the last seven days. */
  item: string | null;
  /** For a key that expires soon: replace it, or see on its page what blocks that. */
  step: Step | null;
}

interface HomeNote { item: string; text: Phrase }

export interface MemberHomeModel {
  /** The page's answer: what works now, or what stopped. */
  headline: string;
  /** The one step that restores or starts work, when this reader has one. */
  step: Step | null;
  /** Attention that belongs to no single service or key; null when attention could not be read. */
  notes: HomeNote[] | null;
  services: MemberServiceRow[];
  /** How the allowances are counted; null when they could not be read. */
  allowanceRule: string | null;
  keys: ReadFact<MemberKeyRow[]>;
  /** Creating a key beside the ones the owner already has. */
  addKey: string | null;
  /** The owner holds as many live keys as the limit admits. */
  keyLimit: boolean;
  /** A delegated service account's latest records; null when unreadable, absent in the member's own space. */
  recent?: TimelineRow[] | null;
  /** Service accounts this member manages; null when unreadable, empty in a delegated space. */
  delegated: ServiceContext[] | null;
}

export interface LatestResult { state: "failure" | "success" | "accepted" | "unknown" | "none"; text: string }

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
  if (failed && (!ok || failed > ok)) return { state: "failure", text: `${formatRecentInstant(failed, now, "")} 失败` };
  if (ok) return accepted ? { state: "accepted", text: `${formatRecentInstant(ok, now, "")} HTTP 已接受` } : { state: "success", text: `${formatRecentInstant(ok, now, "")} 成功` };
  return unknown ? { state: "unknown", text: "无法读取" } : { state: "none", text: "尚无记录" };
}

const UNKNOWN: ReadonlySet<SpaceReason> = new Set(["unknown", "default-unknown", "binding-unknown"]);
const FREE_ONLY = "只能使用不计额度的操作";
const NO_SWAP = "不用更换密钥或改客户端，";

const since = (at: string | null, now: Date): string => !at ? "" : `${at.slice(0, 10) === now.toISOString().slice(0, 10) ? "今天 " : ""}${formatRecentInstant(at, now)} 起`;
const createHref = (space: MemberSpace, service?: SurfaceId) => `${href(space, "keys", service ? { client: service } : {})}#member-key-form`;

/** A count of refusals as the way to its explanation in the timeline. */
function refusals(space: MemberSpace, item: AttentionItem, now: Date): Step | null {
  const today = now.toISOString().slice(0, 10);
  const group = item.condition === "denied_today" ? { day: today, reason: item.reason! } : item.refusal;
  if (!item.impact.denials || !group) return null;
  return { label: `至少 ${formatNumber(item.impact.denials)} 次请求被拒`, href: href(space, "timeline", { kind: "denials", window: group.day === today ? "1d" : "30d", entry: `denials:${group.day}:${group.reason}` }) };
}

const PERSONAL_STATE: Partial<Record<AttentionItem["condition"], { tone: "bad" | "warn"; label: string }>> = {
  reauth_required: { tone: "bad", label: "需要重新授权" },
  expired: { tone: "bad", label: humanStatusLabel("expired") },
  refresh_failing: { tone: "warn", label: "自动刷新持续失败" },
  paused: { tone: "bad", label: "已暂停接收请求" },
  retiring: { tone: "warn", label: humanStatusLabel("retiring") },
  authorization_incomplete: { tone: "bad", label: humanStatusLabel("absent") }
};
/** The conditions of an own subscription that authorizing it again ends. */
const REAUTHORIZE: ReadonlySet<AttentionItem["condition"]> = new Set(["reauth_required", "expired", "authorization_incomplete"]);

/** The newest expired key that can be replaced: replacing keeps its name and services. */
function replaceableKey(model: MemberAccessModel, service?: SurfaceId): MemberKeyFact | undefined {
  return model.keys.known ? model.keys.value.filter(item => item.key.lifecycle.state === "expired" && item.replacement.allowed
    && (!service || item.key.grants.includes(surfaceGrant(service)))).at(-1) : undefined;
}

/** What holds for one service, in the order it matters: what stops it whole, then each subscription, then some of its keys. */
function serviceStates(space: MemberSpace, model: MemberAccessModel, fact: MemberAccessModel["surfaces"][number], reason: SpaceReason,
  items: readonly AttentionItem[], now: Date, canCreate: boolean, headStep: Step | null): ServiceState[] {
  // A disabled account is one fact for every service, which the page's head states.
  if (reason === "owner-disabled") return [];
  const quota = fact.quota.known ? fact.quota.value : null, spent = quota !== null && allowanceStop(quota) !== null;
  const reach = reachOf(model, fact.id), anyKey = model.keys.known && model.keys.value.some(item => item.key.lifecycle.state === "active");
  const denied = items.find(item => item.condition === "denied_today");
  const blocked = items.find(item => item.condition === "service_unavailable");
  const partial = blocked !== undefined && blocked.impact.keys !== blocked.impact.liveKeys;
  // What the access model says of all the keys comes before the count of those a connection blocks.
  const stopped = reason === "paused" || reason === "binding-unavailable" || blocked !== undefined && !partial;
  const reload: Phrase = [{ label: "重新读取", href: href(space, "home") }];
  const state = (tone: ServiceState["tone"], title: string, rest: Partial<ServiceState> = {}): ServiceState => ({ item: null, tone, title, detail: null, note: null, ...rest });
  /** The refusals of a spent or closed allowance, with the state they come from. */
  const refused = (title: string, note: string | null): ServiceState => {
    const link = denied && refusals(space, denied, now);
    return state(denied ? "warn" : "plain", title, { item: denied?.id ?? null, detail: link ? [since(denied.since, now), link, "。"] : null, note });
  };
  const more = "加额度请联系管理员。";
  const allowance = (): ServiceState => reason === "exhausted" || quota?.monthly_allowance
    ? { ...refused(`额度用完${quota ? `，${quota.reset_at.slice(0, 10)} 重置` : ""}`, reach === null ? `没有有效密钥。${more}` : `现在${FREE_ONLY}，${more}`), tone: "warn" }
    : refused("额度为 0", reach === null ? `没有有效密钥。${more}` : `现在${FREE_ONLY}，${more}`);
  /** `object`: what the cause speaks of, said only when 没有有效密钥 does not name it. */
  const without = (cause: string, object = "") => state("quiet", anyKey ? `没有有效密钥，${cause}` : `${cause}${object}`);
  const withStep = (step: Step, after: string): Phrase => headStep?.href === step.href ? [step.label, after] : [step, after];

  const states: ServiceState[] = [];
  let allowanceStated = false;
  if (stopped) {
    const link = blocked && refusals(space, blocked, now), from = blocked ? since(blocked.since, now) : "";
    states.push(state("bad", CONNECTION_CAUSE[reason === "paused" || blocked?.reason === "paused" ? "paused" : "unavailable"], {
      item: blocked?.id ?? null, detail: blocked ? [`${from}不可用${link ? "，" : "。"}`, ...(link ? [link, "。"] : [])] : null,
      note: `${NO_SWAP}管理员恢复后${spent ? FREE_ONLY : "自动可用"}。`
    }));
  } else if (reason === "access-denied") {
    states.push(reach ? state("bad", "管理员还没有授予 xAI 连接权限") : without("管理员还没有授予 xAI 连接权限"));
  } else if (reason === "disabled") {
    states.push(denied ? { ...refused("这个服务没有对你开放", "需要使用请联系管理员。") } : reach ? state("plain", "这个服务没有对你开放", { note: "需要使用请联系管理员。" }) : without("管理员开放服务后才能创建", "密钥"));
    allowanceStated = true;
  } else if (reason === "zero") {
    states.push(denied ? allowance() : reach === null ? without("管理员开通额度后才能创建", "密钥") : reach === "unknown" ? state("quiet", "管理员还没有开通额度") : state("plain", FREE_ONLY));
    allowanceStated = true;
  } else if (reason === "exhausted") {
    states.push(allowance());
    allowanceStated = true;
  } else if (reason === "expired") {
    const key = replaceableKey(model, fact.id);
    const step = key ? { label: "更换密钥", href: href(space, "keys", { key: key.key.id }) } : { label: "创建密钥", href: createHref(space, fact.id) };
    states.push(state("warn", "密钥已过期", { detail: key || canCreate ? withStep(step, "后继续使用") : null }));
  } else if (reason === "capacity") {
    states.push(state("warn", "密钥已达上限", { detail: [{ label: "查看密钥", href: href(space, "keys") }], note: `${KEY_CAP_RULE}。` }));
  } else if (reason === "no-key") {
    states.push(anyKey ? state("plain", "没有有效密钥", { detail: [{ label: "创建密钥", href: createHref(space, fact.id) }, "后即可使用"] }) : state("plain", "创建密钥后，把它配置到客户端即可使用"));
  } else if (reason === "default-unavailable") {
    states.push(state("quiet", "新密钥没有可用的连接，需要管理员处理"));
  } else if (UNKNOWN.has(reason)) {
    states.push(state("quiet", "状态无法读取", { detail: reload }));
  }
  // Refusals of an allowance that is not what stops the service first.
  if (denied && !allowanceStated) states.push(denied.reason === "surface_disabled" ? refused("这个服务没有对你开放", null) : allowance());

  const personal = items.filter(item => item.object.type === "credential");
  for (const item of personal) {
    if (item.object.type !== "credential") continue;
    const { tone, label } = PERSONAL_STATE[item.condition] ?? { tone: "warn" as const, label: "需要处理" };
    const open = { label: "查看个人订阅", href: href(space, "credentials") };
    states.push(state(tone, `个人订阅 ${item.object.name ?? item.object.label} ${label}`, { item: item.id, detail: headStep?.href === open.href && REAUTHORIZE.has(item.condition) ? null : [open] }));
  }
  if (reason === "personal-reauth" && !personal.length) states.push(state("bad", "个人订阅需要重新授权"));
  if (blocked && !stopped) {
    const { keys = 0, liveKeys = 0 } = blocked.impact, link = refusals(space, blocked, now);
    states.push(state("bad", CONNECTION_CAUSE[blocked.reason === "paused" ? "paused" : "unavailable"], { item: blocked.id,
      detail: [`${since(blocked.since, now)} ${formatNumber(liveKeys)} 把密钥中的 `.trimStart(), { together: `${formatNumber(keys)} 把不可用` }, "，", ...(link ? ["此后", link, "，"] : []), { label: "查看密钥", href: href(space, "keys") }, "。"],
      note: `${NO_SWAP}由管理员恢复。` }));
  }
  // One readable key can serve while another's connection could not be read.
  if (reach === "unknown" && model.keys.known && !UNKNOWN.has(reason)) states.push(state("quiet", "部分密钥的连接暂时无法读取", { detail: reload }));
  return states;
}

/** The services an attention item concerns alone: its row, or null when it has none. */
function itemService(item: AttentionItem): SurfaceId | null {
  if (item.object.type === "service") return item.object.id;
  // Only Codex is served by a member's own subscription.
  if (item.object.type === "credential") return "codex";
  return item.condition === "denied_today" && item.impact.services?.length === 1 ? item.impact.services[0]! : null;
}

/** An item that belongs to no row, as one line with its explanation behind the count. */
function noteText(space: MemberSpace, item: AttentionItem, now: Date): Phrase {
  if (item.condition === "expiring_in_use") {
    const { keys = 1, earliest } = item.impact;
    const [name, date] = [earliest?.name ?? "", earliest?.expiresAt.slice(0, 10) ?? ""];
    return [`${keys > 1 ? `${name} 等 ${formatNumber(keys)} 把密钥快到期，最早 ${date}` : `${name} ${date} 到期`}，近 7 天仍在使用，`, { label: "查看密钥", href: href(space, "keys") }, "。"];
  }
  const link = refusals(space, item, now), services = item.impact.services?.map(serviceLabel).join("、");
  return [since(item.since, now), ...(link ? [link] : ["有请求被拒"]), `，${services ? `${services} ` : ""}${denialReason(item.reason ?? "")}。`];
}

/** What stopped, in one word; null when the service works or was never usable. */
function stopWord(reason: SpaceReason, held: boolean): string | null {
  if (UNKNOWN.has(reason)) return "状态无法读取";
  if (reason === "exhausted") return "额度用完";
  if (reason === "expired") return "密钥已过期";
  if (reason === "paused" || reason === "binding-unavailable" || reason === "personal-reauth") return "不可用";
  return held && (reason === "access-denied" || reason === "disabled") ? "不可用" : null;
}

type HeadlineService = Pick<MemberServiceRow, "id" | "reason"> & {
  /** A live key reaches it. */
  held: boolean;
  /** Some of its live keys cannot be served. */
  partial: boolean;
};

/** The page's answer in one line. It never says that a service works when its state could not be read. */
export function homeHeadline(services: readonly HeadlineService[]): string {
  const names = (rows: readonly HeadlineService[]) => rows.map(row => serviceLabel(row.id)).join("、");
  const stopped = new Map<string, HeadlineService[]>();
  for (const row of services) {
    const word = stopWord(row.reason, row.held);
    if (word) stopped.set(word, [...stopped.get(word) ?? [], row]);
  }
  if (services.every(row => UNKNOWN.has(row.reason))) return "服务状态暂时无法读取";
  if (stopped.size) return [...stopped].map(([word, rows]) => `${names(rows)} ${word}`).join("，");
  const usable = services.filter(row => row.reason === "metadata-ready");
  if (usable.length) {
    const partial = usable.filter(row => row.partial), whole = usable.length === services.length;
    // A name just said is not said again.
    return `${whole ? `${usable.length} 个服务都可以用` : `${names(usable)} 可以用`}${partial.length ? `，${!whole && partial.length === usable.length ? "" : `${names(partial)} `}部分密钥不可用` : ""}`;
  }
  const open = services.filter(row => row.reason === "no-key");
  if (open.length) return `创建一把密钥就能使用 ${names(open)}`;
  if (services.some(row => row.reason === "capacity")) return "密钥已达上限";
  if (services.some(row => row.reason === "zero" && row.held)) return FREE_ONLY;
  return services.every(row => row.reason === "zero") ? "管理员还没有开通额度" : "现在没有可以用的服务";
}

function keyRows(space: MemberSpace, model: MemberAccessModel, expiring: AttentionItem | undefined, now: Date): ReadFact<MemberKeyRow[]> {
  if (!model.keys.known) return { known: false };
  const ids = expiring?.object.type === "api_keys" ? expiring.object.ids : [];
  return { known: true, value: model.keys.value.filter(item => item.key.lifecycle.state === "active" || item.key.lifecycle.state === "paused")
    .sort((a, b) => a.key.expires_at.localeCompare(b.key.expires_at) || a.key.name.localeCompare(b.key.name, "zh-CN"))
    .map(({ key, replacement }) => {
      const state = keyStateWord(key.lifecycle, key.expires_at, now.getTime());
      return {
        id: key.id, name: key.name, state, services: key.grants.map(grant => serviceLabel(surfaceOf(grant))).join("、") || "没有服务",
        expires: key.expires_at.slice(0, 10), item: ids.includes(key.id) ? expiring!.id : null,
        step: state.tone === "warn" ? { label: replacement.allowed ? "更换密钥" : "查看密钥", href: href(space, "keys", { key: key.id }) } : null
      };
    }) };
}

/** Everything the page says about the owner's access, from the access facts and the attention items; pure. */
export function memberHomeFacts(space: MemberSpace, model: MemberAccessModel, attention: readonly AttentionItem[] | null, now: Date): Omit<MemberHomeModel, "recent" | "delegated"> {
  const items = attention ?? [], disabled = space.service?.status === "disabled", canCreate = model.canCreate && !disabled;
  const live = model.keys.known ? model.keys.value.filter(item => item.key.lifecycle.state === "active") : null;
  const facts = model.surfaces.map(fact => ({ fact, reason: serviceReason(space, fact), reach: reachOf(model, fact.id) }));

  const reauthorize = !space.service && (items.some(item => item.object.type === "credential" && REAUTHORIZE.has(item.condition)) || facts.some(row => row.reason === "personal-reauth"));
  const expired = live?.length === 0 && !disabled ? replaceableKey(model) : undefined;
  const step = reauthorize ? { label: "重新授权个人订阅", href: href(space, "credentials") }
    : expired ? { label: "更换密钥", href: href(space, "keys", { key: expired.key.id }) }
    : live?.length === 0 && canCreate ? { label: "创建密钥", href: createHref(space, only(facts.filter(row => row.fact.selectable))?.fact.id) } : null;

  const expiring = items.find(item => item.condition === "expiring_in_use");
  const keys = keyRows(space, model, expiring, now);
  /** Some live keys of the service cannot be served, and an attention item says why. */
  const partial = (surface: SurfaceId) => items.some(item => itemService(item) === surface && (item.condition === "service_unavailable" || REAUTHORIZE.has(item.condition)
    && live?.some(({ bindings }) => bindings.some(binding => binding.surface === surface && binding.state === "personal-reauth"))));
  const services = facts.map(({ fact, reason, reach }): MemberServiceRow => ({
    id: fact.id, reason, href: reach !== null && reach !== "unknown" && !disabled ? href(space, "catalog", { surface: fact.id }) : null,
    states: serviceStates(space, model, fact, reason, items.filter(item => itemService(item) === fact.id), now, canCreate, step),
    quota: fact.quota.known ? fact.quota.value : null, latest: reach === null ? null : latestResult(model, fact.id, now)
  }));
  const stated = new Set([...services.flatMap(row => row.states.map(state => state.item)), ...(keys.known ? keys.value.map(key => key.item) : [])]);
  const resetAt = services.flatMap(row => row.quota ? [row.quota.reset_at.slice(0, 10)] : [])[0];
  return {
    headline: homeHeadline(facts.map(({ fact, reason, reach }) => ({ id: fact.id, reason, held: reach !== null, partial: partial(fact.id) }))),
    step,
    notes: attention && items.filter(item => !stated.has(item.id)).map(item => ({ item: item.id, text: noteText(space, item, now) })),
    services,
    // A spent allowance's row already names the reset; there the open question is what counted against it.
    allowanceRule: !resetAt ? null : !services.some(row => row.reason === "exhausted") ? `所有密钥共用本月额度，${resetAt}（UTC）重置。`
      : facts.some(({ reach }) => reach !== null && reach !== "unknown" && reach.personal.length) ? "所有密钥共用本月额度，经个人订阅的请求也计入。" : "所有密钥共用本月额度。",
    keys, addKey: canCreate && live?.length ? createHref(space) : null, keyLimit: model.capacity === "key_family_cap" && !disabled
  };
}

const only = <T,>(values: readonly T[]): T | undefined => values.length === 1 ? values[0] : undefined;

const RECENT_ROWS = 4;

/** A service account's latest records. A member's own stand one step away, in 记录. */
async function readRecent(env: Env, space: MemberSpace, now: Date): Promise<TimelineRow[]> {
  const { days } = await loadTimelinePage(env, { role: "member", userIds: [space.ownerId] }, { window: "7d", limit: RECENT_ROWS, requestsLink: requestsLink(space) }, now);
  // The timeline sorts a merged row by its start and shows its span; this list shows when each row last happened.
  return recentRows(days, now).slice(0, RECENT_ROWS)
    .map(row => row.kind === "denials" && row.entryId ? { ...row, link: { label: "查看被拒原因", href: href(space, "timeline", { kind: "denials", window: "7d", entry: row.entryId }) } } : row);
}

export async function loadMemberHome(env: Env, space: MemberSpace, now: Date, degraded: (read: string, error: unknown) => void): Promise<MemberHomeModel> {
  const unread = (read: string) => (error: unknown) => { degraded(read, error); return null; };
  const [model, attention, recent, delegated] = await Promise.all([
    readServiceAccess(env, space, now, degraded),
    readAttention(env, { role: "member", userIds: [space.ownerId] }, now).catch(unread("attention")),
    space.service ? readRecent(env, space, now).catch(unread("timeline")) : undefined,
    space.service ? [] : listDelegatedServices(env, space.principal).catch(unread("delegated_services"))
  ]);
  return { ...memberHomeFacts(space, model, attention && attention.items, now), recent, delegated };
}
