/** Only stable console GET locations may survive authentication. Never a callback,
 * action/API URL, external origin, secret-like value or repeated field. This module
 * owns only that envelope; the destination page's own grammar decides its query.
 * Authority remains with the destination's current server-side role and object checks. */
import { adminLocationSearch, dashboardViewObject, parseAdminLocation, type AdminQuery, type DashboardViewKey } from "./admin-location";
import { parseMemberLocation } from "./member-location";
import { isAccountPathId } from "./public-id";
import { CONSOLE_SECTIONS } from "./sections";
/** The console's own HTML document paths. `/` is the role-neutral entry and the installed
 * app's start URL; `/admin` serves organization and (with `area=me`) personal pages. */
export const CONSOLE_DOCUMENT_PATHS = ['/', '/admin'] as const;
export function isConsoleDocumentPath(pathname: string): boolean {
  return CONSOLE_DOCUMENT_PATHS.some(path => path === pathname);
}
/** A delegated service's console page: its still-encoded service id, otherwise null. */
export function serviceDocumentId(pathname: string): string | null {
  return /^\/me\/service-accounts\/([^/]+)$/.exec(pathname)?.[1] ?? null;
}
/** A login return restores exactly a section some console page renders. */
export const CONSOLE_RETURN_SECTIONS = CONSOLE_SECTIONS.map(section => `#${section}`);

export function consoleReturnTarget(value: string): string | null {
  if (value.length > 4096 || !value.startsWith('/') || value.startsWith('//') || /[\u0000-\u0020\u007f\\]/.test(value) || /%(?![\da-f]{2})/i.test(value)) return null;
  const url = new URL(value, 'https://console.invalid');
  // Only the opaque browser-bound Runtime transaction may cross organization login.
  // OAuth parameters and client callback URLs never enter this return grammar.
  if(/^\/runtime\/consent\/[a-f0-9-]{36}$/.test(value))return value;
  const service = serviceDocumentId(url.pathname);
  if (url.origin !== 'https://console.invalid' || !isConsoleDocumentPath(url.pathname) && service === null) return null;
  // Reject path normalization and encoded separators rather than reinterpreting an API path.
  if (url.pathname !== value.split(/[?#]/, 1)[0]) return null;
  if (service !== null) { try { if (!isAccountPathId(decodeURIComponent(service))) return null; } catch { return null; } }
  if (url.hash && !CONSOLE_RETURN_SECTIONS.some(section => section === url.hash)) return null;
  const query = url.searchParams;
  for (const [field, content] of query) {
    if (query.getAll(field).length !== 1 || content.length > (field === 'q' ? 256 : 512) || content.includes('\ufffd')
      || /[\u0000-\u001f\u007f]/.test(content) || /(?:cfwd_|sk-|Bearer\s|https?:\/\/)/i.test(content)) return null;
  }
  const now = new Date();
  if (service !== null || query.has('area')) return typeof parseMemberLocation(url, service !== null, now) === 'string' ? null : value;
  try { parseAdminLocation(url, now); return value; } catch { return null; }
}
/** The page a console form's result is shown on: the form's `return` when it is a console location
 * of the result's page whose object fields all equal the result's `object`; otherwise the object's
 * own page. A result is never shown on another object's page or outside the console. */
export function consoleResultPage(value: string | undefined, view: DashboardViewKey, object: AdminQuery, now: Date): string {
  const own = `/admin${adminLocationSearch(view, object)}`;
  const target = value ? consoleReturnTarget(value) : null;
  if (target === null) return own;
  const url = new URL(target, 'https://console.invalid');
  if (!isConsoleDocumentPath(url.pathname) || url.searchParams.has('area')) return own;
  try {
    const location = parseAdminLocation(url, now);
    if (location.view !== view || dashboardViewObject(view).some(field => location.query[field] !== object[field])) return own;
    return `/admin${adminLocationSearch(view, location.query)}`;
  } catch { return own; }
}

export function consoleLoginHref(target: string): string {
  const safe = consoleReturnTarget(target);
  return safe && safe !== '/' ? `/login?${new URLSearchParams({return: safe})}` : '/login';
}

/** Only a canonical login URL produced from an allowed read-only destination
 * can terminate an enhanced form. Extra fields, foreign URLs and actions fail. */
export function consoleLoginTarget(value: string): string | null {
  try {
    const url = new URL(value, 'https://console.invalid');
    return url.pathname === '/login' && value === consoleLoginHref(url.searchParams.get('return') ?? '') ? value : null;
  } catch { return null; }
}
