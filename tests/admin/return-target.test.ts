import { JSDOM } from 'jsdom';
import { expect, it, onTestFinished } from 'vitest';
import { createConsoleSession } from '../../src/auth/console-session';
import { handleRequest } from '../../src/router';
import { DASHBOARD_NAV_VIEWS } from '../../src/console/admin-location';
import { viewHref } from '../../src/console/ui/href';
import { MEMBER_VIEWS, memberHref, type MemberView } from '../../src/console/member-href';
import { consoleLoginHref, consoleLoginTarget, consoleResultPage, consoleReturnTarget, isConsoleDocumentPath, serviceDocumentId } from '../../src/console/return-target';
import { makeFixture } from '../router/fixture';
import { createTestD1 } from '../support/sqlite-d1';
import { seedCredential, seedKey, seedUser, setAllowance, setDefaultCredential } from '../support/rows';

const at = '2026-06-24T12:00:00.000Z';
const ORIGIN = 'https://admin.example.test';
const isPagePath = (pathname: string): boolean => isConsoleDocumentPath(pathname) || serviceDocumentId(pathname) !== null;

/** Every console page link a session can follow must survive login unchanged: the
 * return grammar is the destination page's own grammar, not a list of examples. */
it('accepts every console page location the console renders, for each role', async () => {
  const db = createTestD1(); onTestFinished(() => db.close());
  const f = makeFixture({env: {DB: db.binding}});
  for (const id of ['admin', 'member']) seedUser(db, {id, email: `${id}@example.com`, role: id === 'admin' ? 'admin' : 'user', at});
  setAllowance(db, 100);
  seedCredential(db, {id: 'shared', label: 'Display only', at: 't'});
  setDefaultCredential(db, 'surface:codex', 'shared', 't');
  seedKey(db, {id: 'first', user_id: 'member', key_prefix: 'display_first', key_hash: 'invalid-display-only-hash', name: 'Workstation', family_id: 'family:first',
    expires_at: '2026-09-01T00:00:00.000Z', at, bindings: {'surface:codex': 'shared'}});
  const cookies = new Map<string, string>();
  for (const id of ['admin', 'member']) cookies.set(id, await createConsoleSession(f.env, {id, email: `${id}@example.com`, sessionEpoch: 0}, new Date(at)));
  const read = async (location: string, identity: string): Promise<Document | null> => {
    const response = await handleRequest(new Request(ORIGIN + location, {headers: {Accept: 'text/html', Cookie: `__Host-agency-console=${cookies.get(identity)}`}}),
      f.env, f.ctx, {...f.deps, now: () => new Date(at)});
    return response.status === 200 ? new JSDOM(await response.text()).window.document : null;
  };
  const seeds: Array<[string, string]> = [
    ...DASHBOARD_NAV_VIEWS.map(view => [viewHref(view), 'admin'] as [string, string]),
    ['/admin?view=people&person=member&key=first', 'admin'], ['/admin?view=people&person=member&task=configure-client&key=first', 'admin'],
    ...(Object.keys(MEMBER_VIEWS) as MemberView[]).map(view => [memberHref(view), 'member'] as [string, string]),
    [memberHref('keys', 'first'), 'member'], [memberHref('requests', 'first'), 'member']
  ];
  const opened = new Set<string>(); const rendered = new Map<string, string>();
  let frontier = seeds;
  // Two link levels reach the task pages (add, sync and detail tasks) without crawling the whole console.
  for (let depth = 0; depth < 2 && frontier.length; depth++) {
    const next: Array<[string, string]> = [];
    for (const [location, identity] of frontier) {
      if (opened.has(identity + location)) continue;
      opened.add(identity + location);
      const doc = await read(location, identity);
      if (!doc) continue;
      const values = [...doc.querySelectorAll('a[href]')].map(link => link.getAttribute('href')!)
        .concat([...doc.querySelectorAll('[data-console-read-url]')].map(node => node.getAttribute('data-console-read-url')!));
      for (const value of values) {
        const url = new URL(value, ORIGIN + location);
        if (url.origin !== ORIGIN || !isPagePath(url.pathname)) continue;
        const target = url.pathname + url.search;
        if (!rendered.has(target)) { rendered.set(target, `${identity} ${location}`); next.push([target, identity]); }
      }
    }
    frontier = next;
  }
  expect(rendered.size).toBeGreaterThan(20);
  // The task locations whose acceptance once diverged from their pages are among the rendered links.
  expect([...rendered.keys()].some(target => new URL(target, ORIGIN).searchParams.get('task') === 'add-credential')).toBe(true);
  expect([...rendered.keys()].some(target => { const query = new URL(target, ORIGIN).searchParams; return query.get('task') === 'configure-client' && query.has('key'); })).toBe(true);
  for (const [target, source] of rendered) expect(consoleReturnTarget(target), source).toBe(target);
  // Server-renders every page reached in two link levels (well over a hundred documents).
}, 60_000);

