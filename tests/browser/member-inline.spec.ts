import { test, expect, authenticate, openKeyEditor, openManagement, openMemberCreate, acceptUnknownOutcomeRead } from './fixtures';
import { NOW } from './worker';

test.use({identity: 'member'});

test('a key opens its own page from the list and returns to it', async ({page, worker}) => {
  worker.seedSetupOverlap('member', 'Workstation');
  await page.goto('/admin?area=me&view=keys');
  await expect(page.locator('[data-key-detail]')).toHaveCount(0);
  await page.locator('[data-key-id="member-setup-old"] th a').focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/admin?area=me&view=keys&key=member-setup-old');
  await expect(page.locator('[data-key-detail]')).toHaveAttribute('data-key-detail', 'member-setup-old');
  // The other version of the same key is one step away, and says which one it is.
  await page.locator('[data-key-versions]').getByRole('link', {name: 'display_member_new', exact: true}).click();
  await expect(page.locator('[data-key-detail]')).toHaveAttribute('data-key-detail', 'member-setup-new');
  await openKeyEditor(page, 'rename');
  await expect(page).toHaveURL('/admin?area=me&view=keys&key=member-setup-new&task=rename');
  await page.locator('[data-key-detail]').getByRole('link', {name: '取消', exact: true}).click();
  await expect(page).toHaveURL('/admin?area=me&view=keys&key=member-setup-new');
  await expect(page.locator('form[action$="/rename"]')).toHaveCount(0);
  await page.getByRole('navigation', {name: '位置', exact: true}).getByRole('link').first().click();
  await expect(page.locator('tr[data-key-id="member-setup-new"]')).toBeVisible();
  expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
});

test('opening creation focuses its form and cancelling returns to the action, keeping what was typed', async ({page, worker}) => {
  await page.goto('/admin?area=me&view=keys');
  const form = page.locator('[data-member-key-create]');
  await expect(form).toBeHidden();
  const create = page.getByRole('link', {name: '创建密钥', exact: true});
  await create.focus();
  await page.keyboard.press('Enter');
  await expect(form).toBeVisible();
  await expect(page.locator('#member-key-form')).toBeFocused();
  // Creation covers nothing: the keys stay where they were, below it.
  await expect(page.locator('tr[data-key-id="member-key"]')).toBeVisible();
  await form.getByRole('textbox', {name: '名称', exact: true}).fill('Unfinished');
  await form.getByRole('link', {name: '取消', exact: true}).click();
  await expect(form).toBeHidden();
  await expect(create).toBeFocused();
  await openMemberCreate(page);
  await expect(form.getByRole('textbox', {name: '名称', exact: true})).toHaveValue('Unfinished');
  expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
});

test('an open creation form holds back a changed list until it is cancelled', async ({page, worker}) => {
  await page.clock.install({time: new Date(NOW)});
  await page.goto('/admin?area=me&view=keys');
  await openMemberCreate(page);
  const row = page.locator('[data-key-id="member-key"] [data-key-state]');
  worker.expireKey('member-key');
  // Nothing is typed and focus is outside the form: only the open form can hold the list.
  const read = async () => { await page.locator('main#content').focus(); worker.advanceClock(120000); await page.clock.fastForward(120000); };
  await read();
  await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'stale');
  await expect(page.locator('[data-member-key-create]')).toBeVisible();
  await expect(row).toHaveAttribute('data-key-state', 'active');
  await page.locator('[data-member-key-create]').getByRole('link', {name: '取消', exact: true}).click();
  await read();
  await expect(row).toHaveAttribute('data-key-state', 'expired');
  await expect(page.locator('[data-member-key-create]')).toBeHidden();
});

test('a key page follows its key while nothing is being edited, and never under an open task', async ({page, worker}) => {
  await page.clock.install({time: new Date(NOW)});
  await page.goto('/admin?area=me&view=keys&key=member-key&task=rename');
  const detail = page.locator('[data-key-detail="member-key"]');
  await detail.getByRole('textbox', {name: '密钥名称', exact: true}).fill('Unfinished name');
  worker.expireKey('member-key');
  await page.locator('main#content').focus();
  worker.advanceClock(120000);
  await page.clock.fastForward(120000);
  await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'stale');
  await expect(detail).toHaveAttribute('data-key-state', 'active');
  await expect(detail.getByRole('textbox', {name: '密钥名称', exact: true})).toHaveValue('Unfinished name');
  await page.goto('/admin?area=me&view=keys');
  await expect(page.locator('[data-key-id="member-key"] [data-key-state]')).toHaveAttribute('data-key-state', 'expired');
  expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
});

