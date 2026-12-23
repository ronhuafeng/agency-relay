import { test, expect, authenticate, openKeyEditor, expectNoPageOverflow } from './fixtures';
import { buildClientSetupFiles, CLIENT_SETUP_TOKEN_PLACEHOLDER, PRODUCT_ACCESS } from '../../src/console/client-setup';

test('configuration path copy remains usable when the Clipboard API is unavailable', async ({page}) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', {value: undefined, configurable: true}); });
  await page.goto('/admin?view=people&person=member&key=member-key&task=configure-client');
  const target = page.locator('[data-setup-selected-key="member-key"] [data-setup-client="codex"]');
  await target.getByRole('button', {name: '复制 Codex CLI 安装位置', exact: true}).click();
  await expect(target.getByRole('status')).toHaveAttribute('data-copy-state', 'failed');
  await expect(target.locator('code')).toHaveText('~/.codex/config.toml');
});
for (const script of [true, false]) test.describe(`contextual help with script=${script}`, () => {
  test.use({identity: 'member', script, viewport: {width: 390, height: 900}});
  test('opens task help with keyboard and returns to the same account without privileged documentation', async ({page, worker}) => {
    await page.goto('/admin?area=me&view=keys');
    await page.locator('[data-key-id="member-key"]').getByRole('link',{name:/配置客户端：/}).click();
    await page.waitForURL('/admin?area=me&view=keys&key=member-key&client=codex#member-client-setup', {waitUntil: 'load'});
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(page.locator('#member-client-setup').getByText('member workstation',{exact:true})).toBeVisible();
    await page.goto('/admin?area=me&view=keys&client=codex');
    const configuration = page.locator('[data-task-help="configuration"]');
    const files = buildClientSetupFiles({token: CLIENT_SETUP_TOKEN_PLACEHOLDER, scopes: Object.values(PRODUCT_ACCESS).map(item => item.grant)});
    for (const file of files) {
      if (script) await page.getByRole('tab', {name:file.clientLabel,exact:true}).click();
      const example = configuration.locator(`[data-setup-client="${file.client}"]`);
      await expect(example).toBeVisible();
      expect(await example.locator('h3').textContent()).toBe(file.filename);
      expect(await example.locator('code').allTextContents()).toEqual(file.installTarget === null ? [] : [file.installTarget]);
      const separateTemplate = script || await example.locator('figure').count() === 0;
      const templateScope = separateTemplate ? configuration.getByRole('region',{name:'配置文件预览',exact:true}) : example;
      await expect(templateScope.locator('figure figcaption')).toHaveText('配置模板 · 密钥为占位符');
      const template=templateScope.locator('figure pre');
      expect(await template.getAttribute('aria-label')).toBeNull();
      await template.focus();await expect(template).toBeFocused();
    }
    await expectNoPageOverflow(page);
    const recovery = configuration;
    await expect(page.getByRole('button', {name:'安装与排错',exact:true})).toHaveCount(1);
    await recovery.getByRole('button', {name:'安装与排错',exact:true}).focus(); await page.keyboard.press('Enter');
    expect(await recovery.locator('a').evaluateAll(links=>links.map(link=>link.getAttribute('href')))).toEqual([
      '/admin?area=me&view=requests','/admin?area=me&view=usage',
      `/admin?area=me&view=keys&client=${script ? files.at(-1)!.client : "codex"}#member-key-form`
    ]);
    await recovery.getByRole('link', {name: '查看我的请求', exact: true}).click();
    await page.waitForURL(/\/admin\?area=me&view=requests$/, {waitUntil: 'load'});
    await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
    await page.getByRole('navigation', {name: '成员页面'}).getByRole('link', {name: '设置', exact: true}).click();
    await page.waitForURL(/\/admin\?area=me&view=keys$/, {waitUntil: 'load'});
    await expect(page.locator('[data-key-id="member-key"]')).toBeVisible();
    await page.locator('[data-key-id="member-key"]').getByRole('link', {name:'管理密钥',exact:false}).click();
    if(script) await openKeyEditor(page,'replace');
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
    await page.goto(prefix + 'keys');
    const recovery = page.locator('[data-task-help="configuration"]');
    await expect(page.getByRole('button', {name:'安装与排错',exact:true})).toHaveCount(1);
    await recovery.getByRole('button', {name:'安装与排错',exact:true}).focus(); await page.keyboard.press('Enter');
    // Recovery stays in the assigned service, never the member's own records.
    await expect(recovery.getByRole('link', {name: '查看我的请求', exact: true})).toHaveAttribute('href', prefix + 'requests');
    await expect(recovery.getByRole('link', {name: '查看额度', exact: true})).toHaveAttribute('href', prefix + 'usage');
    await recovery.getByRole('link', {name: '查看我的请求', exact: true}).click();
    await page.waitForURL(prefix + 'requests', {waitUntil: 'load'});
    await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });
});

