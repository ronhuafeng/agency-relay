/** The organization console page grammar. Pure: the page, its forms, console return
 * targets and every href the console renders accept or emit exactly these locations.
 * A new page field is one row in DASHBOARD_VIEWS plus its reader. */
import type { consolePagePaths } from "./generated/console-styles";
import { isRuntimeSection, type RuntimeSection } from "./runtime-location";
import { parseUsageTrendRange, parseUsageQuery, type ParsedUsageQuery, type UsageTrendRange } from "../usage/usage-query";
import { parseRequestHistoryQuery, REQUEST_HISTORY_FIELDS, RequestHistoryDateRangeError } from "./request-history-query";
import { isDashboardPageToken } from "./dashboard-page";
import { isCapabilitySource } from "../auth/credential-policy";

export const DASHBOARD_PEOPLE_PAGE_SIZE = 20;

/** The timeline's windows: a number of days back from now, or every change ever recorded. */
export const TIMELINE_WINDOWS = ["1d", "7d", "30d", "all"] as const;
export type TimelineWindow = typeof TIMELINE_WINDOWS[number];
export const TIMELINE_KINDS = ["change", "probe", "requests", "denials"] as const;
/** The objects a timeline can be about, as `type:id`. */
export const TIMELINE_SUBJECT_TYPES = ["user", "api_key", "credential", "upstream", "operation", "tool", "policy"] as const;
export function isTimelineSubject(value: string): boolean {
  const colon = value.indexOf(":");
  return colon > 0 && (TIMELINE_SUBJECT_TYPES as readonly string[]).includes(value.slice(0, colon))
    && value.length - colon - 1 >= 1 && value.length <= 256 && !CONTROL.test(value);
}
/** The catalog's record filter: the latest record through the chosen connection. */
export const CATALOG_RECORD_STATES = ["ok", "failed", "denied", "none"] as const;
export const DASHBOARD_PEOPLE_PAGE_SIZES = [10, 20, 40] as const;

/** Every page field, in the order a location is written after `view`. */
export const ADMIN_FIELDS = ["range", "window", "subject", "kind_filter", "entry", "by", "op", "state", "coverage", "installation", "section", "person", "task", "key", "credential", "tab", "kind", "q", "page", "page_size", "key_q", "key_page", "plan", "model", "group", ...REQUEST_HISTORY_FIELDS] as const;
export type AdminField = typeof ADMIN_FIELDS[number];

/** The navigation groups, in display order. */
/** The navigation groups, in display order; the first has no heading. */
export const DASHBOARD_NAV_GROUPS = {
  inbox: "", accounts: "账号", upstream: "上游", records: "记录"
} as const;
export type DashboardNavGroup = keyof typeof DASHBOARD_NAV_GROUPS;

/** The task panels a page opens, with the page that owns each and its document title. */
export const DASHBOARD_TASKS = {
  "add-person": { view: "people", title: "添加成员" },
  "add-service": { view: "people", title: "创建服务账号" },
  "give-access": { view: "people", title: "创建密钥" },
  "configure-client": { view: "people", title: "配置客户端" },
  "add-credential": { view: "credentials", title: "添加上游连接" },
  "sync-configuration": { view: "setup", title: "生成配置文件" }
} as const satisfies Record<string, { view: string; title: string }>;
export type DashboardTask = keyof typeof DASHBOARD_TASKS;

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
}