it.each([
  '/login', '/login?return=%2Fadmin%3Farea%3Dme%26view%3Dintegrations',
  '/login?return=%2Fadmin%3Fview%3Druntime%26installation%3Ddesign',
  '/login?return=%2Fadmin%3Farea%3Dme%26view%3Dkeys'
])('accepts an exact canonical read-only login recovery: %s', value => expect(consoleLoginTarget(value)).toBe(value));

it.each([
  'https://evil.invalid/login', '//evil.invalid/login', '/other/../login', '/login#content',
  '/login?return=%2Fadmin&return=%2Fadmin', '/login?return=%2Fadmin&other=1',
  '/login?return=%2Fadmin%2Fui%2Fruntime-installations%2Fdesign',
  '/login?return=%2Flogin%2Fcallback%3Fcode%3Dsynthetic', '/login?return=https%3A%2F%2Fevil.invalid'
])('rejects a non-canonical or unsafe login recovery: %s', value => expect(consoleLoginTarget(value)).toBeNull());

it('retains only the opaque Runtime consent return, never OAuth parameters or callbacks',()=>{
  const target='/runtime/consent/12345678-1234-1234-1234-123456789abc';
  expect(consoleReturnTarget(target)).toBe(target);
  for(const invalid of [target+'?code=synthetic',target+'#content','/runtime/authorize?client_id=synthetic','/runtime/consent/anything','/runtime/consent/../admin'])expect(consoleReturnTarget(invalid)).toBeNull();
});

it("returns to a service whose older ID contains spaces, never to a secret-like one", () => {
  const target = "/me/service-accounts/Build%20Admin%2001?view=keys";
  expect(consoleReturnTarget(target)).toBe(target);
  for (const id of ["cfwd_synthetic", "sk-synthetic", "Bearer%20synthetic", "a%09b"]) expect(consoleReturnTarget(`/me/service-accounts/${id}`)).toBeNull();
});

/** The envelope applies before any page grammar: these fail whatever the page would accept. */
it.each([
  // Foreign origins, path normalization and encoded separators.
  'https://evil.invalid/admin', '//evil.invalid/', '/\\evil.invalid/', '/admin/../admin', '/me/service-accounts/../admin',
  '/me/service-accounts/svc%2Fkeys', '/me/service-accounts/svc%252Fkeys', '/me/service-accounts/%FF', '/me/service-accounts/%',
  // Action, API and callback paths are never pages.
  '/me/service-accounts', '/me/service-accounts/svc_one/', '/me/service-accounts/svc_one/usage', '/me/service-accounts/svc_one/keys',
  '/admin/ui/keys', '/admin/usage', '/login/callback?code=synthetic', '/me/keys',
  // Secret-like values, control characters, repeated fields and unknown fragments.
  '/admin?view=people&q=cfwd_secret', '/admin?view=people&q=sk-secret', '/admin?view=people&q=Bearer%20secret',
  '/admin?view=people&person=other&q=https%3A%2F%2Fevil.invalid', '/admin?view=people&q=%00', '/admin?view=people&q=%EF%BF%BD',
  '/admin?view=people&view=people', '/admin?view=people&person=other#unknown-section', '/admin?view=people#top', '/admin?view=people&person=other#%69dentity',
  // A field name never reaches an object lookup.
  '/admin?view=__proto__', '/admin?area=me&view=__proto__', '/admin?view=people&__proto__=1',
  // Members use their own area; the organization view names are not personal aliases.
  '/admin?view=keys', '/admin?view=credits', '/admin?area=other', '/me/service-accounts/svc_one?area=me'
])('rejects an unsafe or foreign return before reading its page: %s', target => {
  expect(consoleReturnTarget(target)).toBeNull();
  expect(consoleLoginHref(target)).toBe('/login');
});

