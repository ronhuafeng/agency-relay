import { consoleClientPath } from "../../src/console/app";
import { test, expect, authenticate, openKeyEditor, openMemberCreate, acceptUnknownOutcomeRead } from './fixtures';
import { ORIGIN } from './worker';

test.use({identity:'member'});
test('client choice reaches an editable, unsubmitted key form', async ({page,worker})=>{
  await page.goto('/admin?area=me&view=keys');
  await page.getByRole('link',{name:'配置客户端：member workstation',exact:true}).click();
  expect(new URL(page.url()).searchParams.get('key')).toBe('member-key');
  const setup=page.getByRole('region',{name:'配置客户端',exact:true});
  await expect(setup.getByText('member workstation',{exact:true})).toBeVisible();
  await expect(setup.getByRole('link',{name:/创建密钥/})).toHaveCount(0);
  await expect(page.getByRole('tab',{name:'Codex CLI'})).toHaveAttribute('aria-selected','true');
  await page.getByRole('navigation',{name:'设置'}).getByRole('link',{name:'密钥与客户端'}).click();
  await page.getByRole('tab',{name:'Codex CLI'}).click();
  await expect(page.getByRole('tab',{name:'Codex CLI'})).toHaveAttribute('aria-selected','true');
  await page.getByRole('tab',{name:'Grok Build'}).click();
  await page.getByRole('link',{name:'为 Grok Build 创建密钥'}).click();
  await expect(page.locator('[data-member-key-create]')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('tab',{name:'Grok Build'})).toHaveAttribute('aria-selected','true');
  await page.getByRole('tab',{name:'Codex CLI'}).click();
  await page.getByRole('link',{name:'为 Codex CLI 创建密钥'}).click();
  const form=page.locator('[data-member-key-create]');
  const choice=form.getByRole('checkbox',{name:'Codex',exact:true});
  await expect(choice).toBeChecked();
  await choice.click();
  await expect(choice).not.toBeChecked();
  const submit=form.getByRole("button",{name:"创建密钥",exact:true});
  await expect(submit).toBeDisabled();
  await choice.click();
  await expect(submit).toBeEnabled();
  expect(worker.requests.filter(r=>r.path==='/me/keys' && r.method==='POST')).toHaveLength(0);
});
test('a lost revoke response reconciles only the selected key before another confirmed write', async ({page, worker}) => {
  const path = '/me/keys/member-key/revoke';
  const target = '/admin?area=me&view=keys&key=member-key';
  await page.goto(target);
  const revoke = page.locator('[data-key-detail="member-key"]').getByRole('button', {name:'撤销密钥', exact:true});
  const confirm = page.getByRole('alertdialog').getByRole('button', {name:'撤销密钥', exact:true});
  for (const committed of [false, true]) {
    await page.route(worker.origin + path, async route => {
      if (committed) {
        const response = await route.fetch({maxRetries:0});
        try { expect(response.status()).toBe(200); }
        finally { await response.dispose(); }
      }
      await route.abort('failed');
    }, {times:1});
    await revoke.click();
    await confirm.click();
    const notice = page.locator('[data-member-feedback]');
    await expect(notice).toContainText('撤销结果尚未确认');
    const recovery = notice.getByRole('link', {name:'查看这把密钥的当前状态', exact:true});
    await expect(recovery).toHaveAttribute('href', target);
    await acceptUnknownOutcomeRead(page,recovery);
    await expect(page.locator('[data-key-id="member-key"] [data-key-state]')).toHaveAttribute('data-key-state', committed ? 'revoked' : 'active');
    expect(worker.requests.filter(item=>item.method==='POST' && item.path===path)).toHaveLength(committed ? 1 : 0);
  }
});

