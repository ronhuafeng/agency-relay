/** The organization console page grammar. Pure: the page, its forms, console return
 * targets and every href the console renders accept or emit exactly these locations.
 * A new page field is one row in DASHBOARD_VIEWS plus its reader. */
import type { consolePagePaths } from "./generated/console-styles";
import { isInstallationId } from "./runtime-location";
import { parseUsageTrendRange, type ParsedUsageQuery, type UsageTrendRange } from "../usage/usage-query";
import { parseRequestHistoryQuery, REQUEST_HISTORY_FIELDS, RequestHistoryDateRangeError, type RequestHistoryQuery } from "./request-history-query";
import { isDashboardPageToken } from "./dashboard-page";
import { isOperationId } from "./public-id";
import { isCapabilitySource } from "../auth/credential-policy";
import { SUBJECT_TYPES } from "../auth/types";
import { UPSTREAMS } from "../plans/upstreams";
import { TIMELINE_KINDS, TIMELINE_WINDOWS } from "./timeline-location";

export const DASHBOARD_PEOPLE_PAGE_SIZE = 20;

/** A timeline is about one recorded object, as `type:id`. */
function isTimelineSubject(value: string): boolean {
  const colon = value.indexOf(":");
  return colon > 0 && (SUBJECT_TYPES as readonly string[]).includes(value.slice(0, colon))
    && value.length - colon - 1 >= 1 && value.length <= 256 && !CONTROL.test(value);
}
/** The catalog's record filter: the latest record through the chosen connection. */
const CATALOG_RECORD_STATES = ["ok", "failed", "none"] as const;

/** Every page field, in the order a location is written after `view`. */
export const ADMIN_FIELDS = ["range", "window", "subject", "kind_filter", "entry", "by", "capability", "source", "op", "state", "coverage", "installation", "person", "credential", "section", "task", "key", "tab", "kind", "q", "page", "key_q", "key_page", "plan", "model", "group", ...REQUEST_HISTORY_FIELDS] as const;
export type AdminField = typeof ADMIN_FIELDS[number];

/** The page tabs of the pages that have them, default first. A tab is the `section` field; the
 * default tab is not written in a location. Each tab holds one task region of its page. */
export const PAGE_SECTIONS = {
  runtime: ["settings", "members", "tools", "timeline"],
  people: ["credits", "keys", "access", "timeline"],
  credentials: ["impact", "usage", "limits", "timeline"],
  usage: ["services", "details"]
} as const;
export type PageSectionView = keyof typeof PAGE_SECTIONS;
export type PageSection<V extends PageSectionView = PageSectionView> = typeof PAGE_SECTIONS[V][number];
function isPageSection(view: DashboardViewKey, value: string): boolean {
  return Object.hasOwn(PAGE_SECTIONS, view) && (PAGE_SECTIONS[view as PageSectionView] as readonly string[]).includes(value);
}

/** The navigation groups, in display order; the first has no heading. */
export const DASHBOARD_NAV_GROUPS = {
  inbox: "", accounts: "账号", upstream: "上游", records: "记录"
} as const;
export type DashboardNavGroup = keyof typeof DASHBOARD_NAV_GROUPS;

/** The task panels a page opens, with the page that owns each and its document title. */
const DASHBOARD_TASKS = {
  "add-person": { view: "people", title: "添加成员" },
  "add-service": { view: "people", title: "创建服务账号" },
  "give-access": { view: "people", title: "创建密钥" },
  "change-email": { view: "people", title: "更改登录邮箱" },
  "rename-service": { view: "people", title: "重命名服务账号" },
  "configure-client": { view: "people", title: "配置客户端" },
  "configure-held-key": { view: "people", title: "配置客户端" },
  "add-credential": { view: "credentials", title: "添加上游连接" },
  "migrate-credential": { view: "credentials", title: "迁移到其他连接" },
  "default-codex": { view: "credentials", title: "更改 Codex 的新密钥默认连接" },
  "default-grok": { view: "credentials", title: "更改 Grok 的新密钥默认连接" },
  "default-xai": { view: "credentials", title: "更改 xAI API 的新密钥默认连接" },
  "tool-rename": { view: "runtime", title: "重命名工具服务" },
  "tool-path": { view: "runtime", title: "更改服务路径" },
  "tool-credential": { view: "runtime", title: "更换凭据" }
} as const satisfies Record<string, { view: string; title: string }>;
type DashboardTask = keyof typeof DASHBOARD_TASKS;
/** The client configuration of one key: by replacing it, or from the full key saved when it was created. */
const KEY_TASKS: readonly (string | undefined)[] = ["configure-client", "configure-held-key"] satisfies DashboardTask[];
const ACCOUNT_TASKS: readonly (string | undefined)[] = ["give-access", "change-email", "rename-service"] satisfies DashboardTask[];
const LIST_TASKS: readonly (string | undefined)[] = ["add-person", "add-service"] satisfies DashboardTask[];

