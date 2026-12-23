import type { Locator, Page } from "@playwright/test";
import { openNativeConfirmation, test, expect, expectNoPageOverflow } from "./fixtures";

async function submit(page: Page, form: Locator, button: Locator, script: boolean, label: string) {
  if (!script) {await openNativeConfirmation(form); await form.locator('[data-confirmation-fallback] input').check();}
  await button.click();
  if (script) {
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', {name: label, exact: true}).click();
  }
}

test("paused connection keeps its date facts and maintenance actions in the head, separate from disconnect", async ({page, worker}) => {
  worker.setBoundCredentialTimes("2026-07-24T12:00:00Z", "2026-06-24T12:00:00Z");
  worker.setBoundCredentialAdmission("paused");
  await page.setViewportSize({width:857, height:820});
  await page.goto("/admin?view=credentials&credential=chatgpt%3Afixture-codex");
  const management = page.locator('[data-credential-detail="chatgpt:fixture-codex"] .connection-head');
  await expect(management.locator(".connection-status [data-credential-admission]")).toBeVisible();
  const refresh = management.getByRole("button", {name:"刷新连接", exact:true});
  const reconnect = management.getByRole("button", {name:"重新连接", exact:true});
  const keys = page.getByRole("region", {name:"绑定的密钥", exact:true});
  // Disconnect sits with the bound keys that block it, not with the head's maintenance actions.
  await expect(management.getByRole("button", {name:"断开", exact:true})).toHaveCount(0);
  await expect(keys.getByRole("button", {name:"断开", exact:true})).toBeDisabled();
  const block = keys.locator("[data-retirement-block]");
  await expect(block).toHaveAttribute("data-live-keys", /^[1-9]\d*$/);
  await expect(block).toHaveAttribute("data-default-connections", /^[1-9]\d*$/);
  await expect(management.locator("[data-confirmation-fallback]:visible")).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const assertAligned = async (left: Locator, right: Locator) => {
    const [a,b] = await Promise.all([left.boundingBox(), right.boundingBox()]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(1);
    expect(Math.abs(a!.y + a!.height - b!.y - b!.height)).toBeLessThan(1);
  };
  // Each date is a fact of the head's grid: its label directly above its value, starting at the same edge.
  for (const [label, value] of [["到期", "2026-07-24 12:00 UTC"], ["上次刷新", "2026-06-24 12:00 UTC"]]) {
    const [term, detail] = await Promise.all([management.getByText(label, {exact:true}).boundingBox(), management.getByText(value, {exact:true}).boundingBox()]);
    expect(term).not.toBeNull(); expect(detail).not.toBeNull();
    expect(Math.abs(term!.x - detail!.x)).toBeLessThan(1);
    expect(detail!.y).toBeGreaterThanOrEqual(term!.y + term!.height - 1);
  }
  await assertAligned(refresh, reconnect);
  await reconnect.click();
  await page.getByRole("alertdialog").getByRole("button", {name:"取消", exact:true}).click();
  await expect(reconnect).toBeFocused();
  await page.setViewportSize({width:390, height:820});
  await assertAligned(refresh, reconnect);
  expect(worker.requests.filter(request => request.method === "POST")).toHaveLength(0);
});

for (const script of [true, false]) test.describe(`credential tasks script ${script}`, () => {
  test.use({script, viewport: {width: script ? 1440 : 390, height: 900}});
  test('confirmation protects default changes and retains existing key mappings', async ({page, worker}) => {
    worker.seedCredentialTasks();
    const before = worker.credentialBindings();
    await page.goto('/admin?view=credentials');
    const form = page.locator('#default-grok');
    const save = page.getByRole('button', {name: '保存 Grok 默认连接', exact: true});
    // Each service's change form is disclosed in its own row.
    await page.locator('[data-default-surface="grok"] summary').click();
    const saveGeometry = await save.evaluate(button => {
      const text = document.createRange(); text.selectNodeContents(button);
      const box = button.getBoundingClientRect();
      return {width: box.width, height: box.height, lines: text.getClientRects().length};
    });
    expect(saveGeometry.width).toBeGreaterThanOrEqual(44);
    expect(saveGeometry.height).toBeGreaterThanOrEqual(44);
    expect(saveGeometry.lines).toBe(1);
    await form.getByRole('combobox').selectOption('task-new');
    if (script) {
      await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
      await save.click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText('Synthetic task-new');
      await dialog.getByRole('button', {name: '取消', exact: true}).click();
      await expect(save).toBeFocused();
    } else {
      // The native required checkbox prevents submission until the human confirms.
      await save.click();
      await expect(form.locator('[data-confirmation-fallback] input')).not.toBeChecked();
    }
    expect(worker.requests.filter(request => request.method === 'POST')).toHaveLength(0);
    expect(worker.credentialDefaults().every(row => row.credential_id === 'task-old')).toBe(true);
    await submit(page, form, save, script, '保存 Grok 默认连接');
    await expect(page.locator('[data-mutation-flash="credential_default"]')).toHaveAttribute('data-surface-grant', 'surface:grok');
    await expect(page.locator('[data-default-surface="grok"] a[href*="credential="]')).toHaveAttribute('href', /credential=grok%3Atask-new/);
    await expect(page.locator('[data-default-surface="xai"] a[href*="credential="]')).toHaveAttribute('href', /credential=grok%3Atask-old/);
    expect(worker.credentialBindings()).toEqual(before);
    expect(worker.credentialDefaults()).toEqual([
      {surface_grant: 'surface:grok', credential_id: 'task-new'},
      {surface_grant: 'surface:xai', credential_id: 'task-old'}
    ]);
    expect(worker.requests.filter(request => request.method === 'POST' && request.path === '/admin/ui/credential-defaults/grok')).toHaveLength(1);
  });

  test('explicit migration keeps unselected work, then separates disconnect from cleanup', async ({page, worker}) => {
    worker.seedCredentialTasks();
    const before = worker.credentialBindings();
    await page.goto('/admin?view=credentials&credential=grok%3Atask-old');
    const migration = page.locator('[data-action="credential-migrate"]');
    await page.locator('[data-credential-migration-heading]').click();
    await migration.getByRole('combobox', {name: '替代连接', exact: true}).selectOption('task-new');
    await migration.locator('input[name="key_ids"][value="task-move"]').check();
    await migration.locator('input[name="default_surfaces"][value="grok"]').check();
    if (script) {
      await migration.getByRole('button',{name:'迁移所选项目'}).click();
      const dialog = page.getByRole('alertdialog');
      const selection = dialog.getByRole('list');
      await expect(selection.getByRole('listitem')).toHaveCount(2);
      await expect(selection).toContainText('task-move');
      await expect(selection).toContainText((await migration.locator('input[name="default_surfaces"][value="grok"]').getAttribute('data-migration-choice'))!);
      await expect(selection).not.toContainText('task-keep');
      await expect(dialog).toContainText('task-new');
      await expect(dialog).toContainText((await migration.getAttribute('data-confirmation-details'))!);
      await dialog.getByRole('button',{name:'取消',exact:true}).click();
      expect(worker.credentialBindings()).toEqual(before);
    }
    await submit(page, migration, migration.getByRole('button', {name: '迁移所选项目', exact: true}), script, '迁移所选项目');
    const migrated = page.locator('[data-mutation-flash="credential_migrated"]');
    await expect(migrated).toHaveAttribute('data-migrated-bindings', '2');
    await expect(migrated).toHaveAttribute('data-migrated-defaults', '1');
    expect(worker.credentialStatus('task-old')).toBe('retiring');
    expect(worker.credentialCleanupCalls).toEqual([]);
    expect(worker.credentialBindings().filter(row => row.api_key_id === 'task-keep')).toEqual(before.filter(row => row.api_key_id === 'task-keep'));
    expect(worker.credentialDefaults().find(row => row.surface_grant === 'surface:xai')?.credential_id).toBe('task-old');
    await expect(page.locator('[data-action="logout-grok"] button')).toBeDisabled();

    // Use the provided read boundary; do not reload the native POST response.
    await page.locator('[data-mutation-flash="credential_migrated"]').getByRole('link', {name: '查看当前连接', exact: true}).click();
    await page.locator('[data-credential-migration-heading]').click();
    await migration.getByRole('combobox', {name: '替代连接', exact: true}).selectOption('task-new');
    await migration.locator('input[name="key_ids"][value="task-keep"]').check();
    await migration.locator('input[name="default_surfaces"][value="xai"]').check();
    await submit(page, migration, migration.getByRole('button', {name: '迁移所选项目', exact: true}), script, '迁移所选项目');
    await expect(page.locator('[data-mutation-flash="credential_migrated"]')).toBeVisible();
    expect(worker.credentialBindings().every(row => row.credential_id === 'task-new')).toBe(true);
    const moved = worker.credentialBindings();
    worker.failCredentialCleanup(true);
    const disconnect = page.locator('[data-action="logout-grok"]');
    await submit(page, disconnect, disconnect.getByRole('button',{name:'断开',exact:true}), script, '断开');
    await expect(page.locator('[data-mutation-flash="credential_disconnected"]')).toHaveAttribute('data-token-cleanup','failed');
    expect(worker.credentialStatus('task-old')).toBe('revoked');
    expect(worker.credentialCleanupCalls).toEqual(['task-old']);
    worker.failCredentialCleanup(false);
    const cleanup = page.locator('[data-action="credential-cleanup"]');
    await submit(page, cleanup, cleanup.getByRole('button', {name: '重试清理', exact: true}), script, '重试清理');
    await expect(page.locator('[data-mutation-flash="credential_cleanup"]')).toHaveAttribute('data-token-cleanup','cleared');
    expect(worker.credentialStatus('task-old')).toBe('revoked');
    expect(worker.credentialBindings()).toEqual(moved);
    await page.goto('/admin?view=credentials&credential=grok%3Atask-old');
    await expect(page.locator('[data-retirement="true"]')).toBeVisible();
    await expect(page.locator('#credential-keys [data-token-cleanup="cleared"]')).toBeVisible();
    await expect(page.locator('[data-action="credential-cleanup"]')).toHaveCount(0);
    expect(worker.requests.filter(request => request.method === 'POST' && request.path === '/admin/ui/credentials/task-old/logout')).toHaveLength(1);
    expect(await page.locator('[data-one-time-key],[data-created-token]').count()).toBe(0);
    await expectNoPageOverflow(page);
  });
});
