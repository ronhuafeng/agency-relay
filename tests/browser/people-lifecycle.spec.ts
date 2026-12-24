import { openNativeConfirmation, test, expect, openManagement } from './fixtures';
import { ORIGIN } from './worker';

// Feature-owned extension for #354; SQL races and last-admin policy stay in Vitest.
test('email-only creation rejects foreign/colliding identities and preserves a generated member result', async ({ page, worker }) => {
  await page.goto('/admin?view=people&task=add-person');
  const form = page.locator('[data-dashboard-draft="person"]');
  const before = worker.totalKeys();
  const email = page.getByRole('textbox', { name: '组织邮箱', exact: true });
  for (const rejected of ['outsider@foreign.test', 'member@example.test']) {
    await email.fill(rejected);
    await form.getByRole('button', { name: '添加成员', exact: true }).click();
    await expect(form.getByRole('alert')).toBeVisible();
    await expect(email).toHaveValue(rejected);
    await expect(email).toBeFocused();
  }
  expect(worker.person('outsider@foreign.test')).toBeUndefined();
  await email.fill('new.person@example.test');
  await form.getByRole('button', { name: '添加成员', exact: true }).click();
  await expect(page.locator('[data-mutation-flash="user_created"]')).toContainText('new.person@example.test');
  await expect(page.locator('[data-mutation-flash="user_created"]')).toHaveAttribute('role', 'status');
  const created = worker.person('new.person@example.test');
  expect(created?.role).toBe('user');
  expect(typeof created?.id === 'string' && created.id.startsWith('usr_')).toBe(true);
  expect(worker.totalKeys()).toBe(before);
  await expect(page.locator('[data-person-detail]')).toHaveAttribute('data-person-detail', String(created?.id));
});

test.describe('native role/email results', () => {
  test.use({ script: false });
  test('both native writes render their exact outcome and preserve the selected person', async ({ page, worker }) => {
    await page.goto('/admin?view=people&person=other&section=keys');
    await openManagement(page);
    const role = page.locator('form[action="/admin/ui/users/other/role"]');
    await openNativeConfirmation(role);
    await role.getByRole('checkbox').check();
    await role.getByRole('button', { name: '设为管理员' }).click();
    await expect(page.locator('[data-mutation-flash="user_role"]')).toHaveAttribute('data-role', 'admin');
    expect(worker.person('other@example.test')?.role).toBe('admin');
    await openManagement(page);
    await page.getByRole('link',{name:'更改登录邮箱',exact:true}).click();
    const email = page.locator('form[action="/admin/ui/users/other/email"]');
    await email.getByRole('textbox', { name: '新的组织邮箱' }).fill('renamed@example.test');
    await openNativeConfirmation(email);
    await email.getByRole('checkbox').check();
    await email.getByRole('button', { name: '迁移邮箱' }).click();
    await expect(page.locator('[data-mutation-flash="user_email"]')).toContainText('other@example.test → renamed@example.test');
    await expect(page.locator('[data-person-detail]')).toHaveAttribute('data-person-detail', 'other');
    const current = new URL(await page.locator('main').getAttribute('data-dashboard-url') ?? '', ORIGIN);
    expect(current.searchParams.get('person')).toBe('other');
    expect(current.searchParams.get('section')).toBe('keys');
    expect(current.searchParams.has('task')).toBe(false);
    expect(worker.person('renamed@example.test')?.id).toBe('other');
  });
});

