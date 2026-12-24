import { test, expect, openManagement } from './fixtures';
import { ORIGIN } from './worker';

type Page = import('@playwright/test').Page;
const openAccountTask = async (page: Page, name: string) => (await openManagement(page)).getByRole('link', {name, exact:true}).click();

test('service name conflicts stay with the submitted field and preserve the original service', async ({page, worker}) => {
  const existing = await worker.seedDelegatedService();
  worker.setServiceStatus(existing, 'disabled');
  await page.goto('/admin?view=people&task=add-service');
  const create = page.locator('#add-service');
  const name = create.getByRole('textbox', {name:'服务名称'});
  const conflict = '[role="alert"][data-error-code="service_name_conflict"]';
  await name.fill(' NIGHTLY build ');
  await create.getByRole('button', {name:'创建服务账号', exact:true}).click();
  await expect(create.locator(conflict)).toBeVisible();
  await expect(name).toHaveValue(' NIGHTLY build ');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  expect(worker.serviceCount()).toBe(1);
  await name.fill('Monthly build');
  await create.getByRole('button', {name:'创建服务账号', exact:true}).click();
  await expect(page.locator('[data-mutation-flash="service_changed"]')).toBeVisible();
  const detail = page.locator('[data-person-detail]');
  const id = await detail.getAttribute('data-person-detail');
  expect(worker.serviceIdentity(id!)?.display_name).toBe('Monthly build');
  // The name is edited in a task the account's menu opens.
  await openAccountTask(page, '重命名');
  const rename = detail.getByRole('textbox', {name:'服务名称'});
  await rename.fill('Nightly build');
  await detail.getByRole('button', {name:'保存名称'}).click();
  await expect(detail.locator(conflict)).toBeVisible();
  await expect(rename).toHaveValue('Nightly build');
  await expect(rename).toHaveAttribute('aria-invalid', 'true');
  expect(worker.serviceIdentity(id!)?.display_name).toBe('Monthly build');
  expect(worker.serviceIdentity(existing)).toMatchObject({display_name:'Nightly build', status:'disabled'});
});

