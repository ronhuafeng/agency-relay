import { writeFileSync } from 'node:fs';
import { test, expect, expectLayout, LAYOUT_ROUTES, LAYOUT_WIDTHS, layoutColorScheme, REVIEW_WIDTHS, reopenRestoredConsolePage } from './fixtures';

const TASK_ROUTES = ['routes', 'credentials', 'credential-detail', 'credits', 'control-audit', 'setup', 'setup-key'] as const;

for (const width of LAYOUT_WIDTHS) {
  test.describe(`admin task layouts ${width}px`, () => {
    const colorScheme = layoutColorScheme(width);
    test.use({ viewport: { width, height: 900 }, colorScheme });
    test('display-only task surfaces reflow and keep full facts reachable', async ({ page, worker }, testInfo) => {
      worker.seedAdminLayouts();
      const reports: unknown[] = [];
      for (const view of TASK_ROUTES) {
        await page.goto(LAYOUT_ROUTES.admin[view]);
        await expect(page.locator('[data-one-time-key],[data-created-token],[data-authorizing]')).toHaveCount(0);
        const measurement = await expectLayout(page, page.locator('main'), view);
        reports.push({ view, role: 'admin', scale: 1, colorScheme, browser: testInfo.project.name, ...measurement });
        if (view === 'routes') {
          const paths = await page.locator('main :is([data-route-path],[data-route-upstream-path],dd > [data-route-alias])').evaluateAll(elements => elements.filter(element => element.checkVisibility()).map(element => element.getBoundingClientRect().width));
          expect(paths.every(path => path >= Math.min(width - 48, 120))).toBe(true);
          const route = page.locator('[data-route-id="codex.responses"]');
          // Wide enhanced layouts show the selected route beside the list instead of a per-row popover.
          const facts = width >= 1200 ? page.getByRole('complementary', {name:'所选路由详情'}).first() : route;
          if (width >= 1200) await route.getByRole('button', {name:'查看 POST /backend-api/codex/responses 的详情', exact:true}).click();
          else await route.getByRole('button', {name:'请求与授权详情',exact:true}).click();
          await expect(facts.getByText('最近失败', { exact: true })).toBeVisible();
          await expect(facts.getByText('需要的授权', { exact: true })).toBeVisible();
          await page.keyboard.press('Escape');
        }
        if (view === 'control-audit') {
          const records = page.getByRole('table', {name:'管理操作记录', exact:true}).locator('tbody tr');
          await expect(records).toHaveCount(100);
          await expect(page.getByText(/未显示全部记录/)).toBeVisible();
          await records.first().getByRole('button', {name:'操作详情',exact:true}).click();
          await expect(records.first().getByText('对象标识')).toBeVisible();
          await page.keyboard.press('Escape');
        }
        if (view === 'credits') {
          const form = page.locator('form[action="/admin/ui/credit-defaults"]');
          await expect(form.getByRole('button', {name:'保存额度',exact:true})).toHaveCount(1);

        }
        if (view === 'setup-key') {
          await expect(page.locator('[data-setup-selected-key="member-key"]').getByText('~/.codex/config.toml', { exact: true })).toBeVisible();
        }
        if ((REVIEW_WIDTHS as readonly number[]).includes(width)) {
          // Capture only fixture metadata and invalid display prefixes, never a write result.
          await page.evaluate(() => scrollTo(0,0));
          const name = `safe-admin-${view}-${width}-${colorScheme}.png`;
          const path = testInfo.outputPath(name);
          await page.screenshot({ path, animations: 'disabled', fullPage: view !== 'routes' && view !== 'control-audit' && view !== 'credentials' });
          await testInfo.attach(name,{ path, contentType:'image/png' });
        }
      }
      const path = testInfo.outputPath('admin-layout-geometry.json');
      writeFileSync(path,JSON.stringify(reports,null,2));
      await testInfo.attach('safe display geometry',{path,contentType:'application/json'});
    });
  });
}

