import { writeFileSync } from 'node:fs';
import { test, expect, expectLayout, LAYOUT_ROUTES, LAYOUT_WIDTHS, layoutColorScheme, REVIEW_WIDTHS, reopenRestoredConsolePage } from './fixtures';

const TASK_ROUTES = ['inbox', 'catalog', 'catalog-source', 'credentials', 'credential-detail', 'credits', 'timeline', 'key-detail', 'configure-client'] as const;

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
        if (view === 'catalog') {
          // Every operation path stays readable at its own width, and an operation's facts open from its row.
          const paths = await page.locator('main [data-row="operation"] .technical').evaluateAll(elements => elements.filter(element => element.checkVisibility()).map(element => element.getBoundingClientRect().width));
          expect(paths.length).toBeGreaterThan(0);
          expect(paths.every(path => path >= Math.min(width - 48, 120))).toBe(true);
          await page.locator('[data-operation="codex.responses"]').getByRole('link').click();
          await expect(page.locator('[data-selected-operation="codex.responses"]')).toBeVisible();
          await expect(page.locator('[data-selected-operation="codex.responses"]')).toContainText('POST /backend-api/codex/responses');
          await expectLayout(page, page.locator('main'), 'catalog-selection');
        }
        if (view === 'catalog-source') {
          await expect(page.locator('tr[data-source="chatgpt"] [data-egress]')).toBeVisible();
        }
        if (view === 'timeline') {
          const records = page.getByRole('region', {name:'记录', exact:true}).locator('li.timeline-row');
          expect(await records.count()).toBeGreaterThan(0);
          await records.first().getByRole('link').click();
          await expect(page.locator('li.timeline-row[aria-current=true]')).toHaveCount(1);
          await expect(page.locator('.timeline-selection')).toBeVisible();
          await expectLayout(page, page.locator('main'), 'timeline-entry');
        }
        if (view === 'credits') {
          const form = page.locator('form[action="/admin/ui/credit-defaults"]');
          await expect(form.getByRole('button', {name:'保存额度',exact:true})).toHaveCount(1);
        }
        if (view === 'configure-client') {
          await expect(page.locator('[data-setup-selected-key="member-key"]').getByText('~/.codex/config.toml', { exact: true })).toBeVisible();
        }
        if ((REVIEW_WIDTHS as readonly number[]).includes(width)) {
          // Capture only fixture metadata and invalid display prefixes, never a write result.
          await page.evaluate(() => scrollTo(0,0));
          const name = `safe-admin-${view}-${width}-${colorScheme}.png`;
          const path = testInfo.outputPath(name);
          await page.screenshot({ path, animations: 'disabled', fullPage: view !== 'catalog' && view !== 'timeline' && view !== 'credentials' });
          await testInfo.attach(name,{ path, contentType:'image/png' });
        }
      }
      const path = testInfo.outputPath('admin-layout-geometry.json');
      writeFileSync(path,JSON.stringify(reports,null,2));
      await testInfo.attach('safe display geometry',{path,contentType:'application/json'});
    });
  });
}

test('catalog filter and operation selection are addressable reads that Back restores', async ({page,worker}) => {
  worker.seedAdminLayouts();
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/admin?view=catalog');
  const filter = page.getByRole('search', {name:'筛选操作'});
  await filter.getByRole('searchbox').fill('/models');
  await filter.getByRole('button', {name:'筛选', exact:true}).click();
  await expect(page).toHaveURL(/view=catalog&q=%2Fmodels/);
  // The server filters: a non-matching operation is absent from the document, not hidden.
  await expect(page.locator('[data-operation="codex.models"]')).toBeVisible();
  await expect(page.locator('[data-operation="codex.responses"]')).toHaveCount(0);
  await page.locator('[data-operation="codex.models"]').getByRole('link').click();
  const selection = page.locator('[data-selected-operation="codex.models"]');
  await expect(selection).toBeVisible();
  await expect(page.locator('[data-operation="codex.models"]')).toHaveAttribute('aria-current', 'true');
  expect(new URL(page.url()).searchParams.get('q')).toBe('/models');
  expect(new URL(page.url()).searchParams.get('op')).toBe('codex.models');
  await filter.getByRole('searchbox').fill('zero_matching_path');
  await filter.getByRole('button', {name:'筛选', exact:true}).click();
  await expect(page.locator('[data-empty="operations"]')).toBeVisible();
  await page.goBack();
  await expect(selection).toBeVisible();
  await expect(filter.getByRole('searchbox')).toHaveValue('/models');
  // A narrow screen still shows the selected operation's facts.
  await page.setViewportSize({width:390,height:844});
  await expect(selection).toBeInViewport({ratio:0.01});
  expect(worker.requests.every(request => request.method === 'GET' && !request.path.startsWith('/backend-api/'))).toBe(true);
});

