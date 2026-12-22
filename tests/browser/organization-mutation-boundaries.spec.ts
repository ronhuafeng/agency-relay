import { test, expect } from "./fixtures";
import { NOW } from "./worker";

test("an unknown management result blocks other mounted forms until a fresh authorized read", async ({ page, worker }) => {
  // The account's 账号信息 tab mounts its email form under the head's status form.
  await page.goto("/admin?view=people&person=other&section=identity");
  await expect(page.locator("[data-confirmation-fallback]:not([hidden])")).toHaveCount(0);
  const write = worker.hold({ method: "POST", path: "/admin/ui/users/other/status" });
  await page.locator('form[data-action="user-status"] button[type=submit]').click();
  await page.getByRole("alertdialog").getByRole("button", { name: "停用账号", exact: true }).click();
  await write.entered;
  expect(worker.status("other")).toBe("disabled");
  await page.getByRole("button", { name: "停止等待", exact: true }).click();
  await expect(page.locator("[data-dashboard-notice]")).toContainText("操作结果尚未确认");
  write.release();

  await page.getByRole("button", { name: "更改登录邮箱", exact: true }).click();
  const email = page.locator('form[action="/admin/ui/users/other/email"]');
  await email.getByRole("textbox", { name: "新的组织邮箱", exact: true }).fill("reviewed.other@example.test");
  await expect(email.getByRole("button", { name: "迁移邮箱", exact: true })).toBeDisabled();
  await email.evaluate(node => (node as HTMLFormElement).requestSubmit());
  expect(worker.requests.filter(request => request.method === "POST")).toHaveLength(1);
  expect(worker.person("other@example.test")?.id).toBe("other");

  await expect(page.locator('main#content')).toHaveAttribute('data-console-outcome', 'unknown');
  await page.evaluate(() => { document.documentElement.dataset.recoveryDocument = "unknown-management"; });
  const recovery = page.getByRole("link", { name: "查看当前状态", exact: true });
  const target = new URL((await recovery.getAttribute('href'))!, page.url()); target.hash = '';
  const [read] = await Promise.all([
    page.waitForRequest(request => request.method() === 'GET' && request.url() === target.href),
    recovery.click()
  ]);
  expect(read.isNavigationRequest()).toBe(false);
  await expect(page.locator('form[data-action="user-status"]')).toHaveAttribute('data-next-status', 'active');
  await expect(page.locator('html')).toHaveAttribute('data-recovery-document', 'unknown-management');
  await expect(page.locator('main#content')).not.toHaveAttribute('data-console-outcome', 'unknown');
  await page.getByRole("button", { name: "更改登录邮箱", exact: true }).click();
  await expect(page.locator('form[action="/admin/ui/users/other/email"] button[type="submit"]')).toBeEnabled();
  expect(worker.requests.filter(request => request.method === "POST")).toHaveLength(1);
});

for (const change of ["demotion", "expiry"] as const) test(`a rejected quota save discards private administration after ${change}`, async ({ page, worker }) => {
  await page.goto("/admin?view=people&tab=defaults");
  await expect(page.locator("[data-confirmation-fallback]:not([hidden])")).toHaveCount(0);
  const defaults = ["codex", "grok", "xai"].map(surface => worker.quotaDefault(surface));
  await page.locator('[data-quota-default="codex"]').getByRole("spinbutton").fill("321");
  if (change === "demotion") worker.setRole("admin", "user");
  else worker.expireSessions();
  await page.getByRole("button", { name: "保存额度", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "保存额度", exact: true }).click();
  const recovery = page.locator("[data-console-recovery]");
  await expect(recovery).toHaveAttribute("data-recovery-state", change === "expiry" ? "login" : "authority");
  await expect(recovery.locator("[data-console-outcome]")).toHaveAttribute("data-console-outcome", "rejected");
  expect(await page.locator("[data-slot=sidebar-wrapper],[data-console-email],[data-ui-props]").count()).toBe(0);
  expect(["codex", "grok", "xai"].map(surface => worker.quotaDefault(surface))).toEqual(defaults);
  expect(worker.requests.filter(request => request.method === "POST" && request.path === "/admin/ui/credit-defaults")).toHaveLength(1);
});

test("discarding an organization draft allows the next changed quiet read", async ({ page, worker }) => {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto("/admin?view=people&tab=defaults");
  const initial = String(worker.quotaDefault("codex"));
  await page.locator('[data-quota-default="codex"]').getByRole("spinbutton").fill("321");
  await page.locator("main#content").focus();
  worker.setQuotaDefault("grok", 90); worker.advanceClock(120000);
  await page.clock.fastForward(120000);
  await expect(page.locator("[data-console-status]")).toHaveAttribute("data-state", "stale");
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(page.locator('[data-quota-default="codex"]').getByRole("spinbutton")).toHaveValue(initial);
  await expect(page.locator("[data-draft-state]")).toBeHidden();
  await page.locator("main#content").focus();
  worker.advanceClock(120000); await page.clock.fastForward(120000);
  await expect(page.locator('[data-quota-default="grok"]').getByRole("spinbutton")).toHaveValue("90");
  await expect(page.locator("[data-console-status]")).toBeHidden();
  expect(worker.requests.every(request => request.method === "GET")).toBe(true);
});