it('decides query state with the destination page grammar', () => {
  // The organization page accepts a task with its object, the member page a client only on its keys page.
  for (const target of ['/admin?view=credentials&task=add-credential', '/admin?view=people&person=member&task=configure-client&key=k',
    '/admin?area=me&view=keys&key=first&task=setup&client=grok', '/me/service-accounts/svc_one?view=keys&client=grok',
    '/admin?area=me&view=requests&key=first&result=error', '/admin?area=me&view=timeline&kind=denials&window=1d']) expect(consoleReturnTarget(target)).toBe(target);
  for (const target of ['/admin?view=credentials&task=add-person', '/admin?view=people&person=member&task=configure-client', '/admin?view=requests&audit_direction=older',
    '/admin?area=me&view=usage&client=codex', '/admin?area=me&view=requests&client=codex', '/me/service-accounts/svc_one?view=credentials',
    // A field another page accepts is not accepted here: no page reads it.
    '/admin?view=people&range=7d', '/admin?view=catalog&status=ok', '/admin?view=people&tab=defaults&limit=10', '/admin?view=requests&person=member', '/admin?view=people&plan=codex.responses',
    '/admin?view=timeline&person=member',
    // The catalog shows one list at a time: by origin, one capability, one origin's operations, or what a filter matches.
    '/admin?view=catalog&by=source&capability=responses', '/admin?view=catalog&capability=responses&source=chatgpt', '/admin?view=catalog&source=chatgpt&q=files',
    '/admin?view=catalog&capability=responses&state=failed', '/admin?view=catalog&capability=responses&op=codex.responses', '/admin?view=catalog&source=absent', '/admin?view=catalog&by=capability',
    // An unknown page is no destination at all.
    '/admin?view=absent']) expect(consoleReturnTarget(target)).toBeNull();
  for (const target of ['/admin?view=usage&range=30d&person=member&plan=codex.responses', '/admin?view=timeline&subject=user%3Amember&window=30d', '/admin?view=people&tab=defaults',
    '/admin?view=catalog&capability=responses&coverage=all', '/admin?view=catalog&source=chatgpt&op=codex.responses', '/admin?view=catalog&q=files&op=codex.responses']) expect(consoleReturnTarget(target)).toBe(target);
});

// A form's result returns to the page it came from only when that page shows the result's own object.
// Wrong: showing a result on another person's or key's page, on a task the result does not name,
// in the member area, or outside the console.
it('returns a form result only to a console page of its own object', () => {
  const now = new Date('2026-06-24T12:00:00.000Z');
  const key = { person: 'member', key: 'k1' };
  const listed = '/admin?view=people&person=member&key=k1&q=desk&page=2';
  expect(consoleResultPage(listed, 'people', key, now)).toBe(listed);
  for (const forged of [undefined, '', 'https://evil.test/admin?view=people&person=member&key=k1', '//evil.test/admin?view=people&person=member&key=k1',
    '/admin?view=people&person=member&key=k2', '/admin?view=people&person=other&key=k1', '/admin?view=people&person=member',
    '/admin?view=people&person=member&task=configure-client&key=k1', '/admin?view=credentials&credential=chatgpt%3Ak1',
    '/admin?area=me&view=keys&key=k1', '/admin/ui/keys/k1/revoke?view=people&person=member&key=k1']) {
    expect(consoleResultPage(forged, 'people', key, now), String(forged)).toBe('/admin?view=people&person=member&key=k1');
  }
  // A result that names its task keeps it; a page without object fields takes any of its own locations.
  const task = '/admin?view=people&person=member&task=configure-client&key=k1';
  expect(consoleResultPage(task, 'people', { ...key, task: 'configure-client' }, now)).toBe(task);
  expect(consoleResultPage('/admin?view=catalog&q=files', 'catalog', {}, now)).toBe('/admin?view=catalog&q=files');
  expect(consoleResultPage('/admin?view=people', 'catalog', {}, now)).toBe('/admin?view=catalog');
  // A page tab is part of the object: a result returns to the tab that holds its region, with the
  // list context, and opens that tab when the form came from another one.
  const access = { person: 'member', section: 'access' } as const;
  expect(consoleResultPage('/admin?view=people&person=member&section=access&q=me', 'people', access, now)).toBe('/admin?view=people&person=member&section=access&q=me');
  for (const other of ['/admin?view=people&person=member', '/admin?view=people&person=member&section=keys', '/admin?view=people&person=other&section=access']) {
    expect(consoleResultPage(other, 'people', access, now), other).toBe('/admin?view=people&person=member&section=access');
  }
  const usage = { credential: 'chatgpt:team', section: 'usage' } as const;
  expect(consoleResultPage('/admin?view=credentials&credential=chatgpt%3Ateam&section=usage', 'credentials', usage, now)).toBe('/admin?view=credentials&credential=chatgpt%3Ateam&section=usage');
  expect(consoleResultPage('/admin?view=credentials&credential=chatgpt%3Ateam&section=usage', 'credentials', { credential: 'chatgpt:team' }, now)).toBe('/admin?view=credentials&credential=chatgpt%3Ateam');
});
