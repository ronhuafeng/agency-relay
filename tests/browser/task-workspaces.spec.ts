import type { Page } from '@playwright/test';
import { openNativeConfirmation, test, expect } from './fixtures';

test('a narrow connection list opens each exact connection as its own page and returns to the list', async ({page,worker}) => {
  worker.seedAdminLayouts();
  await page.setViewportSize({width:390,height:900});
  await page.goto('/admin?view=credentials');
  await page.locator('[data-credential-key="chatgpt:fixture-codex"] a').first().click();
  await expect(page.locator('[data-credential-detail="chatgpt:fixture-codex"]')).toBeVisible();
  await expect(page.locator('[data-action="refresh-chatgpt"] button')).toBeVisible();
  await expect(page.locator('#credentials-list')).toHaveCount(0);
  await page.getByRole('navigation',{name:'位置',exact:true}).getByRole('link',{name:'上游连接',exact:true}).click();
  await page.locator('[data-credential-key="grok:fixture-grok"] a').first().click();
  await expect(page.locator('[data-credential-detail="grok:fixture-grok"]')).toBeVisible();
  await expect(page.locator('[data-credential-admission-form]')).toHaveCount(0);
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test('an unknown creation outcome recovers the current collection without reopening the old task on reload', async ({page,worker}) => {
  await page.goto('/admin?view=people&task=add-person&q=recovered');
  const form=page.locator('[data-dashboard-draft="person"]');
  await form.getByRole('textbox',{name:'组织邮箱',exact:true}).fill('recovered.person@example.test');
  const action=(await form.getAttribute('action'))!;
  const write=worker.hold({method:'POST',path:action});
  await form.getByRole('button',{name:'添加成员',exact:true}).click();
  await write.entered;
  const created=worker.person('recovered.person@example.test');
  expect(created?.role).toBe('user');
  await page.getByRole('button',{name:'停止等待',exact:true}).click();
  await expect(page.locator('[data-dashboard-notice]')).toContainText('操作结果尚未确认');
  await expect(form.getByRole('button',{name:'添加成员',exact:true})).toBeDisabled();
  write.release();
  const read=worker.hold({method:'GET',path:'/admin',view:'people'});
  await page.getByRole('link',{name:'查看当前状态',exact:true}).click();
  await read.entered;
  await expect(form.getByRole('button',{name:'添加成员',exact:true})).toBeDisabled();
  read.release();
  await expect(page.locator(`[data-user-id="${created!.id}"]`)).toBeVisible();
  expect(new URL(page.url()).searchParams.get('task')).toBeNull();
  expect(new URL(page.url()).searchParams.get('q')).toBe('recovered');
  await page.reload();
  await expect(page.locator('#add-person')).not.toBeVisible();
  await expect(page.locator(`[data-user-id="${created!.id}"]`)).toBeVisible();
  expect(worker.requests.filter(request=>request.method==='POST'&&request.path===action)).toHaveLength(1);
});

const CONFIGURE='/admin?view=people&person=member&key=member-key&task=configure-client';
/** The key page's configuration task opens on the selected key; this switches it to a key the administrator already holds. */
async function holdExistingKey(page: Page) {
  await page.locator('[data-setup-selected-key="member-key"]').getByRole('button',{name:'已有密钥',exact:true}).click();
  await expect(page.locator('[data-configuration-mode="held"]')).toBeVisible();
}

test('client drafts survive mode switches while held secrets and selected-key evidence stay with their key',async({page,worker})=>{
  worker.seedCredentialTasks();
  await page.goto(CONFIGURE);
  const selectedMode=page.getByRole('group',{name:'配置方式'}).getByRole('button',{name:/^(所选密钥|更换密钥)$/});
  await expect(page.getByRole('tab',{selected:true})).toHaveText('Codex CLI');
  await expect(page.locator('[data-client-verification="codex"]')).toBeVisible();
  await holdExistingKey(page);
  await page.getByRole('tab',{name:'xAI API',exact:true}).click();
  const form=page.locator('[data-local-config-sync]');
  await form.getByLabel('已有密钥',{exact:true}).fill('cfwd_invalid');
  await expect(page.getByRole('heading',{name:'xai-api.env',exact:true})).toBeVisible();
  await expect(form.locator('select[name="client"]')).toHaveValue('xai');
  // A held key's files never show the selected key's task evidence.
  await expect(page.locator('[data-client-verification]')).toHaveCount(0);
  await selectedMode.click();
  await expect(page.getByRole('tab',{selected:true})).toHaveText('Codex CLI');
  await expect(page.getByRole('tab',{name:'xAI API',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'已有密钥',exact:true}).click();
  await expect(page.getByRole('tab',{selected:true})).toHaveText('xAI API');
  await expect(form.locator('select[name="client"]')).toHaveValue('xai');
  await form.getByRole('button',{name:'放弃修改',exact:true}).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab',{name:'Codex CLI',exact:true})).toBeFocused();
  await expect(form.locator('select[name="client"]')).toHaveValue('');
  await expect(page.getByRole('tab',{selected:true})).toHaveCount(0);
  await expect(form.getByRole('button',{name:'生成配置文件',exact:true})).toBeDisabled();
  // Another key's task is its own document: no selected client, no held secret and no client choice carried over.
  await form.getByLabel('已有密钥',{exact:true}).fill('cfwd_invalid');
  await page.getByRole('tab',{name:'xAI API',exact:true}).click();
  await page.goto('/admin?view=people&person=member&key=task-move&task=configure-client');
  await expect(page.locator('[data-setup-selected-key="task-move"]')).toBeVisible();
  await expect(page.getByRole('tab',{selected:true})).toHaveCount(0);
  await page.locator('[data-setup-selected-key="task-move"]').getByRole('button',{name:'已有密钥',exact:true}).click();
  await expect(form.getByLabel('已有密钥',{exact:true})).toHaveValue('');
  await expect(form.locator('select[name="client"]')).toHaveValue('');
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test('discard focuses the restored client even when a frame precedes the React commit',async({page,worker})=>{
  await page.setViewportSize({width:390,height:900});
  await page.emulateMedia({colorScheme:'dark'});
  await page.goto(CONFIGURE);
  await holdExistingKey(page);
  await page.getByRole('tab',{name:'xAI API',exact:true}).click();
  const form=page.locator('[data-local-config-sync]');
  await form.getByRole('button',{name:'放弃修改',exact:true}).focus();
  // Hold scheduler tasks until after a frame. A frame is not a React commit barrier.
  await page.evaluate(()=>{
    const postMessage=MessagePort.prototype.postMessage;
    const pending:Array<()=>void>=[];
    MessagePort.prototype.postMessage=function(...args:[message:unknown,options?:Transferable[] | StructuredSerializeOptions]){
      pending.push(()=>Reflect.apply(postMessage,this,args));
    };
    addEventListener('fixture:release-render',()=>{
      MessagePort.prototype.postMessage=postMessage;
      pending.forEach(task=>task());
    },{once:true});
  });
  await page.keyboard.press('Enter');
  await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
    dispatchEvent(new Event('fixture:release-render'));
    resolve();
  }))));
  await expect(page.getByRole('tab',{name:'Codex CLI',exact:true})).toBeFocused();
  await expect(form.locator('select[name="client"]')).toHaveValue('');
  await expect(page.getByRole('heading',{name:'codex-config.toml',exact:true})).toHaveCount(0);
  await expect(form.getByRole('button',{name:'生成配置文件',exact:true})).toBeDisabled();
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

for(const script of [true,false]) test.describe(`pending OAuth task with script=${script}`,()=>{
  test.use({script});
  test('keeps its exact callback task until explicit departure and requires a fresh start afterward',async({page,worker})=>{
    worker.setBoundCredentialStatus('reauth_required');
    await page.goto('/admin?view=credentials&credential=chatgpt%3Afixture-codex');
    if(!script) {await openNativeConfirmation(page.locator('[data-action="oauth-chatgpt-start"]')); await page.locator('[data-action="oauth-chatgpt-start"] [data-confirmation-fallback] input').check();}
    await page.getByRole('button',{name:'重新连接',exact:true}).click();
    if(script) await page.getByRole('alertdialog').getByRole('button',{name:'重新连接',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[data-authorizing]')!==null);
    // Pending sessions are usable authority. Only scalar assertions; no DOM captures.
    expect(await page.locator('[data-mgmt-actions]').count()).toBe(0);
    expect(await page.locator('[data-authorizing] input[name="callback_url"]').evaluate(input=>input.matches(':disabled'))).toBe(false);
    expect(await page.locator('[data-action="oauth-chatgpt-complete"]').getAttribute('method')).toBe('post');
    await page.locator('[data-authorizing] [data-action="oauth-cancel"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-authorizing]')===null);
    expect(new URL(page.url()).searchParams.get('credential')).toBe('chatgpt:fixture-codex');
    await page.reload();
    await page.waitForFunction(()=>document.querySelector('[data-credential-detail="chatgpt:fixture-codex"]')!==null);
    expect(await page.locator('input[name="callback_url"]').count()).toBe(0);
    expect(await page.getByRole('button',{name:'重新连接',exact:true}).count()).toBe(1);
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(1);
  });
});

test('the held-key form does not inherit the selected key client',async({page,worker})=>{
 await page.goto(CONFIGURE);
 await expect(page.getByRole('tab',{selected:true})).toHaveText('Codex CLI');
 await holdExistingKey(page);
 await expect(page.getByRole('tab',{selected:true})).toHaveCount(0);
 await expect(page.locator('[data-local-config-sync] select[name="client"]')).toHaveValue('');
 await expect(page.getByRole('button',{name:'生成配置文件',exact:true})).toBeDisabled();
 expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});
