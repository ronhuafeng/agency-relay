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
          // A capability opens its operations; every path there stays readable, and an operation opens from its row.
          await page.locator('[data-capability="responses"]').click();
          await expect(page.locator('[data-operation="codex.responses"]')).toBeVisible();
          await expectLayout(page, page.locator('main'), 'catalog-capability');
          const paths = await page.locator('main [data-operation] .mono').evaluateAll(elements => elements.filter(element => element.checkVisibility()).map(element => element.getBoundingClientRect().width));
          expect(paths.length).toBeGreaterThan(0);
          expect(paths.every(path => path >= Math.min(width - 48, 120))).toBe(true);
          await page.locator('[data-operation="codex.responses"]').getByRole('link').click();
          await expect(page.locator('[data-selected-operation="codex.responses"]')).toBeVisible();
          await expect(page.locator('[data-selected-operation="codex.responses"]')).toContainText('POST /backend-api/codex/responses');
          await expectLayout(page, page.locator('main'), 'catalog-operation');
        }
        if (view === 'catalog-source') {
          await expect(page.locator('tr[data-source="chatgpt"] [data-egress]')).toBeVisible();
        }
        if (view === 'timeline') {
          const records = page.getByRole('region', {name:'记录', exact:true}).locator('[data-record-kind]');
          expect(await records.count()).toBeGreaterThan(0);
          await records.getByRole('link').first().click();
          await expect(page.locator('[data-record-kind][aria-current=true]')).toHaveCount(1);
          await expect(page.locator('aside#timeline-detail')).toBeVisible();
          await expectLayout(page, page.locator('main'), 'timeline-entry');
        }
        if (view === 'credits') {
          const form = page.locator('form[action="/admin/ui/credit-defaults"]');
          await expect(form.getByRole('button', {name:'保存额度',exact:true})).toHaveCount(1);
        }
        if (view === 'configure-client') {
          await expect(page.locator('[data-setup-selected-key="member-key"] [data-setup-client="codex"]')).toContainText('~/.codex/config.toml');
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

test('the catalog filter and an operation\'s page are addressable reads that Back restores', async ({page,worker}) => {
  worker.seedAdminLayouts();
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/admin?view=catalog');
  const filter = page.getByRole('search', {name:'查找操作'});
  await filter.getByRole('searchbox').fill('/models');
  await filter.getByRole('searchbox').press('Enter');
  await expect(page).toHaveURL(/view=catalog&q=%2Fmodels/);
  // The server filters: a non-matching operation is absent from the document, not hidden.
  await expect(page.locator('[data-operation="codex.models"]')).toBeVisible();
  await expect(page.locator('[data-operation="codex.responses"]')).toHaveCount(0);
  await page.locator('[data-operation="codex.models"]').getByRole('link').click();
  const selection = page.locator('[data-selected-operation="codex.models"]');
  await expect(selection).toBeVisible();
  expect(new URL(page.url()).searchParams.get('q')).toBe('/models');
  expect(new URL(page.url()).searchParams.get('op')).toBe('codex.models');
  // Closing returns to the filtered list, on the row that opened the page.
  await page.locator('[data-task-close]').first().click();
  await expect(selection).toHaveCount(0);
  await expect(page.locator('[data-operation="codex.models"]').getByRole('link')).toBeFocused();
  await filter.getByRole('searchbox').fill('zero_matching_path');
  await filter.getByRole('searchbox').press('Enter');
  await expect(page.locator('[data-empty="operations"]')).toBeVisible();
  await page.goBack();
  await expect(page.locator('[data-operation="codex.models"]')).toBeVisible();
  await expect(filter.getByRole('searchbox')).toHaveValue('/models');
  // Choosing a connection reads its records at once and keeps the text.
  const connection = filter.getByRole('combobox');
  const chosen = await connection.locator('option[value^="chatgpt:"]').first().getAttribute('value');
  await connection.selectOption(chosen!);
  await expect.poll(() => new URL(page.url()).searchParams.get('credential')).toBe(chosen);
  expect(new URL(page.url()).searchParams.get('q')).toBe('/models');
  await expect(page.locator('[data-connection-test-outcome]')).toBeVisible();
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
  await page.locator('[data-credential-key="grok:fixture-grok"] th a').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Synthetic Grok shared identifier');
  await expect(page).toHaveURL(/credential=grok%3Afixture-grok/);
  await page.goBack();
  await expect(page.locator('#credentials-list')).toBeVisible();
  // Back restores the list asynchronously; the row's own link, not its detail links, takes focus.
  await expect(page.locator('[data-credential-key="grok:fixture-grok"] th').getByRole('link', { name: 'Synthetic Grok shared' })).toBeFocused();
});

test('a connection row opens from anywhere on a phone, and its bound keys keep the account and the key apart', async ({ page, worker }) => {
  worker.seedAdminLayouts();
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/admin?view=credentials');
  const row = page.locator('tr[data-credential-key="chatgpt:fixture-codex"]');
  const box = (await row.boundingBox())!;
  await row.click({ position: { x: box.width - 20, y: box.height - 12 } });
  await expect(page).toHaveURL(/credential=chatgpt%3Afixture-codex/);
  const key = page.locator('tr[data-linked-key]').first();
  await expect(key).toBeVisible();
  // The account's 44px reach further up than down, to stay clear of the key's line below it.
  const hits = await key.evaluate(element => {
    element.scrollIntoView({ block: 'center' });
    const account = element.querySelector('th a')!, own = element.querySelector('[data-row-link]')!;
    const at = (link: Element, dy: number) => { const r = link.getBoundingClientRect(); return document.elementFromPoint(r.left + 8, r.top + r.height / 2 + dy)?.closest('a') === link; };
    const row = element.getBoundingClientRect();
    return { account: [at(account, -22), at(account, 20)], key: at(own, 0), corner: document.elementFromPoint(row.right - 20, row.bottom - 12)?.closest('a') === own };
  });
  expect(hits).toEqual({ account: [true, true], key: true, corner: true });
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
    await page.goto('/admin?view=people&person=member&key=member-key&task=configure-held-key');
    await expect(page.locator('[data-setup-selected-key="member-key"][data-sync-configuration="local-only"]')).toBeVisible();
    const current=new URL(page.url());
    expect(current.searchParams.get('view')).toBe('people');
    expect(current.searchParams.get('task')).toBe('configure-held-key');
    expect(current.searchParams.get('person')).toBe('member');
    expect(current.searchParams.get('key')).toBe('member-key');
    const form=page.locator('[data-local-config-sync]');
    await expect(form).toBeVisible();
    await expect(form.getByLabel('创建时保存的完整密钥')).toBeEnabled();
    expect(await form.getAttribute('method')).toBeNull();
    expect(await form.getAttribute('action')).toBeNull();
    expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
  });
});