test('desktop route inspection follows the selected path and filter using local read-only facts', async ({page,worker}) => {
  worker.seedAdminLayouts();
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/admin?view=routes');
  const host=page.locator('[data-route-upstream="chatgpt"]');
  const inspector=host.getByRole('complementary',{name:'所选路由详情'});
  await expect(inspector).toBeVisible();
  const row=host.locator('[data-route-id="codex.responses_websocket"]');
  const inspect = row.getByRole('button', {name:'查看 WebSocket /backend-api/codex/responses 的详情', exact:true});
  await inspect.press('Enter');
  await expect(inspect).toHaveAttribute('aria-pressed','true');
  await expect(inspector).toContainText('WebSocket /backend-api/codex/responses');
  await expect(inspector).toContainText('surface:codex');
  const remote = host.locator('[data-route-id="codex.remote_socket"]');
  await remote.getByRole('button', {name:/^查看 .+ 的详情$/}).click();
  await expect(inspector).toBeInViewport();
  await expect(inspector).toContainText('WebSocket /backend-api/wham/remote/control/server');
  await expect(inspector.locator('[data-route-personal-only]')).toBeVisible();
  await host.getByRole('searchbox').fill('/models');
  await expect(inspector).toHaveAttribute('data-inspected-route','codex.models');
  await host.getByRole('searchbox').fill('zero_matching_path');
  await expect(inspector).toHaveCount(0);
  await host.getByRole('searchbox').fill('');
  await page.setViewportSize({width:390,height:844});
  await expect(inspector).toBeHidden();
  await row.getByRole('button',{name:'请求与授权详情'}).click();
  await expect(row.locator('aside:popover-open')).toContainText('WebSocket /backend-api/codex/responses');
  expect(worker.requests.every(request => request.method === 'GET' && !request.path.startsWith('/backend-api/'))).toBe(true);
});

test('route filtering, exact provider selection and Back retain context', async ({ page, worker }) => {
  worker.seedAdminLayouts();
  await page.goto('/admin?view=routes');
  const host = page.locator('[data-route-upstream="chatgpt"]');
  await expect(host.locator('[data-visible-row-filter-ready=true]')).toBeAttached();
  await host.getByRole('searchbox').fill('最近失败');
  await expect(host.locator('[data-route-id="codex.models"]')).toBeHidden();
  await host.getByRole('searchbox').fill('/backend-api/codex/responses');
  await expect(host.locator('[data-route-id="codex.responses"]')).toBeVisible();
  await expect(host.locator('[data-route-id="codex.models"]')).toBeHidden();
  const websocket = host.locator('[data-route-id="codex.responses_websocket"]');
  await websocket.getByRole('button', {name:'查看 WebSocket /backend-api/codex/responses 的详情', exact:true}).press('Enter');
  const routeDetail = host.getByRole('complementary', {name:'所选路由详情'});
  await expect(routeDetail).toContainText('WebSocket /backend-api/codex/responses');
  await expect(routeDetail).toContainText('api.trustedtunnel.app');
  await page.keyboard.press('Escape');
  await page.goto('/admin?view=credentials');
  await page.locator('[data-credential-key="grok:fixture-grok"] a').click();
  await expect(page.locator('[data-credential-detail="grok:fixture-grok"] h2').first()).toContainText('Synthetic Grok shared identifier');
  await expect(page).toHaveURL(/credential=grok%3Afixture-grok/);
  await page.goBack();
  await expect(page.locator('#credentials-list')).toBeVisible();
  // Back restores the list asynchronously; the row's own link, not its detail links, takes focus.
  await expect(page.locator('[data-credential-key="grok:fixture-grok"]').getByRole('link', { name: 'Synthetic Grok shared' })).toBeFocused();
});

