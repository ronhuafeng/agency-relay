import { test, expect, expectNoPageOverflow } from "./fixtures";
import type { Page } from "@playwright/test";

/** The page's client has taken over: its filter button discloses the form rather than linking to it. */
async function openFilters(page: Page) {
  const form = page.getByRole("form", {name: "筛选请求记录"});
  await page.getByRole("button", {name: "筛选", exact: true}).click();
  await expect(form).toBeVisible();
  return form;
}
const record = (page: Page, id: string) => page.locator(`[data-request-record="${id}"]`);

test("retrying the completion times keeps the filtered list", async ({page, worker}) => {
  worker.seedRequestHistory();
  worker.failRead("completion");
  await page.goto("/admin?view=requests");
  const form = await openFilters(page);
  await form.getByLabel("操作", {exact: true}).selectOption("codex.responses");
  await form.getByRole("button", {name: "应用筛选"}).click();
  const chart = page.getByRole("region", {name: "完成时间"});
  await expect(chart).toHaveAttribute("data-completion-state", "unavailable");
  expect(worker.readFailures("completion")).toBeGreaterThan(0);
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  worker.restoreRead("completion");
  await chart.getByRole("link", {name: "重新读取"}).click();
  await expect(chart).toHaveAttribute("data-completion-state", "ready");
  await expect(page.locator('[data-applied-filter="plan"]')).toBeVisible();
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
});

test("the filter form states the range it shows, with the two dates side by side where the page is wide", async ({page, worker}) => {
  worker.seedRequestHistory();
  await page.goto("/admin?view=requests");
  const form = await openFilters(page);
  await expect(form.getByLabel("开始日期（UTC）")).toHaveValue("2026-06-18");
  await expect(form.getByLabel("结束日期（UTC）")).toHaveValue("2026-06-24");
  for (const width of [390, 768, 1102, 1440]) {
    await page.setViewportSize({width, height: 900});
    const [from, to] = await Promise.all(["开始日期（UTC）", "结束日期（UTC）"].map(label => form.getByLabel(label).boundingBox()));
    if (width === 390) expect(to!.y, `${width}px`).toBeGreaterThan(from!.y);
    else {
      expect(to!.y, `${width}px`).toBe(from!.y);
      expect(to!.x, `${width}px`).toBeGreaterThan(from!.x);
    }
    await expectNoPageOverflow(page);
  }
});

test("on a narrow page every record reads time to duration, then account and operation, whatever its result", async ({page, worker}) => {
  worker.seedRequestHistory();
  for (const query of ["", "&audit_result=error"]) {
    await page.goto(`/admin?view=requests${query}`);
    for (const width of [320, 360, 390, 480, 640]) {
      await page.setViewportSize({width, height: 900});
      const rows = await page.locator("[data-request-record]").evaluateAll(records => records.map(item => item.closest("tr")!).map(row => {
        const middle = (name: string) => { const box = row.querySelector(`.request-${name}`)?.getBoundingClientRect(); return box?.height ? Math.round(box.top) : null; };
        return {time: middle("time"), latency: middle("latency"), account: middle("account"), operation: middle("operation")};
      }));
      expect(rows.length).toBeGreaterThan(0);
      for (const {time, latency, account, operation} of rows) {
        if (latency !== null) expect(Math.abs(latency - time!), `${width}px${query} duration`).toBeLessThan(8);
        expect(account, `${width}px${query} account`).toBeGreaterThan(time! + 8);
        expect(operation, `${width}px${query} operation`).toBe(account);
      }
    }
  }
});