test.describe('native narrow administrator details', () => {
  test.use({ script:false, viewport:{width:390,height:900}, colorScheme:'light' });
  test('filters, lists and exact parent links work without scripting', async ({ page, worker }) => {
    worker.seedAdminLayouts();
    await page.goto('/admin?view=catalog');
    // The operation filter is a native GET form, and each capability is a link.
    const filter=page.getByRole('search',{name:'查找操作'});
    await filter.getByRole('searchbox').fill('/backend-api/codex/responses');
    await filter.getByRole('button',{name:'筛选',exact:true}).click();
    await expect(page).toHaveURL(/q=%2Fbackend-api%2Fcodex%2Fresponses/);
    const operation=page.locator('[data-operation="codex.responses"]');
    await expect(operation).toBeVisible();
    await operation.getByRole('link').click();
    await expect(page.locator('[data-selected-operation="codex.responses"]')).toContainText('POST /backend-api/codex/responses');
    await page.goto('/admin?view=catalog');
    await page.locator('[data-capability="chat_completions"]').click();
    await expect(page.locator('[data-operation]').first()).toBeVisible();
    await page.goto('/admin?view=credentials&credential=grok%3Afixture-grok');
    await page.getByRole('navigation',{name:'位置',exact:true}).getByRole('link',{name:'上游连接',exact:true}).click();
    await expect(page.locator('[data-credential-key="grok:fixture-grok"]')).toBeVisible();
    await page.goto('/admin?view=people&person=member&key=member-key&task=configure-client');
    await expect(page.locator('[data-setup-selected-key="member-key"] [data-setup-client="codex"]')).toContainText('~/.codex/config.toml');
    // A held key's files are written in the browser: without scripting the page still says where they go.
    await page.goto('/admin?view=people&person=member&key=member-key&task=configure-held-key');
    await expect(page.locator('[data-setup-client="codex"]')).toContainText('~/.codex/config.toml');
    await expect(page.locator('[data-local-config-sync]').getByRole('button',{name:'生成配置文件',exact:true})).toBeDisabled();
    await page.goto('/admin?view=people&person=member&key=member-key');
    await expect(page).not.toHaveURL(/task=/);
    await expect(page.locator('[data-key-detail="member-key"]')).toBeVisible();
    await expect(page.locator('[data-setup-selected-key]')).toHaveCount(0);
  });
});

test.describe('enlarged administrator workspace', () => {
  test.use({ viewport:{width:1440,height:1000},colorScheme:'dark' });
  test('200 percent CSS magnification preserves tasks and keyboard access',async ({ page,worker },testInfo) => {
    worker.seedAdminLayouts();
    await page.goto('/admin?view=catalog');
    // CSS zoom tests 2x layout magnification. This is not browser-chrome or device zoom evidence.
    await page.evaluate(() => { document.documentElement.style.zoom='2'; });
    await page.locator('[data-capability="responses"]').focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-operation="codex.responses"]').getByRole('link').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-selected-operation="codex.responses"]')).toBeVisible();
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
  await page.getByRole('link',{name:'重新读取',exact:true}).click();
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
      // A narrow row leaves out a cell that has nothing to say.
      return [...row.querySelectorAll('th,td')].filter(node => node.checkVisibility()).some(node => {
        const bounds = node.getBoundingClientRect();
        return bounds.right > container.right + 1 || bounds.left < container.left - 1;
      });
    }).length);
    expect(clipped, String(width)).toBe(0);
  }
});
