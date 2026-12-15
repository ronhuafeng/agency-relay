import { isRuntimeSection } from "./runtime-location";
import { parseUsageTrendRange, parseUsageQuery } from "./usage-query";
import { parseRequestHistoryQuery, REQUEST_HISTORY_FIELDS, RequestHistoryDateRangeError, requestHistoryFilterOptions } from "./request-history";
import { isDashboardPageToken } from "./dashboard-page";
import { DASHBOARD_PEOPLE_PAGE_SIZES } from "./ui/href";
import { createElement, Fragment } from "react";
import { DashboardContent, ReadUnavailable, renderDashboardDocument } from "./ui/dashboard-document";
import { MutationNotice } from "./ui/mutation-notice";
import { personInputMessage } from "./ui/messages";
import { loadDashboard, dashboardViewTitle, DASHBOARD_VIEW_DEFINITIONS, type DashboardViewKey, type DashboardMutationFlash, type AdminDashboardInput, type DashboardRange } from "./dashboard-data";
/**
 * Feishu-authenticated Agency Relay product console.
 * Product authority: docs/product/experience.md
 */
import { base64UrlEncode } from "../crypto";




import { consoleDocument } from "./console-shell";
import { ReadError } from "./ui/read-error";
import { RecoveryPage } from "./ui/recovery-page";
import { consoleLoginHref, consoleReturnTarget } from "./return-target";
import { consoleDataRevision, unchangedConsoleRead } from "./console-revision";
import { RequestFiltersIsland } from "./ui/islands";
import { ConsoleRead } from "./read-recovery";





class DashboardInputError extends Error {}

function invalidDashboardQuery(): DashboardInputError {
  return new DashboardInputError("invalid dashboard query");
}

export function dashboardAccountForMutation(flash: DashboardMutationFlash | null | undefined): string | null {
  if (flash && "provider" in flash && flash.provider && "account_id" in flash && flash.account_id) return `${flash.provider}:${flash.account_id}`;
  if (flash?.kind.startsWith("codex_") && "auth_id" in flash) return `codex:${flash.auth_id}`;
  if (flash?.kind.startsWith("grok_") && "account_id" in flash) return `grok:${flash.account_id}`;
  return null;
}