test('cancelling an egress switch keeps focus on its control and writes nothing', async ({page, worker}) => {
  await page.goto('/admin?view=catalog&by=source');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  const egress = page.locator('tr[data-source="chatgpt"] [data-egress]');
  const before = await egress.getAttribute('data-egress');
  const change = page.locator('tr[data-source="chatgpt"] form[data-action="egress-change"]').getByRole('button');
  await change.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', {name:'取消'})).toBeFocused();
  await dialog.getByRole('button', {name:'取消'}).click();
  await expect(dialog).toHaveCount(0);
  await expect(change).toBeFocused();
  await expect(egress).toHaveAttribute('data-egress', before!);
  expect(worker.requests.filter(request => request.method !== 'GET')).toHaveLength(0);
});

test('connection detail Back restores the list and focuses the row it left', async ({ page, worker }) => {
  worker.seedAdminLayouts();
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
  await page.goto('/admin?view=people&tab=defaults');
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
  await page.getByRole('navigation', { name:'控制台页面' }).getByRole('link', { name:'时间线', exact:true }).click();
  await page.waitForURL(/view=timeline/, {waitUntil:'load'});
  await expect(page.locator('main[data-dashboard-view="timeline"]')).toBeVisible();
  await page.goBack({waitUntil:'load'});
  await reopenRestoredConsolePage(page, target);
  await expect(quota.getByRole('spinbutton')).toHaveValue(saved);
  await expect(page.locator('form[action="/admin/ui/credit-defaults"]').getByText('有未保存的修改')).toBeHidden();
  expect(worker.requests.filter(request => request.method === 'POST')).toHaveLength(0);
});

test.describe('administrator local configuration',()=>{
  test.use({viewport:{width:390,height:900}});
  test('existing-key configuration stays on the exact key task and never submits',async({page,worker})=>{
    await page.goto('/admin?view=people&person=member&key=member-key&task=configure-client');
    const workbench=page.locator('[data-setup-selected-key="member-key"]');
    await expect(workbench).toBeVisible();
    await workbench.getByRole('button',{name:'已有密钥',exact:true}).click();
    await expect(page.locator('[data-sync-configuration="local-only"]')).toBeVisible();
    const current=new URL(page.url());
    expect(current.searchParams.get('view')).toBe('people');
    expect(current.searchParams.get('task')).toBe('configure-client');
    expect(current.searchParams.get('person')).toBe('member');
    expect(current.searchParams.get('key')).toBe('member-key');
    const form=page.locator('[data-local-config-sync]');
    await expect(form).toBeVisible();
    await expect(form.getByLabel('已有密钥')).toBeEnabled();
    expect(await form.getAttribute('method')).toBeNull();
    expect(await form.getAttribute('action')).toBeNull();
    expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
  });
});

test.describe('native narrow administrator details', () => {
  test.use({ script:false, viewport:{width:390,height:900}, colorScheme:'light' });
  test('disclosures and exact parent links work without scripting', async ({ page, worker }) => {
    worker.seedAdminLayouts();
    await page.goto('/admin?view=catalog');
    // The operation filter is a native GET form, and each capability is a native disclosure.
    const filter=page.getByRole('search',{name:'筛选操作'});
    await filter.getByRole('searchbox').fill('/backend-api/codex/responses');
    await filter.getByRole('button',{name:'筛选',exact:true}).click();
    await expect(page).toHaveURL(/q=%2Fbackend-api%2Fcodex%2Fresponses/);
    const operation=page.locator('[data-operation="codex.responses"]');
    await expect(operation).toBeVisible();
    await operation.getByRole('link').click();
    await expect(page.locator('[data-selected-operation="codex.responses"]')).toContainText('POST /backend-api/codex/responses');
    await page.goto('/admin?view=catalog');
    // Only the first capability starts open; another one opens from its own summary.
    const closed=page.locator('details[data-capability="chat_completions"]');
    await expect(closed).not.toHaveAttribute('open');
    await closed.locator(':scope > summary').click();
    await expect(closed.locator('[data-row="operation"]').first()).toBeVisible();
    await page.goto('/admin?view=credentials&credential=grok%3Afixture-grok');
    await page.getByRole('navigation',{name:'位置',exact:true}).getByRole('link',{name:'上游连接',exact:true}).click();
    await expect(page.locator('[data-credential-key="grok:fixture-grok"]')).toBeVisible();
    await page.goto('/admin?view=people&person=member&key=member-key&task=configure-client');
    await expect(page.locator('[data-setup-selected-key="member-key"]').getByText('~/.codex/config.toml',{exact:true})).toBeVisible();
    // A held key's files are written in the browser, so that mode is unavailable without scripting.
    await expect(page.getByRole('group',{name:'配置方式',exact:true}).getByRole('button',{name:'已有密钥',exact:true})).toBeDisabled();
    await expect(page.locator('[data-local-config-sync]')).toBeHidden();
    await page.getByRole('link',{name:'收起密钥配置',exact:true}).click();
    await expect(page).not.toHaveURL(/task=/);
    await expect(page.locator('[data-key-detail="member-key"]')).toBeVisible();
    await expect(page.locator('[data-setup-selected-key]')).toHaveCount(0);
  });
});

