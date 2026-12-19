import { isRuntimeMemberSection, isRuntimeSection } from "./runtime-location";
/** Only stable console GET locations may survive authentication. Never a callback,
 * action/API URL, external origin, or arbitrary query payload. Authority remains
 * with the destination's current server-side role and object checks. */
import { isDashboardPageToken } from './dashboard-page';
import { DASHBOARD_PEOPLE_PAGE_SIZES } from './ui/href';
import { isUtcCalendarDay } from '../records';
import { UPSTREAMS, type UpstreamId } from '../plans/upstreams';
/** Exact hash target of an upstream's heading in the route catalog. */
export function routeUpstreamAnchor(upstream: UpstreamId): string {
  return `route-upstream-${upstream}`;
}
export const CONSOLE_RETURN_SECTIONS = [
  '#content', '#top', '#keys', '#credits', '#xai-access', '#connection-management', '#daily-usage', '#account-keys', '#upstream-usage', '#issuance-defaults', '#people-list', '#accounts-list', '#setup-list', '#request-history', '#add-person', '#give-access', '#capabilities', '#add-chatgpt', '#add-grok',
  '#person-detail', '#key-detail', '#account-detail', '#setup-detail', '#sync-configuration', '#request-detail', '#person-status', '#identity', '#assigned-services', '#member-key-form', '#member-key-inventory', '#usage-filter', '#usage-trends', '#usage-details',
  // Exact upstream tab headings of the route catalog, verified against rendered links.
  ...(Object.keys(UPSTREAMS) as UpstreamId[]).map(upstream => `#${routeUpstreamAnchor(upstream)}`)
] as const;
const memberViews = new Set(['home', 'keys', 'quota', 'usage', 'setup', 'integrations', 'subscriptions']);
const adminFields: Record<string, readonly string[]> = {
  search: ["q"], overview: [], credentials: ['account', 'task', 'q', 'page'],
  access: ['kind', 'person', 'key', 'task', 'q', 'page', 'page_size', 'key_q', 'key_page'],
  setup: ['person', 'key', 'task', 'q', 'page'], usage: ['person', 'plan', 'model', 'q', 'group'],
  audit: ['record', 'audit_from', 'audit_to', 'audit_plan', 'audit_user', 'audit_result', 'audit_request', 'audit_request_type', 'audit_record_id', 'audit_cursor', 'audit_direction'],
  surfaces: [], quotas: [], 'control-audit': ['person'],runtime:['installation','section','q','page']
};
// Also used by the native request filter. HTML patterns use Unicode set syntax.
export const PUBLIC_ID_PATTERN = /(?!(?:[Cc][Ff][Ww][Dd]_|[Ss][Kk]-|[Bb][Ee][Aa][Rr][Ee][Rr]))[A-Za-z0-9][A-Za-z0-9_.:\-]{0,127}/.source;
const publicId = new RegExp("^(?:" + PUBLIC_ID_PATTERN + ")$");
export function isSafePublicId(value: string): boolean {
  return publicId.test(value);
}
export function isUtcDay(value: string): boolean {
  return isUtcCalendarDay(value) && value <= "9998-12-31";
}

