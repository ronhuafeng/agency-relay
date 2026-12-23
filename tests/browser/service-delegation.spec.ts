import type { Page } from '@playwright/test';
import { openNativeConfirmation, test, expect, authenticate, openMemberCreate, openKeyEditor, acceptUnknownOutcomeRead, expectNoPageOverflow } from './fixtures';
import { ORIGIN } from './worker';

async function createKey(page: Page, enhanced = true) {
  if (enhanced) await openMemberCreate(page);
  const form = page.locator('[data-member-key-create]');
  await form.getByRole('textbox', {name: '名称', exact: true}).fill('Automation key');
  await form.getByRole('checkbox', {name: 'Codex', exact: true}).check();
  await form.getByRole('button', {name: '创建密钥', exact: true}).click();
  // A failure reports only a boolean, never the secret-bearing result DOM.
  await expect.poll(() => page.locator('[data-one-time-key]').isVisible()).toBe(true);
}
async function leaveSecret(page: Page) {
  await page.getByRole('link', {name: '管理新密钥', exact: true}).click();
  await expect.poll(() => page.locator('[data-one-time-key],[data-created-token]').count()).toBe(0);
}

test.describe('delegated service management', () => {
  test.use({identity: 'member'});
  test('narrow enhanced create, rename, replace and setup retain the service context', async ({page, worker}) => {
    await page.setViewportSize({width: 390, height: 900});
    const id = await worker.seedDelegatedService(); const prefix = `/me/service-accounts/${id}`;
    worker.seedUsageTrends(id);
    await page.goto('/admin?area=me&view=home');
    await page.getByRole('link', {name: `Nightly build（${id}）`, exact: true}).click();
    await expect(page.locator('[data-member-view="home"]')).toHaveAttribute('data-service-id', id);
    await expect(page.getByRole('complementary', {name: '当前服务账号', exact: true})).toContainText('Nightly build');
    await page.getByRole('navigation',{name:'成员页面'}).getByRole('link', {name:'设置',exact:true}).click();
    await expect(page.locator('[data-key-id]')).toHaveCount(0);
    await expect(page.locator('[data-member-keys-enhanced="true"]')).toBeVisible();
    await expect(page.locator('[data-member-key-create]')).toBeVisible();
    await createKey(page);
    expect(await page.locator('[data-one-time-key] h1').textContent()).toBe('Nightly build · 密钥已创建');
    expect(await page.evaluate(() => {
      const value = document.querySelector('[data-created-token]')?.textContent;
      return Boolean(value) && ![localStorage, sessionStorage].some(store => Object.values(store).some(item => String(item).includes(value!)))
        && !JSON.stringify(history.state).includes(value!) && !location.href.includes(value!);
    })).toBe(true);
    expect(await page.evaluate(async () => (await caches.keys()).length)).toBe(0);
    expect(worker.countKeys(id)).toBe(1); expect(worker.countKeys()).toBe(1);
    await leaveSecret(page); await expect(page).toHaveURL(new RegExp(`${prefix}\\?view=keys&key=`));
    const first = worker.keyMetadata(id)[0]!; const key = page.locator(`[data-key-detail="${first.id}"]`);
  await openKeyEditor(page, 'rename');
    await key.getByRole('textbox', {name: '密钥名称', exact: true}).fill('Build runner');
  await openKeyEditor(page, 'rename');
    await key.getByRole('button', {name: '保存名称', exact: true}).click();
    await expect(page.locator('[data-member-feedback]')).toHaveAttribute('data-refresh', 'current');
    expect(worker.keyMetadata(id)[0]?.name).toBe('Build runner');
  await openKeyEditor(page, 'replace');
    await key.getByRole('combobox', {name: '有效期', exact: true}).selectOption({label: '30 天'});
  await openKeyEditor(page, 'replace');
    await key.getByRole('button', {name: '更换', exact: true}).click();
    await expect(page.getByRole('alertdialog')).toContainText(id);
    await page.getByRole('alertdialog').getByRole('button', {name: '更换', exact: true}).click();
    await expect.poll(() => page.locator('[data-one-time-key]').isVisible()).toBe(true);
    expect(await page.locator('[data-one-time-key]').evaluate(node => node.textContent?.includes('仍可认证'))).toBe(true);
    const saveResult=page.getByRole('region',{name:'现在保存一次性密钥',exact:true});
    await expect.poll(()=>saveResult.locator('[data-created-token]').isVisible()).toBe(true);
    await expect.poll(()=>saveResult.locator('[data-client-setup]').count()).toBe(0);
    await leaveSecret(page);
    const replacement = worker.keyMetadata(id).find(row => row.id !== first.id)!;
    const relatedVersions=page.locator(`[data-key-detail="${replacement.id}"]`).getByRole('region',{name:'同一密钥的其他版本',exact:true});
    await expect(relatedVersions.getByRole('link')).toHaveAttribute('href',prefix+'?view=keys&key='+first.id);
    await expect(relatedVersions.locator('[data-related-key-state]')).toHaveAttribute('data-related-key-state','active');
    expect(replacement.family_id).toBe(first.family_id); expect(replacement.expires_at).toBe('2026-07-24T12:00:00.000Z');
    await expect(page.locator(`[data-key-detail="${replacement.id}"] [data-key-task] [data-task-success="none"]`)).toBeVisible();
    await page.locator(`[data-key-id="${replacement.id}"]`).getByRole('link', {name: /配置客户端：/}).click();
    // Client configuration lives on the service's keys page, scoped to the replacement key.
    await expect(page).toHaveURL(prefix+'?view=keys&key='+replacement.id+'&client=codex#member-client-setup');
    await expect(page.locator('[data-task-help="configuration"]')).toBeVisible();
    await expect(page.locator('[data-service-id]')).toHaveAttribute('data-service-id',id);
    // The service's own allowance, not the manager's, on the service's records.
    await page.getByRole('navigation',{name:'成员页面'}).getByRole('link',{name:'记录',exact:true}).click();
    await page.getByRole('navigation',{name:'记录',exact:true}).getByRole('link',{name:'用量与额度',exact:true}).click();
    await expect(page).toHaveURL(new RegExp(`${prefix}\\?view=usage`));
    const quota = page.locator('[data-member-quota]');
    const codexQuota = quota.locator('[data-surface=codex]');
    await expect(codexQuota.locator('[data-credit-remaining]')).toHaveText('12');
    await expect(codexQuota).toContainText('0 / 12');
    await expect(codexQuota.getByRole('img', {name: 'Codex 本月已用 0%', exact: true})).toBeVisible();
    await expect(quota).toContainText('2026-07-01 重置');
    await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
    await expect(page).toHaveURL(prefix + '?view=usage&range=30d');
    const serviceMetric = page.getByRole('combobox', {name: '图表指标', exact: true});
    await expect(serviceMetric).toHaveValue('count');
    await serviceMetric.selectOption('starts');
    await expect(page.locator('[data-chart-day="2026-06-24"] [data-daily-capability="image_generation"] rect[data-series-color]')).toHaveAttribute('aria-label', /媒体开始（次）：2$/);
    await expect(page.locator('[data-service-id]')).toHaveAttribute('data-service-id', id);
    await expect(page.locator('a[download]')).toHaveAttribute('href', prefix + '/usage?from=2026-05-26&to=2026-06-24');
    await expectNoPageOverflow(page);
    await page.goto('/admin?area=me&view=keys'); await expect(page.locator('[data-key-id]')).toHaveCount(1);
    await expect(page.locator('[data-key-id]')).toHaveAttribute('data-key-id', 'member-key');
  });

  test('transfer warns that bearers remain, rejects a stale owner write, and offers separate admin revocation', async ({page, browser, worker}) => {
    const id = await worker.seedDelegatedService(); const prefix = `/me/service-accounts/${id}`;
    await page.goto(prefix + '?view=keys'); await createKey(page);
    const oldToken = await page.locator('[data-created-token]').evaluate(node => node.textContent ?? '');
    await leaveSecret(page);
    const keyId = String(worker.keyMetadata(id)[0]!.id);
    const oldConfirmation = await page.context().newPage();
    const admin = await browser.newContext({baseURL: ORIGIN, proxy: {server: worker.proxy}, ignoreHTTPSErrors: true});
    try {
      await oldConfirmation.goto(prefix + '?view=keys&key=' + keyId);
      await oldConfirmation.locator(`[data-key-detail="${keyId}"]`).getByRole('button', {name:'撤销密钥', exact:true}).click();
      await expect(oldConfirmation.getByRole('alertdialog')).toContainText(id);
      await authenticate(admin, worker, 'admin'); const manager = await admin.newPage();
      await manager.goto(`/admin?view=people&person=${id}&section=access`);
      const form = manager.locator(`form[action="/admin/ui/services/${id}/owner"]`);
      await form.getByRole('combobox', {name: '新的管理人'}).selectOption('user:other');
      await form.getByRole('button', {name: '更新管理人', exact: true}).click();
      await expect(manager.getByRole('alertdialog')).toContainText((await form.getAttribute('data-confirmation-details'))!);
      await expect(manager.getByRole('alertdialog')).toContainText('other@example.test');
      await manager.getByRole('alertdialog').getByRole('button', {name: '取消', exact: true}).click();
      expect(worker.serviceOwner(id)?.owner_user_id).toBe('member');
      await form.getByRole('button', {name: '更新管理人', exact: true}).click();
      await manager.getByRole('alertdialog').getByRole('button', {name: '更新管理人', exact: true}).click();
      await expect(manager.locator('[data-mutation-flash="service_owner_changed"] a')).toHaveAttribute('href', new RegExp(encodeURIComponent(id)));
      expect(worker.serviceOwner(id)?.owner_user_id).toBe('other'); expect(worker.keyMetadata(id)[0]?.status).toBe('active');
      const staleRevoke = oldConfirmation.waitForResponse(response=>response.request().method()==='POST' && new URL(response.url()).pathname===`${prefix}/keys/${keyId}/revoke`);
      await oldConfirmation.getByRole('alertdialog').getByRole('button', {name:'撤销密钥',exact:true}).click();
      expect((await staleRevoke).status()).toBe(404);
      await expect(oldConfirmation.locator('[data-console-recovery]')).toBeVisible();
      expect((await oldConfirmation.goto(prefix + '?view=keys&key=' + keyId))?.status()).toBe(404);
      expect(await worker.probeCodexModels(oldToken)).toEqual({status:200,calls:1});
      await openKeyEditor(page, 'rename');
      await page.locator(`[data-key-detail="${keyId}"]`).getByRole('textbox', {name: '密钥名称', exact: true}).fill('Rejected former-owner rename');
      const rejected = page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===`${prefix}/keys/${keyId}/rename`);
      await page.locator(`[data-key-detail="${keyId}"]`).getByRole('button', {name: '保存名称', exact: true}).click();
      const response=await rejected;
      expect(response.status()).toBe(404);
      expect(response.headers()['content-type']?.includes('application/json')).toBe(true);
      expect((await response.json()).error.code).toBe('service_not_found');
      await expect(page.locator('[data-console-recovery]')).toBeVisible();
      await expect(page.locator('[data-console-recovery] [data-console-outcome]')).toHaveAttribute('data-console-outcome', 'rejected');
      expect(await page.locator('[data-slot=sidebar-wrapper],[data-console-email],[data-service-id],[data-key-detail],[data-ui-props]').count()).toBe(0);
      expect(worker.keyMetadata(id)[0]?.name).toBe('Automation key');
      expect(worker.keyMetadata(id)[0]?.status).toBe('active');expect(worker.countKeys(id)).toBe(1);
      expect(worker.requests.filter(request=>request.method==='POST'&&request.path===`${prefix}/keys/${keyId}/rename`)).toHaveLength(1);
      await manager.goto(`/admin?view=people&person=${id}&section=keys`);
      await expect(manager.locator(`[data-advanced-keys] [data-key-id="${keyId}"]`)).toBeVisible();
      await authenticate(admin,worker,'other');
      await manager.goto(prefix + '?view=keys&key=' + keyId);
      await openKeyEditor(manager,'replace');
      await manager.locator(`[data-key-detail="${keyId}"]`).getByRole('button',{name:'更换',exact:true}).click();
      await manager.getByRole('alertdialog').getByRole('button',{name:'更换',exact:true}).click();
      await expect.poll(() => manager.locator('[data-created-token]').isVisible()).toBe(true);
      const newToken = await manager.locator('[data-created-token]').evaluate(node=>node.textContent ?? '');
      await leaveSecret(manager);
      expect(await worker.probeCodexModels(newToken)).toEqual({status:200,calls:1});
      expect(await worker.probeCodexModels(oldToken)).toEqual({status:200,calls:1});
      await manager.goto(prefix + '?view=keys&key=' + keyId);
      await manager.locator(`[data-key-detail="${keyId}"]`).getByRole('button', {name: '撤销密钥', exact: true}).click();
      await manager.getByRole('alertdialog').getByRole('button', {name: '撤销密钥', exact: true}).click();
      await expect(manager.locator('[data-member-feedback]')).toHaveAttribute('data-refresh', 'current');
      expect(worker.keyMetadata(id).find(key => key.id === keyId)?.status).toBe('revoked');
      expect(await worker.probeCodexModels(oldToken)).toEqual({status:401,calls:0});
      expect(await worker.probeCodexModels(newToken)).toEqual({status:200,calls:1});
    } finally { await oldConfirmation.close(); await admin.close(); }
  });

  test('stopping the wait for service creation leads to readback without a repeated write', async ({page, worker}) => {
    const id = await worker.seedDelegatedService(); const prefix = `/me/service-accounts/${id}`;
    await page.goto(prefix + '?view=keys'); const gate = worker.hold({method: 'POST', path: prefix + '/keys'});
    await openMemberCreate(page);
    const form = page.locator('[data-member-key-create]');
    await form.getByRole('textbox', {name: '名称', exact: true}).fill('Uncertain build');
    await form.getByRole('checkbox', {name: 'Codex', exact: true}).check();
    await form.getByRole('button', {name: '创建密钥', exact: true}).click();
    await gate.entered; await page.getByRole('button', {name: '停止等待', exact: true}).click(); gate.release();
    await expect(page.locator('[data-member-feedback]')).toContainText('结果尚未确认');
    await expect(form.getByRole('button', {name: '创建密钥', exact: true})).toBeDisabled();
    await acceptUnknownOutcomeRead(page, page.getByRole('link', {name: '查看当前密钥', exact: true}));
    const issued = worker.keyMetadata(id)[0]!;
    await expect(page).toHaveURL(prefix + '?view=keys&key=' + issued.id);
    await expect(page.locator(`[data-key-detail="${issued.id}"]`)).toBeVisible();
    expect(worker.requests.filter(request => request.method === 'POST' && request.path === prefix + '/keys')).toHaveLength(1);
    expect(await page.locator('[data-one-time-key]').count()).toBe(0);
  });
});

