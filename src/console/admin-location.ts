/** The organization console page grammar. Pure: the page, its forms and console
 * return targets all accept exactly the locations it accepts. */
import { isRuntimeSection } from "./runtime-location";
import { parseUsageTrendRange, parseUsageQuery, type ParsedUsageQuery, type UsageTrendRange } from "../usage/usage-query";
import { parseRequestHistoryQuery, REQUEST_HISTORY_FIELDS, RequestHistoryDateRangeError } from "./request-history-query";
import { isDashboardPageToken } from "./dashboard-page";
import { DASHBOARD_PEOPLE_PAGE_SIZES } from "./ui/href";

export const DASHBOARD_VIEW_DEFINITIONS = [
  { key: "overview", title: "组织概览", group: "observation" },
  { key: "people", title: "成员与服务", group: "workspace" },
  { key: "setup", title: "客户端配置", group: "workspace" },
  { key: "credentials", title: "上游连接", group: "resources" },
  { key: "runtime", title: "工具服务", group: "resources" },
  { key: "requests", title: "请求记录", group: "investigation" },
  { key: "usage", title: "用量报告", group: "analysis" },
  { key: "credit-policy", title: "额度政策", group: "analysis" },
  { key: "routes", title: "服务路由", group: "resources" },
  { key: "control-audit", title: "管理记录", group: "investigation" }
] as const;

export type DashboardViewKey = typeof DASHBOARD_VIEW_DEFINITIONS[number]["key"] | "search";

export function dashboardViewTitle(view: DashboardViewKey): string {
  if (view === "search") return "搜索结果";
  return DASHBOARD_VIEW_DEFINITIONS.find(item => item.key === view)?.title ?? "控制台";
}

export interface DashboardRange {
  trend: UsageTrendRange;
  query: ParsedUsageQuery;
  emptyLabel: string;
  rawUsageUrl: string;
}

export class DashboardInputError extends Error {}

function invalidDashboardQuery(): DashboardInputError {
  return new DashboardInputError("invalid dashboard query");
}

export interface AdminLocation { view: DashboardViewKey; range: DashboardRange | null }

/** Throws DashboardInputError, or RequestHistoryDateRangeError for a request-history
 * form whose only fault is its date order. */
export function parseAdminLocation(url: URL, now: Date): AdminLocation {
  const range = parseDashboardRange(url, now);
  return { view: parseDashboardView(url), range };
}