export async function adminDashboardResponse(input: AdminDashboardInput, read?: ConsoleRead): Promise<Response> {
  const nonce = randomNonce();
  let range: DashboardRange;
  let view: DashboardViewKey;
  try {
    range = parseDashboardRange(input.url, input.now);
    view = parseDashboardView(input.url);
  } catch (error) {
    if (error instanceof RequestHistoryDateRangeError) {
      // Preserve only a fully validated form. Other malformed page/filter values
      // still use the ordinary invalid-input response, without any history read.
      const validationUrl = new URL(input.url);
      validationUrl.searchParams.delete("audit_from");
      validationUrl.searchParams.delete("audit_to");
      try {
        parseDashboardRange(validationUrl, input.now);
        const recoveryView = parseDashboardView(validationUrl);
        const model = {
          appEnabled: input.url.hostname === input.env.ADMIN_DASHBOARD_HOST,
          canonicalUrl: `${input.url.pathname}${input.url.search}`,
          documentTitle: "请求记录 · Agency Relay 控制台",
          operatorId: input.identity.userId ?? null,
          operatorLabel: input.identity.email ?? "已登录的管理员",
          view: recoveryView, nowMs: input.now.getTime(), dataAsOf: input.now.toISOString(), mutationFlash: null
        };
        const form = createElement("section", {id:"request-history", className:"panel usage-stack request-workspace", "data-request-filter-error":"date-order"},
          createElement(RequestFiltersIsland, {control:{action:input.url.pathname, query:error.query, ...requestHistoryFilterOptions(input.env)}}));
        return htmlResponse(renderDashboardDocument(model, nonce, form), 400, nonce, true, input.url.origin);
      } catch (validationError) {
        if (!(validationError instanceof DashboardInputError)) throw validationError;
      }
    }
    if (error instanceof DashboardInputError || error instanceof RequestHistoryDateRangeError) {
      return renderErrorResponse({
        status: 400,
        title: "页面参数不正确",
        message: ["overview", "usage"].includes(input.url.searchParams.get("view") ?? "overview") ? "概览和用量页面请选择最近 1 天、7 天或 30 天，并检查筛选参数。其他日期可通过用量 API 查询。" : "请使用有效的页面。",
        requestId: input.requestId,
        retryUrl: input.url.pathname,
        retryLabel: "打开默认页面",
        nonce
      });
    }
    throw error;
  }

  const dataAsOf = input.now.toISOString();
  const setupResult = view === "setup" && (input.mutationFlash?.kind === "key_created" || input.mutationFlash?.kind === "key_replacement_created") ? input.mutationFlash : null;
  const requestedPerson = ["access", "setup", "usage", "control-audit"].includes(view) ? input.url.searchParams.get("person") ?? setupResult?.user_id ?? null : null;
  const task = input.url.searchParams.get("task");
  const requestedKey = input.url.searchParams.get("key") ?? setupResult?.key_id ?? null;
  const requestedAccount = view === "credentials" ? input.url.searchParams.get("account") ?? dashboardAccountForMutation(input.mutationFlash) : null;
  const inventoryQuery = new URLSearchParams();
  for (const key of ["kind", "q", "page", "page_size", "key_q", "key_page", ...(view === "usage" ? ["plan", "model", "group"] : []), ...REQUEST_HISTORY_FIELDS]) {
    const value = input.url.searchParams.get(key)?.trim();
    if (value && (key !== "audit_request_type" || input.url.searchParams.get("audit_request")?.trim())) inventoryQuery.set(key, key === "kind" && value === "all" ? "human" : value);
  }
  const runtimeQuery = new URLSearchParams();
  if (view === "runtime") for (const key of ["installation", "section"]) {
    const value = input.url.searchParams.get(key);
    if (value) runtimeQuery.set(key, value);
  }
  const base = {
    appEnabled: input.url.hostname === input.env.ADMIN_DASHBOARD_HOST,
    canonicalUrl: `${input.url.pathname}?view=${view}${view === "overview" || view === "usage" ? `&range=${range.key}` : ""}${runtimeQuery.size ? `&${runtimeQuery}` : ""}${requestedPerson === null ? "" : `&person=${encodeURIComponent(requestedPerson)}`}${task ? `&task=${task}` : ""}${requestedKey === null ? "" : `&key=${encodeURIComponent(requestedKey)}`}${requestedAccount === null ? "" : `&account=${encodeURIComponent(requestedAccount)}`}${inventoryQuery.size ? `&${inventoryQuery}` : ""}`,
    documentTitle: `${requestedAccount !== null ? "连接详情" : task === "add-account" ? "添加上游连接" : task === "sync-configuration" ? "生成配置文件" : requestedKey !== null ? view === "setup" ? "客户端配置" : "密钥详情" : task === "give-access" ? "创建密钥" : task === "add-person" ? "添加成员" : task === "add-service" ? "创建服务账号" : dashboardViewTitle(view)} · Agency Relay 控制台`,
    operatorId: input.identity.userId ?? null,
    operatorLabel: input.identity.email ?? "已登录的管理员",
    nowMs: input.now.getTime(),
    dataAsOf,
    mutationFlash: input.mutationFlash ?? null
  };
  const page = view === "overview" || view === "usage" ? { ...base, view, range } : { ...base, view };
  const trace = read ?? new ConsoleRead(undefined, view);
  trace.stage = "view";
  try {
    const load = () => loadDashboard(input, page, {person: requestedPerson, key: requestedKey, account: requestedAccount, task, inventory: inventoryQuery});
    // Only these reports are bounded, local reads. Never replay a provider
    // snapshot, a mutation response, a task or the whole document handler.
    const retryable = !input.mutationFlash && !task && ["audit", "control-audit", "surfaces", "quotas"].includes(view);
    const model = await (read && retryable ? read.readOnly("view", load) : load());
    trace.stage = "render";
    // Selected upstream snapshots can read providers; only local inventories and
    // ledgers participate in periodic console updates. Write results stay put.
    // A selection that names no declared tool service is a missing object: answered once, never polled.
    const missing = model.view === "runtime" && model.selectedId !== null && !model.installations.some(row => row.id === model.selectedId);
    const revision = !input.mutationFlash && !task && !missing && !(view === "credentials" && requestedAccount)
      ? await consoleDataRevision(model, input.now.getTime()) : undefined;
    const unchanged = unchangedConsoleRead(input.unchangedRevision, revision, input.identity.userId);
    if (unchanged) return unchanged;
    return htmlResponse(renderDashboardDocument(model, nonce, createElement(DashboardContent, {model}), revision), missing ? 404 : 200, nonce, true, input.url.origin);
  } catch (error) {
    trace.failure("admin_dashboard_read_failed", error);
    const requestId = trace.id;
    const notice = input.mutationFlash?.kind === "user_create_error"
      ? createElement("p", {role: "alert", "data-mutation-input-error": "", "data-error-code": input.mutationFlash.error_code}, personInputMessage(input.mutationFlash))
      : createElement(MutationNotice, {flash: input.mutationFlash});
    const recovery = createElement(ReadUnavailable, {url: base.canonicalUrl, requestId});
    const response = htmlResponse(renderDashboardDocument(page, nonce, createElement(Fragment, null, notice, recovery)), 503, nonce, true, input.url.origin);
    response.headers.set("x-request-id", requestId);
    return response;
  }
}