export function consoleReturnTarget(value: string): string | null {
  if (value.length > 4096 || !value.startsWith('/') || value.startsWith('//') || /[\u0000-\u0020\u007f\\]/.test(value) || /%(?![\da-f]{2})/i.test(value)) return null;
  const url = new URL(value, 'https://console.invalid');
  // Only the opaque browser-bound Runtime transaction may cross organization login.
  // OAuth parameters and client callback URLs never enter this return grammar.
  if(/^\/runtime\/consent\/[a-f0-9-]{36}$/.test(value))return value;
  const service = /^\/me\/service-accounts\/([^/]+)$/.exec(url.pathname);
  if (url.origin !== 'https://console.invalid' || (!['/', '/admin', '/admin/'].includes(url.pathname) && !service)) return null;
  // Reject path normalization and encoded separators rather than reinterpreting an API path.
  if (url.pathname !== value.split(/[?#]/, 1)[0]) return null;
  if (service) { try { if (!isSafePublicId(decodeURIComponent(service[1]))) return null; } catch { return null; } }
  if (url.hash && !CONSOLE_RETURN_SECTIONS.some(section => section === url.hash)) return null;
  const query = url.searchParams;
  for (const [field, content] of query) {
    if (query.getAll(field).length !== 1 || content.length > (field === 'q' ? 256 : 512) || content.includes('\ufffd')
      || /[\u0000-\u001f\u007f]/.test(content) || /(?:cfwd_|sk-|Bearer\s|https?:\/\/)/i.test(content)) return null;
  }
  if (query.has('area') && (service || query.get('area') !== 'me')) return null;
  const view = query.get('view') ?? (service || query.has('area') ? 'home' : 'overview');
  // An unqualified member view is retained for existing member links. Ambiguous
  // setup/usage addresses use the union of their actual owning HTML grammars.
  const personal = (): boolean => memberViews.has(view)
    && !(service && ['integrations', 'subscriptions'].includes(view))
    && [...query.keys()].every(field => ['view', ...(service ? [] : ['area']), ...(['keys', 'setup'].includes(view) ? ['key'] : []), ...(view==='setup' || (view==='keys' && !query.has('key') && !query.has('receipts')) ? ['client']:[]), ...(view==='keys'?['receipts','before','connection']:[]), ...(view === 'usage' ? ['range', 'q'] : []),...(view==='integrations'?['installation','section','consent']:[])].includes(field))
    && (!query.has('receipts') || isSafePublicId(query.get('key') ?? '') && /^(?:recent|[0-9a-f]{64})$/.test(query.get('receipts')!))
    && (!query.has('before') || query.has('receipts') && isSafePublicId(query.get('before')!))
    && (!query.has('connection') || !service && query.get('client')==='codex' && /^personal_[a-f0-9-]{36}$/.test(query.get('connection')!))
    && (!query.has('consent') || query.get('section')==='clients' && /^[a-f0-9-]{36}$/.test(query.get('consent')!))
    && (!query.has('client') || ['codex','grok','xai'].includes(query.get('client')!))
    && (!query.has('installation')||/^[a-z][a-z0-9-]{0,63}$/.test(query.get('installation')!))
    && (!query.has('section') || query.has('installation') && isRuntimeMemberSection(query.get('section')!))
    && (!query.has('key') || Boolean(query.get('key')?.trim()))
    && (!query.has('range') || ['1d', '7d', '30d'].includes(query.get('range')!));
  if (service || query.has('area') || ['home', 'keys', 'quota'].includes(view)) return personal() ? value : null;
  if (personal()) return value;
  const fields = Object.hasOwn(adminFields, view) ? adminFields[view] : undefined;
  if (view === "search" && (!query.get("q")?.trim() || query.has("range"))) return null;
  if (!fields || [...query.keys()].some(field => !['view', 'range', ...fields].includes(field))) return null;
  if (query.has('group') && !['upstream', 'user', 'model'].includes(query.get('group')!)) return null;
  if (query.has('kind') && !['all', 'everyone', 'human', 'admin', 'service', 'legacy_unresolved'].includes(query.get('kind')!)) return null;
  if(query.has('installation')&&!/^[a-z][a-z0-9-]{0,63}$/.test(query.get('installation')!))return null;
  if(view==='runtime'&&(query.has('q')||query.has('page')||query.has('section'))&&!query.has('installation'))return null;
  if(query.has('section')&&!isRuntimeSection(query.get('section')!))return null;
  if (query.has('page_size') && !DASHBOARD_PEOPLE_PAGE_SIZES.some(size => String(size) === query.get('page_size'))) return null;
  if (['overview', 'usage'].includes(view) && query.has('range') && !['1d', '7d', '30d'].includes(query.get('range')!)) return null;
  for (const field of ['person', 'key', 'plan', 'model']) if (query.has(field) && !query.get(field)?.trim()) return null;
  for (const field of ['q', 'key_q']) if ((query.get(field)?.length ?? 0) > 256) return null;
  for (const field of ['page', 'key_page']) if (query.has(field) && !isDashboardPageToken(query.get(field)!)) return null;
  if ((query.has('key_q') || query.has('key_page')) && !query.get('person')?.trim()) return null;
  if (query.has('account') && (!/^(codex|grok):\S[^\u0000-\u001f\u007f]*$/.test(query.get('account')!) || query.has('task'))) return null;
  if (view === 'credentials' && query.has('page') && !query.has('account')) return null;
  if (query.has('key') && (!query.get('person')?.trim() || query.has('task'))) return null;
  if (view === 'setup' && query.has('person') && !query.has('key')) return null;
  if (query.has('task')) {
    const task = query.get('task');
    if (view === 'access' ? !['add-person', 'add-service', 'give-access'].includes(task!) || task === 'give-access' && !query.get('person')?.trim()
      : view === 'credentials' ? task !== 'add-account' || query.has('person')
      : view !== 'setup' || task !== 'sync-configuration' || query.has('person')) return null;
  }
  if (view === 'control-audit' && query.has('person') && (query.get('person')!.length > 256 || /[\u0000-\u001f\u007f]/.test(query.get('person')!))) return null;
  if (view === 'audit') {
    if (!['','correlation'].includes(query.get('audit_request_type') ?? '')) return null;
    for (const field of ['record', 'audit_plan', 'audit_request', 'audit_record_id']) if (query.get(field) && !isSafePublicId(query.get(field)!.trim())) return null;
    for (const field of ['audit_from', 'audit_to']) if (query.get(field) && !isUtcDay(query.get(field)!.trim())) return null;
    if (query.get('audit_from') && query.get('audit_to') && query.get('audit_from')! > query.get('audit_to')!) return null;
    if ((query.get('audit_user')?.length ?? 0) > 254 || /[\u0000-\u0020\u007f]/.test(query.get('audit_user') ?? '') || !['', 'ok', 'error', 'unknown'].includes(query.get('audit_result') ?? '')) return null;
    const cursor = query.get('audit_cursor');
    if (cursor) {
      if (cursor.length > 300 || !/^[A-Za-z0-9_-]+$/.test(cursor) || !['older', 'newer'].includes(query.get('audit_direction') ?? 'older')) return null;
      try {
        const decoded: unknown = JSON.parse(atob(cursor.replaceAll('-', '+').replaceAll('_', '/')));
        if (!Array.isArray(decoded) || decoded.length !== 2 || typeof decoded[0] !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(decoded[0]) || !Number.isFinite(Date.parse(decoded[0])) || typeof decoded[1] !== 'string' || !isSafePublicId(decoded[1])) return null;
      } catch { return null; }
    } else if (query.has('audit_direction')) return null;
  }
  if (query.get('kind') === 'all') {
    query.set('kind', 'human');
    return url.pathname + url.search + url.hash;
  }
  return value;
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
