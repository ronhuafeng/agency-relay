import { test, expect, expectNoPageOverflow } from "./fixtures";

for (const selected of [false, true]) test(`retrying the completion chart keeps the ${selected ? "selected request" : "filtered list"}`, async ({page, worker}) => {
  worker.seedRequestHistory();
  worker.failRead("completion");
  await page.goto("/admin?view=requests");
  await page.getByLabel("服务与路由", {exact: true}).selectOption("codex.responses");
  await page.getByRole("button", {name: "筛选请求"}).click();
  if (selected) await page.getByRole("link", {name: "查看请求 history-27", exact: true}).click();
  const chart = page.getByRole("region", {name: "完成时间"});
  await expect(chart).toHaveAttribute("data-completion-state", "unavailable");
  const detail = page.locator('[data-request-detail="history-27"]');
  if (selected) await expect(detail).toBeVisible();
  expect(worker.readFailures("completion")).toBeGreaterThan(0);
  worker.restoreRead("completion");
  await chart.getByRole("link", {name: "重新读取"}).click();
  await expect(chart).toHaveAttribute("data-completion-state", "ready");
  await expect(page.getByLabel("服务与路由", {exact: true})).toHaveValue("codex.responses");
  if (selected) await expect(detail).toBeVisible();
  else await expect(page.locator("[data-request-detail]")).toHaveCount(0);
});

test("the two ends of the date range share a row", async ({page, worker}) => {
  worker.seedRequestHistory();
  await page.goto("/admin?view=requests");
  const form = page.getByRole("form", {name:"筛选请求记录"});
  for (const width of [390, 768, 1102, 1440]) {
    await page.setViewportSize({width, height:900});
    const [from, to] = await Promise.all(["开始日期（UTC）", "结束日期（UTC）"].map(label => form.getByLabel(label).boundingBox()));
    expect(to!.y, `${width}px`).toBe(from!.y);
    expect(to!.x, `${width}px`).toBeGreaterThan(from!.x);
  }
});

