/** Only stable console GET locations may survive authentication. Never a callback,
 * action/API URL, external origin, secret-like value or repeated field. This module
 * owns only that envelope; the destination page's own grammar decides its query.
 * Authority remains with the destination's current server-side role and object checks. */
import { parseAdminLocation } from "./admin-location";
import { parseMemberLocation } from "./member-location";
import { isSafePublicId } from "./public-id";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
/** The console's own HTML document paths. `/` is the role-neutral entry and the installed
 * app's start URL; `/admin` serves organization and (with `area=me`) personal pages. */
export const CONSOLE_DOCUMENT_PATHS = ['/', '/admin', '/admin/'] as const;
export function isConsoleDocumentPath(pathname: string): boolean {
  return CONSOLE_DOCUMENT_PATHS.some(path => path === pathname);
}
/** A delegated service's console page: its still-encoded service id, otherwise null. */
export function serviceDocumentId(pathname: string): string | null {
  return /^\/me\/service-accounts\/([^/]+)$/.exec(pathname)?.[1] ?? null;
}
/** Exact hash target of an upstream's heading in the route catalog. */
export function routeUpstreamAnchor(upstream: UpstreamId): string {
  return `route-upstream-${upstream}`;
}
export const CONSOLE_RETURN_SECTIONS = [
  '#content', '#top', '#keys', '#credits', '#xai-access', '#connection-management', '#daily-usage', '#credential-keys', '#upstream-usage', '#issuance-defaults', '#people-list', '#credentials-list', '#setup-list', '#request-history', '#add-person', '#give-access', '#capabilities', '#add-chatgpt', '#add-grok',
  '#person-detail', '#key-detail', '#credential-detail', '#setup-detail', '#sync-configuration', '#request-detail', '#person-status', '#identity', '#assigned-services', '#member-key-form', '#member-key-inventory', '#usage-filter', '#usage-trends', '#usage-details',
  // Exact upstream tab headings of the route catalog, verified against rendered links.
  ...(Object.keys(UPSTREAMS) as UpstreamId[]).map(upstream => `#${routeUpstreamAnchor(upstream)}`)
] as const;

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
  if (service !== null) { try { if (!isSafePublicId(decodeURIComponent(service))) return null; } catch { return null; } }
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