test('same-name old and new keys both authenticate until the reviewed old key alone is revoked', async ({page, worker}) => {
  worker.seedCredentialTasks();
  worker.setQuotaDefault('xai',20);
  const collection = '/admin?area=me&view=keys';
  await page.goto(collection);
  await openMemberCreate(page);
  const create = page.locator('[data-member-key-create]');
  await create.getByRole('textbox', {name:'名称',exact:true}).fill('工作电脑');
  const sharedTeam = create.getByText(/已签发的上游凭据/);
  await expect(sharedTeam).toBeHidden();
  await create.getByRole('checkbox', {name:'xAI API',exact:true}).check();
  await expect(sharedTeam).toBeVisible();
  await create.getByRole('button', {name:'创建密钥',exact:true}).click();
  const secret = page.locator('[data-created-token]');
  await expect.poll(() => secret.isVisible()).toBe(true);
  const saving = page.getByRole('region', {name:'现在保存一次性密钥',exact:true});
  await expect.poll(() => saving.locator('[data-created-token]').isVisible()).toBe(true);
  await expect.poll(() => saving.getByRole('button', {name:'复制密钥',exact:true}).isVisible()).toBe(true);
  await expect.poll(() => saving.locator('[data-client-setup]').count()).toBe(0);
  const oldToken = await secret.evaluate(node => node.textContent ?? '');
  await page.getByRole('link',{name:'管理新密钥',exact:true}).click();
  const oldId = new URL(page.url()).searchParams.get('key')!;
  const oldDetail = page.locator(`[data-key-detail="${oldId}"]`);
  await openKeyEditor(page,'replace');
  await oldDetail.getByRole('button',{name:'更换',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'更换',exact:true}).click();
  await expect.poll(() => secret.isVisible()).toBe(true);
  const newToken = await secret.evaluate(node => node.textContent ?? '');
  await page.getByRole('link',{name:'管理新密钥',exact:true}).click();
  const newId = new URL(page.url()).searchParams.get('key')!;
  expect(newId).not.toBe(oldId);
  const oldRow = page.locator(`[data-key-id="${oldId}"]`);
  const oldPrefix = await oldRow.locator('code').innerText();
  await oldRow.getByRole('link',{name:'管理密钥：工作电脑',exact:true}).click();
  const versions = oldDetail.getByRole('region', {name:'同一密钥的其他版本',exact:true});
  await expect(versions.getByRole('link')).toHaveAttribute('href', collection+'&key='+newId);
  await expect(versions.locator('[data-related-key-state]')).toHaveAttribute('data-related-key-state','active');
  const revoke = oldDetail.getByRole('button',{name:'撤销密钥',exact:true});
  await revoke.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('工作电脑');
  await expect(dialog).toContainText(oldPrefix);
  await expect(dialog).toContainText('member@example.test');
  await page.keyboard.press('Escape');
  await expect(revoke).toBeFocused();
  const path = '/me/keys/' + oldId + '/revoke';
  expect(worker.requests.filter(item => item.method==='POST' && item.path===path)).toHaveLength(0);
  expect(await worker.probeXaiBatches(oldToken,'member')).toEqual({status:204, calls:1, charges:1});
  expect(await worker.probeXaiBatches(newToken,'member')).toEqual({status:204, calls:1, charges:2});
  await revoke.click();
  await dialog.getByRole('button',{name:'撤销密钥',exact:true}).click();
  await expect(oldRow.locator('[data-key-state]')).toHaveAttribute('data-key-state','revoked');
  expect(await worker.probeXaiBatches(oldToken,'member')).toEqual({status:401, calls:0, charges:2});
  expect(await worker.probeXaiBatches(newToken,'member')).toEqual({status:204, calls:1, charges:3});
  expect(worker.requests.filter(item => item.method==='POST' && item.path===path)).toHaveLength(1);
});

test.describe('native service selection',() => {
  test.use({script:false});
  test('choosing xAI reveals its shared authority before the native form is submitted',async({page,worker}) => {
    worker.seedCredentialTasks(); worker.setQuotaDefault('xai',10);
    await page.goto('/admin?area=me&view=keys');
    // Natively the creation row opens as the target of its own link.
    await page.getByRole('link',{name:'创建密钥',exact:true}).click();
    const form = page.locator('[data-member-key-create]');
    const xai = form.getByRole('checkbox',{name:'xAI API',exact:true});
    const consequence = form.getByText(/已签发的上游凭据/);
    await expect(consequence).toBeHidden();
    await xai.check(); await expect(consequence).toBeVisible();
    await xai.uncheck(); await expect(consequence).toBeHidden();
    expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
  });
});