for (const script of [true, false]) test.describe(`request date correction ${script ? "enhanced" : "native"}`, () => {
  test.use({script, viewport:{width:390,height:900}});
  test("lets the user correct a mistyped exact filter without losing the current query", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests&audit_result=error&audit_user=member&audit_request=request-shared");
    const form = page.getByRole("form", {name:"筛选请求记录"});
    const row = page.locator('[data-request-record="history-27"]');
    await expect(row).toBeVisible();
    const request = form.getByRole("textbox", {name:"请求 ID"});
    await request.fill("request shared");
    await form.getByRole("button", {name:/精确定位/}).click();
    const initialReads = worker.requests.filter(entry => entry.path === "/admin").length;
    await form.getByRole("button", {name:"筛选请求"}).click();
    await expect(request).toBeVisible();
    expect(await request.evaluate(input => (input as HTMLInputElement).validity.patternMismatch)).toBe(true);
    expect(worker.requests.filter(entry => entry.path === "/admin")).toHaveLength(initialReads);
    await expect(form.getByRole("textbox", {name:"账号"})).toHaveValue("member");
    await request.fill("request-shared");
    await form.getByRole("button", {name:"筛选请求"}).click();
    await expect(row).toBeVisible();
    await expect(page).toHaveURL(/audit_request=request-shared/);
  });
  // Without script the server resolves the account and the key together.
  if (script) test("submits an account change without the previous account's key", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests&audit_user=member&audit_key=member-key");
    const key = page.getByRole("combobox", {name:"密钥", exact:true});
    await expect(key).toHaveValue("member-key");
    await expect(page.getByRole('button',{name:'账号菜单',exact:true})).toHaveAttribute('aria-haspopup','menu');
    await page.getByRole("textbox", {name:"账号", exact:true}).fill("admin");
    await expect(key).toHaveValue("");
  });
  test("keeps filters and lets the user correct a reversed date range", async ({page, worker}) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests");
    if (script) await expect(page.getByRole('button',{name:'账号菜单',exact:true})).toHaveAttribute('aria-haspopup','menu');
    await page.locator('[data-result-filter="error"]').click();
    await expect(page.locator('[data-result-filter="error"]')).toHaveAttribute('aria-current','true');
    await page.getByRole('textbox',{name:'账号',exact:true}).fill('member');
    await page.getByRole('button',{name:'精确定位',exact:true}).click();
    await page.getByRole('textbox',{name:'请求 ID',exact:true}).fill('request-shared');
    await page.getByRole('button',{name:'精确定位',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'请求 ID',exact:true})).toBeHidden();
    await page.getByRole('button',{name:'精确定位',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'账号',exact:true})).toHaveValue('member');
    await expect(page.getByRole('textbox',{name:'请求 ID',exact:true})).toHaveValue('request-shared');
    await page.getByLabel('开始日期（UTC）').fill('2026-06-25');
    await page.getByLabel('结束日期（UTC）').fill('2026-06-24');
    const form = page.getByRole('form',{name:'筛选请求记录'});
    const before = page.url();
    await page.getByRole('button',{name:'筛选请求',exact:true}).click();
    if (script) {
      // The browser holds the submission on the date to correct.
      await expect(form.getByLabel('结束日期（UTC）')).toBeFocused();
      expect(await form.getByLabel('结束日期（UTC）').evaluate(input => (input as HTMLInputElement).validity.customError)).toBe(true);
      expect(page.url()).toBe(before);
    } else await expect(form.getByRole('alert')).toHaveAttribute('id', 'request-date-error');
    await expect(form.getByLabel('结束日期（UTC）')).toHaveAttribute('aria-invalid', 'true');
    await expect(form.getByRole('textbox',{name:'账号',exact:true})).toHaveValue('member');
    await expect(form.getByRole('textbox',{name:'请求 ID',exact:true})).toHaveValue('request-shared');
    await expect(form.locator('input[name="audit_result"]')).toHaveValue('error');
    await expect(form.getByLabel('开始日期（UTC）')).toHaveValue('2026-06-25');
    await expect(form.getByLabel('结束日期（UTC）')).toHaveValue('2026-06-24');
    await form.getByLabel('开始日期（UTC）').fill('2026-06-24');
    await form.getByRole('button',{name:'筛选请求',exact:true}).click();
    await expect(page.locator('[data-request-record]')).toHaveCount(1);
    await expect(page.locator('[data-request-record="history-27"]')).toBeVisible();
    await expect(page.getByRole('form',{name:'筛选请求记录'}).getByRole('alert')).toHaveCount(0);
    await expectNoPageOverflow(page);
  });
});

