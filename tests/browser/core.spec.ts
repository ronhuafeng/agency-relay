import { consoleClientPath } from "../../src/console/app";
import { openNativeConfirmation, test, expect, authenticate, openMemberCreate, openKeyEditor, reopenRestoredConsolePage, acceptUnknownOutcomeRead, expectNoPageOverflow, REVIEW_WIDTHS } from "./fixtures";
import { ATTACKER_ORIGIN, ORIGIN } from "./worker";
import { request as apiRequest, type Page } from "@playwright/test";

async function ready(page: Page) {
  await expect(page.locator('#console-dialog-root')).toBeAttached();
  // This is a production enhancement outcome, not a test-only readiness hook.
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
}

async function noSecretPersistence(page: Page) {
  const safe = await page.evaluate(async () => {
    const containsSecret = (value: string) => /cfwd_[A-Za-z0-9_-]{20,}/.test(value);
    const stores = [localStorage, sessionStorage];
    return !stores.some((storage) => Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index)!) ?? "").some(containsSecret))
      && !containsSecret(JSON.stringify(history.state)) && !containsSecret(location.href)
      && (await caches.keys()).length === 0;
  });
  expect(safe, "Secrets must not persist in storage, history, URL or CacheStorage").toBe(true);
}

test('member console applies inline styles in a browser annotation overlay', async ({ page, context, worker }) => {
  await authenticate(context, worker, 'member');
  const response = await page.goto('/admin?area=me&view=home');
  expect(response?.status()).toBe(200);
  const pointerEvents = await page.evaluate(() => {
    const host = document.createElement('div');
    document.documentElement.appendChild(host);
    try {
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = '.overlay { pointer-events: none }';
      const layer = document.createElement('div');
      layer.className = 'overlay';
      shadow.append(style, layer);
      return getComputedStyle(layer).pointerEvents;
    } finally {
      host.remove();
    }
  });
  expect(pointerEvents).toBe('none');
});

