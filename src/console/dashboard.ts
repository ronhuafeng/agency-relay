import { requestHistoryFilterOptions } from "./request-history";
import { RequestHistoryDateRangeError } from "./request-history-query";
import { readAttention } from "./attention";
import { adminLocationSearch, DashboardInputError, dashboardDocumentTitle, dashboardReadView, isRangedView, parseAdminLocation, type AdminLocation } from "./admin-location";
import { memberHref } from "./member-href";
import { createElement, Fragment } from "react";
import { DashboardContent, ReadUnavailable, renderDashboardDocument } from "./ui/dashboard-document";
import { MutationNotice } from "./ui/mutation-notice";
import { loadDashboard, type DashboardMutationFlash, type ConsoleInput } from "./dashboard-data";
import { base64UrlEncode } from "../crypto";
import { consoleDocument } from "./console-shell";
import { ReadError } from "./ui/read-error";
import { RecoveryPage } from "./ui/recovery-page";
import { consoleLoginHref, consoleReturnTarget, isConsoleDocumentPath } from "./return-target";
import { consoleDataRevision, unchangedConsoleRead } from "./console-revision";
import { RequestFiltersIsland } from "./ui/islands";
import { ConsoleRead } from "./read-recovery";

/** The `chatgpt:<id>` or `grok:<id>` key of the credential a mutation changed. */
export function dashboardCredentialForMutation(flash: DashboardMutationFlash | null | undefined): string | null {
  if (flash && "capability_source" in flash && flash.capability_source && "credential_id" in flash && flash.credential_id) return `${flash.capability_source}:${flash.credential_id}`;
  return null;
}