for(const failure of ['quota','defaults'] as const) test(`known key remains manageable after ${failure} read failure`,async({page,worker})=>{
  worker.failRead(failure);
  await page.goto('/admin?area=me&view=keys&key=member-key');
  expect(worker.readFailures(failure)).toBeGreaterThan(0);
  const key=page.locator('[data-key-detail="member-key"]');
  await openKeyEditor(page, 'rename');
  await expect(key.getByRole('textbox',{name:'密钥名称',exact:true})).toBeVisible();
  await key.getByRole('textbox',{name:'密钥名称',exact:true}).fill('Laptop');
  await key.getByRole('button',{name:'保存名称',exact:true}).click();
  await expect(page.locator('[data-member-feedback]')).toHaveAttribute('data-state', 'success');
  expect(worker.keyMetadata().find(key=>key.id==='member-key')?.name).toBe('Laptop');
  await key.getByRole('button',{name:'撤销密钥',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'撤销密钥',exact:true}).click();
  await expect(page.locator('[data-member-feedback]')).toHaveAttribute('data-state', 'success');
  expect(worker.keyMetadata().find(key=>key.id==='member-key')?.status).toBe('revoked');
});

test('a confirmed revoke survives a failed list refresh without a duplicate write',async({page,worker})=>{
  await page.goto('/admin?area=me&view=keys&key=member-key');
  const refresh=worker.hold({method:'GET',path:'/admin',view:'keys'});
  await page.locator('[data-key-detail="member-key"]').getByRole('button',{name:'撤销密钥',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'撤销密钥',exact:true}).click();
  await refresh.entered;refresh.release(503);
  await expect(page.locator('[data-member-feedback]')).toHaveAttribute('data-state', 'success');
  await expect(page.locator('[data-member-feedback][data-refresh="stale"]')).toBeVisible();
  await expect(page.locator('[data-member-feedback]')).not.toContainText('操作结果尚未确认');
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path.endsWith('/revoke'))).toHaveLength(1);
  const recovery=page.locator('[data-member-feedback]').getByRole('link',{name:'查看当前密钥',exact:true});
  await expect(recovery).toHaveAttribute('href','/admin?area=me&view=keys&key=member-key');
  await recovery.click();
  await expect(page.locator('[data-member-key-row="member-key"]')).toBeVisible();
  await expect(page.locator('[data-key-id="member-key"] [data-key-state]')).toHaveAttribute('data-key-state','revoked');
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path.endsWith('/revoke'))).toHaveLength(1);
});

test('expired-source replacement preserves family, selected expiry and its one-time return',async({page,worker})=>{
  worker.expireKey('member-key');
  await page.goto('/admin?area=me&view=keys&key=member-key');
  const key=page.locator('[data-key-detail="member-key"]');
  await expect(page.locator('[data-key-id=member-key] [data-key-state]')).toHaveAttribute('data-key-state','expired');
  await openKeyEditor(page, 'replace');
  await key.getByRole('combobox',{name:'有效期',exact:true}).selectOption({label:'30 天'});
  await openKeyEditor(page, 'replace');
  await key.getByRole('button',{name:'更换',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'更换',exact:true}).click();
  await expect.poll(()=>page.locator('[data-one-time-key]').isVisible()).toBe(true);
  expect(await page.locator('[data-one-time-key]').evaluate(node=>node.textContent?.includes('不会因为这次更换恢复有效'))).toBe(true);
  expect(await page.locator('[data-one-time-key]').evaluate(node=>{
    const current = node.querySelector('[data-new-key-prefix]')?.textContent;
    const previous = node.querySelector('[data-old-key-prefix]')?.textContent;
    return Boolean(current && current !== previous && previous === 'display_member' &&
      node.querySelector('[data-created-token]')?.textContent?.startsWith(current));
  })).toBe(true);
  const rows=worker.keyMetadata();expect(rows).toHaveLength(2);
  const replacement=rows.find(row=>row.id!=='member-key')!;
  expect(replacement.family_id).toBe('family:member');expect(replacement.expires_at).toBe('2026-07-24T12:00:00.000Z');
  await page.getByRole('link',{name:'管理新密钥',exact:true}).click();
  await expect(page).toHaveURL(new RegExp(`key=${replacement.id}`));
  await expect.poll(() => page.locator('[data-one-time-key],[data-created-token]').count()).toBe(0);
  await expect(page.locator(`[data-key-detail="${replacement.id}"] [data-key-task] [data-task-success="none"]`)).toBeVisible();
  await page.locator(`[data-key-id="${replacement.id}"]`).getByRole('link',{name:/配置客户端：/}).click();
  await expect(page.locator('#member-client-setup')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('key')).toBe(replacement.id);
  expect(worker.countKeys()).toBe(2);
});