/** The organization pages, in navigation order. */
export const DASHBOARD_VIEWS = {
  inbox: { title: "待处理", group: "inbox", fields: ["range"], ranged: true },
  people: { title: "成员与服务", group: "accounts", fields: ["person", "task", "key", "tab", "kind", "q", "page", "page_size", "key_q", "key_page"], detail: ["key", "密钥详情"] },
  credentials: { title: "上游连接", group: "upstream", fields: ["credential", "task", "page"], detail: ["credential", "连接详情"] },
  catalog: { title: "接口目录", group: "upstream", fields: ["credential", "by", "q", "state", "coverage", "op"], detail: ["op", "操作详情"] },
  runtime: { title: "工具服务", group: "upstream", fields: ["installation", "section", "q", "page"] },
  timeline: { title: "时间线", group: "records", fields: ["subject", "kind_filter", "window", "entry"] },
  requests: { title: "请求记录", group: "records", fields: REQUEST_HISTORY_FIELDS, styles: ["requests"], detail: ["record", "请求记录详情"] },
  usage: { title: "用量报告", group: "records", fields: ["range", "person", "plan", "model", "q", "group"], ranged: true, styles: ["usage"] },
  // Retired with their pages (T6): reachable only by address until then.
  overview: { title: "组织概览", fields: ["range"], ranged: true },
  setup: { title: "客户端配置", fields: ["person", "task", "key", "q", "page"] },
  "credit-policy": { title: "额度政策", fields: [] },
  routes: { title: "服务路由", fields: [] },
  "control-audit": { title: "管理记录", fields: ["person"] },
  search: { title: "搜索结果", fields: ["q"] }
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

export function dashboardViewStyles(view: DashboardViewKey): readonly (keyof typeof consolePagePaths)[] {
  return definition(view).styles ?? [];
}

/** Field values exactly as a location is written; an absent field is not part of it. */
export type AdminQuery = {
  readonly [F in AdminField]?: F extends "task" ? DashboardTask : F extends "section" ? RuntimeSection : F extends "range" ? UsageTrendRange["key"] : string
};

export interface DashboardRange {
  trend: UsageTrendRange;
  query: ParsedUsageQuery;
  emptyLabel: string;
  rawUsageUrl: string;
}

export interface AdminLocation {
  readonly view: DashboardViewKey;
  readonly query: AdminQuery;
  /** Present exactly on ranged pages. */
  readonly range: DashboardRange | null;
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

/** The document title of a location: its task, then its detail object, then its page. */
export function dashboardDocumentTitle(location: Pick<AdminLocation, "view" | "query">): string {
  const detail = definition(location.view).detail;
  const task = location.query.task;
  const title = task ? DASHBOARD_TASKS[task].title : detail && location.query[detail[0]] !== undefined ? detail[1] : dashboardViewTitle(location.view);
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
  const raw = (field: AdminField): string | undefined => params.get(field) ?? undefined;
  const task = raw("task"), person = raw("person"), key = raw("key"), credential = raw("credential");
  if (task !== undefined && !(Object.hasOwn(DASHBOARD_TASKS, task) && DASHBOARD_TASKS[task as DashboardTask].view === view)) throw invalidDashboardQuery();
  if (
    view === "search" && !nonblank(raw("q"))
    || raw("installation") !== undefined && !/^[a-z][a-z0-9-]{0,63}$/.test(raw("installation")!)
    || raw("section") !== undefined && (raw("installation") === undefined || !isRuntimeSection(raw("section")!))
    || view === "runtime" && raw("installation") === undefined && (params.has("q") || params.has("page"))
    || view === "control-audit" && person !== undefined && (!nonblank(person) || !freeText(person))
    || raw("kind") !== undefined && !["everyone", "human", "admin", "service", "denied"].includes(raw("kind")!)
    || raw("tab") !== undefined && (raw("tab") !== "defaults" || person !== undefined)
    || raw("page_size") !== undefined && !DASHBOARD_PEOPLE_PAGE_SIZES.some(size => String(size) === raw("page_size"))
    || raw("group") !== undefined && !["credential", "user", "model"].includes(raw("group")!)
    || raw("window") !== undefined && !TIMELINE_WINDOWS.includes(raw("window")! as TimelineWindow)
    || raw("kind_filter") !== undefined && !TIMELINE_KINDS.includes(raw("kind_filter")! as typeof TIMELINE_KINDS[number])
    || raw("subject") !== undefined && !isTimelineSubject(raw("subject")!)
    || raw("by") !== undefined && !["capability", "source"].includes(raw("by")!)
    || raw("state") !== undefined && !CATALOG_RECORD_STATES.includes(raw("state")! as typeof CATALOG_RECORD_STATES[number])
    || raw("coverage") !== undefined && raw("coverage") !== "all"
    || raw("entry") !== undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(raw("entry")!)
    || raw("op") !== undefined && !/^[a-z0-9][a-z0-9._:/-]{0,127}$/.test(raw("op")!)
    || credential !== undefined && (!/^[^:]+:\S/.test(credential) || !isCapabilitySource(credential.slice(0, credential.indexOf(":"))) || CONTROL.test(credential) || task !== undefined)
    || view === "credentials" && params.has("page") && credential === undefined
    || key !== undefined && (!nonblank(person) || !nonblank(key) || task !== undefined && task !== "sync-configuration" && task !== "configure-client")
    || task === "configure-client" && key === undefined
    || view === "setup" && person !== undefined && key === undefined
    || task === "give-access" && !nonblank(person)
    || (params.has("key_q") || params.has("key_page")) && !nonblank(person)
  ) throw invalidDashboardQuery();
  for (const field of ["q", "page", "key_q", "key_page"] as const) {
    const value = raw(field);
    if (value !== undefined && !(field.endsWith("page") ? isDashboardPageToken(value) : freeText(value))) throw new DashboardInputError("invalid inventory query");
  }
  if (view === "requests") {
    try { parseRequestHistoryQuery(url); } catch (error) {
      if (error instanceof RequestHistoryDateRangeError) throw error;
      throw new DashboardInputError("invalid request history query");
    }
  }
  const range = isRangedView(view) ? parseDashboardRange(url, now) : null;
  // Identities are kept as given; filters and searches are trimmed and an empty one is no filter.
  const query: Record<string, string> = {};
  for (const field of accepted as readonly AdminField[]) {
    const value = raw(field);
    if (value === undefined) continue;
    if (field === "person" || field === "key" || field === "credential" || field === "subject" || field === "op" || field === "entry") query[field] = value;
    else if (value.trim() && (field !== "audit_request_type" || raw("audit_request")?.trim())) query[field] = value.trim();
  }
  if (range) query.range = range.trend.key;
  return { view, query: query as AdminQuery, range };
}

function parseDashboardRange(url: URL, now: Date): DashboardRange {
  try {
    const trend = parseUsageTrendRange(url, now);
    const params = new URLSearchParams({from: trend.from, to: trend.to, limit: "1000"});
    for (const [page, api] of [["q", "q"], ["person", "user_id"], ["plan", "plan_id"], ["model", "response_model"]]) {
      if (url.searchParams.has(page)) params.set(api, url.searchParams.get(page)!);
    }
    const usage = url.searchParams.get("view") === "usage";
    if (usage) params.set("breakdown", "credential");
    const query = parseUsageQuery(new URL(`https://usage.invalid/?${params}`), {allowCredential: usage});
    return {trend, query, emptyLabel: `${trend.from} 至 ${trend.to} UTC 没有用量记录`, rawUsageUrl: `/admin/usage?${params}`};
  } catch { throw new DashboardInputError("invalid usage query"); }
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
