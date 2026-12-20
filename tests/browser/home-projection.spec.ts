import type { Locator } from "@playwright/test";
import { test, expect, expectAccountRole } from "./fixtures";

async function expectTokenEvidence(chart: Locator) {
  const point = (day: string, plan: string) => chart.locator(`[data-chart-day="${day}"] [data-daily-plan="${plan}"]`).getByRole("img");
  const measured = point("2026-06-24", "grok.responses");
  await expect(measured).toHaveAccessibleName(/已记录令牌：0 · 已记录 1\/4/);
  expect((await measured.boundingBox())!.height).toBeGreaterThan(0);
  await expect(measured).not.toHaveCSS("fill", "rgba(0, 0, 0, 0)");

  const missing = point("2026-06-23", "codex.responses");
  await expect(missing).toHaveAccessibleName(/未记录 · 覆盖 0\/2/);
  await expect(missing).not.toHaveCSS("stroke", "none");
  await expect(missing).not.toHaveCSS("stroke-dasharray", "none");

  const empty = point("2026-06-21", "grok.responses");
  await expect(empty).toHaveAccessibleName(/没有请求记录/);
  await expect(empty).toHaveCSS("stroke", "none");
  await expect(empty).toHaveCSS("fill", "rgba(0, 0, 0, 0)");
}

