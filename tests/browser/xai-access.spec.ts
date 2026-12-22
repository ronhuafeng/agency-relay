import { authenticate, expect, openNativeConfirmation, test, expectNoPageOverflow } from "./fixtures";

test.describe("xAI connection permission on mobile", () => {
  test.use({viewport: {width: 390, height: 844}, colorScheme: "dark"});
  test("cancel, revoke, reconcile a lost grant response and inspect the member's exact key", async ({page, context, worker}) => {
    worker.seedCredentialTasks();
    worker.seedPriorXaiTask();
    worker.setQuotaDefault("xai", 50);
    worker.setQuotaDefault("grok", 50);
    const url = "/admin?view=people&person=member";
    const route = "/admin/ui/users/member/xai-access/task-old";
    const row = page.locator('[data-xai-connection="task-old"]');
    await page.goto(url + "&section=access");
    await expect(row).toHaveAttribute("data-granted", "true");
    await expect(row.locator("[data-confirmation-fallback]:not([hidden])")).toHaveCount(0);
    const revoke = row.getByRole("button", {name:"收回权限"});
    await revoke.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("alertdialog").getByRole("button", {name:"取消"}).click();
    await expect(revoke).toBeFocused();
    expect(worker.requests.filter(item => item.method === "POST" && item.path === route)).toHaveLength(0);
    await revoke.click();
    await page.getByRole("alertdialog").getByRole("button", {name:"收回权限"}).click();
    await expect(row).toHaveAttribute("data-granted", "false");
    await expect(page.locator('[data-xai-connection="task-new"]')).toHaveAttribute("data-granted", "true");
    // The account's timeline tab records the revocation against this account and the exact connection.
    await page.locator('[data-page-tab="timeline"]').click();
    await page.getByRole("region",{name:"时间线",exact:true}).getByRole("link",{name:"完整时间线",exact:true}).click();
    await expect(page).toHaveURL(/view=timeline&window=30d&subject=user%3Amember$|view=timeline&subject=user%3Amember&window=30d$/);
    const record=page.locator('li.timeline-row[data-action="xai_access.revoke"]');
    await expect(record).toHaveCount(1);
    await record.getByRole("link").click();
    await expect(record).toHaveAttribute("aria-current","true");
    const involved=page.locator(".timeline-selection");
    await expect(involved.getByRole("link",{name:"task-old",exact:false})).toHaveCount(1);
    await involved.getByRole("link",{name:"member@example.test",exact:true}).click();
    await expect(page).toHaveURL(/view=people&person=member/);
    await page.locator('[data-page-tab="access"]').click();
    await expect(row).toHaveAttribute("data-granted","false");
    await authenticate(context, worker, "member");
    await page.goto("/admin?area=me&view=home");
    const service = page.locator('[data-member-view="home"] [data-surface="xai"]');
    await expect(service).toHaveAttribute("data-service-reason", "access-denied");
    await page.getByRole("region", {name:"我的密钥",exact:true}).getByRole("link", {name:"task-keep",exact:true}).click();
    // The revoked connection no longer offers a client configuration for xAI on this key.
    await expect(page.locator('[data-key-detail="task-keep"] [data-binding-surface="xai"]')).not.toHaveAttribute("data-binding-state", "ready");
    await expect(page.locator('[data-key-detail="task-keep"] [data-binding-surface="xai"]').getByRole("link", {name:"核对客户端配置"})).toHaveCount(0);
    await expect(page.locator('[data-key-detail="task-keep"] [data-replacement-state]')).toHaveAttribute("data-replacement-state", "permission");
    await expect(page.locator('[data-key-detail="task-keep"]').getByRole("button", {name:"撤销密钥"})).toBeEnabled();
    await authenticate(context, worker, "admin");
    await page.goto(url + "&section=access");
    // The origin commits, but the response is lost exactly at the browser boundary.
    // Closing a reused HTTP socket here can make Chromium resend the POST on its own.
    await page.route(worker.origin + route, async intercepted => {
      const committed = await intercepted.fetch({maxRetries: 0});
      try { expect(committed.status()).toBe(200); }
      finally { await committed.dispose(); }
      await intercepted.abort("failed");
    }, {times:1});
    await row.getByRole("button", {name:"授予权限"}).click();
    await page.getByRole("alertdialog").getByRole("button", {name:"授予权限"}).click();
    await expect(page.getByRole("link", {name:"查看当前状态"})).toBeVisible();
    const recovery = page.getByRole("link", {name:"查看当前状态"});
    const target = (await recovery.getAttribute("href"))!;
    expect(new URL(target, worker.origin).searchParams.get("person")).toBe("member");
    page.once("dialog", prompt => prompt.accept());
    await recovery.click();
    await expect(row).toHaveAttribute("data-granted", "true");
    expect(worker.requests.filter(item => item.method === "POST" && item.path === route)).toHaveLength(2);
    await expectNoPageOverflow(page);
  });
});