test('quota cancellation preserves the draft until native document departure and never writes', async ({ page, worker }) => {
  await page.goto('/admin?view=credit-policy');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  const quota = page.locator('[data-quota-default="codex"]');
  await quota.getByRole('spinbutton').fill('123');
  await page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button', { name:'保存额度', exact:true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name:'取消' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button', { name:'保存额度', exact:true })).toBeFocused();
  expect(worker.requests.filter(request => request.method === 'POST').length).toBe(0);
  await expect(quota.getByRole('spinbutton')).toHaveValue('123');
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]').getByText('有未保存的修改')).toBeVisible();
  const saved = String(worker.quotaDefault('codex'));
  const target = page.url();
  await page.getByRole('navigation', { name:'控制台页面' }).getByRole('link', { name:'管理记录', exact:true }).click();
  await page.waitForURL(/view=control-audit/, {waitUntil:'load'});
  await expect(page.locator('[data-view-role="control-audit"]')).toBeVisible();
  await page.goBack({waitUntil:'load'});
  await reopenRestoredConsolePage(page, target);
  await expect(quota.getByRole('spinbutton')).toHaveValue(saved);
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]').getByText('有未保存的修改')).toBeHidden();
  expect(worker.requests.filter(request => request.method === 'POST')).toHaveLength(0);
});

for(const script of [true,false]) test.describe(`administrator local configuration with script=${script}`,()=>{
  test.use({script,viewport:{width:390,height:900}});
  test('existing-key configuration remains with exact selection and retains inventory context',async({page,worker})=>{
    await page.goto('/admin?view=setup&person=member&key=member-key&q=member&page=2');
    await page.getByRole('button',{name:'已有密钥',exact:true}).click();
    await expect(page.locator('[data-sync-configuration="local-only"]')).toBeVisible();
    const current=new URL(page.url());
    expect(current.searchParams.get('view')).toBe('setup');
    expect(current.searchParams.get('task')).toBe(script ? null : 'sync-configuration');
    expect(current.searchParams.get('q')).toBe('member');
    expect(current.searchParams.get('page')).toBe('2');
    expect(current.searchParams.get('person')).toBe('member');
    expect(current.searchParams.get('key')).toBe('member-key');
    await expect(page.locator('[data-setup-selected-key="member-key"]')).toBeVisible();
    await expect(page.getByRole('searchbox',{name:'搜索账号或密钥'})).toHaveValue('member');
    const form=page.locator('[data-local-config-sync]');
    await expect(form).toBeVisible();
    if(!script) await expect(form.getByLabel('已有密钥')).toBeDisabled();
    expect(await form.getAttribute('method')).toBeNull();
    expect(await form.getAttribute('action')).toBeNull();
    expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
  });
});

test.describe('native narrow administrator details', () => {
  test.use({ script:false, viewport:{width:390,height:900}, colorScheme:'light' });
  test('disclosures and exact parent links work without scripting', async ({ page, worker }) => {
    worker.seedAdminLayouts();
    await page.goto('/admin?view=routes');
    for (const filter of await page.getByRole('searchbox').all()) await expect(filter).toBeDisabled();
    // Without tabs, every upstream's routes stay on the page.
    expect(await page.locator('[data-route-upstream]').count()).toBeGreaterThan(1);
    for (const group of await page.locator('[data-route-upstream]').all()) await expect(group).toBeVisible();
    const route=page.locator('[data-route-id="codex.responses"]');
    await route.getByRole('button', {name:'请求与授权详情',exact:true}).click();
    await expect(route.getByText('ChatGPT',{exact:true})).toBeVisible();
    await page.goto('/admin?view=credentials&credential=grok%3Afixture-grok');
    await page.getByRole('navigation',{name:'位置',exact:true}).getByRole('link',{name:'上游连接',exact:true}).click();
    await expect(page.locator('[data-credential-key="grok:fixture-grok"]')).toBeVisible();
    await page.goto('/admin?view=setup&person=member&key=member-key');
    await expect(page.locator('[data-setup-selected-key="member-key"]').getByText('~/.codex/config.toml',{exact:true})).toBeVisible();
    await page.getByRole('link',{name:'收起密钥配置',exact:true}).click();
    await page.locator('#setup-list>summary').click();
    await expect(page.locator('[data-setup-key-id="member-key"]')).toBeVisible();
  });
});