test.describe('native delegated recovery', () => {
  test.use({identity: 'member', script: false});
  test('native creation replay stays metadata-only and a disabled service remains revocable', async ({page, worker}) => {
    const id = await worker.seedDelegatedService(); const prefix = `/me/service-accounts/${id}`;
    const otherService = await worker.seedDelegatedService("Nightly build - staging");
    await page.goto(`/me/service-accounts/${otherService}?view=keys`);
    await createKey(page, false);
    const otherServiceToken = await page.locator('[data-created-token]').evaluate(node => node.textContent ?? '');
    worker.setServiceStatus(id, 'disabled'); await page.goto(prefix + '?view=home');
    const codex = page.locator('[data-surface=codex]');
    await expect(page.locator('[data-service-id]')).toHaveAttribute('data-service-status','disabled');
    await expect(codex.getByRole('link',{name:'创建密钥',exact:true})).toHaveCount(0);
    worker.setServiceStatus(id, 'active'); await page.reload();
    await codex.getByRole('link',{name:'创建密钥',exact:true}).click();
    await createKey(page, false); expect(worker.countKeys(id)).toBe(1);
    await page.reload(); await expect.poll(() => page.locator('[data-member-result="confirmed"]').isVisible()).toBe(true);
    expect(await page.locator('[data-one-time-key]').count()).toBe(0); expect(worker.countKeys(id)).toBe(1);
    await page.getByRole('link', {name: '查看当前密钥', exact: true}).click();
    await expect(page).toHaveURL(new RegExp(`${prefix}\\?view=keys&key=`));
    worker.setServiceStatus(id, 'disabled'); await page.reload();
    await expect(page.locator('[data-member-key-create] button')).toBeDisabled();
    await expect(page.getByRole('button', {name: '更换', exact: true})).toHaveCount(0);
    await expect(page.locator('[data-key-detail]:visible [data-replacement-state="service-disabled"]')).toBeVisible();
    const form = page.locator(`form[action="${prefix}/keys/revoke-all"]`);
    await page.locator('button[popovertarget=key-bulk-actions]').click();
    await openNativeConfirmation(form);
    await expect(form.getByRole('checkbox')).toHaveAccessibleName(new RegExp(id));
    await expect(form.getByRole('checkbox')).not.toHaveAccessibleName(new RegExp(otherService));
    await form.getByRole('checkbox').check(); await form.locator('button[type=submit]').click();
    await expect(page.locator('[data-member-result="confirmed"]')).toBeVisible();
    worker.setServiceStatus(id, 'active'); await page.getByRole('link', {name: '查看当前密钥', exact: true}).click();
    await expect(page.locator('[data-key-state="revoked"]')).toHaveCount(1);
    expect(worker.keyMetadata(id)[0]?.status).toBe('revoked'); expect(worker.keyMetadata()[0]?.status).toBe('active');
    expect(worker.keyMetadata(otherService)[0]?.status).toBe('active');
    expect(await worker.probeCodexModels(otherServiceToken)).toEqual({status:200,calls:1});
  });
});

