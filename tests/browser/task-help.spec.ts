import { test, expect, authenticate, openKeyEditor, expectNoPageOverflow, openManagement } from './fixtures';
import { buildClientSetupFiles, CLIENT_SETUP_TOKEN_PLACEHOLDER, PRODUCT_ACCESS } from '../../src/console/client-setup';

test('configuration path copy remains usable when the Clipboard API is unavailable', async ({page}) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true}); });
  await page.goto('/admin?view=people&person=member&key=member-key&task=configure-held-key');
  const target = page.locator('[data-setup-selected-key="member-key"] [data-setup-client="codex"]');
  await target.getByRole('button', {name: '复制 Codex CLI 安装位置', exact: true}).click();
  await expect(target.getByRole('status')).toHaveAttribute('data-copy-state', 'failed');
  await expect(target.getByRole('heading')).toContainText('~/.codex/config.toml');
});
for (const script of [true, false]) test.describe(`contextual help with script=${script}`, () => {
  test.use({identity: 'member', script, viewport: {width: 390, height: 900}});
  test('says where each client\'s file goes and where a request then shows up', async ({page, worker}) => {
    await page.goto('/admin?area=me&view=keys&key=member-key');
    await page.getByRole('link',{name:'配置客户端',exact:true}).click();
    await page.waitForURL('/admin?area=me&view=keys&key=member-key&task=setup&client=codex', {waitUntil: 'load'});
    await expect(page.getByRole("tab")).toHaveCount(1);
    await page.goto('/admin?area=me&view=keys&task=setup&client=codex');
    const configuration = page.locator('[data-task-help="configuration"]');
    const files = buildClientSetupFiles({token: CLIENT_SETUP_TOKEN_PLACEHOLDER, scopes: Object.values(PRODUCT_ACCESS).map(item => item.grant)});
    // Without scripts no client can be switched to, so every client's file is shown.
    for (const file of files) {
      if (script) await page.getByRole('tab', {name:file.clientLabel,exact:true}).click();
      const example = configuration.locator(`[data-setup-client="${file.client}"]`);
      await expect(example).toBeVisible();
      if (file.installTarget !== null) await expect(example).toContainText(file.installTarget);
      const template = example.locator('pre');
      // The file's own comments are left out; every option it sets is shown.
      const options = (text: string) => text.split('\n').filter(line => line.trim() && !line.startsWith('#'));
      expect(options(await template.textContent() ?? '')).toEqual(options(file.content));
      await template.focus();await expect(template).toBeFocused();
    }
    await expectNoPageOverflow(page);
    expect(await configuration.locator('.setup-check a').evaluateAll(links=>links.map(link=>link.getAttribute('href')))).toEqual(['/admin?area=me&view=requests','/admin?area=me&view=timeline']);
    await configuration.getByRole('link', {name: '我的请求', exact: true}).click();
    await page.waitForURL(/\/admin\?area=me&view=requests$/, {waitUntil: 'load'});
    await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
    await page.goto('/admin?area=me&view=keys');
    await page.locator('[data-key-id="member-key"] th a').click();
    await openKeyEditor(page,'replace');
    const form=page.locator('form[action$="/member-key/replace"]');
    // Replacing an active key keeps it valid until expiry or revocation.
    await expect(form).toHaveAttribute('data-replaced-key-state', 'active');
    expect(await form.getAttribute('data-confirmation-details')).toBeTruthy();
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });
});

for (const script of [true, false]) test.describe(`assigned-service contextual help with script=${script}`, () => {
  test.use({identity: 'member', script, viewport: {width: 390, height: 900}});
  test('keeps setup and recovery navigation in the exact assigned service', async ({page, worker}) => {
    const service = await worker.seedDelegatedService();
    const prefix = `/me/service-accounts/${service}?view=`;
    await page.goto(prefix + 'keys&task=setup');
    const recovery = page.locator('[data-task-help="configuration"]');
    // Recovery stays in the assigned service, never the member's own records.
    await expect(recovery.getByRole('link', {name: '时间线', exact: true})).toHaveAttribute('href', prefix + 'timeline');
    await recovery.getByRole('link', {name: '请求记录', exact: true}).click();
    await page.waitForURL(prefix + 'requests', {waitUntil: 'load'});
    await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });
});