test('an unknown write result locks the page\'s other key actions until an authorized reread', async ({page, worker}) => {
  await page.goto('/admin?area=me&view=keys&key=member-key');
  await openKeyEditor(page, 'rename');
  const key = page.locator('[data-key-detail="member-key"]');
  await key.getByRole('textbox', {name: '密钥名称', exact: true}).fill('Unconfirmed rename');
  const write = worker.hold({method: 'POST', path: '/me/keys/member-key/rename'});
  await key.getByRole('button', {name: '保存名称', exact: true}).click();
  await write.entered;
  write.release(503);
  await expect(page.locator('[data-member-feedback]')).toContainText('操作结果尚未确认');
  await expect(page.locator('main')).toHaveAttribute('data-console-writes-blocked');
  await expect((await openManagement(page)).getByRole('button', {name: '撤销密钥', exact: true})).toBeDisabled();
  await page.keyboard.press('Escape');
  expect(worker.requests.filter(request => request.method === 'POST')).toHaveLength(1);
  const recovery = page.locator('[data-member-feedback]').getByRole('link', {name: '查看当前密钥', exact: true});
  await expect(recovery).toHaveAttribute('href', '/admin?area=me&view=keys&key=member-key');
  await acceptUnknownOutcomeRead(page, recovery);
  await expect(page).toHaveURL('/admin?area=me&view=keys&key=member-key');
  await expect(page.locator('main')).not.toHaveAttribute('data-console-writes-blocked');
  expect(worker.requests.filter(request => request.method === 'POST')).toHaveLength(1);
  await openKeyEditor(page, 'rename');
  await expect(key.getByRole('button', {name: '保存名称', exact: true})).toBeEnabled();
});

test('a known withdrawn service owner rejection removes the old service scope without replay',async({page,worker})=>{
  const service=await worker.seedDelegatedService();
  await page.goto(`/me/service-accounts/${service}?view=keys`);
  await openMemberCreate(page);
  const form=page.locator('[data-member-key-create]');
  await form.getByRole('textbox',{name:'名称',exact:true}).fill('Rejected synthetic creation');
  await form.getByRole('checkbox',{name:'Codex',exact:true}).check();
  worker.withdrawServiceOwner(service);
  await form.getByRole('button',{name:'创建密钥',exact:true}).click();
  await expect(page.locator('[data-console-recovery]')).toBeVisible();
  expect(await page.locator('[data-slot=sidebar-wrapper],[data-console-email],[data-service-id],[data-key-id],[data-ui-props]').count()).toBe(0);
  await expect(page.locator('[data-console-recovery] [data-console-outcome]')).toHaveAttribute('data-console-outcome', 'rejected');
  expect(worker.countKeys(service)).toBe(0);
  expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(1);
});
test.describe("first visit with tool access and no provider allowance", () => {
  test.use({runtime:true, identity:"member", viewport:{width:390,height:844}});
  test("reaches the exact permitted tool from home and hides it from another member", async ({page,context,worker}) => {
    await page.goto("/admin?area=me&view=home");
    const main = page.getByRole("main");
    await expect(main.locator('[data-service-reason="zero"]')).toHaveCount(3);
    const destination = "/admin?area=me&view=integrations&installation=google-stitch";
    const tool = main.locator(`a[href="${destination}"]`);
    await expect(tool).toContainText("Google Stitch");
    await tool.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(destination);
    await expect(main.getByRole("heading",{name:"Google Stitch",exact:true})).toBeVisible();
    await authenticate(context,worker,"other");
    for (const view of ["home", "integrations"]) {
      await page.goto(`/admin?area=me&view=${view}`);
      await expect(main.locator(`a[href="${destination}"]`)).toHaveCount(0);
      await expect(main.locator("[data-tools-read-state]")).toHaveCount(0);
    }
    expect((await page.goto(destination))?.status()).toBe(404);
  });
});