for (const script of [true, false]) test.describe(`request lookup ${script ? "enhanced" : "native"}`, () => {
  test.use({script, viewport: {width: 390, height: 900}});
  test("finds a record by its number or the client's identifier and holds back a malformed one", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests&audit_result=error");
    if (script) await expect(page.getByRole("button", {name: "筛选", exact: true})).toHaveAttribute("aria-expanded", "false");
    const lookup = page.getByRole("searchbox", {name: "按记录 ID 或请求 ID 查找"});
    const reads = () => worker.requests.filter(entry => entry.path === "/admin").length;
    const before = reads();
    await lookup.fill("request shared");
    await lookup.press("Enter");
    expect(await lookup.evaluate(input => (input as HTMLInputElement).validity.patternMismatch)).toBe(true);
    expect(reads()).toBe(before);
    await lookup.fill("history-03");
    await lookup.press("Enter");
    // The lookup is not narrowed by the result the list had.
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await expect(record(page, "history-03")).toBeVisible();
    await expect(lookup).toHaveValue("history-03");
    await expectNoPageOverflow(page);
  });

  test("keeps filters and lets the user correct a reversed date range", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests&audit_result=error");
    // Without script the 筛选 link shows the same form by its address.
    if (!script) await page.getByRole("link", {name: "筛选", exact: true}).click();
    const form = script ? await openFilters(page) : page.getByRole("form", {name: "筛选请求记录"});
    await expect(form).toBeVisible();
    await form.getByRole("textbox", {name: "账号", exact: true}).fill("member");
    await form.getByLabel("开始日期（UTC）").fill("2026-06-25");
    await form.getByLabel("结束日期（UTC）").fill("2026-06-24");
    const before = page.url();
    await form.getByRole("button", {name: "应用筛选", exact: true}).click();
    if (script) {
      // The browser holds the submission on the date to correct.
      await expect(form.getByLabel("结束日期（UTC）")).toBeFocused();
      expect(await form.getByLabel("结束日期（UTC）").evaluate(input => (input as HTMLInputElement).validity.customError)).toBe(true);
      expect(page.url()).toBe(before);
    } else await expect(form.getByRole("alert")).toHaveAttribute("id", "request-date-error");
    await expect(form.getByLabel("结束日期（UTC）")).toHaveAttribute("aria-invalid", "true");
    await expect(form.getByRole("textbox", {name: "账号", exact: true})).toHaveValue("member");
    await expect(form.locator('input[name="audit_result"]')).toHaveValue("error");
    await expect(form.getByLabel("开始日期（UTC）")).toHaveValue("2026-06-25");
    await expect(form.getByLabel("结束日期（UTC）")).toHaveValue("2026-06-24");
    await form.getByLabel("开始日期（UTC）").fill("2026-06-24");
    await form.getByRole("button", {name: "应用筛选", exact: true}).click();
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await expect(record(page, "history-27")).toBeVisible();
    await expect(page.locator("#request-date-error")).toHaveCount(0);
    await expectNoPageOverflow(page);
  });

  // Without script the server resolves the account and the key together.
  if (script) test("submits an account change without the previous account's key", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests&audit_user=member&audit_key=member-key");
    const form = await openFilters(page);
    const key = form.getByRole("combobox", {name: "密钥", exact: true});
    await expect(key).toHaveValue("member-key");
    await form.getByRole("textbox", {name: "账号", exact: true}).fill("admin");
    await expect(key).toHaveValue("");
  });
  else test("filters, opens a record and returns without a client runtime", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests");
    await page.locator('[data-choice="error"]').click();
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await record(page, "history-27").getByRole("link").click();
    await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
    await page.getByRole("navigation", {name: "位置"}).getByRole("link", {name: "请求记录"}).click();
    await expect(page.locator('[data-choice="error"]')).toHaveAttribute("aria-current", "true");
    await expect(record(page, "history-27")).toBeVisible();
  });
});