for (const owner of ['personal','delegated','administrator'] as const) test(`local ${owner} client choice matches its download and displayed destination`, async ({page,context,worker}) => {
  const service = owner === 'delegated' ? await worker.seedDelegatedService() : null;
  await authenticate(context,worker,owner === 'administrator' ? 'admin' : 'member');
  await page.goto(service ? `/me/service-accounts/${service}?view=keys` : owner === 'administrator' ? '/admin?view=people&person=member&key=member-key&task=configure-client' : '/admin?area=me&view=keys');
  // An administrator generates local files for a key they already hold from that key's configuration task.
  if (owner === 'administrator') await page.locator('[data-setup-selected-key="member-key"]').getByRole('button',{name:'已有密钥',exact:true}).click();
  const form = page.locator('[data-local-config-sync]');
  await expect(form).toBeVisible();
  const heldKey = form.getByLabel('已有密钥',{exact:true});
  await page.getByRole('tab',{name:'Codex CLI',exact:true}).click();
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
  const expected = buildClientSetupFiles({token:heldValue,scopes:Object.values(PRODUCT_ACCESS).map(item=>item.grant)});
  for (const file of expected) {
    await page.getByRole('tab',{name:file.clientLabel,exact:true}).click();
    await expect(form.locator('[data-setup-feedback]')).toBeHidden();
    const displayed = page.locator(`[data-task-help="configuration"] [data-setup-client="${file.client}"]`);
    await expect(displayed).toBeVisible();
    await expect(displayed.getByRole('heading',{level:3})).toHaveText(file.filename);
    await expect(displayed.locator('code')).toHaveText(file.installTarget === null ? [] : [file.installTarget]);
    const template=page.getByRole('region',{name:'配置文件预览',exact:true});
    await expect(template.locator('pre')).toBeVisible();
    await expect(template.locator('figure figcaption')).toHaveText('配置模板 · 密钥为占位符');
    expect(await template.locator('pre').getAttribute('aria-label')).toBeNull();
    expect((await template.locator('pre').textContent())?.includes(heldValue),'The on-screen template does not expose the held key').toBe(false);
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
  await page.locator('[data-key-id="member-key"]').getByRole('link',{name:/配置客户端：/}).click();
  expect(new URL(page.url()).searchParams.get('client')).toBe('codex');
  await expect(page.getByRole('tab',{name:'Codex CLI',exact:true})).toHaveAttribute('aria-selected','true');
  await page.goto('/admin?area=me&view=keys&client=grok');
  await expect(page.getByRole('tab',{name:'Grok Build',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('heading',{name:'grok-config.toml',exact:true})).toBeVisible();
  await page.goto('/admin?area=me&view=keys');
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
      await status.locator('button[type=submit]').click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText(consequence!);
      await expect(dialog.locator('[data-confirmation-details]')).toHaveText(details!);
      await dialog.getByRole('button', {name: '取消', exact: true}).click();
      await expect(dialog).toHaveCount(0);
    } else {
      expect(await prompts.count()).toBeGreaterThan(0);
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