for (const width of [320, 390, 768, 1105, 1440, 1920]) test.describe(`request history ${width}px`, () => {
  test.use({ viewport: { width, height: 900 } });
  test("filters, keyboard detail, Back/Forward and return preserve context", async ({ page, worker }, testInfo) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests");
    const inspectBounds = await page.getByRole('link',{name:'查看请求 history-27',exact:true}).evaluate(link => {
      const box = link.getBoundingClientRect();
      return {left:box.left,right:box.right,viewport:innerWidth};
    });
    expect(inspectBounds.left).toBeGreaterThanOrEqual(0);
    expect(inspectBounds.right).toBeLessThanOrEqual(inspectBounds.viewport);
    const scope = page.getByRole('form', { name: '筛选请求记录' }).getByRole('button', { name: '记录范围', exact: true });
    await expect(scope).toBeVisible();
    const scopeBounds = await scope.evaluate(button => ({left:button.getBoundingClientRect().left,right:button.getBoundingClientRect().right,width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height,viewport:innerWidth}));
    expect(scopeBounds.left).toBeGreaterThanOrEqual(0);
    expect(scopeBounds.right).toBeLessThanOrEqual(scopeBounds.viewport);
    expect(scopeBounds.width).toBeGreaterThanOrEqual(44);
    expect(scopeBounds.height).toBeGreaterThanOrEqual(44);
    await scope.click();
    await expect(page.locator('#request-history-scope')).toBeVisible();
    await page.keyboard.press('Escape');
    if (width < 720) {
      await expect(page.getByRole("button", { name: "精确定位", exact: true })).toBeVisible();
      // The page reads filters, result mix, then the records.
      const order = await page.locator("[data-request-record]").first().evaluate(row => {
        const top = row.getBoundingClientRect().top;
        const bottom = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().bottom;
        return top >= bottom('nav[aria-label="结果"]');
      });
      expect(order, "records follow the result mix").toBe(true);
      const table = page.getByRole("region", {name: "保留的请求记录", exact: true});
      expect(await table.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(await table.evaluate(element=>element.clientWidth)+1);
      const visible = await table.locator("[data-request-record]").first().evaluate(row => {
        const cells = [...row.querySelectorAll("td")];
        const action = cells.at(-1)!.getBoundingClientRect();
        const time = cells[0]!.getBoundingClientRect();
        return time.right <= action.left + 1 && Math.abs(time.top - action.top) < time.height
          && cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1);
      });
      await expect(table.getByRole("columnheader").first()).toHaveText("时间 · UTC");
      await expect(table.getByRole("columnheader").nth(3)).toHaveText("结果");
      expect(visible, "time shares the first card line with the action and no field is clipped").toBe(true);
    }
    const firstRow=page.locator("[data-request-record]").first();
    await expect(firstRow.locator("td")).toHaveCount(6);
    expect(await firstRow.evaluate(row=>{
      const area=row.closest("[data-slot=table-container]")!.getBoundingClientRect();
      const cells=[...row.querySelectorAll("td")];
      return cells.every(cell=>cell.getBoundingClientRect().left>=area.left-1 && cell.getBoundingClientRect().right<=area.right+1 &&
        cell.scrollWidth<=cell.clientWidth+1 && cell.getBoundingClientRect().height>0);
    }), "actor, path, status and action fit together").toBe(true);
    await page.getByRole("button", { name: "精确定位", exact: true }).click();
    await page.getByRole("combobox", { name: "服务与路由", exact: true }).selectOption('codex.responses');
    const selected = page.locator("[data-request-route-value]");
    await expect(selected).toContainText("POST /backend-api/codex/responses");
    expect(await selected.evaluate(element => {
      const select = element.parentElement!.querySelector("select")!;
      const box = select.getBoundingClientRect();
      const text = element.getBoundingClientRect();
      return element.textContent === select.selectedOptions[0]?.textContent
        && element.scrollWidth <= element.clientWidth + 1 && text.left >= box.left
        && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom;
    }), "the whole selected route fits the picker").toBe(true);
    await page.getByRole("textbox", { name: "账号", exact: true }).fill('member');
    await page.getByRole("textbox", { name: "请求 ID", exact: true }).fill("request-shared");
    await page.getByRole("button", { name: "筛选请求" }).click();
    await page.locator('[data-result-filter="error"]').click();
    await expect(page).toHaveURL(/audit_result=error/);
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    // SSR search is already usable before enhancement. Wait for a real runtime
    // outcome before testing the separate in-document task/focus contract.
    await expect(page.getByRole('button', {name:'账号菜单',exact:true})).toHaveAttribute('aria-haspopup','menu');
    await page.evaluate(() => { document.documentElement.dataset.taskDocument = "filtered-requests"; });
    const filteredUrl = page.url();
    const record = page.getByRole("link", { name: /查看请求.*history-27/ });
    const recordHref = await record.getAttribute("href");
    await record.focus();
    const taskRead = page.waitForRequest(request => request.method() === 'GET'
      && new URL(request.url()).pathname === '/admin' && new URL(request.url()).searchParams.get('record') === 'history-27');
    await page.keyboard.press("Enter");
    expect((await taskRead).isNavigationRequest()).toBe(false);
    await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
    const values = page.locator('[data-request-detail="history-27"] dl').first().locator('dd');
    await expect(values.first()).toBeVisible();
    expect(await values.evaluateAll(items => items.every(item =>
      item.getBoundingClientRect().width >= 4 * parseFloat(getComputedStyle(item).fontSize)
    ))).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('data-task-document','filtered-requests');
    await expect(page.locator('[data-result-filter="error"]')).toHaveAttribute('aria-current','true');
    await expect(page.locator('[data-request-record="history-27"]')).toBeVisible();
    const upstream = page.locator('[data-request-detail="history-27"] dl[aria-label="本次请求的证据"] [data-fact="upstream-status"]');
    await expect(upstream).toHaveAttribute("data-fact-state", "unrecorded");
    await expect(upstream.locator("dd")).toHaveText("未记录");
    await expect(page.locator("main")).not.toContainText("0 ms");
    await page.goBack();
    await expect(page).toHaveURL(filteredUrl);
    await expect(page.locator('html')).toHaveAttribute('data-task-document','filtered-requests');
    await expect(page.getByRole("textbox", { name: "请求 ID", exact: true })).toHaveValue("request-shared");
    await expect(page.getByRole("textbox", { name: "账号", exact: true })).toHaveValue("member");
    await expect(page.getByRole("combobox", { name: "服务与路由", exact: true })).toHaveValue("codex.responses");
    await expect(page.getByRole("link", { name: /查看请求.*history-27/ })).toHaveAttribute("href", recordHref!);
    await expect(page.getByRole("link", { name: /查看请求.*history-27/ })).toBeFocused();
    await page.goForward();
    await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
    await page.getByRole("button", { name:"记录字段与当前标签", exact: true }).focus(); await page.keyboard.press("Space");
    await expect(page.getByText("当前密钥名称", { exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
    await expect.poll(() => page.locator("[data-one-time-key],[data-created-token]").count()).toBe(0);
    await expect(page.locator("main")).not.toContainText(/not-a-key-hash|synthetic-provider-token|browser-fixture-/);
    await page.evaluate(() => document.fonts.ready);
    // Only fixed, invalid-placeholder metadata, with no provider call or real secret.
    await page.evaluate(() => scrollTo(0, 0));
    const path = testInfo.outputPath(`safe-request-history-${width}.png`);
    await page.screenshot({ path, animations: "disabled", fullPage: true });
    await testInfo.attach("safe request history detail", { path, contentType: "image/png" });
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "收起请求详情" }).click();
    await expect(page.locator('[data-result-filter="error"]')).toHaveAttribute('aria-current','true');
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
  });
});