test.describe('enlarged administrator workspace', () => {
  test.use({ viewport:{width:1440,height:1000},colorScheme:'dark' });
  test('200 percent CSS magnification preserves tasks and keyboard disclosure',async ({ page,worker },testInfo) => {
    worker.seedAdminLayouts();
    await page.goto('/admin?view=catalog&op=codex.responses');
    // CSS zoom tests 2x layout magnification. This is not browser-chrome or device zoom evidence.
    await page.evaluate(() => { document.documentElement.style.zoom='2'; });
    await expect(page.locator('[data-selected-operation="codex.responses"]')).toBeVisible();
    const disclosure=page.locator('details[data-capability="chat_completions"]');
    await expect(disclosure).not.toHaveAttribute('open');
    await disclosure.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await expect(disclosure).toHaveAttribute('open','');
    await expectLayout(page, page.locator('main'), 'catalog-css-zoom-200');
    await expect(page.locator('[data-one-time-key],[data-created-token],[data-authorizing]')).toHaveCount(0);
    const path=testInfo.outputPath('safe-catalog-200-percent-css-zoom-dark.png');
    await page.screenshot({path,animations:'disabled'});
    await testInfo.attach('200 percent CSS zoom, not browser-chrome zoom',{path,contentType:'image/png'});
  });
});

test('one quota save commits all three confirmed values in the enhanced workspace', async ({ page, worker }) => {
  await page.goto('/admin?view=people&tab=defaults');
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
  await expect(page).toHaveURL(/\/admin\?view=people&tab=defaults/);
  expect(['codex','grok','xai'].map(surface => worker.quotaDefault(surface))).toEqual([123,456,0]);
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path==='/admin/ui/credit-defaults')).toHaveLength(1);
});

test('stale organization quota form rejects every change and offers a fresh read', async ({page,worker}) => {
  await page.goto('/admin?view=people&tab=defaults');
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
  await page.goto('/admin?view=people&tab=defaults');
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
  await page.goto('/admin?view=people&tab=defaults');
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

test('account rows stay inside their collection at every width', async ({page}) => {
  await page.goto('/admin?view=people');
  const rows = page.getByRole('table', {name: '账号', exact: true}).locator('tr[data-user-id]');
  await expect(rows.first()).toBeVisible();
  for (const width of [390,565,624,1000,1280]) {
    await page.setViewportSize({width,height:900});
    const clipped = await rows.evaluateAll(list => list.filter(row => {
      const container = row.closest('table')!.parentElement!.getBoundingClientRect();
      return [...row.querySelectorAll('td')].some(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.right > container.right + 1 || bounds.left < container.left - 1;
      });
    }).length);
    expect(clipped, String(width)).toBe(0);
  }
});
test('request record scope help keeps its close action and text inside a phone viewport', async ({page}) => {
  await page.setViewportSize({width:390,height:820});
  await page.goto('/admin?view=requests');
  const trigger = page.getByRole('form', { name: '筛选请求记录' }).getByRole('button', {name:'记录范围',exact:true});
  await trigger.click();
  const panel = page.locator(':popover-open');
  await expect(panel.getByRole('button',{name:/关闭/})).toBeInViewport();
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);
});
