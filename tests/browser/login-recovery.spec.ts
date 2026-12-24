import { test, expect, expectNoPageOverflow } from './fixtures';
import type { Locator, Page } from '@playwright/test';

test('the public login keeps its one action in view on desktop and phone', async ({page, context}) => {
  await context.clearCookies();
  for (const viewport of [{width:1440, height:900}, {width:390, height:844}, {width:320, height:568}]) {
    await page.setViewportSize(viewport);
    await page.goto('/login');
    await expect(page.getByRole('button', {name:'使用飞书继续', exact:true})).toBeInViewport({ratio:1});
    await expect(page.locator('[data-login-handoff]')).toBeInViewport({ratio:1});
    await expectNoPageOverflow(page);
  }
});

async function tabTo(page:Page, target:Locator) {
  const count = await page.locator('a[href], button, input, select, textarea, [tabindex]').count();
  for (let step = 0; step <= count; step++) {
    await page.keyboard.press('Tab');
    if (await target.evaluate(el => el === document.activeElement)) break;
  }
  await expect(target).toBeFocused();
}

test.describe('public sign-in without JavaScript', () => {
  test.use({script:false, viewport:{width:390, height:844}});
  test('keyboard users can submit the native Feishu form', async ({page, context, worker}) => {
    await context.clearCookies();
    worker.loginAs('member');
    await page.goto('/login');
    await tabTo(page, page.getByRole('button', {name:'使用飞书继续', exact:true}));
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-member-view="home"]')).toBeVisible();
    expect(worker.requests.filter(request => request.method === 'POST').map(request => request.path)).toEqual(['/login']);
  });
});

for (const identity of ['member', 'admin'] as const) {
  test.describe(`${identity} login return`, () => {
    test.use({identity});
    test('expired session retains exact target through Agency Relay login and mocked IdP callback', async ({page, worker}) => {
      worker.expireSessions(); worker.loginAs(identity);
      const target = identity === 'member' ? '/admin?area=me&view=keys&key=member-key#content' : '/admin?view=people&person=other&section=keys#person-detail';
      await page.goto(target);
      await expect.poll(() => page.evaluate(() => location.pathname === '/login')).toBe(true);
      await page.getByRole('button', {name: '使用飞书继续'}).click({noWaitAfter: true});
      const selected = identity === 'member' ? '[data-key-detail="member-key"]' : '[data-person-detail]';
      await expect(page.locator(selected)).toBeVisible();
      expect(await page.evaluate(expected => {
        const desired = new URL(expected, location.origin);
        return location.pathname === desired.pathname && location.hash === desired.hash
          && [...desired.searchParams].every(([key,value]) => new URL(location.href).searchParams.get(key) === value);
      }, target)).toBe(true);
      expect(worker.requests.filter(request => request.path === '/login' && request.method === 'POST').length).toBe(1);
    });
  });
}