test("stable pagination, unavailable reads and retry stay distinct from missing", async ({ page, worker }) => {
  worker.seedRequestHistory();
  await page.goto("/admin?view=requests");
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  await page.getByRole("link", { name: "更早的请求" }).click();
  await expect(page.locator("[data-request-record]")).toHaveCount(3);
  await page.getByRole("link", { name: "较新记录" }).click();
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  await expect(page.getByRole('button', {name:'账号菜单',exact:true})).toHaveAttribute('aria-haspopup','menu');
  worker.failRead("request-history");
  await page.getByRole("link", { name: /查看请求.*history-27/ }).click();
  await expect(page.locator("[data-dashboard-notice]")).toHaveAttribute("data-state", "error");
  await expect(page.locator("[data-request-record]")).toHaveCount(25);
  await expect(page.locator("[data-request-missing]")).toHaveCount(0);
  expect(worker.readFailures("request-history")).toBeGreaterThan(0);
  worker.restoreRead("request-history");
  await page.locator("[data-dashboard-notice]").getByRole("link", { name: "重新读取" }).click();
  await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
  await page.goto("/admin?view=requests&record=not-retained");
  await expect(page.locator("[data-request-missing]")).toBeVisible();
  await expect(page.locator("[data-request-detail]")).toHaveCount(0);
});

test.describe("request history without JavaScript", () => {
  test.use({ script: false });
  test("native filter, exact detail and return work without a client runtime", async ({ page, worker }) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=requests");
    await page.locator('[data-result-filter="error"]').click();
    await page.getByRole("textbox", {name:"账号",exact:true}).fill("member");
    await page.getByRole("button", { name: "筛选请求" }).click();
    await expect(page.locator("[data-request-record]")).toHaveCount(1);
    await page.getByRole("link", { name: /查看请求.*history-27/ }).click();
    await expect(page.locator('[data-request-detail="history-27"]')).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "收起请求详情" }).click();
    await expect(page.locator('[data-result-filter="error"]')).toHaveAttribute('aria-current','true');
  });
});
