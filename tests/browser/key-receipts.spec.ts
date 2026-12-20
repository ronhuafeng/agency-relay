import { randomUUID } from "node:crypto";
import { authenticate, test, expect, openMemberCreate } from "./fixtures";

for (const script of [true, false]) test.describe(`member receipt lookup with script=${script}`, () => {
  test.use({identity: "member", script});
  test("keeps the time view first for a key without Codex and can disclose an exact lookup", async ({page,worker}) => {
    worker.seedCredentialTasks();
    worker.setQuotaDefault('grok',10);
    worker.setQuotaDefault('xai',10);
    await page.goto('/admin?area=me&view=keys');
    if (script) await openMemberCreate(page);
    const create = page.locator('[data-member-key-create]');
    await create.getByRole('textbox',{name:'名称',exact:true}).fill('Receipt check');
    await create.getByRole('checkbox',{name:'Grok',exact:true}).check();
    await create.getByRole('checkbox',{name:'xAI API',exact:true}).check();
    await create.getByRole('button',{name:'创建密钥',exact:true}).click();
    await expect.poll(() => page.locator('[data-one-time-key]').isVisible()).toBe(true);
    await page.getByRole('link',{name:'管理新密钥',exact:true}).click();
    const keyId = new URL(page.url()).searchParams.get('key')!;
    await page.getByRole('link',{name:'查看最近计次请求',exact:true}).click();
    const field = page.getByRole("textbox",{name:"Codex 客户端请求编号"});
    await expect(field).toBeHidden();
    await expect(page.locator('[data-empty="receipts"]')).toBeVisible();
    // A role locator cannot see the field inside a closed disclosure; its form name can.
    await page.locator('details:has(input[name=client_request_id]) > summary').click();
    await expect(field).toBeVisible();
    await field.fill("09c7a4f1-8c18-4c24-8a00-000000000184");
    await page.getByRole("button",{name:"查找请求"}).click();
    await expect(page).toHaveURL(new RegExp('key=' + keyId + '&receipts=[0-9a-f]{64}$'));
    await expect(page.getByRole("link",{name:"清除筛选"})).toBeVisible();
  });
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
  const number = page.getByRole("textbox", {name: "Relay 记录编号", exact: true});
  const attempt = page.getByRole('table', {name:'计次请求明细', exact:true}).locator('tr[data-terminal-confirmed=true]').filter({has:number});
  await expect(attempt.locator('[data-slot=badge]')).toHaveAttribute('data-tone','bad');
  await expect(attempt.locator('[data-slot=badge]')).toContainText('503');
  const layout = await page.evaluate(() => {
    const field = document.querySelector<HTMLInputElement>("input[name=client_request_id]")!;
    const box = field.getBoundingClientRect();
    const label = field.labels![0]!.getBoundingClientRect();
    return {labelsOverlap: box.left < label.right && box.right > label.left && box.top < label.bottom && box.bottom > label.top,
      pageOverflows: document.documentElement.scrollWidth > innerWidth};
  });
  expect(layout).toEqual({labelsOverlap: false, pageOverflows: false});
  await test.step("Select and copy the member receipt number", async () => {
    await expect(number).toHaveValue(recordId);
    await number.focus();
    await expect(number).toBeFocused();
    await page.keyboard.press("ControlOrMeta+A");
    await expect.poll(() => number.evaluate((field: HTMLInputElement) =>
      field.selectionStart === 0 && field.selectionEnd === field.value.length)).toBe(true);
    await page.keyboard.press("ControlOrMeta+C");
  }, {timeout: 10_000});
  await test.step("Open the administrator's exact search and paste the same number", async () => {
    await authenticate(context, worker, "admin");
    await page.goto("/admin?view=requests");
    // The native summary and its deferred replacement have the same name.
    // Exercise the interactive button after it has taken over the disclosure.
    const exact = page.getByRole("button", {name: "精确定位", exact: true});
    await expect(exact).toHaveAttribute("aria-expanded", "false");
    await exact.click();
    await expect(exact).toHaveAttribute("aria-expanded", "true");
    const search = page.getByLabel("Relay 记录编号", {exact: true});
    await expect(search).toBeVisible();
    await search.focus();
    await expect(search).toBeFocused();
    await page.keyboard.press("ControlOrMeta+V");
    // A clipboard mismatch must not print unrelated clipboard contents.
    await expect.poll(async () => (await search.inputValue()) === recordId).toBe(true);
  }, {timeout: 10_000});
  await test.step("Find only the request identified by the copied number", async () => {
    await page.getByRole("button", {name: "筛选请求", exact: true}).click();
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await expect(page.locator(`[data-request-record="${recordId}"]`)).toBeVisible();
  }, {timeout: 10_000});
});