interface DashboardViewDefinition {
  readonly title: string;
  /** Absent: the page is reached from search, not from navigation. */
  readonly group?: DashboardNavGroup;
  /** The fields the page accepts besides `view`; any other field is a malformed location. */
  readonly fields: readonly AdminField[];
  /** The page reads a recent usage range (`range`, default 7d). */
  readonly ranged?: true;
  readonly styles?: readonly (keyof typeof consolePagePaths)[];
  /** The sub-object field that names a detail document, and that document's title. */
  readonly detail?: readonly [AdminField, string];
  /** The fields that name the object a location shows; a write's result returns only to a
   * location whose object fields all equal the result's. */
  readonly object?: readonly AdminField[];
}

/** The organization pages, in navigation order. */
export const DASHBOARD_VIEWS = {
  inbox: { title: "待处理", group: "inbox", fields: ["range"], ranged: true },
  people: { title: "成员与服务", group: "accounts", fields: ["person", "task", "key", "section", "tab", "kind", "q", "page", "key_q", "key_page"], detail: ["key", "密钥详情"], object: ["person", "key", "task", "section", "tab"] },
  credentials: { title: "上游连接", group: "upstream", fields: ["credential", "task", "section", "page"], detail: ["credential", "连接详情"], object: ["credential", "task", "section"] },
  catalog: { title: "接口目录", group: "upstream", fields: ["credential", "by", "capability", "source", "q", "state", "coverage", "op"] },
  runtime: { title: "工具服务", group: "upstream", fields: ["installation", "section", "task", "q", "page"], object: ["installation", "section", "task"] },
  timeline: { title: "时间线", group: "records", fields: ["subject", "kind_filter", "window", "entry"] },
  requests: { title: "请求记录", group: "records", fields: REQUEST_HISTORY_FIELDS, styles: ["requests"], detail: ["record", "请求记录详情"] },
  usage: { title: "用量报告", group: "records", fields: ["range", "section", "person", "plan", "model", "q", "group"], ranged: true, styles: ["usage"] },
  search: { title: "搜索结果", fields: ["q"], styles: ["requests"] }
} as const satisfies Record<string, DashboardViewDefinition>;

export type DashboardViewKey = keyof typeof DASHBOARD_VIEWS;
export type RangedDashboardView = { [V in DashboardViewKey]: typeof DASHBOARD_VIEWS[V] extends { ranged: true } ? V : never }[DashboardViewKey];
/** The fields one page accepts. */
export type DashboardViewField<V extends DashboardViewKey> = typeof DASHBOARD_VIEWS[V]["fields"][number];

/** The pages listed in navigation, in display order. */
export const DASHBOARD_NAV_VIEWS = (Object.keys(DASHBOARD_VIEWS) as DashboardViewKey[]).filter(view => "group" in DASHBOARD_VIEWS[view]);

function definition(view: DashboardViewKey): DashboardViewDefinition {
  return DASHBOARD_VIEWS[view];
}

export function dashboardViewTitle(view: DashboardViewKey): string {
  return definition(view).title;
}

export function isRangedView(view: DashboardViewKey): view is RangedDashboardView {
  return definition(view).ranged === true;
}

export function dashboardViewObject(view: DashboardViewKey): readonly AdminField[] {
  return definition(view).object ?? [];
}

export function dashboardViewStyles(view: DashboardViewKey): readonly (keyof typeof consolePagePaths)[] {
  return definition(view).styles ?? [];
}

/** Field values exactly as a location is written; an absent field is not part of it. */
export type AdminQuery = {
  readonly [F in AdminField]?: F extends "task" ? DashboardTask : F extends "section" ? PageSection : F extends "range" ? UsageTrendRange["key"] : string
};

export interface DashboardRange {
  trend: UsageTrendRange;
  query: ParsedUsageQuery;
  rawUsageUrl: string;
}

export interface AdminLocation {
  readonly view: DashboardViewKey;
  readonly query: AdminQuery;
  /** Present exactly on ranged pages. */
  readonly range: DashboardRange | null;
  /** Present exactly on the request history page. */
  readonly requests: RequestHistoryQuery | null;
}

