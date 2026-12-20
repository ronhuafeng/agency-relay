import { requestHistoryFilterOptions } from "./request-history";
import { REQUEST_HISTORY_FIELDS, RequestHistoryDateRangeError } from "./request-history-query";
import { DashboardInputError, dashboardViewTitle, parseAdminLocation, type DashboardRange, type DashboardViewKey } from "./admin-location";
import { memberHref } from "./member-href";
import { createElement, Fragment } from "react";
import { DashboardContent, ReadUnavailable, renderDashboardDocument } from "./ui/dashboard-document";
import { MutationNotice } from "./ui/mutation-notice";
import { personInputMessage } from "./ui/messages";
import { loadDashboard, type DashboardMutationFlash, type AdminDashboardInput } from "./dashboard-data";
import { base64UrlEncode } from "../crypto";
import { consoleDocument } from "./console-shell";
import { ReadError } from "./ui/read-error";
import { RecoveryPage } from "./ui/recovery-page";
import { consoleLoginHref, consoleReturnTarget } from "./return-target";
import { consoleDataRevision, unchangedConsoleRead } from "./console-revision";
import { RequestFiltersIsland } from "./ui/islands";
import { ConsoleRead } from "./read-recovery";

/** The `chatgpt:<id>` or `grok:<id>` key of the credential a mutation changed. */
export function dashboardCredentialForMutation(flash: DashboardMutationFlash | null | undefined): string | null {
  if (flash && "capability_source" in flash && flash.capability_source && "credential_id" in flash && flash.credential_id) return `${flash.capability_source}:${flash.credential_id}`;
  return null;
}

