import { requestHistoryFilterOptions } from "./request-history";
import { RequestHistoryDateRangeError } from "./request-history-query";
import { readAttention } from "./attention";
import { adminLocationSearch, DashboardInputError, dashboardDocumentTitle, dashboardReadView, dashboardViewTitle, isRangedView, parseAdminLocation, type AdminLocation } from "./admin-location";
import { createElement, Fragment, type ComponentProps } from "react";
import { DashboardContent, renderDashboardDocument } from "./ui/dashboard-document";
import { MutationNotice } from "./ui/mutation-notice";
import { PageHead } from "./ui/page-parts";
import { loadDashboard, type DashboardMutationFlash, type ConsoleInput } from "./dashboard-data";
import { base64UrlEncode } from "../crypto";
import { consoleDocument } from "./console-shell";
import { PAGE_NOT_FOUND, READ_UNAVAILABLE, ReadError } from "./ui/read-error";
import { Button } from "./ui/components/button";
import { RecoveryPage } from "./ui/recovery-page";
import { consoleLoginHref, consoleLoginTarget, consoleReturnTarget } from "./return-target";
import { consoleDataRevision, unchangedConsoleRead } from "./console-revision";
import { RequestFiltersIsland } from "./ui/islands";
import { consoleDenialReason, consoleError } from "./ui/messages";
import { adminHref, inventoryUrl } from "./ui/href";
import { clearConsoleSessionCookie } from "../auth/console-session";
import { isCodeExchangeFailure } from "../auth/oauth";
import type { HttpError } from "../errors";
import { readBoundedText } from "../runtime/bounded-body";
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
          createElement(RequestFiltersIsland, {control:{action:input.url.pathname, query:error.query, ...requestHistoryFilterOptions()}}));
        return htmlResponse(renderDashboardDocument(model, nonce, form), 400, nonce, true, input.url.origin);
      } catch (validationError) {
        if (!(validationError instanceof DashboardInputError)) throw validationError;
      }
    }
    if (error instanceof DashboardInputError || error instanceof RequestHistoryDateRangeError) {
      const requested = dashboardReadView(input.url);
      return errorPage(400, {
        errorCode: "invalid_query",
        title: PAGE_NOT_FOUND.title,
        message: "地址里的页面或筛选条件无效。",
        retryUrl: requested === "unknown" || requested === "personal" ? "/admin" : adminHref(requested),
        retryLabel: "打开默认页面"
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
    model.attentionCount = model.view === "inbox" ? model.inbox.attention?.items.length : attentionCount;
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
    const notice = createElement(MutationNotice, {flash: input.mutationFlash, unread: true});
    const recovery = createElement(ReadError, {...READ_UNAVAILABLE, retryUrl: base.canonicalUrl, requestId, heading: "h2"});
    const response = htmlResponse(renderDashboardDocument(page, nonce, createElement(Fragment, null, notice, createElement(PageHead, {title: dashboardViewTitle(view)}), recovery)), 503, nonce, true, input.url.origin);
    response.headers.set("x-request-id", requestId);
    return response;
  }
}

/** A finished command whose page the actor may no longer read, or a refused one: its result and the one way on. */
export function consoleLifecycleOutcome(input: { title: string; message: string; href: string; label: string; cookie?: string; rejected?: { status: number; code?: string } }): Response {
  const nonce = randomNonce();
  const response = htmlResponse(consoleDocument({ title: `${input.title} · Agency Relay`, nonce,
    main: createElement("section", { className: "gate", "data-console-terminal-result": input.rejected ? "rejected" : "confirmed", "data-console-next": input.href, role: "status" },
      createElement("h1", { tabIndex: -1 }, input.title),
      createElement("p", { className: "lede", "data-error-code": input.rejected?.code }, input.message),
      createElement(Button, { asChild: true }, createElement("a", { href: input.href }, input.label)))
  }), input.rejected?.status ?? 200, nonce);
  if (input.cookie) response.headers.set("Set-Cookie", input.cookie);
  return response;
}

/** Loss of authority after a staged write does not establish that it rolled back. */
export function consoleUnknownOutcome(href: string,description="当前访问条件已改变。请重新打开页面，检查当前权限和操作状态。",actionLabel?:string,status=403): Response {
  const target = consoleReturnTarget(href);
  const next = target ?? "/";
  const nonce = randomNonce();
  return htmlResponse(consoleDocument({title:"请重新打开页面 · Agency Relay",nonce,
    main:createElement("section",{"data-console-terminal-result":"unknown","data-console-next":next},
      createElement(RecoveryPage,{state:"reopen",description,href:next,actionLabel,outcome:"unknown",brand:false}))
  }),status,nonce);
}

export function consoleReadFailure(url:URL,requestId:string):Response {
  const address=url.pathname+url.search;
  const response=errorPage(503,{...READ_UNAVAILABLE,retryUrl:consoleReturnTarget(address) ?? consoleLoginTarget(address) ?? "/",requestId});
  response.headers.set("x-request-id",requestId);
  response.headers.set("X-Console-Authority", "unverified");
  return response;
}

/** A signed-out reader signs in and returns to the address they opened. */
export function consoleLoginRedirect(url: URL): Response {
  return new Response(null, {status: 302, headers: {
    Location: `https://${url.host}${consoleLoginHref(url.pathname + url.search)}`,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer"
  }});
}

/** The page for every failed console document request: an opened address or a native form that no
 * page of its own answered, with an unread copy of that form when the console's own page sent it.
 * Scripts and API clients keep the JSON error. */
export async function consoleFailure(request: Request, error: HttpError, requestId: string, form: Pick<Request, "body"> | null): Promise<Response> {
  const url = new URL(request.url);
  // An unexpected failure is logged under its own ID.
  const reference = error.headers?.get("x-relay-error-id") ?? requestId;
  const loginLost = consoleDenialReason(error.status, error.code) === "login";
  if (request.method === "GET") {
    if (error.status >= 500) return consoleReadFailure(url, reference);
    if (loginLost) return consoleLoginRedirect(url);
    const response = errorPage(error.status, {...PAGE_NOT_FOUND, retryUrl: "/"});
    response.headers.set("x-request-id", reference);
    return response;
  }
  const from = await submittedFrom(request, url, form);
  if (error.status >= 500 && !isCodeExchangeFailure(error)) {
    // The form's own task is not the current state of what it changed.
    const current = new URL(from, url).searchParams.has("task") ? inventoryUrl(from, {task: null}) : from;
    return consoleUnknownOutcome(current, `请求 ID：${reference}`, "查看当前状态", error.status);
  }
  const rejected = {title: "操作未执行", rejected: {status: error.status, code: error.code}};
  if (loginLost) return consoleLifecycleOutcome({...rejected, href: consoleLoginHref(from), label: "重新登录", cookie: clearConsoleSessionCookie(), message: "登录已失效。重新登录后查看当前状态。"});
  // The page itself is lost with the role or the service account.
  const next = error.code === "admin_required" || error.code === "service_not_found" ? "/" : from;
  return consoleLifecycleOutcome({...rejected, href: next, label: next === "/" ? "打开首页" : "返回原页面", message: consoleError(error.code).message});
}

/** The largest body a native console form may have. */
const FORM_BYTES = 128 * 1024;

/** The console page a native form belongs to: the one it names in `return`, or its same-origin Referer.
 * A form on a page that is itself a form's answer has only the first. Neither is trusted. */
async function submittedFrom(request: Request, url: URL, form: Pick<Request, "body"> | null): Promise<string> {
  const body = form ? await readBoundedText(form, {maxBytes: FORM_BYTES, timeoutMs: 5000, reject: () => new Error("Unreadable form")}).catch(() => "") : "";
  const referrer = request.headers.get("Referer") ?? "";
  const source = URL.canParse(referrer) ? new URL(referrer) : null;
  return consoleReturnTarget(new URLSearchParams(body).get("return") ?? "")
    ?? (source?.origin === url.origin ? consoleReturnTarget(source.pathname + source.search) : null) ?? "/";
}

function errorPage(status: number, error: ComponentProps<typeof ReadError>): Response {
  const nonce = randomNonce();
  return htmlResponse(consoleDocument({title: `${error.title} · Agency Relay`, nonce, main: createElement(ReadError, error)}), status, nonce);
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