test('configuration retains the exact key and any explicit service choice', async ({page,worker}) => {
  worker.seedCredentialTasks();
  worker.setQuotaDefault('grok',50);
  // A single-service key carries its service; a multi-service key leaves the choice open.
  for (const [id,name,client] of [['member-key','member workstation','codex'],['task-keep','task-keep',null]] as const) {
    await page.goto('/admin?area=me&view=keys');
    const setup = '/admin?area=me&view=keys&key='+id+(client ? '&client='+client : '')+'#member-client-setup';
    const link = page.locator(`[data-key-id="${id}"]`).getByRole('link',{name:'配置客户端：' + name,exact:true});
    await expect(link).toHaveAttribute('href',setup);
    await link.click();
    await expect(page).toHaveURL(setup);
    const setupSection = page.locator('#member-client-setup');
    await expect(setupSection.getByText(name,{exact:true})).toBeVisible();
    if (client) await expect(page.getByRole('tab',{name:'Codex CLI',exact:true})).toHaveAttribute('aria-selected','true');
    else await expect(page.getByText('选择要配置的客户端',{exact:true})).toBeVisible();
  }
  // A key's own service row names the service explicitly.
  await page.goto('/admin?area=me&view=keys&key=task-keep');
  const explicit = '/admin?area=me&view=keys&key=task-keep&client=grok#member-client-setup';
  const check = page.locator('[data-key-detail="task-keep"] [data-binding-surface="grok"]').getByRole('link',{name:'核对客户端配置',exact:true});
  await expect(check).toHaveAttribute('href',explicit);
  await check.click();
  await expect(page).toHaveURL(explicit);
  await expect(page.getByRole('tab',{name:'Grok Build',exact:true})).toHaveAttribute('aria-selected','true');
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test('held-key configuration is local-only and clears its input on departure',async({page,worker})=>{
  await page.goto('/admin?area=me&view=keys');
  const before=worker.requests.filter(request=>request.method!=='GET').length;
  const form=page.locator('[data-local-config-sync]');await expect(form).toBeVisible();
  await expect(form.getByRole('button',{name:'生成配置文件',exact:true})).toBeDisabled();
  await page.getByRole('tab',{name:'Codex CLI',exact:true}).click();
  // Deliberately invalid bearer; no corresponding hash exists in the fixture.
  const heldValue='cfwd_' + Buffer.alloc(32, 37).toString('base64url');
  await form.getByLabel('已有密钥').fill(heldValue);
  const download=page.waitForEvent('download');await form.getByRole('button',{name:'生成配置文件',exact:true}).click();await download;
  await expect(form.locator('[data-setup-feedback]')).toHaveAttribute('data-setup-feedback', 'success');
  expect(worker.requests.filter(request=>request.method!=='GET')).toHaveLength(before);
  const setupUrl=ORIGIN+'/admin?area=me&view=keys&client=codex';
  const requestsUrl=ORIGIN+'/admin?area=me&view=requests';
  const destination=worker.hold({method:'GET',path:'/admin',view:'requests'});
  // This journey deliberately holds the runtime. Normal repeat visits reuse
  // the immutable script; routing disables HTTP cache for this interruption probe.
  const bypassCache = (route: import('@playwright/test').Route) => route.continue();
  const scriptPattern = '**' + consoleClientPath();
  await page.route(scriptPattern, bypassCache);
  const script=worker.hold({method:'GET',path:consoleClientPath()});
  const help=page.locator('[data-task-help="configuration"]');
  await help.getByRole('button',{name:'安装与排错',exact:true}).click();
  const departure=help.getByRole('link',{name:'查看我的请求',exact:true}).click();
  try {
    await destination.entered;
    expect(page.url()).toBe(setupUrl);
  } finally {destination.release();}
  try {
    await script.entered;
    await expect(page).toHaveURL(requestsUrl);
    await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
  } finally {script.release(); await page.unroute(scriptPattern, bypassCache);}
  await departure;
  // Native click waits for commit; even visible SSR can precede document load.
  // Finish this departure before testing the separate Back journey.
  await page.waitForURL(requestsUrl,{waitUntil:'load'});
  await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
  await page.goBack();
  await page.waitForURL(setupUrl,{waitUntil:'load'});
  await expect(page.locator('#member-client-setup')).toBeVisible();
  expect(await page.locator('[name="existing_key"]').inputValue()==='').toBe(true);
  expect(await page.evaluate(held=>![localStorage,sessionStorage].some(store=>Object.values(store).some(value=>String(value).includes(held))),heldValue)).toBe(true);
});

test('unavailable key reads preserve local generation without selecting a substitute',async({page,worker})=>{
  worker.failRead('inventory');
  for(const key of ['member-key','not-owned']) {
    const response=await page.goto(`/admin?area=me&view=keys&key=${key}`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('[data-local-config-sync]')).toBeVisible();
    await expect(page.locator('[role=alert][data-read-state=unknown]')).toBeVisible();
    // No key is named as the configuration target while the inventory is unread.
    await expect(page.locator('#member-client-setup').getByRole('link',{name:'改为通用配置',exact:true})).toHaveCount(0);
    expect(await page.getByLabel('已有密钥',{exact:true}).inputValue()==='').toBe(true);
  }
  expect(worker.readFailures('inventory')).toBeGreaterThan(0);
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test('native result refresh cannot issue a second secret and GET return stays exact',async({browser,worker})=>{
  const context=await browser.newContext({baseURL:ORIGIN,proxy:{server:worker.proxy},ignoreHTTPSErrors:true,javaScriptEnabled:false});
  try{await authenticate(context,worker,'member');const page=await context.newPage();await page.goto('/admin?area=me&view=keys');await page.getByRole('link',{name:'创建密钥',exact:true}).click();
    const form=page.locator('[data-member-key-create]');await form.getByRole('textbox',{name:'名称',exact:true}).fill('Native laptop');await form.getByRole('checkbox',{name:'Codex',exact:true}).check();await form.getByRole('button',{name:'创建密钥',exact:true}).click();
    await expect.poll(()=>page.locator('[data-one-time-key]').isVisible()).toBe(true);expect(worker.countKeys()).toBe(2);
    await page.reload();await expect.poll(()=>page.locator('[data-member-result="confirmed"]').isVisible()).toBe(true);expect(await page.locator('[data-one-time-key]').count()).toBe(0);expect(worker.countKeys()).toBe(2);
    await page.getByRole('link',{name:'查看当前密钥',exact:true}).click();await expect(page).toHaveURL(/view=keys&key=key_ui_/);
    await page.goto('/admin?area=me&view=keys');await expect(page.getByLabel('已有密钥')).toBeDisabled();
  }finally{await context.close();}
});

test('enhanced expired-session rejection clears private member context and offers login',async({page,worker})=>{
  await page.goto('/admin?area=me&view=keys&key=member-key');
  worker.expireSessions();
  await openKeyEditor(page, 'rename');
  await page.locator('[data-key-detail="member-key"]').getByRole('button',{name:'保存名称',exact:true}).click();
  await expect(page.locator('[data-console-terminal-result]')).toBeVisible();
  await expect(page.getByRole('link',{name:'重新登录',exact:true})).toBeVisible();
  await expect(page.getByRole('link',{name:'重新登录',exact:true})).toHaveAttribute('href',`/login?${new URLSearchParams({return:'/admin?area=me&view=keys&key=member-key'})}`);
  await expect(page.locator('[data-key-id],[data-console-email],[data-member-nav]')).toHaveCount(0);
  expect(await page.locator('main').textContent()).not.toContain('操作结果尚未确认');
  expect(worker.keyMetadata().find(key=>key.id==='member-key')?.name).toBe('member workstation');
});


test('a stale replacement refuses newly unusable bindings while rename and revoke remain available',async({page,worker})=>{
  await page.goto('/admin?area=me&view=keys&key=member-key');
  const key=page.locator('[data-key-detail="member-key"]');
  await openKeyEditor(page, 'replace');
  await expect(key.getByRole('button',{name:'更换',exact:true})).toBeVisible();
  worker.setBoundCredentialStatus('reauth_required');
  await openKeyEditor(page, 'replace');
  await key.getByRole('button',{name:'更换',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'更换',exact:true}).click();
  await expect(page.locator('[data-member-feedback][data-error-code="replacement_bindings_unavailable"]')).toBeVisible();
  expect(await page.locator('[data-one-time-key]').count()).toBe(0);expect(worker.countKeys()).toBe(1);
  await page.reload();
  await expect(key.locator('[data-replacement-state="binding"]')).toBeVisible();
  await expect(key.getByRole('button',{name:'更换',exact:true})).toHaveCount(0);
  await openKeyEditor(page, 'rename');
  await expect(key.getByRole('button',{name:'保存名称',exact:true})).toBeVisible();
  await key.getByRole('button',{name:'撤销密钥',exact:true}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'撤销密钥',exact:true}).click();
  await expect(page.locator('[data-member-feedback]')).toHaveAttribute('data-state', 'success');
  expect(worker.keyMetadata()[0]?.status).toBe('revoked');
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path.endsWith('/replace'))).toHaveLength(1);
});

test('key identity, status and dates stay intact across the navigation and inventory transitions',async({page,worker})=>{
  worker.seedCredentialTasks();
  await page.goto('/admin?area=me&view=keys');
  const rows=page.getByRole('table',{name:'我的密钥',exact:true}).locator('tr[data-key-id]');
  expect(await rows.count()).toBeGreaterThan(1);
  // Use constant-width synthetic labels so the test does not depend on random fixtures.
  await rows.evaluateAll(items=>items.forEach((row,i)=>{
    row.querySelector('strong')!.textContent=i?'私人账户 Codex':'工作站密钥';
    row.querySelector('code')!.textContent='sample_number_001';
    const cells=row.querySelectorAll('td');
    cells[3]!.textContent='2027-12-13';
    cells[4]!.textContent=i?'2026-12-13':'2026-12-09';
  }));
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [320,390,751,752,753,999,1000,1016,1024,1440]){
    await page.setViewportSize({width,height:820});
    const issues=await rows.evaluateAll(items=>items.flatMap(row=>{
      const fields=row.querySelectorAll('code,[data-key-state],td:nth-child(2)>span,td:nth-child(4),td:nth-child(5)');
      const broken=[...fields].filter(field=>{
        // Measure the text itself: WebKit also reports a block child's own box for a
        // contents range, which is not a rendered line.
        const walker=document.createTreeWalker(field,NodeFilter.SHOW_TEXT);
        const rects:DOMRect[]=[];
        for(let text=walker.nextNode();text;text=walker.nextNode()){
          const range=document.createRange();
          range.selectNodeContents(text);
          rects.push(...[...range.getClientRects()].filter(rect=>rect.width>0));
        }
        const cell=field.closest('td')!.getBoundingClientRect();
        return rects.length===0 || rects.some(rect=>rect.top>rects[0]!.top+1 || rect.left<cell.left-1 || rect.right>cell.right+1);
      });
      const holder=row.closest('[data-slot=table-container]')!;
      return broken.length || holder.scrollWidth>holder.clientWidth+1 ? [broken.map(field=>field.tagName)] : [];
    }));
    expect(issues,String(width)).toEqual([]);
  }
});