for (const width of [320, 390, 1440]) test.describe(`organization Home ${width}px`, () => {
  test.use({identity: "admin", viewport: {width, height: 900}, colorScheme: width === 390 ? "dark" : "light"});
  test("shares report trends, preserves actor context and fits the available width", async ({page, worker}, testInfo) => {
    worker.seedUsageTrends();
    await page.goto("/admin?view=overview&range=7d");
    const trends = page.getByRole("region", {name: "按日用量趋势"});
    await expect(trends).toBeVisible();
    const grok = page.locator('[data-trend-plan="grok.responses"]');
    await expect(trends.locator("details.usage-chart-description")).toHaveCount(0);
    await expect(trends.locator(".usage-bar-plot")).toHaveCount(1);
    expect(await grok.locator(".usage-metrics").textContent()).toContain("0 · 已记录 1/4 次请求");
    await expect(grok).not.toContainText("上游计量金额");
    const latestVisible = () => page.locator(".daily-plot").evaluate(plot => {
      const days = plot.querySelectorAll("[data-request-day]");
      const earlier = days[days.length-2]!.getBoundingClientRect();
      const latest = days[days.length-1]!.getBoundingClientRect();
      const viewport = plot.getBoundingClientRect();
      return earlier.left >= viewport.left-1 && earlier.right <= latest.left && latest.right <= viewport.right+1;
    });
    expect(await latestVisible(), "last two days before scrolling the week").toBe(true);
    const initialDays = await trends.locator("[data-chart-day]").count();
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "home"; });
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");

    await page.getByRole("navigation", {name: "UTC 时间范围"}).getByRole("link", {name: "30 天", exact: true}).click();
    await expect(page.locator("[data-usage-range-label]")).toHaveAttribute("data-usage-range-label", "2026-05-26 至 2026-06-24 UTC");
    await expect(page.getByRole("navigation", {name: "UTC 时间范围"}).getByRole("link", {name: "30 天", exact: true})).toHaveAttribute("aria-current", "true");
    await expect(page).toHaveURL(/view=overview&range=30d/);
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
    await expectAccountRole(page, "管理员");
    const homeDays = await trends.locator("[data-chart-day]").count();
    expect(homeDays).not.toBe(initialDays);
    await expectTokenEvidence(trends);
    const homeBars = await trends.locator(".usage-chart-bar").evaluateAll(nodes => nodes.map(node => ({x: node.getAttribute("x"), y: node.getAttribute("y"), height: node.getAttribute("height")})));

    await expect(trends.locator("[data-chart-day]")).toHaveCount(30);
    expect(await latestVisible(), "last two days before scrolling the month").toBe(true);
    const lastDay = page.locator('[data-request-day]').last().locator('.daily-errors');
    await lastDay.focus();
    await expect(lastDay).toBeInViewport();
    await expect(lastDay).toBeFocused();
    await expect(trends.locator(".usage-trend-endpoints")).toHaveCount(0);

    const geometry = await page.evaluate(() => {
      const boxes = Array.from(document.querySelectorAll<HTMLElement>("#usage-trends .usage-comparison"));
      const overlaps = (first: DOMRect, second: DOMRect) => Math.min(first.right, second.right) - Math.max(first.left, second.left) > 1 && Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top) > 1;
      let overlapping = 0;
      for (const comparison of boxes) {
        const title = comparison.querySelector<HTMLElement>("h3");
        const ranges = comparison.querySelector<HTMLElement>(".ranges");
        if (title && ranges && overlaps(title.getBoundingClientRect(), ranges.getBoundingClientRect())) overlapping++;
        const fields = Array.from(comparison.querySelectorAll<HTMLElement>(".usage-chart-controls>label"));
        for (let first = 0; first < fields.length; first++) for (let second = first + 1; second < fields.length; second++) if (overlaps(fields[first].getBoundingClientRect(), fields[second].getBoundingClientRect())) overlapping++;
        const plot = comparison.querySelector<HTMLElement>(".usage-chart-frame")!.getBoundingClientRect();
        if (fields.some(field => overlaps(field.getBoundingClientRect(), plot))) overlapping++;
      }
      const controls = Array.from(document.querySelectorAll<HTMLElement>('[data-panel=daily-requests] .ranges a,[data-home-summary] a,.home-overview-grid .action-link,[data-panel=attention] .action-link')).filter(control => control.checkVisibility());
      return {
        overflowing: document.documentElement.scrollWidth > innerWidth + 1,
        overlapping,
        clippedComparisons: boxes.filter(comparison => {const box = comparison.getBoundingClientRect(); return box.left < -1 || box.right > innerWidth + 1;}).length,
        // Range links are the shared text-sized controls; other Home actions stay 44px.
        smallOrClippedControls: controls.filter(control => {
          const box = control.getBoundingClientRect();
          const textSizedRange = control.matches("[data-panel=daily-requests] .ranges a");
          const clipped = box.left < -1 || box.right > innerWidth + 1;
          const undersized = textSizedRange ? box.width < 24 || box.height < 24 : box.width < 44 || box.height < 44;
          return clipped || undersized;
        }).length
      };
    });
    expect(geometry).toEqual({overflowing: false, overlapping: 0, clippedComparisons: 0, smallOrClippedControls: 0});
    expect(await page.locator("[data-one-time-key],[data-created-token]").count()).toBe(0);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => scrollTo(0, 0));
    // Only this synthetic Home ledger and connection metadata can emit pixels.
    const image = testInfo.outputPath(`safe-home-projection-${width}.png`);
    await page.screenshot({path: image, fullPage: true, animations: "disabled"});
    await testInfo.attach(`safe organization Home ${width}px`, {path: image, contentType: "image/png"});

    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "home-range"; });
    if (width < 1000) await page.locator(".nav-toggle-label").click();
    await page.getByRole("navigation", {name: "控制台页面"}).getByRole("link", {name: "用量报告", exact: true}).click();
    await expect(page.locator('main[data-dashboard-view="usage"]')).toBeVisible();
    await expect(page.locator("[data-usage-range-label]")).toHaveAttribute("data-usage-range-label", "2026-05-26 至 2026-06-24 UTC");
    await expectTokenEvidence(page.locator("#usage-trends"));
    expect(await page.locator("#usage-trends [data-chart-day]").count()).toBe(homeDays);
    expect(await page.locator("#usage-trends .usage-chart-bar").evaluateAll(nodes => nodes.map(node => ({x: node.getAttribute("x"), y: node.getAttribute("y"), height: node.getAttribute("height")})))).toEqual(homeBars);
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});

