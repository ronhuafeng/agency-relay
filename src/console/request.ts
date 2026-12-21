import { isRuntimeControlPath } from "../runtime/control";
import { isConsoleAsset, isDashboardAppPath } from "./app";
import { memberKeyCommand } from "./member-routes";
import { isConsoleDocumentPath } from "./return-target";
import { runtimeClientRevokeCommand } from "./runtime-location";

export function isDashboardRoute(request: Request, url: URL, env: Env): boolean {
  if (url.hostname !== env.ADMIN_DASHBOARD_HOST) {
    return false;
  }
  if (url.pathname === "/login" || url.pathname === "/login/callback" || url.pathname === "/logout") return true;
  if (isRuntimeControlPath(url.pathname)) return true;
  if (isOwnConsolePath(url.pathname, request.method)) return true;
  if (url.pathname.startsWith("/admin/ui/") && request.method === "POST") {
    return true;
  }
  if (isConsoleAsset(url.pathname) && url.search === "" && request.method === "GET") return true;
  return request.method === "GET"
    && (
      isAdminDashboardPage(url, env)
      || isDashboardAppPath(url.pathname)
      || url.pathname === "/admin/usage"
      || url.pathname === "/admin/credentials"
      || url.pathname.startsWith("/admin/credentials/")
      || url.pathname === "/admin/request-state"
      || url.pathname === "/admin/credential-status"
      || url.pathname === "/admin/events/credentials"
      || url.pathname === "/admin/readiness"
    );
}

export function wantsHtml(request: Request): boolean {
  const accept = request.headers.get("Accept") ?? "";
  const contentType = request.headers.get("Content-Type") ?? "";
  if (contentType.includes("application/json")) {
    return false;
  }
  if (accept.includes("application/json") && !accept.includes("text/html")) {
    return false;
  }
  return contentType.includes("application/x-www-form-urlencoded") || accept.includes("text/html");
}

/** The console document. `/` is the console only on the dashboard host. */
export function isAdminDashboardPage(url: URL, env: Env): boolean {
  return isConsoleDocumentPath(url.pathname) && (url.pathname !== "/" || url.hostname === env.ADMIN_DASHBOARD_HOST);
}

export function isOwnConsolePath(pathname: string, method: string): boolean {
  if (pathname === "/me/verification") return method==="GET" || method==="POST";
  if (pathname === "/me/credentials") return method === "GET";
  if (["/me/credentials/connect", "/me/credentials/complete", "/me/credentials/cancel"].includes(pathname) || /^\/me\/credentials\/personal_[a-f0-9-]{36}\/(disconnect|reconnect)$/.test(pathname)) return method === "POST";
  if (runtimeClientRevokeCommand(pathname)) return method === "POST";
  if (pathname === "/me/service-accounts") return method === "GET";
  if (memberKeyCommand(pathname, method)) return true;
  const service = /^\/me\/service-accounts\/[^/]+(.*)$/.exec(pathname);
  if (service) return (service[1] === "" || service[1] === "/credits" || service[1] === "/usage") && method === "GET";
  return (pathname === "/me" || pathname === "/me/credits" || pathname === "/me/service-availability" || pathname === "/me/usage") && method === "GET";
}