test('real role projection, cookie, CSRF and own-object routes', async ({ page, context, worker }) => {
  const response = await page.goto('/admin?view=people');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-security-policy']).toContain("default-src 'none'");
  expect(response?.headers()['content-security-policy']).toMatch(/script-src 'nonce-/);
  expect(response?.headers()['cache-control']).toBe('no-store');
  await expect(page.getByRole('navigation', { name: '控制台页面' })).toBeVisible();
  await expect(page.locator('[data-user-id="other"]')).toContainText('other@example.test');
  const cookie = (await context.cookies()).find((item) => item.name === '__Host-agency-console');
  expect(Boolean(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax' && !cookie.domain.startsWith('.'))).toBe(true);

  await authenticate(context, worker, 'member');
  await page.goto('/admin?area=me&view=keys');
  await expect.poll(() => page.getByRole('heading', { name: '我的密钥', exact: true }).isVisible()).toBe(true);
  // Identifiers render in attributes as readily as in text, so inspect the serialized page.
  expect(await page.content()).not.toContain('other@example.test');
  expect(await page.content()).not.toContain('fixture-codex');
  await expect(page.getByRole('navigation', { name: '控制台页面' })).toHaveCount(0);
  const outcomes = await page.evaluate(async () => {
    const request = async (path: string, init?: RequestInit) => {
      const response = await fetch(path, { ...init, headers: { Accept: 'application/json' } }); const body = await response.json() as { error?: { code?: string } };
      return { status: response.status, code: body.error?.code };
    };
    const form = await fetch('/admin/ui/users/other/status', { method: 'POST', headers: { Accept: 'text/html' }, body: new URLSearchParams({ status: 'disabled', confirm: '1' }) });
    const outcome = new DOMParser().parseFromString(await form.text(), 'text/html').querySelector('[data-console-terminal-result]');
    return {
      admin: { status: form.status, next: outcome?.getAttribute('data-console-next') },
      foreign: await request('/me/keys/other-key/revoke', { method: 'POST' }),
      absent: await request('/me/keys/absent-key/revoke', { method: 'POST' })
    };
  });
  expect(outcomes.admin).toEqual({ status: 403, next: '/admin?area=me&view=keys' });
  expect(outcomes.foreign).toEqual(outcomes.absent);
  expect(outcomes.foreign.status).toBe(404);
  expect(worker.status('other')).toBe('active');
  // SameSite allows this same-site form to carry the target's host-only cookie,
  // while the actual foreign Origin is rejected.
  await page.goto(ATTACKER_ORIGIN);
  const attack = page.waitForResponse(response => response.url().endsWith('/me/keys/member-key/revoke'));
  await page.getByRole('button', { name: 'Attempt foreign-origin revoke' }).click();
  const rejectedAttack = await attack;
  expect(rejectedAttack.status()).toBe(403);
  expect((await rejectedAttack.json() as { error: { code: string } }).error.code).toBe('browser_write_rejected');
  expect(worker.requests.at(-1)).toMatchObject({ path: '/me/keys/member-key/revoke', cookiePresent: true, origin: ATTACKER_ORIGIN, fetchSite: 'same-site' });
  expect(worker.keyMetadata().find((key) => key.id === 'member-key')?.status).toBe('active');
  const own = await page.goto('/admin?area=me&view=credentials');
  expect(own?.status()).toBe(200);
  await expect(page.locator('[data-member-view="credentials"]')).toBeVisible();
  expect(await page.locator('body').textContent()).not.toContain('Synthetic Codex');
});

test('cookie-free API transport failures cannot carry browser-session authority into reports', async ({ page, worker }) => {
  await page.goto('/admin?view=people');
  expect(worker.requests.some(request => request.cookiePresent)).toBe(true);
  const probe = await apiRequest.newContext({ baseURL: ORIGIN, proxy: { server: worker.proxy }, ignoreHTTPSErrors: true });
  try {
    const fault = worker.hold({ method: 'POST', path: '/me/keys/member-key/revoke' });
    const result = probe.post('/me/keys/member-key/revoke', { maxRetries: 0 }).then(() => ({ failed: false, credentialInError: false }), error => ({
      failed: true,
      credentialInError: /__Host-agency-console=|(?:^|\n)\s*-?\s*(?:cookie|authorization):/i.test(String(error))
    }));
    await fault.entered; fault.disconnect();
    expect(await result).toEqual({ failed: true, credentialInError: false });
    expect(worker.requests.at(-1)).toMatchObject({ cookiePresent: false, authorizationPresent: false });
    expect(worker.keyMetadata().find(key => key.id === 'member-key')?.status).toBe('active');
  } finally { await probe.dispose(); }
});

for (const width of REVIEW_WIDTHS) {
  test.describe(`navigation at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });
    test('filtered list, detail, Back and confirmation cancellation preserve context', async ({ page, worker }) => {
      await page.goto('/admin?view=people');
      await ready(page);
      const search = page.getByRole('searchbox', { name: '查找账号' });
      await search.fill('person-');
      await search.press('Enter');
      await expect(page).toHaveURL(/q=person-/);
      const source = page.locator('[data-user-id="person-12"]').getByRole('link', { name: 'person-12@example.test', exact: true });
      await source.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => scrollY);
      await source.click();
      await expect(page.locator('[data-person-detail="person-12"]')).toBeVisible();
      const action = page.locator('form[data-action="user-status"] button[type=submit]');
      await action.click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: '停用账号', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(action).toBeFocused();
      expect(worker.status('person-12')).toBe('active');
      expect(worker.requests.filter((request) => request.method === 'POST')).toHaveLength(0);
      await page.goBack();
      await expect(search).toHaveValue('person-');
      // The runtime restores the position once it starts on the returned document.
      await expect.poll(async () => Math.abs(await page.evaluate(() => scrollY) - before)).toBeLessThan(40);
      await expectNoPageOverflow(page);
      // Back returns keyboard focus to the account link the reader left from.
      await expect(source).toBeFocused();
    });
  });
}

test('native navigation supersedes a pending document and serves distinct unavailable and login responses', async ({ page, worker }) => {
  await page.goto('/admin?view=people');
  await ready(page);
  const quotas = page.getByRole('navigation', {name:'控制台页面'}).getByRole('link', {name:'时间线',exact:true});
  await expect(quotas).toBeInViewport();
  const quotaTarget = await quotas.boundingBox();
  expect(quotaTarget).not.toBeNull();
  const originalUrl = page.url();
  const slow = worker.hold({ method: 'GET', path: '/admin', view: 'usage' });
  const firstRead = page.waitForRequest(request => request.isNavigationRequest()
    && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get('view') === 'usage');
  try {
    await page.getByRole('navigation', { name: '控制台页面' }).getByRole('link', { name: '用量报告', exact: true }).click({noWaitAfter:true});
    await slow.entered;
    const firstRequest = await firstRead;
    expect(page.url()).toBe(originalUrl);
    // Native navigation leaves the old document interactive before headers.
    // A locator click waits for that request; real mouse input must not.
    const nextRead = page.waitForRequest(request => request.isNavigationRequest()
      && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get('view') === 'timeline');
    await Promise.all([
      page.waitForEvent('load'),
      page.mouse.click(quotaTarget!.x + quotaTarget!.width / 2, quotaTarget!.y + quotaTarget!.height / 2)
    ]);
    expect((await nextRead).method()).toBe('GET');
    await page.waitForURL(/view=timeline/, {waitUntil:'load'});
    await expect.poll(() => firstRequest.failure()).not.toBeNull();
  } finally { slow.release(); }
  await expect(page).toHaveURL(/view=timeline/);
  await expect(page.locator('main[data-dashboard-view="timeline"]')).toBeVisible();

  worker.failRead('usage');
  const unavailableResponse = page.waitForResponse(response => response.request().isNavigationRequest()
    && new URL(response.url()).searchParams.get('view') === 'usage');
  await page.getByRole('navigation', { name: '控制台页面' }).getByRole('link', { name: '用量报告', exact: true }).click();
  expect((await unavailableResponse).status()).toBe(503);
  await expect(page.locator('[data-dashboard-unavailable]')).toBeVisible();
  await expect(page.locator('[data-dashboard-unavailable]').getByRole('link', { name: '重试' })).toBeVisible();
  await expect(page.locator('main[data-dashboard-view="timeline"],[data-trend-plan]')).toHaveCount(0);
  expect(worker.readFailures('usage')).toBeGreaterThan(0);
  worker.restoreRead('usage');
  worker.expireSessions();
  const usageLink = page.getByRole('navigation', { name: '控制台页面' }).getByRole('link', { name: '用量报告', exact: true });
  const target = new URL((await usageLink.getAttribute('href'))!, page.url());
  await usageLink.click();
  await expect(page).toHaveURL(`${ORIGIN}/login?${new URLSearchParams({return: target.pathname + target.search})}`);
  await expect(page.getByRole('button', {name:'使用飞书继续',exact:true})).toBeVisible();
  await expect(page.locator('[data-dashboard-view],[data-slot="sidebar"],[data-console-email]')).toHaveCount(0);
});

test('pending admin write, Back and stop waiting never replay the committed operation', async ({ page, worker }) => {
  await page.goto('/admin?view=people&person=other');
  await ready(page);
  // An in-document task step gives Back a same-document entry to try while the write is pending.
  await page.locator('[data-person-detail="other"]').getByRole('link', { name: '创建密钥', exact: true }).click();
  await expect(page).toHaveURL(/person=other&section=keys&task=give-access/);
  const held = worker.hold({ method: 'POST', path: '/admin/ui/users/other/status' });
  await page.locator('form[data-action="user-status"] button[type=submit]').click();
  await page.getByRole('alertdialog').getByRole('button', { name: '停用账号', exact: true }).click({ clickCount: 2 });
  await held.entered;
  expect(worker.status('other')).toBe('disabled');
  await page.goBack();
  await expect(page).toHaveURL(/person=other&section=keys&task=give-access/);
  await page.getByRole('button', { name: '停止等待' }).click();
  await expect(page.locator('[data-dashboard-notice]')).toContainText('操作结果尚未确认');
  await expect(page.locator('form[data-action="user-status"] button[type=submit]')).toBeDisabled();
  held.release();
  await page.getByRole('link', { name: '查看当前状态' }).click();
  await expect(page.locator('form[data-action="user-status"]')).toHaveAttribute('data-next-status', 'active');
  expect(worker.requests.filter((request) => request.path === '/admin/ui/users/other/status')).toHaveLength(1);
});

test('pending or unknown native Back can be dismissed or accepted without replaying the committed write', async ({page, worker}) => {
  await page.goto('/admin?view=timeline');
  await ready(page);
  const previous = page.url();
  await page.goto('/admin?view=people&person=other');
  await ready(page);
  const target = page.url();
  const held = worker.hold({method:'POST', path:'/admin/ui/users/other/status'});
  const backWithConfirmation = async (choice:'dismiss'|'accept'): Promise<void> => {
    const handled = test.step(`${choice}: receive and settle native confirmation`, async () => {
      const dialog = await page.waitForEvent('dialog', {timeout:5000});
      const type = dialog.type();
      await test.step(`${choice}: settle dialog`, () => dialog[choice](), {timeout:5000});
      expect(type).toBe('beforeunload');
    });
    const action = test.step(`${choice}: settle history action`, () => page.evaluate(() => history.back()), {timeout:5000});
    // Both branches have bounded observation. A stalled protocol call remains
    // owned by context teardown; step timeout is not browser cancellation.
    const settled = await Promise.allSettled([handled, action]);
    const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length) throw new AggregateError(failures, `${choice}: native Back confirmation failed`);
  };
  try {
    await page.locator('form[data-action="user-status"] button[type=submit]').click();
    await page.getByRole('alertdialog').getByRole('button', {name:'停用账号',exact:true}).click();
    await held.entered;
    expect(worker.status('other')).toBe('disabled');
    await expect(page.locator('main')).toHaveAttribute('data-mutation-pending','true');
    expect(await page.evaluate(() => navigator.userActivation.hasBeenActive)).toBe(true);
    await page.evaluate(() => {
      window.addEventListener('beforeunload', event => {
        const main = document.querySelector<HTMLElement>('main');
        (window as unknown as {pendingUnload?:object}).pendingUnload = {
          trusted:event.isTrusted, prevented:event.defaultPrevented,
          pending:main?.dataset.mutationPending === 'true', unknown:main?.dataset.consoleOutcome === 'unknown'
        };
      }, {once:true});
    });
    await test.step('dismiss native Back and retain unresolved operation', () => backWithConfirmation('dismiss'));
    const unload = await page.evaluate(() => (window as unknown as {pendingUnload?:object}).pendingUnload);
    expect([
      {trusted:true, prevented:true, pending:true, unknown:true},
      {trusted:true, prevented:true, pending:false, unknown:true}
    ]).toContainEqual(unload);
    await expect(page).toHaveURL(target);
    // WebKit can abort the fetch before beforeunload. Dismissing departure
    // cannot resurrect that transport; the honest state is blocked/unknown.
    const pending = await page.locator('main').getAttribute('data-mutation-pending') === 'true';
    await expect(page.locator('main')).toHaveAttribute('data-console-outcome','unknown');
    await expect(page.locator('form[data-action="user-status"] button[type=submit]')).toBeDisabled();
    if (pending) {
      await expect(page.locator('main')).not.toHaveAttribute('data-console-writes-blocked');
      await expect(page.locator('[data-dashboard-notice]')).toHaveAttribute('data-state','pending');
    } else {
      await expect(page.locator('main')).toHaveAttribute('data-mutation-pending','false');
      await expect(page.locator('main')).toHaveAttribute('data-console-writes-blocked');
      await expect(page.locator('[data-dashboard-notice]')).toContainText('操作结果尚未确认');
      await expect(page.getByRole('link', {name:'查看当前状态'})).toBeVisible();
    }
    await test.step('accept native Back', () => backWithConfirmation('accept'));
    await test.step('accepted Back reaches previous document', () => page.waitForURL(/view=timeline/, {waitUntil:'load', timeout:5000}));
    await expect.poll(() => page.evaluate(() => (window as unknown as {pageShowObserved?:boolean}).pageShowObserved === true)).toBe(true);
    if (await page.evaluate(() => (window as unknown as {restoredFromCache?:boolean}).restoredFromCache === true)) {
      await expect(page.locator('[data-console-recovery]')).toBeVisible();
      await expect(page.locator('[data-slot="sidebar-wrapper"],[data-ui-props]')).toHaveCount(0);
      const url = new URL(previous);
      await expect(page.getByRole('link', {name:'查看当前页面',exact:true})).toHaveAttribute('href',url.pathname + url.search);
    } else await expect(page.locator('main[data-dashboard-view="timeline"]')).toBeVisible();
  } finally { held.release(); }
  await test.step('Forward reads current authority without replay', async () => {
    await page.goForward({waitUntil:'load', timeout:5000});
    await reopenRestoredConsolePage(page, target);
  }, {timeout:10000});
  await expect(page).toHaveURL(target);
  await expect(page.locator('form[data-action="user-status"]')).toHaveAttribute('data-next-status', 'active');
  await expect(page.locator('main')).not.toHaveAttribute('data-console-outcome','unknown');
  expect(worker.requests.filter(request => request.path === '/admin/ui/users/other/status')).toHaveLength(1);
  expect(worker.status('other')).toBe('disabled');
});

test.describe('member secret lifecycle (no recordings)', () => {
  test.use({ identity: 'member' });
  test('creation and replacement results are one-time and never restored after leaving', async ({ page, worker }, testInfo) => {
    await page.goto('/admin?area=me&view=keys');
    await ready(page);
    await openMemberCreate(page);
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('Browser laptop');
    await page.getByRole('checkbox', { name: 'Codex', exact: true }).check();
    const created = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/me/keys'));
    await page.locator('[data-member-key-create]').getByRole('button', { name: '创建密钥' }).click();
    expect((await created).headers()['cache-control']).toBe('no-store');
    await expect.poll(() => page.locator('[data-one-time-key]').isVisible()).toBe(true);
    expect(await page.evaluate(() => Array.from(document.querySelectorAll('[data-created-token]')).some((element) => /^cfwd_[A-Za-z0-9_-]{20,}$/.test(element.textContent ?? '')))).toBe(true);
    expect(worker.countKeys()).toBe(2);
    await noSecretPersistence(page);
    const createdUrl = page.url();
    await page.getByRole('navigation', { name: '成员页面' }).getByRole('link', { name: '记录', exact: true }).click();
    await page.waitForURL(`${ORIGIN}/admin?area=me&view=timeline`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: '记录', exact: true, level: 1 })).toBeVisible();
    await page.goBack();
    await page.waitForURL(createdUrl, { waitUntil: 'load' });
    await expect.poll(() => page.getByRole('heading', { name: '我的密钥', exact: true }).isVisible()).toBe(true);
    await expect.poll(() => page.locator('[data-one-time-key]').count()).toBe(0);
    await expect.poll(() => page.locator('[data-created-token]').count()).toBe(0);
    const restored = await page.evaluate(() => (window as unknown as { restoredFromCache: boolean }).restoredFromCache);
    testInfo.annotations.push({ type: 'bfcache', description: restored ? 'Actual persisted pageshow observed' : 'Ordinary Back navigation only; no bfcache claim' });
    await noSecretPersistence(page);
    await ready(page);
    // The recovered URL selects the newly created key. Collapse it before
    // locally opening a different exact key for replacement.
    await expect(page.locator('[data-key-id="member-key"]')).toHaveCount(1);
    await expect(page.locator('[data-key-detail]:visible')).not.toHaveAttribute('data-key-detail','member-key');
    await page.locator('tr[data-key-id] a[data-member-key-toggle][aria-expanded=true]').first().click();
    await expect(page.locator('[data-member-key-row]:not([hidden])')).toHaveCount(0);
    await ready(page);
    await page.locator('[data-key-id="member-key"]').getByRole('link', {name:'管理密钥',exact:false}).click();
  await openKeyEditor(page, 'replace');
    await page.locator('[data-key-detail="member-key"]').getByRole('button', { name: '更换', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '更换', exact: true }).click();
    await expect.poll(() => page.locator('[data-one-time-key]').isVisible()).toBe(true);
    expect(await page.evaluate(() => document.querySelector('[data-one-time-key]')?.textContent?.includes('display_member') === true)).toBe(true);
    expect(worker.countKeys()).toBe(3);
    expect(worker.keyMetadata().filter((row) => row.family_id === 'family:member' && row.status === 'active')).toHaveLength(2);
    await noSecretPersistence(page);
    const replacementUrl = page.url();
    await page.getByRole('navigation', { name: '成员页面' }).getByRole('link', { name: '记录', exact: true }).click();
    await page.waitForURL(`${ORIGIN}/admin?area=me&view=timeline`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: '记录', exact: true, level: 1 })).toBeVisible();
    await page.goBack();
    await page.waitForURL(replacementUrl, { waitUntil: 'load' });
    await expect.poll(() => page.getByRole('heading', { name: '我的密钥', exact: true }).isVisible()).toBe(true);
    await expect.poll(() => page.locator('[data-created-token]').count()).toBe(0);
    expect(worker.countKeys()).toBe(3);
  });

  test('stop waiting reconciles a created key without automatic replay', async ({ page, worker }) => {
    await page.goto('/admin?area=me&view=keys'); await ready(page);
    const held = worker.hold({ method: 'POST', path: '/me/keys' });
    await openMemberCreate(page);
    await page.getByRole('textbox', { name: '名称', exact: true }).fill('Uncertain result');
    await page.getByRole('checkbox', { name: 'Codex', exact: true }).check();
    await page.locator('[data-member-key-create]').getByRole('button', { name: '创建密钥' }).click({ clickCount: 2 });
    await held.entered;
    await page.getByRole('button', { name: '停止等待' }).click();
    await expect(page.locator('[data-member-feedback]')).toContainText('操作结果尚未确认');
    await expect(page.locator('[data-member-key-create]').getByRole('button', { name: '创建密钥' })).toBeDisabled();
    held.release();
    await acceptUnknownOutcomeRead(page, page.getByRole('link', { name: '查看当前密钥' }));
    await expect(page.getByRole('table', { name: '我的密钥', exact: true })).toContainText('Uncertain result');
    await expect.poll(() => page.locator('[data-created-token]').count()).toBe(0);
    expect(worker.countKeys()).toBe(2);
    expect(worker.requests.filter((request) => request.method === 'POST' && request.path === '/me/keys')).toHaveLength(1);
  });
});

test.describe('native HTML without JavaScript', () => {
  test.use({ script: false });
  test('read a filtered person and submit a supported status change', async ({ page, worker }) => {
    await page.goto('/admin?view=people');
    await page.getByRole('searchbox', { name: '查找账号' }).fill('other@example.test');
    await page.getByRole('button', { name: '查找账号' }).click();
    await page.locator('[data-user-id="other"]').getByRole('link', { name: 'other@example.test', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'other@example.test', exact: true })).toBeVisible();
    const form = page.locator('[data-action="user-status"]');
    await openNativeConfirmation(form);
    await form.getByRole('checkbox').check();
    await form.locator('button[type=submit]').click();
    await expect(page.locator('form[data-action="user-status"]')).toHaveAttribute('data-next-status', 'active');
    await expect(page.locator('[data-mutation-flash]')).toBeVisible();
    expect(worker.status('other')).toBe('disabled');
    await page.getByRole('navigation',{name:'控制台页面'}).getByRole('link',{name:/^待处理/}).click();
    await expect(page).toHaveURL(/\/admin\?view=inbox/);
    await expect(page.locator('main[data-dashboard-view=inbox]')).toBeVisible();
    expect(worker.status('other')).toBe('disabled');
    expect(worker.requests.some((request) => request.path === consoleClientPath())).toBe(false);
  });
});


test.describe('native administrator issuance recovery',()=>{
  test.use({script:false,viewport:{width:390,height:900}});
  test('creation returns to the issued key without replay or secret recovery',async({page,worker})=>{
    await page.goto('/admin?view=people&person=member&section=keys&task=give-access');
    const form=page.locator('form[action="/admin/ui/keys"]');
    await form.getByRole('checkbox',{name:'Codex',exact:true}).check();
    await form.getByRole('combobox',{name:'Codex 上游连接',exact:true}).selectOption('fixture-codex');
    await form.getByRole('button',{name:'创建密钥',exact:true}).click();
    await expect.poll(()=>page.locator('[data-one-time-key]').isVisible()).toBe(true);
    const issued=worker.keyMetadata().find(row=>row.id!=='member-key')!;
    const writes=worker.requests.filter(r=>r.method!=='GET').length;
    await page.locator('[data-one-time-key]').getByRole('link',{name:'member@example.test',exact:true}).click();
    await expect(page).toHaveURL(new RegExp(`/admin\\?view=people&person=member&key=${issued.id}`));
    await expect.poll(()=>page.locator(`[data-key-detail="${issued.id}"]`).isVisible()).toBe(true);
    expect(await page.locator('[data-one-time-key]').count()).toBe(0);
    expect(worker.requests.filter(r=>r.method!=='GET').length).toBe(writes);
  });
  // The key page's client configuration task owns the administrator's replacement form.
  const REPLACE_TASK='/admin?view=people&person=member&key=member-key&task=configure-client';
  for(const invalid of ['2026-06-01T12:00','2028-01-01T12:00']) test(`rejected replacement expiry ${invalid} remains a correctable task`,async({page,worker})=>{
    await page.goto(REPLACE_TASK);
    const form=page.locator('form[action="/admin/ui/keys/member-key/replace"]');
    await form.getByLabel('到期时间（UTC，可选）').fill(invalid);
    await openNativeConfirmation(form);
    await form.getByRole('checkbox').check();
    const response=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/admin/ui/keys/member-key/replace'));
    await form.locator('button[type=submit]').click();
    const rejected=await response;
    expect(rejected.status()).toBe(400);
    expect(rejected.headers()['content-type']).toContain('text/html');
    await expect(page.getByRole('heading',{name:'密钥没有更换',exact:true})).toBeVisible();
    expect(worker.countKeys()).toBe(1);
    await form.getByLabel('到期时间（UTC，可选）').fill('2026-07-24T12:00');
    await openNativeConfirmation(form);
    await form.getByRole('checkbox').check();
    await form.locator('button[type=submit]').click();
    await expect.poll(()=>page.locator('[data-one-time-key]').isVisible()).toBe(true);
    expect(worker.countKeys()).toBe(2);
  });
  test('replacement applies the selected expiry and returns to metadata',async({page,worker})=>{
    await page.goto(REPLACE_TASK);
    const form=page.locator('form[action="/admin/ui/keys/member-key/replace"]');
    await form.getByLabel('到期时间（UTC，可选）').fill('2026-07-24T12:00');
    await openNativeConfirmation(form);
    await form.getByRole('checkbox').check();
    await form.locator('button[type=submit]').click();
    await expect.poll(()=>page.locator('[data-one-time-key]').isVisible()).toBe(true);
    const issued=worker.keyMetadata().find(row=>row.id!=='member-key')!;
    expect(issued.expires_at).toBe('2026-07-24T12:00:00.000Z');
    expect(issued.family_id).toBe('family:member');
    // The package element is visible before the previous-prefix caption is parsed.
    await page.waitForLoadState('domcontentloaded');
    expect(await page.locator('[data-one-time-key]').evaluate(node=>{
      const codes=Array.from(node.querySelectorAll(':scope > p code'));
      return codes.length===2 && codes[0].textContent!==codes[1].textContent && codes[1].textContent==='display_member';
    })).toBe(true);
    const writes=worker.requests.filter(r=>r.method!=='GET').length;
    await page.locator('[data-one-time-key]').getByRole('link',{name:'member@example.test',exact:true}).click();
    await expect.poll(()=>{const url=new URL(page.url());return url.pathname==='/admin' && url.searchParams.get('view') === 'people' && url.searchParams.get('person')==='member' && url.searchParams.get('section')==='keys';}).toBe(true);
    await expect.poll(()=>page.locator(`[data-key-id="${issued.id}"]`).isVisible()).toBe(true);
    expect(await page.locator('[data-one-time-key]').count()).toBe(0);
    expect(worker.requests.filter(r=>r.method!=='GET').length).toBe(writes);
  });
});