function parseDashboardRange(url: URL, now: Date): DashboardRange {
  try { parseRequestHistoryQuery(url); } catch (error) {
    if (error instanceof RequestHistoryDateRangeError) throw error;
    throw new DashboardInputError("invalid request history query");
  }
  const entries = [...url.searchParams.entries()];
  const allowed = new Set(["range", "view", "group", "plan", "status", "limit", "model", "person", "task", "key", "account", "kind", "q", "page", "page_size", "key_q", "key_page", "installation", "section", ...REQUEST_HISTORY_FIELDS]);
  if (
    entries.some(([key]) => !allowed.has(key))
    || (url.searchParams.has("group") && (url.searchParams.get("view") !== "usage" || url.searchParams.getAll("group").length !== 1 || !["upstream", "user", "model"].includes(url.searchParams.get("group")!)))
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
    || url.searchParams.getAll("account").length > 1
    || (url.searchParams.has("kind") && (url.searchParams.getAll("kind").length !== 1 || url.searchParams.get("view") !== "access" || !["all", "everyone", "human", "admin", "service", "legacy_unresolved"].includes(url.searchParams.get("kind")!)))
    || (url.searchParams.has("page_size") && (url.searchParams.getAll("page_size").length !== 1 || url.searchParams.get("view") !== "access" || !DASHBOARD_PEOPLE_PAGE_SIZES.some(size => String(size) === url.searchParams.get("page_size"))))
    || (url.searchParams.has("account") && (url.searchParams.get("view") !== "credentials" || !/^(codex|grok):\S[\s\S]*$/.test(url.searchParams.get("account")!) || /[\u0000-\u001f\u007f]/.test(url.searchParams.get("account")!) || url.searchParams.has("task")))
    || (url.searchParams.has("key") && (!["access", "setup"].includes(url.searchParams.get("view") ?? "") || !url.searchParams.get("person")?.trim() || !url.searchParams.get("key")?.trim() || url.searchParams.has("task") && !(url.searchParams.get("view") === "setup" && url.searchParams.get("task") === "sync-configuration")))
    || (url.searchParams.get("view") === "setup" && url.searchParams.has("person") && !url.searchParams.has("key"))
    || (url.searchParams.has("task") && (url.searchParams.get("task") === "sync-configuration" ? url.searchParams.get("view") !== "setup" || url.searchParams.has("person") && !url.searchParams.has("key") : url.searchParams.get("task") === "add-account" ? url.searchParams.get("view") !== "credentials" || url.searchParams.has("person") : !["add-person", "add-service", "give-access"].includes(url.searchParams.get("task")!) || url.searchParams.get("view") !== "access"))
    || (url.searchParams.get("task") === "give-access" && !url.searchParams.get("person")?.trim())
  ) {
    throw invalidDashboardQuery();
  }
  for (const field of ["q", "page", "key_q", "key_page"]) {
    if (!url.searchParams.has(field)) continue;
    if (url.searchParams.getAll(field).length !== 1
      || (!["access", "setup"].includes(url.searchParams.get("view") ?? "") && !(url.searchParams.get("view") === "runtime" && url.searchParams.has("installation") && ["q","page"].includes(field)) && !(["usage","search"].includes(url.searchParams.get("view") ?? "") && field === "q") && !(url.searchParams.get("view") === "credentials" && (field === "q" || field === "page" && url.searchParams.has("account"))))
      || field.startsWith("key_") && (url.searchParams.get("view") !== "access" || !url.searchParams.get("person")?.trim())) throw new DashboardInputError("invalid inventory query");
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
      for (const [page, api] of [["person", "user_id"], ["plan", "route_profile_id"], ["model", "response_model"]]) {
        if (url.searchParams.getAll(page).length > 1) throw new Error("Repeated usage filter");
        if (url.searchParams.has(page)) params.set(api, url.searchParams.get(page)!);
      }
      if (usage) params.set("breakdown", "upstream");
      parseUsageQuery(new URL(`https://usage.invalid/?${params}`), {allowUpstream: usage});
      return {key: trend.key, title: trend.key === "1d" ? "1 天" : trend.key === "7d" ? "7 天" : "30 天", label: `${trend.from} 至 ${trend.to} UTC`,
        emptyLabel: `${trend.from} 至 ${trend.to} UTC 没有用量记录`, mode: "range", day: null, from: trend.from, to: trend.to,
        rawUsageUrl: `/admin/usage?${params}`};
    } catch { throw new DashboardInputError("invalid usage query"); }
  }
  return {
    key: "7d",
    title: "7 天",
    label: "",
    emptyLabel: "",
    mode: "range",
    day: null,
    from: null,
    to: null,
    rawUsageUrl: "/admin/usage"
  };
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