export async function adminDashboardResponse(input: AdminDashboardInput, read?: ConsoleRead): Promise<Response> {
  const nonce = randomNonce();
  let range: DashboardRange | null;
  let view: DashboardViewKey;
  try {
    ({range, view} = parseAdminLocation(input.url, input.now));
  } catch (error) {
    if (error instanceof RequestHistoryDateRangeError) {
      // Preserve only a fully validated form. Other malformed page/filter values
      // still use the ordinary invalid-input response, without any history read.
      const validationUrl = new URL(input.url);
      validationUrl.searchParams.delete("audit_from");
      validationUrl.searchParams.delete("audit_to");
      try {
        const recoveryView = parseAdminLocation(validationUrl, input.now).view;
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
        errorCode: "invalid_query",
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
  const requestedPerson = ["people", "setup", "usage", "control-audit"].includes(view) ? input.url.searchParams.get("person") ?? setupResult?.user_id ?? null : null;
  const task = input.url.searchParams.get("task");
  const requestedKey = input.url.searchParams.get("key") ?? setupResult?.key_id ?? null;
  const requestedCredential = view === "credentials" ? input.url.searchParams.get("credential") ?? dashboardCredentialForMutation(input.mutationFlash) : null;
  const inventoryQuery = new URLSearchParams();
  for (const key of ["kind", "q", "page", "page_size", "key_q", "key_page", ...(view === "usage" ? ["plan", "model", "group"] : []), ...REQUEST_HISTORY_FIELDS]) {
    const value = input.url.searchParams.get(key)?.trim();
    if (value && (key !== "audit_request_type" || input.url.searchParams.get("audit_request")?.trim())) inventoryQuery.set(key, value);
  }
  const runtimeQuery = new URLSearchParams();
  if (view === "runtime") for (const key of ["installation", "section"]) {
    const value = input.url.searchParams.get(key);
    if (value) runtimeQuery.set(key, value);
  }
  const base = {
    appEnabled: input.url.hostname === input.env.ADMIN_DASHBOARD_HOST,
    canonicalUrl: `${input.url.pathname}?view=${view}${range ? `&range=${range.trend.key}` : ""}${runtimeQuery.size ? `&${runtimeQuery}` : ""}${requestedPerson === null ? "" : `&person=${encodeURIComponent(requestedPerson)}`}${task ? `&task=${task}` : ""}${requestedKey === null ? "" : `&key=${encodeURIComponent(requestedKey)}`}${requestedCredential === null ? "" : `&credential=${encodeURIComponent(requestedCredential)}`}${inventoryQuery.size ? `&${inventoryQuery}` : ""}`,
    documentTitle: `${requestedCredential !== null ? "连接详情" : task === "add-credential" ? "添加上游连接" : task === "sync-configuration" ? "生成配置文件" : requestedKey !== null ? view === "setup" ? "客户端配置" : "密钥详情" : task === "give-access" ? "创建密钥" : task === "add-person" ? "添加成员" : task === "add-service" ? "创建服务账号" : dashboardViewTitle(view)} · Agency Relay 控制台`,
    operatorId: input.identity.userId ?? null,
    operatorLabel: input.identity.email ?? "已登录的管理员",
    nowMs: input.now.getTime(),
    dataAsOf,
    mutationFlash: input.mutationFlash ?? null
  };
  const page = view === "overview" || view === "usage" ? { ...base, view, range: range! } : { ...base, view };
  const trace = read ?? new ConsoleRead(undefined, view);
  trace.stage = "view";
  try {
    const load = () => loadDashboard(input, page, {person: requestedPerson, key: requestedKey, credential: requestedCredential, task, inventory: inventoryQuery});
    // Only these reports are bounded, local reads. Never replay a provider
    // snapshot, a mutation response, a task or the whole document handler.
    const retryable = !input.mutationFlash && !task && ["requests", "control-audit", "routes", "credit-policy"].includes(view);
    const model = await (read && retryable ? read.readOnly("view", load) : load());
    trace.stage = "render";
    // Selected upstream snapshots can read providers; only local inventories and
    // ledgers participate in periodic console updates. Write results stay put.
    // A selection that names no declared tool service is a missing object: answered once, never polled.
    const missing = model.view === "runtime" && model.selectedId !== null && !model.installations.some(row => row.id === model.selectedId);
    const revision = !input.mutationFlash && !task && !missing && !(view === "credentials" && requestedCredential)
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

/** A form may return only to its own valid dashboard key address. */
export function dashboardKeyReturnUrl(value: string | null, action: URL, keyId: string, now: Date, view: "people" | "setup" = "people"): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value, action);
    if (url.origin !== action.origin || !["/", "/admin"].includes(url.pathname)
      || url.searchParams.get("view") !== view || url.searchParams.get("key") !== keyId
      || url.searchParams.get("person") !== action.searchParams.get("person")) return null;
    parseAdminLocation(url, now);
    url.searchParams.delete("range");
    return url;
  } catch { return null; }
}

export function dashboardPersonReturnUrl(raw: string | undefined, action: URL, userId: string, now: Date): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, action);
    if (url.origin !== action.origin || !["/", "/admin"].includes(url.pathname)
      || url.searchParams.get("view") !== "people" || url.searchParams.get("person") !== userId
      || url.searchParams.has("task") || url.searchParams.has("key")) return null;
    parseAdminLocation(url, now);
    url.searchParams.delete("range");
    return url;
  } catch { return null; }
}

/** A committed self-change must not reread a page the actor can no longer access. */
export function consoleLifecycleOutcome(input: { message: string; next: "login" | "member-keys"; returnTarget?: string; label: string; cookie?: string; rejected?: boolean; title?:string }): Response {
  const nonce = randomNonce();
  const title = input.rejected ? "操作未执行" : input.title??"账号已更新";
  const href = input.next === "member-keys" ? memberHref("keys") : input.returnTarget ? consoleLoginHref(input.returnTarget) : "/login";
  const response = htmlResponse(consoleDocument({ title: `${title} · Agency Relay`, nonce,
    main: createElement("section", { "data-console-terminal-result": input.rejected ? "rejected" : "confirmed", "data-console-next": href, role: "status" },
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
  const response=renderErrorResponse({status:503, errorCode:"read_unavailable", title:"页面暂时打不开",message:"本次读取没有完成。请重试，或向管理员提供请求编号。",
    requestId, retryUrl:consoleReturnTarget(url.pathname+url.search) ?? "/admin",retryLabel:"重新读取",nonce:randomNonce()});
  response.headers.set("x-request-id",requestId);
  response.headers.set("X-Console-Authority", "unverified");
  return response;
}

function renderErrorResponse(input: {
  status: 400 | 503;
  errorCode: string;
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

export function randomNonce(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}