test.describe("organization Home partial read recovery", () => {
  test.use({identity: "admin", viewport: {width: 390, height: 900}, colorScheme: "dark"});
  test("keeps known resources and account recovery when usage is unknown, then retries the selected range", async ({page, worker}) => {
    worker.seedUsageTrends();
    worker.setBoundCredentialStatus("reauth_required");
    await page.goto("/admin?view=overview&range=7d");
    await expect(page.locator('[data-attention="account"]')).toBeVisible();
    const problem=await page.locator('[data-panel="attention"]').boundingBox();
    const traffic=await page.locator('[data-panel="daily-requests"]').boundingBox();
    expect(problem!.y+problem!.height).toBeLessThanOrEqual(traffic!.y);
    await expect(page.locator('[data-attention-queue] [data-attention="client-failure"]')).toHaveCount(0);
    const resources = await page.locator("[data-home-summary] strong").allTextContents();
    const attention = await page.locator('[data-attention="account"] a').getAttribute("href");
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "home"; });
    worker.failRead("usage");
    await page.getByRole("navigation", {name: "UTC 时间范围"}).getByRole("link", {name: "30 天", exact: true}).click();
    const unknown = page.locator('[data-home-usage="unavailable"]');
    await expect(unknown).toBeVisible();
    await expect(unknown).toContainText("统计未知");
    await expect(unknown).toHaveAttribute("role", "alert");
    expect(await page.locator("[data-home-summary] strong").allTextContents()).toEqual(resources);
    const newAttention = await page.locator('[data-attention="account"] a').getAttribute("href");
    expect(new URL(newAttention!, worker.origin).searchParams.get("account")).toBe(new URL(attention!, worker.origin).searchParams.get("account"));
    expect(await page.locator("[data-trend-empty],[data-trend-plan]").count()).toBe(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
    expect(worker.readFailures("usage")).toBeGreaterThan(0);
    worker.restoreRead("usage");
    await unknown.getByRole("link", {name: "重试", exact: true}).click();
    await expect(page.locator("[data-usage-range-label]")).toHaveAttribute("data-usage-range-label", "2026-05-26 至 2026-06-24 UTC");
    await expect(page.locator('[data-home-usage="unavailable"]')).toHaveCount(0);
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});


test.describe('member connection recovery',()=>{
  test.use({identity:'member',viewport:{width:390,height:900},colorScheme:'dark'});
  test('distinguishes first-key prerequisites from existing bindings and read uncertainty',async({page,worker},testInfo)=>{
    const service=await worker.seedDelegatedService();
    worker.setBoundCredentialStatus('reauth_required');
    await page.goto(`/me/service-accounts/${service}?view=home`);
    const row=page.locator('[data-member-home] [data-surface=codex]');
    await expect(row).toHaveAttribute('data-service-reason','default-unavailable');
    await expect(row).toContainText('新建连接需管理员处理');
    await expect(page.getByText('暂无可接入的模型服务。请联系管理员核对服务和额度。', {exact:true})).toBeVisible();
    await expect(row.getByRole('link',{name:/创建密钥/})).toHaveCount(0);
    await page.screenshot({path:testInfo.outputPath('safe-member-connection-recovery.png'),fullPage:true,animations:'disabled'});
    await page.goto('/admin?area=me&view=home');
    const own=page.locator('[data-member-home] [data-surface=codex]');
    await expect(own).toHaveAttribute('data-service-reason','binding-unavailable');
    await expect(own.locator('a[href="/admin?area=me&view=keys&key=member-key"]')).toBeVisible();
    worker.setBoundCredentialStatus('active');
    worker.failRead('defaults');
    await page.goto(`/me/service-accounts/${service}?view=home`);
    await expect(row).toHaveAttribute('data-service-reason','default-unknown');
    const retry=row.getByRole('link',{name:'重新读取',exact:true});
    await expect(retry).toBeVisible();
    expect(worker.readFailures('defaults')).toBeGreaterThan(0);
    worker.restoreRead('defaults');
    await retry.click();
    await expect(row).toHaveAttribute('data-service-reason','no-key');
    await row.getByRole('link',{name:/创建密钥/}).click();
    await expect(page).toHaveURL(new RegExp(`/me/service-accounts/${service}\\?view=keys&client=codex#member-key-form`));
    await expect(page.locator('[data-member-key-create]').getByRole('checkbox',{name:'Codex',exact:true})).toBeChecked();
    expect(worker.requests.every(r=>r.method==='GET')).toBe(true);
  });
});

test("linked and read-only summaries share title and count baselines", async ({page}) => {
  await page.goto("/admin?view=overview");
  const summary = page.locator("[data-home-summary]");
  await expect(summary).toBeVisible();
  for (const width of [624, 1280]) {
    await page.setViewportSize({width, height:900});
    for (const selector of [".magnitude > span", ".magnitude > strong"]) {
      const tops = await summary.locator(selector).evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
      expect(tops).toHaveLength(3);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
    }
  }
});