test.describe('service owner review regressions', () => {
  test.use({identity:'admin'});
  test('a disabled owner cannot disappear through omitted Chromium FormData', async ({page,worker}) => {
    const id=await worker.seedDelegatedService();
    await page.goto('/admin?view=people&person=member');
    await page.locator('[data-action="user-status"]').locator('button[type=submit]').click();
    await page.getByRole('alertdialog').getByRole('button',{name:'停用账号',exact:true}).click();
    await expect(page.locator('[data-mutation-flash="user_status"]')).toBeVisible();
    await page.goto(`/admin?view=people&person=${id}&section=access`);
    const form=page.locator(`form[action="/admin/ui/services/${id}/owner"]`);
    const result=await form.evaluate(async node=>{
      const form=node as HTMLFormElement; const fields=new FormData(form);
      const response=await fetch(form.action,{method:'POST',body:new URLSearchParams([...fields] as [string,string][]),headers:{Accept:'text/html'}});
      return {ownerPresent:fields.has('owner_user_id') || fields.has('owner_selection'),status:response.status};
    });
    expect(result).toEqual({ownerPresent:false,status:400});
    expect(worker.serviceOwner(id)).toEqual({owner_user_id:'member',revision:1});
    await expect(form.getByRole('combobox',{name:'新的管理人'})).toHaveValue('');
    await expect(page.locator('[data-service-manager]').locator('[data-owner-status]')).toHaveAttribute('data-owner-status','disabled');
    await form.getByRole('combobox',{name:'新的管理人'}).selectOption('remove');
    await form.getByRole('button',{name:'更新管理人',exact:true}).click();
    await expect(page.getByRole('alertdialog')).toContainText((await form.locator('select[name="owner_selection"] option[value="remove"]').textContent())!);
    await page.getByRole('alertdialog').getByRole('button',{name:'更新管理人',exact:true}).click();
    await expect(page.locator('[data-mutation-flash="service_owner_changed"]')).toBeVisible();
    expect(worker.serviceOwner(id)).toEqual({owner_user_id:null,revision:2});
    await form.getByRole('combobox',{name:'新的管理人'}).selectOption('user:other');
    await form.getByRole('button',{name:'更新管理人',exact:true}).click();
    await expect(page.getByRole('alertdialog')).toContainText('other@example.test');
    await page.getByRole('alertdialog').getByRole('button',{name:'更新管理人',exact:true}).click();
    await expect.poll(()=>worker.serviceOwner(id)?.revision).toBe(3);
    await expect(form.locator('[name="expected_revision"]')).toHaveValue('3');
    expect(worker.serviceOwner(id)?.owner_user_id).toBe('other');
  });

  test('human offboarding names surviving service credentials and offers a separate exact-key revoke', async ({page,worker})=>{
    await page.setViewportSize({width:390,height:900});
    const id=await worker.seedDelegatedService();const prefix=`/me/service-accounts/${id}`;
    await page.goto(prefix+'?view=keys');await createKey(page);await leaveSecret(page);
    const keyId=String(worker.keyMetadata(id)[0]!.id);
    await page.goto('/admin?view=people&person=member&section=access');
    const impact=page.locator('[data-assigned-service-impact]');
    await expect(impact).toContainText('Nightly build');await expect(impact).toContainText('Automation key');
    await expectNoPageOverflow(page);
    await expect(impact.getByRole('link',{name:'Automation key',exact:true})).toHaveAttribute('href',prefix+'?view=keys&key='+keyId);
    const form=page.locator('[data-action="user-status"]');
    await form.locator('button[type=submit]').click();
    // The dialog presents exactly the human-disable confirmation the form carries.
    await expect(form).toHaveAttribute('data-next-status', 'disabled');
    await expect(page.getByRole('alertdialog')).toContainText((await form.getAttribute('data-confirmation'))!);
    await expect(page.getByRole('alertdialog')).toContainText((await form.getAttribute('data-confirmation-details'))!);
    await page.getByRole('alertdialog').getByRole('button',{name:'取消',exact:true}).click();
    expect(worker.status('member')).toBe('active');expect(worker.keyMetadata(id)[0]?.status).toBe('active');
    await form.locator('button[type=submit]').click();
    await page.getByRole('alertdialog').getByRole('button',{name:'停用账号',exact:true}).click();
    await expect(page.locator('[data-mutation-flash="user_status"]')).toBeVisible();
    expect(worker.status('member')).toBe('disabled');expect(worker.status(id)).toBe('active');expect(worker.serviceOwner(id)?.owner_user_id).toBe('member');expect(worker.keyMetadata(id)[0]?.status).toBe('active');
    // A change of account status opens the account's default tab; its managed services stay on 权限.
    await page.locator('[data-page-tab="access"]').click();
    await impact.getByRole('link',{name:'Automation key',exact:true}).click();
    await expect(page).toHaveURL(prefix+'?view=keys&key='+keyId);
    await page.locator(`[data-key-detail="${keyId}"]`).getByRole('button',{name:'撤销密钥',exact:true}).click();
    await page.getByRole('alertdialog').getByRole('button',{name:'撤销密钥',exact:true}).click();
    await expect(page.locator('[data-member-feedback]')).toHaveAttribute('data-refresh', 'current');
    expect(worker.keyMetadata(id)[0]?.status).toBe('revoked');
  });
});

