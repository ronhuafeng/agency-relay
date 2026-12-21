import { test, expect, REVIEW_WIDTHS, expectAccountRole } from "./fixtures";

test("one search finds accounts, connections and request records without selecting an inventory", async ({page})=>{
  await page.goto("/admin?view=timeline");
  await page.getByRole("button",{name:"快速查找"}).click();
  const form=page.getByRole("search",{name:"跨类型查找"});
  await form.getByRole("searchbox").fill("member");
  await form.getByRole("button",{name:"搜索"}).click();
  await expect(page.locator('main[data-dashboard-view="search"]')).toBeVisible();
  // Accounts and requests carry the query into their filtered list; the connection list has no
  // text filter, so its link opens the whole list rather than inventing an unsupported field.
  for (const [label,view,name] of [["账号","people","q"],["上游连接","credentials",null],["请求记录","requests","audit_request"]] as const) {
    const link=page.getByRole("link",{name:"查看全部"+label});
    const url=new URL((await link.getAttribute("href"))!,page.url());
    if (name) expect(url.searchParams.get(name)).toBe("member");
    else expect([...url.searchParams.keys()]).toEqual(["view"]);
    expect(url.searchParams.get("view")).toBe(view);
  }
  await page.getByRole("link",{name:/member@example.test/}).click();
  await expect(page.locator("[data-person-detail]")).toBeVisible();
  expect(new URL(page.url()).searchParams.get("person")).toBe("member");
});

for (const width of REVIEW_WIDTHS) test(`ordinary navigation loads a fresh server document at ${width}px`, async ({ page, worker }) => {
  await page.setViewportSize({ width, height: 954 });
  await page.goto("/admin?view=people");
  await expect(page.locator("#people-create-root [data-slot=collapsible-trigger]")).toHaveCount(2);
  if (width < 1000) await page.locator("label[for=console-navigation-toggle]").click();
  await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "people"; });

  const originalUrl = page.url();
  const held = worker.hold({ method: "GET", path: "/admin", view: "timeline" });
  const request = page.waitForRequest(request => request.isNavigationRequest()
    && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get("view") === "timeline");
  try {
    await page.getByRole("navigation", { name: "控制台页面" }).getByRole("link", { name: "时间线", exact: true }).click({noWaitAfter: true});
    await held.entered;
    expect((await request).method()).toBe("GET");
    // The fixture has not sent response headers. DOM locator operations wait
    // for native navigation, so observe the uncommitted destination directly.
    expect(page.url()).toBe(originalUrl);
  } finally { held.release(); }
  await page.waitForURL(/view=timeline/, {waitUntil: "load"});
  await expect(page.locator('main[data-dashboard-view="timeline"]')).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
  if (width < 1000) {
    await expect(page.locator("#console-navigation-toggle")).not.toBeChecked();
    // The mobile header keeps its label and account menu visible; the checkbox
    // controls only the page-link panel, not the navigation landmark itself.
    await expect(page.locator("#console-navigation-items")).toBeHidden();
    await page.locator("label[for=console-navigation-toggle]").click();
    await expect(page.locator("#console-navigation-items")).toBeVisible();
  }
  await expect(page.getByRole("navigation", { name: "控制台页面" }).getByRole("link", { name: "时间线", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("label[for=console-navigation-toggle] strong")).toHaveText("时间线");
  await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);

  await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "timeline"; });
  await page.getByRole("navigation", { name: "控制台页面" }).getByRole("link", { name: "成员与服务", exact: true }).click();
  await page.waitForURL(/view=people/, {waitUntil: "load"});
  await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
  await expect(page.locator("#people-create-root [data-slot=collapsible-trigger]")).toHaveCount(2);
  await expectAccountRole(page, "管理员");
  expect(worker.requests.every(request => request.method === "GET")).toBe(true);
});

test("accepted same-actor role changes replace navigation with current authority", async ({ page, worker }) => {
  await page.goto("/admin?area=me&view=usage&range=7d");
  await expect(page.getByRole("button", { name: "账号菜单", exact: true })).toHaveAttribute("aria-haspopup", "menu");
  await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "admin"; });
  await expect(page.locator("[data-console-role]")).toHaveAttribute("data-console-role", "admin");
  worker.setRole("admin", "user");
  await page.getByRole("navigation", { name: "UTC 时间范围" }).getByRole("link", { name: "30 天", exact: true }).click();
  await expect(page.locator("[data-console-role]")).toHaveAttribute("data-console-role", "user");
  await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
  await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
  await expect(page.getByRole("navigation", { name: "成员页面" }).getByRole("link", { name: "组织管理", exact: true })).toHaveCount(0);
  await expectAccountRole(page, "成员");
  expect(worker.requests.every(request => request.method === "GET")).toBe(true);
});
