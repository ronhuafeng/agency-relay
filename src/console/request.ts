import { isRuntimeControlPath } from "../runtime/control";
import { isConsoleAsset, isDashboardAppPath } from "./app";
import { memberKeyCommand } from "./member-routes";
import { isConsoleDocumentPath } from "./return-target";
import { runtimeClientRevokeCommand } from "./runtime-location";

export function isDashboardRoute(request: Request, url: URL, env: Env): boolean {
  if (url.hostname !== env.CONSOLE_HOST) {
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
      isConsolePage(url, env)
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

/** A browser opening a console address or submitting a native form, never a script's or API client's request. */
export function isConsoleNavigation(request: Request, env: Env): boolean {
  return (request.method === "GET" || request.method === "POST") && request.headers.get("Sec-Fetch-Dest") === "document" && new URL(request.url).hostname === env.CONSOLE_HOST;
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
export function isConsolePage(url: URL, env: Env): boolean {
  return isConsoleDocumentPath(url.pathname) && (url.pathname !== "/" || url.hostname === env.CONSOLE_HOST);
}

/** A personal subscription command: the list or one connection's allowance (GET), a new or renewed handoff, or a disconnect (POST). */
export interface PersonalCredentialCommand {
  action: "list" | "allowance" | "connect" | "complete" | "cancel" | "reconnect" | "disconnect";
  /** The personal connection an allowance read, reconnect or disconnect names. */
  id?: string;
}
export function personalCredentialCommand(pathname: string): PersonalCredentialCommand | null {
  const plain = /^\/me\/credentials(?:\/(connect|complete|cancel))?$/.exec(pathname);
  if (plain) return {action: (plain[1] ?? "list") as PersonalCredentialCommand["action"]};
  const named = /^\/me\/credentials\/(personal_[a-f0-9-]{36})\/(allowance|disconnect|reconnect)$/.exec(pathname);
  return named ? {action: named[2] as "allowance" | "disconnect" | "reconnect", id: named[1]} : null;
}

export function isOwnConsolePath(pathname: string, method: string): boolean {
  if (pathname === "/me/verification") return method==="GET" || method==="POST";
  const credential = personalCredentialCommand(pathname);
  if (credential) return method === (credential.action === "list" || credential.action === "allowance" ? "GET" : "POST");
  if (runtimeClientRevokeCommand(pathname)) return method === "POST";
  if (pathname === "/me/service-accounts") return method === "GET";
  if (memberKeyCommand(pathname, method)) return true;
  const service = /^\/me\/service-accounts\/[^/]+(.*)$/.exec(pathname);
  if (service) return (service[1] === "" || service[1] === "/credits" || service[1] === "/usage") && method === "GET";
  return (pathname === "/me" || pathname === "/me/credits" || pathname === "/me/service-availability" || pathname === "/me/usage") && method === "GET";
}
