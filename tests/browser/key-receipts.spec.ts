import { randomUUID } from "node:crypto";
import { authenticate, test, expect } from "./fixtures";

for (const script of [true, false]) test.describe(`member receipt lookup with script=${script}`, () => {
  test.use({identity: "member", script});
  test("finds the exact key's recent charges from setup and keeps the client UUID out of the URL", async ({page}) => {
    await page.goto("/admin?area=me&view=setup");
    await page.getByRole("button", {name: "安装与排错", exact: true}).click();
    await page.getByRole("link", {name: "查看密钥", exact: true}).click();
    await page.locator('[data-key-id="member-key"]').getByRole("link", {name: "管理密钥", exact: false}).click();
    await page.getByRole("link", {name: "查看最近计次请求", exact: true}).click();
    await expect(page).toHaveURL(/key=member-key&receipts=recent$/);
    const clientId = "09c7a4f1-8c18-4c24-8a00-000000000184";
    const field = page.getByRole("textbox", {name: "Codex 客户端请求编号"});
    await field.fill(clientId);
    await page.getByRole("button", {name: "查找请求"}).click();
    await expect(page).toHaveURL(/key=member-key&receipts=[0-9a-f]{64}$/);
    expect(page.url()).not.toContain(clientId);
    await expect(page.locator('[data-empty="receipts"]')).toBeVisible();
    await page.getByRole("link", {name: "返回密钥详情"}).click();
    await expect(page.locator('[data-key-detail="member-key"]')).toBeVisible();
  });
});

test("copies the public record number from a member receipt into the administrator's request search", async ({page, context, worker}) => {
  const recordId = "audit_" + randomUUID();
  await page.setViewportSize({width: 390, height: 900});
  worker.seedMemberReceipt(recordId);
  await authenticate(context, worker, "member");
  await page.goto("/admin?area=me&view=keys&key=member-key&receipts=recent");
  const number = page.getByRole("textbox", {name: "记录编号", exact: true});
  const layout = await page.evaluate(() => {
    const field = document.querySelector<HTMLInputElement>("input[name=client_request_id]")!;
    const box = field.getBoundingClientRect();
    const label = field.labels![0]!.getBoundingClientRect();
    return {labelsOverlap: box.left < label.right && box.right > label.left && box.top < label.bottom && box.bottom > label.top,
      pageOverflows: document.documentElement.scrollWidth > innerWidth};
  });
  expect(layout).toEqual({labelsOverlap: false, pageOverflows: false});
  await number.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("ControlOrMeta+C");
  await authenticate(context, worker, "admin");
  await page.goto("/admin?view=audit");
  await page.getByRole("button", {name: "精确定位", exact: true}).click();
  const search = page.getByRole("textbox", {name: "请求 ID", exact: true});
  await search.focus();
  await page.keyboard.press("ControlOrMeta+V");
  await expect(search).toHaveValue(recordId);
  await page.getByRole("button", {name: "筛选请求", exact: true}).click();
  await expect(page.locator("[data-request-record]")).toHaveCount(1);
  await expect(page.locator(`[data-request-record="${recordId}"]`)).toBeVisible();
});