test('members can inspect potential upstream operations without creating a key or invoking a provider', async ({page, worker}) => {
  await page.setViewportSize({width:390,height:844});
  await page.goto('/admin?area=me&view=catalog');
  await expect(page.locator('[data-catalog-scope="member"]')).toBeVisible();
  const keys = worker.countKeys();
  await page.locator('[data-operation="codex.responses"]').getByRole('link').click();
  await expect(page).toHaveURL(/area=me&view=catalog&op=codex.responses/);
  const selection = page.locator('[data-selected-operation="codex.responses"]');
  await expect(selection).toBeVisible();
  await expect(selection.locator('.technical').first()).toHaveText('POST /backend-api/codex/responses');
  await expect(selection.locator('[data-example] code')).toBeVisible();
  // The member's catalog never links into the organization's administration pages.
  await expect(page.locator('main a[href^="/admin?view="]')).toHaveCount(0);
  expect(worker.countKeys()).toBe(keys);
  expect(worker.requests.every(request => request.method === 'GET' && !request.path.startsWith('/backend-api/'))).toBe(true);
});

test('a member cannot start an organization connection test or egress change', async ({page, worker}) => {
  await page.goto('/admin?area=me&view=catalog');
  await expect(page.locator('main [data-action="connection-test"],main [data-action="egress-test"],main [data-action="egress-change"]')).toHaveCount(0);
  const status = await page.evaluate(async () => (await fetch('/me/verification', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({action: 'L1', upstream: 'chatgpt', egress: 'direct', confirm: true})
  })).status);
  expect(status).toBe(403);
  expect(worker.requests.some(request => request.path.startsWith('/backend-api/'))).toBe(false);
});