test('self-demotion keeps the confirmed result and hands off to the personal entry', async ({ page, worker }) => {
  await page.goto('/admin?view=people&person=admin');
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
  await openManagement(page);
  await page.getByRole('button', { name: '设为普通成员' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '设为普通成员' }).click();
  await expect(page.locator('[data-console-terminal-result]')).toHaveAttribute('data-console-terminal-result', 'confirmed');
  await expect(page.locator('[data-console-terminal-result]')).toHaveAttribute('data-console-next', '/admin?area=me&view=keys');
  await expect(page.locator('[data-dashboard-nav]')).toHaveCount(0);
  expect(worker.person('admin@example.test')?.role).toBe('user');
  await page.getByRole('link', { name: '打开密钥与客户端' }).click();
  // The confirmed outcome must lead to the member UI, not a raw metadata API.
  await expect(page.locator('[data-member-view="keys"] [data-first-key]')).toBeVisible();
  expect(worker.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/role'))).toHaveLength(1);
});

test.describe('390px self-email confirmation', () => {
  test.use({ viewport: { width: 390, height: 900 } });
  test('the dialog names the submitted mailbox, then ends at reauthentication and rejects the old cookie', async ({ page, context, worker }) => {
    await page.goto('/admin?view=people&person=admin');
    await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
    const oldCookies = await context.cookies();
    await openManagement(page);
    await page.getByRole('link',{name:'更改登录邮箱',exact:true}).click();
    const email = page.getByRole('textbox', { name: '新的组织邮箱' });
    await email.fill('admin.changed@example.test');
    await page.getByRole('button', { name: '迁移邮箱' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('admin.changed@example.test');
    await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: '迁移邮箱' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-console-terminal-result]')).toHaveAttribute('data-console-terminal-result', 'confirmed');
    await expect(page.locator('[data-console-terminal-result]')).toHaveAttribute('data-console-next', '/login');
    await expect(page.locator('[data-dashboard-nav]')).toHaveCount(0);
    expect(worker.person('admin.changed@example.test')?.id).toBe('admin');
    expect((await context.cookies()).some((cookie) => cookie.name === '__Host-agency-console')).toBe(false);
    // Restore only the old, now-invalid browser authority to prove a real route rejection.
    await context.addCookies(oldCookies);
    const rejected = await page.evaluate(async () => {
      const response = await fetch('/admin/ui/users/other/role', { method: 'POST', headers: { Accept: 'text/html' }, body: new URLSearchParams({ role: 'admin', confirm: '1' }) });
      return response.status;
    });
    expect(rejected).toBe(403);
    expect(worker.person('other@example.test')?.role).toBe('user');
    await page.getByRole('link', { name: '重新登录' }).click();
    await expect(page).toHaveURL(`${ORIGIN}/login`);
    await expect(page.getByRole('button', { name: '使用飞书继续', exact: true })).toBeVisible();
  });
});

test('a disabled account keeps its existing key manageable without offering issuance', async ({page, worker}) => {
  const person = '/admin?view=people&person=member';
  await page.goto(person);
  const detail = page.locator('[data-person-detail=member]');
  await openManagement(page);
  await detail.locator('form[data-action="user-status"] button[type=submit]').click();
  await page.getByRole('alertdialog').getByRole('button', {name:'停用账号', exact:true}).click();
  await expect(detail.locator('form[data-action="user-status"]')).toHaveAttribute('data-next-status', 'active');
  expect(worker.status('member')).toBe('disabled');
  await page.goto(person + '&section=keys&task=give-access');
  await expect(detail.locator('[data-issuance-blocker=account-disabled]')).toBeVisible();
  await expect(detail.getByRole('button', {name:'创建密钥', exact:true})).toHaveCount(0);
  await detail.locator('[data-key-id=member-key]').getByRole('link').first().click();
  const key = page.locator('[data-key-detail="member-key"]');
  await openManagement(page);
  await expect(key.getByRole('button', {name:'撤销密钥', exact:true})).toBeEnabled();
  await expect(page.locator('form[action$="/replace"]')).toHaveCount(0);
  // The key stays revocable, but neither replacement nor reconfiguration is offered.
  await expect(key.locator('[data-issuance-blocker="account-disabled"]')).toBeVisible();
  await expect(key.locator('a[href*="task=configure"]')).toHaveCount(0);
});