test.describe('native owner removal',()=>{
  test.use({identity:'admin',script:false});
  test('native disabled-owner form requires an explicit choice before removing assignment',async({page,worker})=>{
    const id=await worker.seedDelegatedService();
    await page.goto('/admin?view=people&person=member');
    const status=page.locator('[data-action="user-status"]');await openNativeConfirmation(status);await status.getByRole('checkbox').check();await status.locator('button[type=submit]').click();
    await expect(page.locator('[data-mutation-flash="user_status"]')).toBeVisible();
    await page.goto(`/admin?view=people&person=${id}&section=access`);
    const form=page.locator(`form[action="/admin/ui/services/${id}/owner"]`);
    expect(await form.evaluate(node=>(node as HTMLFormElement).checkValidity())).toBe(false);
    await openNativeConfirmation(form);
    await form.getByRole('checkbox').check();await form.getByRole('button',{name:'更新管理人',exact:true}).click();
    expect(worker.serviceOwner(id)).toEqual({owner_user_id:'member',revision:1});
    await form.getByRole('combobox',{name:'新的管理人'}).selectOption('remove');
    await form.getByRole('button',{name:'更新管理人',exact:true}).click();
    await expect(page.locator('[data-mutation-flash="service_owner_changed"]')).toBeVisible();
    expect(worker.serviceOwner(id)).toEqual({owner_user_id:null,revision:2});
  });
});