test.describe('enlarged administrator workspace', () => {
  test.use({ viewport:{width:1440,height:1000},colorScheme:'dark' });
  test('200 percent CSS magnification preserves tasks and keyboard disclosure',async ({ page,worker },testInfo) => {
    worker.seedAdminLayouts();
    await page.goto('/admin?view=routes');
    await expect(page.getByRole('tab', {name:'ChatGPT',exact:true})).toHaveAttribute('aria-selected','true');
    // CSS zoom tests 2x layout magnification. This is not browser-chrome or device zoom evidence.
    await page.evaluate(() => { document.documentElement.style.zoom='2'; });
    const route=page.locator('[data-route-id="codex.responses"]');
    const summary=route.getByRole('button', {name:'查看 POST /backend-api/codex/responses 的详情',exact:true});
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('complementary', {name:'所选路由详情'}).first().getByText('需要的授权',{exact:true})).toBeVisible();
    const safe=await page.locator('main').evaluate(main => [...main.querySelectorAll('button[popovertarget]')].filter(element=>element.checkVisibility()).every(element=>element.getBoundingClientRect().right <= innerWidth + 1));
    expect(safe).toBe(true);
    await expect(page.locator('[data-one-time-key],[data-created-token],[data-authorizing]')).toHaveCount(0);
    const path=testInfo.outputPath('safe-routes-200-percent-css-zoom-dark.png');
    await page.screenshot({path,animations:'disabled'});
    await testInfo.attach('200 percent CSS zoom, not browser-chrome zoom',{path,contentType:'image/png'});
  });
});

test('one quota save commits all three confirmed values in the enhanced workspace', async ({ page, worker }) => {
  await page.goto('/admin?view=credit-policy');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  const quota=page.locator('[data-quota-default="codex"]');
  await quota.getByRole('spinbutton').fill('123');
  await page.locator('[data-quota-default="grok"]').getByRole('spinbutton').fill('456');
  await page.locator('[data-quota-default="xai"]').getByRole('spinbutton').fill('0');
  await page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button',{name:'保存额度',exact:true}).click();
  const review = page.getByRole('alertdialog');
  await expect(review.getByText('本次保存的三项月额度')).toBeVisible();
  await expect(review.getByRole('listitem')).toHaveCount(3);
  for (const [name,value] of [['Codex','123'],['Grok','456'],['xAI API','0']]) {
    await expect(review.getByRole('listitem').filter({hasText:name})).toContainText('→ '+value+' credits / 月');
  }
  await review.getByRole('button',{name:'保存额度',exact:true}).click();
  await expect(page.locator('[data-mutation-flash="credit_default"]')).toContainText('123 credits');
  await expect(quota.getByRole('spinbutton')).toHaveValue('123');
  await expect(page).toHaveURL(/\/admin\?view=credit-policy/);
  expect(['codex','grok','xai'].map(surface => worker.quotaDefault(surface))).toEqual([123,456,0]);
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path==='/admin/ui/credit-defaults')).toHaveLength(1);
});

test('stale organization quota form rejects every change and offers a fresh read', async ({page,worker}) => {
  await page.goto('/admin?view=credit-policy');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  const initial = ['codex','grok','xai'].map(surface => worker.quotaDefault(surface));
  await page.locator('[data-quota-default="codex"]').getByRole('spinbutton').fill('321');
  worker.setQuotaDefault('grok',333);
  await page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button',{name:'保存额度',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'保存额度',exact:true}).click();
  await expect(page.locator('[data-dashboard-notice]')).toHaveAttribute('data-error-code', 'credit_defaults_changed');
  expect(['codex','grok','xai'].map(surface=>worker.quotaDefault(surface))).toEqual([initial[0],333,initial[2]]);
  await page.getByRole('link',{name:'查看当前组织额度',exact:true}).click();
  await expect(page.locator('[data-quota-default="grok"]').getByRole('spinbutton')).toHaveValue('333');
  await expect(page.locator('[data-quota-default="codex"]').getByRole('spinbutton')).toHaveValue(String(initial[0]));
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path==='/admin/ui/credit-defaults')).toHaveLength(1);
});