test.describe("native xAI grant for a service account", () => {
  test.use({script:false,viewport:{width:390,height:844}});
  test("inherited allowance and the manager's own grant leave service access independent", async ({page, worker, context}) => {
    worker.seedCredentialTasks();
    const serviceId = await worker.seedDelegatedService();
    await page.goto("/admin?view=people&tab=defaults");
    const quotas = page.locator('form[action="/admin/ui/credit-defaults"]');
    await quotas.locator('input[name="xai"]').fill("90");
    await quotas.locator("[data-confirmation-fallback] input").check();
    await quotas.getByRole("button",{name:"保存额度"}).click();
    await expect(page.locator('[data-mutation-flash="credit_default"]')).toBeVisible();
    expect(worker.quotaDefault("xai")).toBe(90);
    await page.goto(`/admin?view=people&person=${serviceId}&section=access`);
    const stale = await context.newPage();
    await stale.goto(page.url());
    const row = page.locator('[data-xai-connection="task-old"]');
    await expect(row).toHaveAttribute("data-granted","false");
    await row.getByRole("button",{name:"授予权限"}).click();
    await expect(row).toHaveAttribute("data-granted","false");
    await openNativeConfirmation(row.locator("form"));
    await row.getByRole("checkbox").check();
    await row.getByRole("button",{name:"授予权限"}).click();
    await expect(row).toHaveAttribute("data-granted","true");
    await authenticate(context,worker,"member");
    await page.goto(`/me/service-accounts/${serviceId}?view=home`);
    const service = page.locator('[data-member-view="home"] [data-surface="xai"]');
    await expect(service).toBeVisible();
    await expect(service).toHaveAttribute("data-service-reason","disabled");
    await expect(service.locator("[data-xai-connection]")).toHaveCount(0);
    await authenticate(context,worker,"admin");
    await page.goto(`/admin?view=people&person=${serviceId}&section=access`);
    await row.getByRole("checkbox").check();
    await row.getByRole("button",{name:"收回权限"}).click();
    await expect(row).toHaveAttribute("data-granted","false");
    // The old native form still carries the original access decision.
    const oldRow = stale.locator('[data-xai-connection="task-old"]');
    await oldRow.getByRole("checkbox").check();
    await oldRow.getByRole("button",{name:"授予权限"}).click();
    await expect(stale.locator('[data-error-code="xai_access_changed"]')).toBeVisible();
    await stale.getByRole("link",{name:"查看连接权限",exact:true}).click();
    await expect(oldRow).toHaveAttribute("data-granted","false");
    await stale.close();
  });
});

test("an organization allowance and an admin grant reach the exact member key and its next provider call", async ({page, worker, context}) => {
  worker.seedCredentialTasks();
  await page.goto("/admin?view=people&tab=defaults");
  const quotas = page.locator('form[action="/admin/ui/credit-defaults"]');
  await quotas.locator('input[name="xai"]').fill("7");
  await expect(quotas.locator("[data-confirmation-fallback]:not([hidden])")).toHaveCount(0);
  await quotas.getByRole("button",{name:"保存额度"}).click();
  await page.getByRole("alertdialog").getByRole("button",{name:"保存额度"}).click();
  await expect(page.locator('[data-mutation-flash="credit_default"]')).toBeVisible();
  const own = "/admin?area=me&view=keys";
  await authenticate(context,worker,"other");
  await page.goto("/admin?area=me&view=home");
  await expect(page.locator('[data-surface="xai"]')).toHaveAttribute("data-service-reason","access-denied");
  const adminUrl = "/admin?view=people&person=other&section=access";
  const row = page.locator('[data-xai-connection="task-old"]');
  await authenticate(context,worker,"admin");
  await page.goto(adminUrl);
  await row.getByRole("button",{name:"授予权限"}).click();
  await page.getByRole("alertdialog").getByRole("button",{name:"授予权限"}).click();
  await expect(row).toHaveAttribute("data-granted","true");
  await authenticate(context,worker,"other");
  await page.goto(own);
  const open = page.locator("a[data-member-create-toggle]");
  if (await open.getAttribute("aria-expanded") !== "true") await open.click();
  const form = page.locator("[data-member-key-create]");
  await form.getByRole("textbox",{name:"名称",exact:true}).fill("Selected device");
  await form.getByRole("checkbox",{name:"xAI API",exact:true}).check();
  await form.getByRole("button",{name:"创建密钥",exact:true}).click();
  // Keep the one-time value in memory. Never render or pass it into assertion diagnostics.
  await expect.poll(() => page.locator("[data-created-token]").isVisible()).toBe(true);
  const token = await page.locator("[data-created-token]").evaluate(node => node.textContent ?? "");
  await page.goto(own);
  expect(await worker.probeXaiBatches(token,"other")).toEqual({status:204,calls:1,charges:1});
  await authenticate(context,worker,"admin");
  await page.goto(adminUrl);
  await row.getByRole("button",{name:"收回权限"}).click();
  await page.getByRole("alertdialog").getByRole("button",{name:"收回权限"}).click();
  await expect(row).toHaveAttribute("data-granted","false");
  expect(await worker.probeXaiBatches(token,"other")).toEqual({status:403,calls:0,charges:1});
});