export class DashboardInputError extends Error {}

function invalidDashboardQuery(): DashboardInputError {
  return new DashboardInputError("invalid dashboard query");
}

/** The query of a location: `?view=…` then its fields in ADMIN_FIELDS order. An empty
 * string is written; an absent field is not. */
export function adminLocationSearch(view: DashboardViewKey, query: { readonly [F in AdminField]?: string }): string {
  return `?view=${view}${ADMIN_FIELDS.map(field => query[field] === undefined ? "" : `&${field}=${encodeURIComponent(query[field]!)}`).join("")}`;
}

/** The document title of a location: its task, then its object (by `name` once the page has read it), then its page. */
export function dashboardDocumentTitle(location: Pick<AdminLocation, "view" | "query">, name?: string): string {
  const detail = definition(location.view).detail;
  const task = location.query.task;
  const title = name ?? (task ? DASHBOARD_TASKS[task].title : detail && location.query[detail[0]] !== undefined ? detail[1] : dashboardViewTitle(location.view));
  return `${title} · Agency Relay 控制台`;
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const nonblank = (value: string | undefined): boolean => Boolean(value?.trim());
const freeText = (value: string): boolean => value.length <= 256 && !CONTROL.test(value);

/** Throws DashboardInputError, or RequestHistoryDateRangeError for a request-history
 * form whose only fault is its date order. A field the page does not accept, a
 * repeated field and a malformed value are all the same malformed location. */
export function parseAdminLocation(url: URL, now: Date): AdminLocation {
  const params = url.searchParams;
  const view = parseDashboardView(url);
  const accepted: readonly string[] = definition(view).fields;
  for (const field of new Set(params.keys())) {
    if (params.getAll(field).length !== 1 || field !== "view" && !accepted.includes(field)) throw invalidDashboardQuery();
  }
  const raw = (field: AdminField): string | undefined => {
    const value = params.get(field) ?? undefined;
    // The catalog's connection is a filter whose form submits the empty choice, 全部连接; elsewhere a credential names an object.
    return field === "credential" && view === "catalog" && value === "" ? undefined : value;
  };
  const task = raw("task"), person = raw("person"), key = raw("key"), credential = raw("credential"), section = raw("section");
  if (task !== undefined && !(Object.hasOwn(DASHBOARD_TASKS, task) && DASHBOARD_TASKS[task as DashboardTask].view === view)) throw invalidDashboardQuery();
  if (
    view === "search" && !nonblank(raw("q"))
    || raw("installation") !== undefined && !isInstallationId(raw("installation")!)
    // A tab belongs to one object's page (a usage report's to the report); a key page has none.
    || section !== undefined && (!isPageSection(view, section) || view === "runtime" && raw("installation") === undefined
      || view === "people" && (person === undefined || key !== undefined) || view === "credentials" && credential === undefined)
    || view === "runtime" && raw("installation") === undefined && (params.has("q") || params.has("page") || task !== undefined)
    // A setting opens in its own row of the settings tab.
    || (task === "tool-path" || task === "tool-credential") && section !== undefined && section !== "settings"
    || raw("kind") !== undefined && !["everyone", "human", "admin", "service", "denied", "keyless", "disabled"].includes(raw("kind")!)
    || raw("tab") !== undefined && (raw("tab") !== "defaults" || person !== undefined)
    || raw("group") !== undefined && !["credential", "user", "model"].includes(raw("group")!)
    || raw("window") !== undefined && !(TIMELINE_WINDOWS as readonly string[]).includes(raw("window")!)
    || raw("kind_filter") !== undefined && !(TIMELINE_KINDS as readonly string[]).includes(raw("kind_filter")!)
    || raw("subject") !== undefined && !isTimelineSubject(raw("subject")!)
    || raw("by") !== undefined && raw("by") !== "source"
    || raw("capability") !== undefined && !/^[a-z][a-z_]{0,63}$/.test(raw("capability")!)
    || raw("source") !== undefined && !Object.hasOwn(UPSTREAMS, raw("source")!)
    // The catalog shows one list: the origins, a capability's or an origin's operations, or what the filters
    // match. An operation keeps the list it was opened from; its capability is its own.
    || (["by", "capability", "source"] as const).filter(field => raw(field) !== undefined).length > (nonblank(raw("q")) || raw("state") !== undefined ? 0 : 1)
    || raw("op") !== undefined && (raw("by") !== undefined || raw("capability") !== undefined)
    || raw("state") !== undefined && !CATALOG_RECORD_STATES.includes(raw("state")! as typeof CATALOG_RECORD_STATES[number])
    || raw("coverage") !== undefined && raw("coverage") !== "all"
    || raw("entry") !== undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(raw("entry")!)
    || raw("op") !== undefined && !isOperationId(raw("op")!)
    || view === "usage" && (["person", "plan", "model"] as const).some(field => raw(field) !== undefined && !nonblank(raw(field)))
    || credential !== undefined && (!/^[^:]+:\S/.test(credential) || !isCapabilitySource(credential.slice(0, credential.indexOf(":"))) || CONTROL.test(credential) || task !== undefined && task !== "migrate-credential")
    || task === "migrate-credential" && (credential === undefined || section !== undefined || params.has("page"))
    || view === "credentials" && params.has("page") && (credential === undefined || section !== undefined && section !== "impact")
    || key !== undefined && (!nonblank(person) || !nonblank(key) || task !== undefined && !KEY_TASKS.includes(task))
    || KEY_TASKS.includes(task) && key === undefined
    || ACCOUNT_TASKS.includes(task) && !nonblank(person)
    || task === "give-access" && section !== "keys"
    // An account is created from the list of accounts.
    || LIST_TASKS.includes(task) && (person !== undefined || raw("tab") !== undefined)
    || (params.has("key_q") || params.has("key_page")) && (!nonblank(person) || section !== "keys")
  ) throw invalidDashboardQuery();
  for (const field of ["q", "page", "key_q", "key_page"] as const) {
    const value = raw(field);
    if (value !== undefined && !(field.endsWith("page") ? isDashboardPageToken(value) : freeText(value))) throw new DashboardInputError("invalid inventory query");
  }
  let requests: RequestHistoryQuery | null = null;
  if (view === "requests") {
    try { requests = parseRequestHistoryQuery(url); } catch (error) {
      if (error instanceof RequestHistoryDateRangeError) throw error;
      throw new DashboardInputError("invalid request history query");
    }
  }
  // Identities are kept as given; filters and searches are trimmed and an empty one is no filter.
  const query: Record<string, string> = {};
  for (const field of accepted as readonly AdminField[]) {
    const value = raw(field);
    if (value === undefined) continue;
    if (field === "person" || field === "key" || field === "credential" || field === "subject" || field === "op" || field === "entry") query[field] = value;
    else if (value.trim() && (field !== "audit_request_type" || raw("audit_request")?.trim())) query[field] = value.trim();
  }
  const range = isRangedView(view) ? dashboardRange(view, query as AdminQuery, url, now) : null;
  if (range) query.range = range.trend.key;
  return { view, query: query as AdminQuery, range, requests };
}

/** A ranged page's usage report: its recent range and the page's filters, as the usage readers
 * and the usage API take them. */
function dashboardRange(view: DashboardViewKey, query: AdminQuery, url: URL, now: Date): DashboardRange {
  let trend: UsageTrendRange;
  try { trend = parseUsageTrendRange(url, now); } catch { throw new DashboardInputError("invalid usage query"); }
  const usage = view === "usage";
  const filter = (value: string | undefined) => value?.trim() || null;
  const report: ParsedUsageQuery = {mode: "range", scope: null, day: null, from: trend.from, to: trend.to, limit: 1000, byCredential: usage,
    user_id: filter(query.person), plan_id: filter(query.plan), response_model: filter(query.model), q: filter(query.q)};
  const api = new URLSearchParams({from: trend.from, to: trend.to, limit: "1000"});
  for (const [field, value] of [["q", report.q], ["user_id", report.user_id], ["plan_id", report.plan_id], ["response_model", report.response_model]] as const) {
    if (value !== null) api.set(field, value);
  }
  if (usage) api.set("breakdown", "credential");
  return {trend, query: report, rawUsageUrl: `/admin/usage?${api}`};
}

/** The page a request names, before its fields are validated. */
export function dashboardReadView(url: URL): DashboardViewKey | "unknown" | "personal" {
  if (url.searchParams.has("area") || url.pathname.startsWith("/me/")) return "personal";
  const requested = url.searchParams.get("view") ?? "inbox";
  return Object.hasOwn(DASHBOARD_VIEWS, requested) ? requested as DashboardViewKey : "unknown";
}

function parseDashboardView(url: URL): DashboardViewKey {
  const view = dashboardReadView(url);
  if (view === "unknown" || view === "personal") throw invalidDashboardQuery();
  return view;
}