/** Validates the whole page query. Only the overview and usage pages have a range. */
function parseDashboardRange(url: URL, now: Date): DashboardRange | null {
  try { parseRequestHistoryQuery(url); } catch (error) {
    if (error instanceof RequestHistoryDateRangeError) throw error;
    throw new DashboardInputError("invalid request history query");
  }
  const entries = [...url.searchParams.entries()];
  const allowed = new Set(["range", "view", "group", "plan", "status", "limit", "model", "person", "task", "key", "credential", "kind", "q", "page", "page_size", "key_q", "key_page", "installation", "section", ...REQUEST_HISTORY_FIELDS]);
  if (
    entries.some(([key]) => !allowed.has(key))
    || (url.searchParams.has("group") && (url.searchParams.get("view") !== "usage" || url.searchParams.getAll("group").length !== 1 || !["credential", "user", "model"].includes(url.searchParams.get("group")!)))
    || url.searchParams.get("view")==="search" && (!url.searchParams.get("q")?.trim() || entries.some(([key])=>key!=="view" && key!=="q"))
    || (url.searchParams.has("installation")&&(url.searchParams.get("view")!=="runtime"||url.searchParams.getAll("installation").length!==1||!/^[a-z][a-z0-9-]{0,63}$/.test(url.searchParams.get("installation")!)))
    || (url.searchParams.has("section") && (url.searchParams.get("view") !== "runtime" || !url.searchParams.has("installation")
      || url.searchParams.getAll("section").length !== 1 || !isRuntimeSection(url.searchParams.get("section")!)))
    || (url.searchParams.get("view")==="runtime"&&entries.some(([key])=>!["view","range","installation","section","q","page"].includes(key)))
    || (["overview", "usage"].includes(url.searchParams.get("view") ?? "overview") && url.searchParams.getAll("range").length > 1)
    || url.searchParams.getAll("view").length > 1
    || url.searchParams.getAll("person").length > 1
    || (url.searchParams.get("view") === "control-audit" && url.searchParams.has("person") && (!url.searchParams.get("person")?.trim() || url.searchParams.get("person")!.length > 256 || /[\u0000-\u001f\u007f]/.test(url.searchParams.get("person")!)))
    || url.searchParams.getAll("task").length > 1
    || url.searchParams.getAll("key").length > 1
    || url.searchParams.getAll("credential").length > 1
    || (url.searchParams.has("kind") && (url.searchParams.getAll("kind").length !== 1 || url.searchParams.get("view") !== "people" || !["everyone", "human", "admin", "service"].includes(url.searchParams.get("kind")!)))
    || (url.searchParams.has("page_size") && (url.searchParams.getAll("page_size").length !== 1 || url.searchParams.get("view") !== "people" || !DASHBOARD_PEOPLE_PAGE_SIZES.some(size => String(size) === url.searchParams.get("page_size"))))
    || (url.searchParams.has("credential") && (url.searchParams.get("view") !== "credentials" || !/^(chatgpt|grok):\S[\s\S]*$/.test(url.searchParams.get("credential")!) || /[\u0000-\u001f\u007f]/.test(url.searchParams.get("credential")!) || url.searchParams.has("task")))
    || (url.searchParams.has("key") && (!["people", "setup"].includes(url.searchParams.get("view") ?? "") || !url.searchParams.get("person")?.trim() || !url.searchParams.get("key")?.trim() || url.searchParams.has("task") && !(url.searchParams.get("view") === "setup" && url.searchParams.get("task") === "sync-configuration")))
    || (url.searchParams.get("view") === "setup" && url.searchParams.has("person") && !url.searchParams.has("key"))
    || (url.searchParams.has("task") && (url.searchParams.get("task") === "sync-configuration" ? url.searchParams.get("view") !== "setup" || url.searchParams.has("person") && !url.searchParams.has("key") : url.searchParams.get("task") === "add-credential" ? url.searchParams.get("view") !== "credentials" || url.searchParams.has("person") : !["add-person", "add-service", "give-access"].includes(url.searchParams.get("task")!) || url.searchParams.get("view") !== "people"))
    || (url.searchParams.get("task") === "give-access" && !url.searchParams.get("person")?.trim())
  ) {
    throw invalidDashboardQuery();
  }
  for (const field of ["q", "page", "key_q", "key_page"]) {
    if (!url.searchParams.has(field)) continue;
    if (url.searchParams.getAll(field).length !== 1
      || (!["people", "setup"].includes(url.searchParams.get("view") ?? "") && !(url.searchParams.get("view") === "runtime" && url.searchParams.has("installation") && ["q","page"].includes(field)) && !(["usage","search"].includes(url.searchParams.get("view") ?? "") && field === "q") && !(url.searchParams.get("view") === "credentials" && (field === "q" || field === "page" && url.searchParams.has("credential"))))
      || field.startsWith("key_") && (url.searchParams.get("view") !== "people" || !url.searchParams.get("person")?.trim())) throw new DashboardInputError("invalid inventory query");
    const value = url.searchParams.get(field)!;
    if (field.endsWith("page")) {
      if (!isDashboardPageToken(value)) throw new DashboardInputError("invalid inventory page");
    } else if (value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) throw new DashboardInputError("invalid inventory search");
  }
  if (["overview", "usage"].includes(url.searchParams.get("view") ?? "overview")) {
    try {
      const usage = url.searchParams.get("view") === "usage";
      if ([...url.searchParams.keys()].some(key => !(usage ? ["view", "range", "person", "plan", "model", "q", "group"] : ["view", "range"]).includes(key))) throw new Error("Unsupported usage page parameter");
      const trend = parseUsageTrendRange(url, now);
      const params = new URLSearchParams({from: trend.from, to: trend.to, limit: "1000"});
      if (url.searchParams.has("q")) params.set("q", url.searchParams.get("q")!);
      if (url.searchParams.getAll("q").length > 1) throw new Error("Repeated usage search");
      for (const [page, api] of [["person", "user_id"], ["plan", "plan_id"], ["model", "response_model"]]) {
        if (url.searchParams.getAll(page).length > 1) throw new Error("Repeated usage filter");
        if (url.searchParams.has(page)) params.set(api, url.searchParams.get(page)!);
      }
      if (usage) params.set("breakdown", "credential");
      const query = parseUsageQuery(new URL(`https://usage.invalid/?${params}`), {allowCredential: usage});
      return {trend, query, emptyLabel: `${trend.from} 至 ${trend.to} UTC 没有用量记录`, rawUsageUrl: `/admin/usage?${params}`};
    } catch { throw new DashboardInputError("invalid usage query"); }
  }
  return null;
}

export function dashboardReadView(url: URL): DashboardViewKey | "unknown" | "personal" {
  if (url.searchParams.has("area") || url.pathname.startsWith("/me/")) return "personal";
  const requestedView = url.searchParams.get("view") ?? "overview";
  if (requestedView === "search") return "search";
  return DASHBOARD_VIEW_DEFINITIONS.find(candidate => candidate.key === requestedView)?.key ?? "unknown";
}

function parseDashboardView(url: URL): DashboardViewKey {
  const view = dashboardReadView(url);
  if (view === "unknown" || view === "personal") throw invalidDashboardQuery();
  return view;
}