export async function consoleResponse(input: ConsoleInput, read?: ConsoleRead): Promise<Response> {
  const nonce = randomNonce();
  let location: AdminLocation;
  try {
    location = parseAdminLocation(input.url, input.now);
  } catch (error) {
    if (error instanceof RequestHistoryDateRangeError) {
      // Preserve only a fully validated form. Other malformed page/filter values
      // still use the ordinary invalid-input response, without any history read.
      const validationUrl = new URL(input.url);
      validationUrl.searchParams.delete("audit_from");
      validationUrl.searchParams.delete("audit_to");
      try {
        const recovery = parseAdminLocation(validationUrl, input.now);
        const model = {
          appEnabled: input.url.hostname === input.env.CONSOLE_HOST,
          canonicalUrl: `${input.url.pathname}${input.url.search}`,
          documentTitle: dashboardDocumentTitle(recovery),
          operatorId: input.identity.userId ?? null,
          operatorLabel: input.identity.email ?? "已登录的管理员",
          view: recovery.view, nowMs: input.now.getTime(), dataAsOf: input.now.toISOString(), mutationFlash: null
        };
        const form = createElement("section", {id:"request-history", className:"panel usage-stack request-workspace", "data-request-filter-error":"date-order"},
          createElement(RequestFiltersIsland, {control:{action:input.url.pathname, query:error.query, ...requestHistoryFilterOptions(input.env)}}));
        return htmlResponse(renderDashboardDocument(model, nonce, form), 400, nonce, true, input.url.origin);
      } catch (validationError) {
        if (!(validationError instanceof DashboardInputError)) throw validationError;
      }
    }
    if (error instanceof DashboardInputError || error instanceof RequestHistoryDateRangeError) {
      const requested = dashboardReadView(input.url);
      return renderErrorResponse({
        status: 400,
        errorCode: "invalid_query",
        title: "页面参数不正确",
        message: requested !== "unknown" && requested !== "personal" && isRangedView(requested) ? "概览和用量页面请选择最近 1 天、7 天或 30 天，并检查筛选参数。其他日期可通过用量 API 查询。" : "请使用有效的页面。",
        requestId: input.requestId,
        retryUrl: input.url.pathname,
        retryLabel: "打开默认页面",
        nonce
      });
    }
    throw error;
  }

  const {view, range, query} = location;
  const base = {
    appEnabled: input.url.hostname === input.env.CONSOLE_HOST,
    canonicalUrl: `${input.url.pathname}${adminLocationSearch(view, query)}`,
    documentTitle: dashboardDocumentTitle(location),
    operatorId: input.identity.userId ?? null,
    operatorLabel: input.identity.email ?? "已登录的管理员",
    nowMs: input.now.getTime(),
    dataAsOf: input.now.toISOString(),
    mutationFlash: input.mutationFlash ?? null
  };
  const page = isRangedView(view) ? { ...base, view, range: range! } : { ...base, view };
  const trace = read ?? new ConsoleRead(undefined, view);
  trace.stage = "view";
  try {
    const load = () => loadDashboard(input, page, location, trace);
    // Every view except these two reads only D1. Never replay a provider snapshot
    // (credentials), a Durable Object (runtime), a mutation response, a task or the
    // whole document handler.
    const retryable = !input.mutationFlash && !query.task && view !== "credentials" && view !== "runtime";
    // The navigation's inbox count; a failed count read shows no count, never a wrong one.
    const [model, attentionCount] = await Promise.all([
      trace.readOnly("view", load, retryable),
      view === "inbox" ? undefined : readAttention(input.env, {role: "admin"}, input.now).then(attention => attention.items.length, () => undefined)
    ]);
    model.attentionCount = model.view === "inbox" ? model.inbox.attention.items.length : attentionCount;
    trace.stage = "render";
    // Selected upstream snapshots can read providers; only local inventories and
    // ledgers participate in periodic console updates. Write results stay put.
    // A selection that names no declared tool service, or a timeline object or usage account that does not exist, is a
    // missing object: answered once, never polled.
    const missing = model.view === "runtime" && model.selectedId !== null && !model.installations.some(row => row.id === model.selectedId)
      || model.view === "timeline" && model.timeline.subject !== null && model.timeline.subjectLabel === null
      || model.view === "usage" && model.personMissing;
    const revision = !input.mutationFlash && !query.task && !missing && !(view === "credentials" && query.credential !== undefined)
      ? await consoleDataRevision(model, input.now.getTime()) : undefined;
    const unchanged = unchangedConsoleRead(input.unchangedRevision, revision, input.identity.userId);
    if (unchanged) return unchanged;
    return htmlResponse(renderDashboardDocument(model, nonce, createElement(DashboardContent, {model}), revision), missing ? 404 : 200, nonce, true, input.url.origin);
  } catch (error) {
    trace.failure("organization_read_failed", error);
    const requestId = trace.id;
    const notice = input.mutationFlash?.kind === "user_create_error"
      ? createElement("p", {role: "alert", "data-mutation-input-error": "", "data-error-code": input.mutationFlash.error_code}, input.mutationFlash.message)
      : createElement(MutationNotice, {flash: input.mutationFlash});
    const recovery = createElement(ReadUnavailable, {url: base.canonicalUrl, requestId});
    const response = htmlResponse(renderDashboardDocument(page, nonce, createElement(Fragment, null, notice, recovery)), 503, nonce, true, input.url.origin);
    response.headers.set("x-request-id", requestId);
    return response;
  }
}

/** A form may return only to its own valid dashboard key address. */
export function dashboardKeyReturnUrl(value: string | null, action: URL, keyId: string, now: Date): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value, action);
    if (url.origin !== action.origin || !isConsoleDocumentPath(url.pathname)
      || url.searchParams.get("view") !== "people" || url.searchParams.get("key") !== keyId
      || url.searchParams.get("person") !== action.searchParams.get("person")) return null;
    parseAdminLocation(url, now);
    return url;
  } catch { return null; }
}

export function dashboardPersonReturnUrl(raw: string | undefined, action: URL, userId: string, now: Date): URL | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, action);
    if (url.origin !== action.origin || !isConsoleDocumentPath(url.pathname)
      || url.searchParams.get("view") !== "people" || url.searchParams.get("person") !== userId
      || url.searchParams.has("task") || url.searchParams.has("key")) return null;
    parseAdminLocation(url, now);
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
      // form-action 'self' admits the console's same-origin HTML form POSTs.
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