test.describe('personal and delegated usage login return', () => {
  test.use({identity:'member'});
  for (const context of ['personal','delegated'] as const) test(`expired ${context} range returns to the same authorized HTML owner`, async ({page,worker}) => {
    const service = context === 'delegated' ? await worker.seedDelegatedService() : null;
    worker.seedUsageTrends(service ?? 'member');
    worker.expireSessions(); worker.loginAs('member');
    const target = `${service ? `/me/service-accounts/${service}?view=usage` : '/admin?area=me&view=usage'}&range=30d#content`;
    await page.goto(target);
    await expect.poll(() => page.evaluate(() => location.pathname === '/login')).toBe(true);
    await page.getByRole('button',{name:'使用飞书继续'}).click({noWaitAfter:true});
    await expect(page.locator('[data-member-view=usage]')).toBeVisible();
    await expect(page).toHaveURL(new URL(target,page.url()).href);
    await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label','2026-05-26 至 2026-06-24 UTC');
    if (service) await expect(page.locator('[data-service-id]')).toHaveAttribute('data-service-id',service);
    else await expect(page.locator('[data-service-id]')).toHaveCount(0);
    await page.getByRole('button', {name:'账号菜单',exact:true}).click();
    await expect(page.getByRole('menu').getByText('member@example.test', {exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    expect(worker.requests.filter(request => request.path === '/login' && request.method === 'POST').length).toBe(1);
  });
});

for (const identity of ['admin', 'member'] as const) test.describe(`${identity} task-section login recovery`, () => {
  test.use({identity});
  test('foreground session expiry preserves the exact task object, query and section', async ({page,worker}) => {
    const service = identity === 'member' ? await worker.seedDelegatedService() : null;
    if (service) worker.seedSetupOverlap(service);
    const key = service ? `${service}-setup-new` : null;
    const target = service
      ? `/me/service-accounts/${service}?view=keys&key=${key}#content`
      : '/admin?view=people&person=other&q=other#person-detail';
    await page.goto(service ? target : target.split('#')[0]);
    await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
    if (!service) await page.goto(target);
    await expect(page).toHaveURL(new URL(target,page.url()).href);
    worker.expireSessions(); worker.loginAs(identity);
    // Controlled foreground-handler trigger, not an OS-resume or BFCache claim.
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    const recovery=page.locator('[data-console-recovery]');
    await expect(recovery).toBeVisible();
    await expect(recovery.getByRole('link',{name:'重新登录',exact:true})).toHaveAttribute('href',`/login?${new URLSearchParams({return:target})}`);
    expect(await page.locator('[data-slot=sidebar-wrapper],[data-console-email],[data-ui-props]').count()).toBe(0);
    await recovery.getByRole('link',{name:'重新登录',exact:true}).click();
    await page.getByRole('button',{name:'使用飞书继续'}).click({noWaitAfter:true});
    await expect(page).toHaveURL(new URL(target,page.url()).href);
    if(service) {
      await expect(page.locator('[data-service-id]')).toHaveAttribute('data-service-id',service);
      const visibleDetail=page.locator('[data-key-detail]:visible');
      await expect(visibleDetail).toHaveCount(1);
      await expect(visibleDetail).toHaveAttribute('data-key-detail',key!);
    } else {
      await expect(page.locator('[data-person-detail]')).toHaveAttribute('data-person-detail','other');
      await expect(page.locator('#person-detail')).toBeVisible();
    }
    expect(worker.requests.filter(request=>request.method==='POST').map(request=>request.path)).toEqual(['/login']);
  });
});

test('callback recovery identifies who can resolve the failure and preserves the return target', async ({page, context}) => {
  await context.clearCookies();
  await page.goto('/login/callback');
  await expect(page.getByRole('heading', {name:'登录未完成'})).toBeVisible();
  await expect(page.getByRole('alert')).toHaveAttribute('data-error-code', 'restart');
  await expect(page.getByRole('button', {name:'使用飞书继续'})).toBeVisible();

  const target = '/admin?area=me&view=usage';
  await page.goto('/login?' + new URLSearchParams({error:'user_inactive', return:target}));
  await expect(page.getByRole('heading', {name:'需要管理员处理'})).toBeVisible();
  await expect(page.getByRole('alert')).toHaveAttribute('data-error-code', 'user_inactive');
  await expect(page.getByRole('button', {name:'处理后重新登录'})).toBeVisible();
  await expect(page.locator('form')).toHaveAttribute('action', '/login?' + new URLSearchParams({return:target}));

  await page.goto('/login?error=toString');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', {name:'使用飞书继续'})).toBeVisible();
});

test('logout confirmation links to the two personal access controls and can return without ending the session', async ({page, worker}) => {
  await page.goto('/logout');
  const confirmation = page.getByRole('main');
  await expect(confirmation.getByRole('link', {name:'密钥与客户端', exact:true})).toHaveAttribute('href', '/admin?area=me&view=keys');
  await expect(confirmation.getByRole('link', {name:'工具', exact:true})).toHaveAttribute('href', '/admin?area=me&view=integrations');
  await confirmation.getByRole('link', {name:'返回首页'}).click();
  await expect(page.locator('[data-member-view="home"]')).toBeVisible();
  expect(worker.requests.filter(r => r.method === 'POST' && r.path === '/logout')).toHaveLength(0);
});