for (const width of [320, 390, 768, 1105, 1440, 1920]) test.describe(`request history ${width}px`, () => {
  test.use({viewport: {width, height: 900}});
  test("a record opened from a filtered list by keyboard returns to its row, by link and by Back", async ({page, worker}, testInfo) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests");
    // Everything a row states is inside its sheet and no cell is clipped.
    expect(await page.locator("[data-request-record]").first().evaluate(row => {
      const sheet = row.closest(".sheet")!.getBoundingClientRect();
      const cells = [...row.children].filter(cell => cell.checkVisibility());
      return cells.length >= 4 && cells.every(cell => cell.getBoundingClientRect().left >= sheet.left - 1 && cell.getBoundingClientRect().right <= sheet.right + 1 && cell.scrollWidth <= cell.clientWidth + 1);
    })).toBe(true);
    const form = await openFilters(page);
    await form.getByRole("combobox", {name: "操作", exact: true}).selectOption("codex.responses");
    await form.getByRole("textbox", {name: "账号", exact: true}).fill("member");
    await form.getByRole("button", {name: "应用筛选"}).click();
    await expect(page.locator('[data-applied-filter="user"]')).toBeVisible();
    await page.locator('[data-choice="error"]').click();
    await expect(page).toHaveURL(/audit_result=error/);
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    // The client has taken over before the in-document journey starts.
    await expect(page.getByRole("button", {name: "账号菜单", exact: true})).toHaveAttribute("aria-haspopup", "menu");
    await page.evaluate(() => { document.documentElement.dataset.taskDocument = "filtered-requests"; });
    const filteredUrl = page.url();
    const link = record(page, "history-27").getByRole("link");
    await link.focus();
    const taskRead = page.waitForRequest(request => request.method() === "GET"
      && new URL(request.url()).pathname === "/admin" && new URL(request.url()).searchParams.get("record") === "history-27");
    await page.keyboard.press("Enter");
    expect((await taskRead).isNavigationRequest()).toBe(false);
    const detail = page.locator('[data-request-detail="history-27"]');
    await expect(detail).toBeVisible();
    await expect(page.locator("[data-request-record]")).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-task-document", "filtered-requests");
    await expect(page.locator("[data-request-result]")).toHaveAttribute("data-upstream-status", "unrecorded");
    await expect(detail.locator('[data-fact="latency"]')).toHaveAttribute("data-fact-state", "unrecorded");
    await expect(page.locator("main")).not.toContainText("0 ms");
    await expect(page.locator("main")).not.toContainText(/not-a-key-hash|synthetic-provider-token|browser-fixture-/);
    await expectNoPageOverflow(page);
    await page.evaluate(() => document.fonts.ready);
    // Only fixed, invalid-placeholder metadata, with no provider call or real secret.
    const path = testInfo.outputPath(`safe-request-history-${width}.png`);
    await page.screenshot({path, animations: "disabled", fullPage: true});
    await testInfo.attach("safe request record", {path, contentType: "image/png"});
    await page.goBack();
    await expect(page).toHaveURL(filteredUrl);
    await expect(link).toBeFocused();
    await page.goForward();
    await expect(detail).toBeVisible();
    await page.getByRole("navigation", {name: "位置"}).getByRole("link", {name: "请求记录"}).click();
    await expect(page.locator('[data-choice="error"]')).toHaveAttribute("aria-current", "true");
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await expect(link).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-task-document", "filtered-requests");
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});

test("stable pagination, unavailable reads and retry stay distinct from missing", async ({page, worker}) => {
  worker.seedRequestHistory();
  await page.goto("/admin?view=requests");
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  await page.getByRole("link", {name: "更早的请求"}).click();
  await expect(page.locator("[data-request-record]")).toHaveCount(3);
  // A record of the second page returns to the second page.
  await record(page, "history-01").getByRole("link").click();
  await expect(page.locator('[data-request-detail="history-01"]')).toBeVisible();
  await page.getByRole("navigation", {name: "位置"}).getByRole("link", {name: "请求记录"}).click();
  await expect(page.locator("[data-request-record]")).toHaveCount(3);
  await page.getByRole("link", {name: "较新记录"}).click();
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  await expect(page.getByRole("button", {name: "账号菜单", exact: true})).toHaveAttribute("aria-haspopup", "menu");
  worker.failRead("request-history");
  await record(page, "history-27").getByRole("link").click();
  await expect(page.locator("[data-dashboard-notice]")).toHaveAttribute("data-state", "error");
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  await expect(page.locator("[data-request-missing]")).toHaveCount(0);
  expect(worker.readFailures("request-history")).toBeGreaterThan(0);
  worker.restoreRead("request-history");
  await page.locator("[data-dashboard-notice]").getByRole("link", {name: "重新读取"}).click();
  await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
  await page.goto("/admin?view=requests&record=not-retained");
  await expect(page.locator("[data-request-missing]")).toBeVisible();
  await expect(page.locator("[data-request-detail]")).toHaveCount(0);
});

for (const width of [390, 1440]) test.describe(`member requests ${width}px`, () => {
  test.use({identity: "member", viewport: {width, height: 900}});
  test("choosing a key applies it, and a record returns to the list it was opened from", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?area=me&view=requests&result=error");
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await expect(page.getByRole("button", {name: "账号菜单", exact: true})).toHaveAttribute("aria-haspopup", "menu");
    await page.getByRole("combobox", {name: "密钥", exact: true}).selectOption("member-key");
    await expect(page).toHaveURL(/[?&]key=member-key/);
    expect(new URL(page.url()).searchParams.get("result")).toBe("error");
    await record(page, "history-27").getByRole("link").click();
    await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Synthetic Codex");
    await expectNoPageOverflow(page);
    await page.getByRole("navigation", {name: "位置"}).getByRole("link", {name: "我的请求"}).click();
    await expect(record(page, "history-27")).toBeVisible();
    await expect(page.getByRole("combobox", {name: "密钥", exact: true})).toHaveValue("member-key");
    await expect(page.getByRole("navigation", {name: "结果"}).locator('[data-choice="error"]')).toHaveAttribute("aria-current", "true");
    await expectNoPageOverflow(page);
  });
});