test('quota confirmed write survives a failed page read and recovers without replay', async ({page,worker})=>{
  await page.goto('/admin?view=credit-policy');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  worker.failRead('organization-quota'); // The bulk command commits before the following layout read.
  const quota=page.locator('[data-quota-default="codex"]');
  await quota.getByRole('spinbutton').fill('126');
  await page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button',{name:'保存额度',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'保存额度',exact:true}).click();
  await expect(page.locator('[data-mutation-flash="credit_default"]')).toContainText('126 credits');
  await expect(page.locator('[data-dashboard-unavailable]')).toBeVisible();
  expect(worker.quotaDefault('codex')).toBe(126);
  await expect(page.locator('[data-dashboard-notice]')).not.toContainText('尚未确认');
  expect(worker.readFailures('organization-quota')).toBeGreaterThan(0);
  worker.restoreRead('organization-quota');
  await page.getByRole('link',{name:'重试',exact:true}).click();
  await expect(page.locator('[data-quota-default="codex"]').getByRole('spinbutton')).toHaveValue('126');
  expect(worker.requests.filter(request=>request.method==='POST').length).toBe(1);
});

test('quota pending actions and stop-waiting reconcile the committed value once', async ({page,worker})=>{
  await page.goto('/admin?view=credit-policy');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  const hold=worker.hold({method:'POST',path:'/admin/ui/credit-defaults'});
  const quota=page.locator('[data-quota-default="codex"]');
  await quota.getByRole('spinbutton').fill('127');
  await page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button',{name:'保存额度',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'保存额度',exact:true}).click();
  await hold.entered;
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]')).toHaveAttribute('aria-busy','true');
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button',{name:'保存额度',exact:true})).toBeDisabled();
  expect(worker.quotaDefault('codex')).toBe(127);
  await page.getByRole('button',{name:'停止等待'}).click();
  await expect(page.locator('[data-dashboard-notice]')).toContainText('尚未确认');
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]').getByRole('button',{name:'保存额度',exact:true})).toBeDisabled();
  hold.release();
  await page.getByRole('link',{name:'查看当前状态'}).click();
  await expect(page.locator('[data-quota-default="codex"]').getByRole('spinbutton')).toHaveValue('127');
  expect(worker.requests.filter(request=>request.method==='POST').length).toBe(1);
});

test('account rows stay inside their collection, beside the selected account when space permits', async ({page}) => {
  await page.goto('/admin?view=people&person=member');
  const rows = page.locator('.people-table tr[data-user-id]');
  const access = page.locator('.people-table td[data-label=密钥授权]').first();
  await expect(rows.first()).toBeVisible();
  for (const width of [390,565,624,1000,1280]) {
    await page.setViewportSize({width,height:900});
    const clipped = await rows.evaluateAll(list => list.filter(row => {
      const container = row.closest('table')!.parentElement!.getBoundingClientRect();
      return [...row.querySelectorAll('.person-link,.person-state')].some(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.right > container.right + 1 || bounds.left < container.left - 1;
      });
    }).length);
    expect(clipped, String(width)).toBe(0);
  }
  const list = page.locator('#people-list'), detail = page.locator('#person-detail');
  await page.setViewportSize({width:1280,height:900});
  let [listBox, detailBox] = [await list.boundingBox(), await detail.boundingBox()];
  expect(detailBox!.x).toBeGreaterThanOrEqual(listBox!.x + listBox!.width);
  expect(detailBox!.y).toBeLessThan(listBox!.y + listBox!.height);
  await expect(access).toBeHidden();
  await page.setViewportSize({width:390,height:900});
  [listBox, detailBox] = [await list.boundingBox(), await detail.boundingBox()];
  expect(detailBox!.y).toBeGreaterThanOrEqual(listBox!.y + listBox!.height);
  await expect(access).toBeVisible();
});

test('management help fits the header and keeps the close action visible on a phone', async ({page}) => {
  await page.setViewportSize({width:390,height:820});
  await page.goto('/admin?view=control-audit');
  const trigger = page.getByRole('button', {name:'记录范围',exact:true});
  expect(await trigger.evaluate(button => button.getBoundingClientRect().bottom <= button.closest('th')!.getBoundingClientRect().bottom + 1)).toBe(true);
  await trigger.click();
  const panel = page.locator(':popover-open');
  await expect(panel.getByRole('button',{name:/关闭/})).toBeInViewport();
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
});