/** A form may return only to its own valid dashboard key address. */
export function dashboardKeyReturnUrl(value: string | null, action: URL, keyId: string, now: Date, view: "access" | "setup" = "access"): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value, action);
    if (url.origin !== action.origin || !["/", "/admin"].includes(url.pathname)
      || url.searchParams.get("view") !== view || url.searchParams.get("key") !== keyId
      || url.searchParams.get("person") !== action.searchParams.get("person")) return null;
    parseDashboardRange(url, now);
    url.searchParams.delete("range");
    return url;
  } catch { return null; }
}

export function dashboardPersonReturnUrl(raw: string | undefined, action: URL, userId: string, now: Date): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, action);
    if (url.origin !== action.origin || !["/", "/admin"].includes(url.pathname)
      || url.searchParams.get("view") !== "access" || url.searchParams.get("person") !== userId
      || url.searchParams.has("task") || url.searchParams.has("key")) return null;
    parseDashboardRange(url, now);
    url.searchParams.delete("range");
    return url;
  } catch { return null; }
}

/** A committed self-change must not reread a page the actor can no longer access. */
export function consoleLifecycleOutcome(input: { message: string; href: "/login" | "/admin?view=keys"; returnTarget?: string; label: string; cookie?: string; rejected?: boolean; title?:string }): Response {
  const nonce = randomNonce();
  const title = input.rejected ? "操作未执行" : input.title??"账号已更新";
  const href = input.href === "/login" && input.returnTarget ? consoleLoginHref(input.returnTarget) : input.href;
  const response = htmlResponse(consoleDocument({ title: `${title} · Agency Relay`, nonce,
    main: createElement("section", { "data-console-terminal-result": "", "data-console-next": href, role: "status" },
      createElement("h1", { tabIndex: -1 }, title),
      createElement("p", null, input.message),
      createElement("a", { href, className: "action-link" }, input.label))
  }), input.rejected ? 403 : 200, nonce);
  if (input.cookie) response.headers.set("Set-Cookie", input.cookie);
  return response;
}

/** Loss of authority after a staged write does not establish that it rolled back. */
export function consoleUnknownOutcome(href: string,description="当前访问条件已改变。请重新打开页面，检查当前权限和操作状态。",actionLabel?:string): Response {
  const target = consoleReturnTarget(href);
  const next = target ?? "/";
  const nonce = randomNonce();
  return htmlResponse(consoleDocument({title:"请重新打开页面 · Agency Relay",nonce,
    main:createElement("section",{"data-console-terminal-result":"unknown","data-console-next":next},
      createElement(RecoveryPage,{state:"reopen",description,href:next,actionLabel,outcome:"unknown",brand:false}))
  }),403,nonce);
}

export function consoleReadFailure(url:URL,requestId:string):Response {
  const response=renderErrorResponse({status:503, title:"页面暂时打不开",message:"本次读取没有完成。请重试，或向管理员提供请求编号。",
    requestId, retryUrl:consoleReturnTarget(url.pathname+url.search) ?? "/admin",retryLabel:"重新读取",nonce:randomNonce()});
  response.headers.set("x-request-id",requestId);
  response.headers.set("X-Console-Authority", "unverified");
  return response;
}

function renderErrorResponse(input: {
  status: 400 | 503;
  title: string;
  message: string;
  requestId: string;
  retryUrl: string;
  retryLabel: string;
  nonce: string;
}): Response {
  const html = consoleDocument({title: `${input.title} · Agency Relay`, nonce: input.nonce, main: createElement(ReadError, input)});
  return htmlResponse(html, input.status, input.nonce);
}

/** One document policy for every console HTML response, organization and personal alike. */
export { htmlResponse as consoleHtmlResponse };
function htmlResponse(html: string, status: number, nonce: string, allowScript = false, origin?: string): Response {
  const socket = origin ? new URL("/admin/events/credentials", origin) : null;
  if (socket) socket.protocol = socket.protocol === "http:" ? "ws:" : "wss:";
  return new Response(html, {
    status,
    headers: {
      "Cache-Control": "no-store",
      // form-action 'self' is required for board HTML form POSTs (/admin/ui/*).
      // Read-only era used 'none'; writable console must allow same-origin submits.
      // Radix controls and browser annotation overlays insert inline styles.
      // Only scripts require the document nonce.
      "Content-Security-Policy": `default-src 'none'; script-src ${allowScript ? `'nonce-${nonce}'` : "'none'"}; ${allowScript ? `connect-src 'self'${socket ? ` ${socket.href}` : ""}; manifest-src 'self'; img-src 'self'; worker-src 'self'; ` : ""}style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      "Content-Type": "text/html; charset=utf-8",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "X-Robots-Tag": "noindex, nofollow"
    }
  });
}

/** Operator-facing instant (no raw ISO walls). */

export function randomNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}