test('admin creates and renames the exact service, then disables and enables it without login controls', async ({ page, worker }) => {
  await page.goto('/admin?view=people');
  await page.locator('[aria-controls=add-service]').click();
  await expect(page.locator('#add-service')).toBeVisible();
  await page.getByRole('textbox', { name: '服务名称', exact: true }).fill('Nightly builds');
  await page.locator('#add-service').getByRole('button', { name: '创建服务账号',exact:true }).click();
  await expect(page.locator('[data-mutation-flash="service_changed"]')).toHaveAttribute('data-service-action', 'create');
  await expect(page.locator('[data-mutation-flash="service_changed"]')).toContainText('Nightly builds');
  const id = await page.locator('[data-person-detail]').getAttribute('data-person-detail');
  expect(id).toBeTruthy();
  expect(worker.serviceIdentity(id!)).toMatchObject({ account_kind: 'service', display_name: 'Nightly builds', email: null, role: 'user', status: 'active' });
  const menu = await openManagement(page);
  await expect(menu.getByRole('button')).toHaveText(['停用账号']);
  await expect(menu.getByRole('link')).toHaveText(['重命名']);
  await page.keyboard.press('Escape');
  // A new service account starts with every service quota disabled.
  await expect(page.locator('[data-credit-allowances] [data-credit-surface]')).toHaveCount(3);
  await expect(page.locator('[data-credit-allowances] [data-credit-surface][data-credit-mode="disabled"]')).toHaveCount(3);
  await page.screenshot({ path: 'tmp/browser-results/service-created-desktop.png', fullPage: true });
  // The selected ID is unchanged while a rename is pending; it cannot prove
  // completion. Hold the real request before dispatch to exercise that boundary.
  let releaseRename!: () => void;
  let renameEntered!: () => void;
  const pendingRename = new Promise<void>(resolve => { releaseRename = resolve; });
  const renameRequested = new Promise<void>(resolve => { renameEntered = resolve; });
  const renamePath = `**/admin/ui/services/${id}/name`;
  await page.route(renamePath, async route => { renameEntered(); await pendingRename; await route.continue(); });
  await openAccountTask(page, '重命名');
  await page.getByRole('textbox', { name: '服务名称', exact: true }).fill('Nightly builds renamed');
  try {
    await page.getByRole('button', { name: '保存名称' }).click();
    await renameRequested;
    await expect(page.locator('[data-person-detail]')).toHaveAttribute('data-person-detail', id!);
    expect(worker.serviceIdentity(id!)?.display_name).toBe('Nightly builds');
  } finally { releaseRename(); }
  await expect(page.locator('[data-mutation-flash="service_changed"]')).toHaveAttribute('data-service-action', 'rename');
  await expect(page.locator('[data-mutation-flash="service_changed"]')).toContainText('Nightly builds renamed');
  await expect(page.locator('[data-person-detail]')).toHaveAttribute('data-person-detail', id!);
  expect(worker.serviceIdentity(id!)?.display_name).toBe('Nightly builds renamed');
  await page.unroute(renamePath);
  await (await openManagement(page)).getByRole('button', { name: '停用账号', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '停用账号', exact: true }).click();
  await expect(page.locator('[data-mutation-flash="user_status"]')).toHaveAttribute('data-user-status', 'disabled');
  expect(worker.status(id!)).toBe('disabled');
  await (await openManagement(page)).getByRole('button', { name: '启用账号', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '启用账号', exact: true }).click();
  await expect(page.locator('[data-mutation-flash="user_status"]')).toHaveAttribute('data-user-status', 'active');
  expect(worker.status(id!)).toBe('active');
  await page.goto(`/admin?view=people&kind=service&q=Nightly&person=${encodeURIComponent(id!)}`);
  await expect(page.getByRole('heading', { name: 'Nightly builds renamed', exact: true })).toBeVisible();
  expect(worker.serviceCount()).toBe(1);
  const creditRow = page.locator('[data-credit-surface="codex"]');
  const credit = page.locator(`[id="credit-policy-${id}-codex-editor"]`);
  await creditRow.getByRole('button',{name:'调整 Codex 额度',exact:true}).click();
  await credit.getByRole('combobox', { name: '额度政策' }).selectOption('limited');
  await credit.getByRole('spinbutton', { name: '每月额度' }).fill('12');
  await creditRow.getByRole('button',{name:'调整 Codex 额度',exact:true}).click();
  await expect(credit.getByRole('spinbutton')).toBeHidden();
  await creditRow.getByRole('button',{name:'调整 Codex 额度',exact:true}).click();
  await expect(credit.getByRole('spinbutton')).toHaveValue('12');
  await credit.getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('[data-mutation-flash="credit_policy"]')).toHaveAttribute('data-credit-surface', 'codex');
  expect(worker.servicePolicy(id!)).toEqual([{ surface_grant: 'surface:codex', monthly_allowance: 12 }]);
  // The location trail opens the whole list; the service category narrows it to this account.
  await page.locator('.crumb').getByRole('link',{name:'成员与服务',exact:true}).click();
  await expect(page.locator('[data-person-detail]')).toHaveCount(0);
  await page.locator('[data-choice=service]').click();
  await expect(page.locator(`tr[data-user-id="${id}"]`)).toBeVisible();
  await expect(page.locator('[data-user-id]')).toHaveCount(1);
  await expect(page.locator('[data-user-id]')).toHaveAttribute('data-user-id', id!);
});

test.describe('native service creation', () => {
  test.use({ script: false });
  test('rejects invalid label and retains input before native successful creation', async ({ page, worker }) => {
    await page.goto('/admin?view=people&task=add-service');
    const field = page.getByRole('textbox', { name: '服务名称' });
    await field.fill('Invalid\u202ename');
    await page.locator('#add-service').getByRole('button', { name: '创建服务账号',exact:true }).click();
    await expect(page.locator('#add-service [role=alert]')).toHaveAttribute('data-error-code', 'invalid_service_name');
    await expect(field).toHaveValue('Invalid\u202ename');
    expect(worker.serviceCount()).toBe(0);
    await field.fill('Native build');
    await page.locator('#add-service').getByRole('button', { name: '创建服务账号',exact:true }).click();
    await expect(page.locator('[data-mutation-flash="service_changed"]')).toContainText('Native build');
    expect(worker.serviceCount()).toBe(1);
    const url = new URL(await page.locator('main').getAttribute('data-dashboard-url') ?? '', ORIGIN);
    expect(url.searchParams.get('person')).toBeTruthy();
    await openAccountTask(page, '重命名');
    worker.expireSessions();
    await page.getByRole('textbox', { name: '服务名称' }).fill('Expired edit');
    await page.getByRole('button', { name: '保存名称' }).click();
    await expect(page.locator('[data-console-terminal-result]')).toHaveAttribute('data-console-terminal-result', 'rejected');
    await expect(page.locator('[data-dashboard-nav]')).toHaveCount(0);
    expect(worker.serviceIdentity(url.searchParams.get('person')!)?.display_name).toBe('Native build');
  });
});