for (const owner of ['personal','delegated','administrator'] as const) test(`local ${owner} client choice matches its download and displayed destination`, async ({page,context,worker}) => {
  const service = owner === 'delegated' ? await worker.seedDelegatedService() : null;
  // An administrator writes files for the clients of the key they are looking at.
  if (owner === 'administrator') worker.seedCredentialTasks();
  await authenticate(context,worker,owner === 'administrator' ? 'admin' : 'member');
  await page.goto(service ? `/me/service-accounts/${service}?view=keys&task=setup` : owner === 'administrator' ? '/admin?view=people&person=member&key=task-keep&task=configure-held-key' : '/admin?area=me&view=keys&task=setup');
  const form = page.locator('[data-local-config-sync]');
  await expect(form).toBeVisible();
  const heldKey = form.getByLabel('创建时保存的完整密钥',{exact:true});
  const scopes = Object.entries(PRODUCT_ACCESS).filter(([client]) => owner !== 'administrator' || client !== 'codex').map(([, item]) => item.grant);
  await page.getByRole('tab').first().click();
  // Unissued synthetic material in the same canonical format as a generated key.
  const heldValue = 'cfwd_' + Buffer.alloc(32, 0xfb).toString('base64url');
  // A displayed inventory prefix and a full-length string with nonzero padding bits.
  for (const incomplete of [heldValue.slice(0, 18), heldValue.slice(0, -1) + 'a']) {
    await heldKey.fill(incomplete);
    await form.getByRole('button',{name:'生成配置文件',exact:true}).click();
    await expect(heldKey).toBeFocused();
    await expect(form.locator('[data-setup-feedback]')).toHaveAttribute('data-setup-feedback','error');
  }
  await heldKey.fill(heldValue);
  const expected = buildClientSetupFiles({token:heldValue,scopes});
  await expect(page.getByRole('tab')).toHaveCount(expected.length);
  for (const file of expected) {
    await page.getByRole('tab',{name:file.clientLabel,exact:true}).click();
    await expect(form.locator('[data-setup-feedback]')).toBeHidden();
    const displayed = page.locator(`[data-task-help="configuration"] [data-setup-client="${file.client}"]`);
    await expect(displayed).toBeVisible();
    await expect(displayed).toContainText(file.filename);
    if (file.installTarget !== null) await expect(displayed.getByRole('heading')).toContainText(file.installTarget);
    await expect(displayed.locator('pre')).toBeVisible();
    expect((await displayed.locator('pre').textContent())?.includes(heldValue),'The on-screen template does not expose the held key').toBe(false);
    const result = page.waitForEvent('download');
    await form.getByRole('button',{name:'生成配置文件',exact:true}).click();
    const download = await result;
    expect(download.suggestedFilename()).toBe(file.filename);
    await expect(form.locator('[data-setup-feedback]')).toContainText(file.filename);
    const stream = await download.createReadStream();
    expect(Boolean(stream)).toBe(true);
    if (!stream) throw new Error('Fixture download stream unavailable');
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString('utf8') === file.content,'Generated bytes match the chosen public client template').toBe(true);
  }
  await heldKey.fill('');
  await expect(form.locator('[data-setup-feedback]')).toBeHidden();
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test.describe('member service configuration context',()=>{
 test.use({identity:'member',viewport:{width:390,height:900},colorScheme:'dark'});
 test('keeps a service choice and asks on a generic entry',async({page,worker})=>{
  await page.goto('/admin?area=me&view=keys');
  // The list's action starts from a client one of the keys can serve now.
  await page.getByRole('link',{name:'配置客户端',exact:true}).click();
  expect(new URL(page.url()).searchParams.get('client')).toBe('codex');
  await expect(page.getByRole('tab',{name:'Codex CLI',exact:true})).toHaveAttribute('aria-selected','true');
  await page.goto('/admin?area=me&view=keys&task=setup&client=grok');
  await expect(page.getByRole('tab',{name:'Grok Build',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('[data-setup-client="grok"]')).toBeVisible();
  await page.goto('/admin?area=me&view=keys&task=setup');
  await expect(page.getByRole('tab',{selected:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'生成配置文件',exact:true})).toBeDisabled();
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
 });
});

for (const script of [true, false]) test.describe(`confirmation consequence help with script=${script}`, () => {
  test.use({script, viewport: {width: 1280, height: 900}});
  test('shows the consequence once: in the dialog when enhanced, beside the acknowledgement when native', async ({page}) => {
    await page.goto('/admin?view=people&person=member');
    const status = page.locator('form[data-action="user-status"]');
    const consequence = await status.getAttribute('data-confirmation');
    const details = await status.getAttribute('data-confirmation-details');
    expect(consequence).toBeTruthy();
    expect(details).toBeTruthy();
    const prompts = page.locator('main form[data-confirmation] [data-confirmation-prompt]');
    if (script) {
      await expect(page.locator('main [data-confirmation-prompt]:visible')).toHaveCount(0);
      await expect(page.locator('main').getByRole('button', {name: '操作影响', exact: true})).toHaveCount(0);
      await openManagement(page);
      await status.locator('button[type=submit]').click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText(consequence!);
      await expect(dialog.locator('[data-confirmation-details]')).toHaveText(details!);
      await dialog.getByRole('button', {name: '取消', exact: true}).click();
      await expect(dialog).toHaveCount(0);
    } else {
      expect(await prompts.count()).toBeGreaterThan(0);
      await openManagement(page);
      const prompt = status.locator('[data-confirmation-prompt]');
      await expect(prompt.getByRole('checkbox')).toBeVisible();
      await prompt.getByRole('button', {name: '操作影响', exact: true}).click();
      await expect(prompt.getByRole('checkbox')).toHaveAccessibleName(consequence!);
      const help = prompt.getByRole('complementary', {name: '操作影响'});
      await expect(help).toContainText(consequence!);
      await expect(help.locator('[data-confirmation-details]')).toHaveText(details!);
    }
  });
});
