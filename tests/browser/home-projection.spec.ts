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
  test("keeps every selected day in view on wide screens, links usage and fits the available width", async ({page, worker}, testInfo) => {
    worker.seedUsageTrends();
    await page.goto("/admin?view=overview&range=7d");
    // The token chart belongs to the usage report; Home links to it.
    await expect(page.locator("#usage-trends,[data-trend-plan]")).toHaveCount(0);
    const daysInView = () => page.locator("[aria-label=每日保留记录及明确失败]").evaluate(plot => {
      const viewport = plot.getBoundingClientRect();
      const days = [...plot.querySelectorAll("[data-request-day]")].map(day => day.getBoundingClientRect());
      const visible = days.filter(day => day.left >= viewport.left-1 && day.right <= viewport.right+1);
      const latest = days[days.length-1]!, earlier = days[days.length-2]!;
      return {all: days.length, visible: visible.length, latestPairVisible: visible.includes(latest) && visible.includes(earlier) && earlier.right <= latest.left};
    });
    const week = await daysInView();
    expect(week.latestPairVisible, "latest two days before scrolling the week").toBe(true);
    if (width >= 1000) expect(week.visible).toBe(7);
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "home"; });
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");

    await page.getByRole("navigation", {name: "UTC 时间范围"}).getByRole("link", {name: "30 天", exact: true}).click();
    await expect(page.getByRole("navigation", {name: "UTC 时间范围"}).getByRole("link", {name: "30 天", exact: true})).toHaveAttribute("aria-current", "true");
    await expect(page).toHaveURL(/view=overview&range=30d/);
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
    await expectAccountRole(page, "管理员");
    const month = await daysInView();
    expect(month.all).toBe(30);
    expect(month.latestPairVisible, "latest two days before scrolling the month").toBe(true);
    if (width >= 1000) expect(month.visible).toBe(30);
    const lastDay = page.locator('[data-request-day]').last().getByRole('link', {name: /次明确失败/});
    await lastDay.focus();
    await expect(lastDay).toBeInViewport();
    await expect(lastDay).toBeFocused();

    const geometry = await page.evaluate(() => {
      const controls = Array.from(document.querySelectorAll<HTMLElement>('[data-panel=daily-requests] nav a,[data-home-usage] a,main .action-link,.daily-column a')).filter(control => control.checkVisibility());
      return {
        overflowing: document.documentElement.scrollWidth > innerWidth + 1,
        // Range links are the shared text-sized controls; other Home actions stay 44px.
        smallOrClippedControls: controls.filter(control => {
          const box = control.getBoundingClientRect();
          const textSizedRange = control.matches("[data-panel=daily-requests] nav a");
          const scrolledDay = control.closest(".daily-plot") && (box.right < 0 || box.left > innerWidth);
          const clipped = !scrolledDay && (box.left < -1 || box.right > innerWidth + 1);
          const undersized = textSizedRange ? box.width < 24 || box.height < 24 : box.width < 44 || box.height < 44;
          return clipped || undersized;
        }).length
      };
    });
    expect(geometry).toEqual({overflowing: false, smallOrClippedControls: 0});
    expect(await page.locator("[data-one-time-key],[data-created-token]").count()).toBe(0);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => scrollTo(0, 0));
    // Only this synthetic Home ledger and connection metadata can emit pixels.
    const image = testInfo.outputPath(`safe-home-projection-${width}.png`);
    await page.screenshot({path: image, fullPage: true, animations: "disabled"});
    await testInfo.attach(`safe organization Home ${width}px`, {path: image, contentType: "image/png"});

    const usage = page.locator('[data-home-usage="available"]');
    const homeTokens = (await usage.textContent())?.match(/已记录令牌 ([\d,]+)/)?.[1];
    expect(homeTokens).toBeDefined();
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "home-range"; });
    await usage.getByRole("link", {name: "用量报告"}).click();
    await expect(page.locator('main[data-dashboard-view="usage"]')).toBeVisible();
    await expect(page.locator("[data-usage-range-label]")).toHaveAttribute("data-usage-range-label", "2026-05-26 至 2026-06-24 UTC");
    await expectTokenEvidence(page.locator("#usage-trends"));
    const reportTokens = page.locator('.usage-totals div').filter({has: page.locator("dt", {hasText: "已记录令牌"})}).locator("dd");
    await expect(reportTokens).toHaveText(homeTokens!);
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});

test.describe("organization Home partial read recovery", () => {
  test.use({identity: "admin", viewport: {width: 390, height: 900}, colorScheme: "dark"});
  test("keeps connection recovery when usage is unknown, then retries the selected range", async ({page, worker}) => {
    worker.seedUsageTrends();
    worker.setBoundCredentialStatus("reauth_required");
    await page.goto("/admin?view=overview&range=7d");
    await expect(page.locator('[data-attention="credential"]')).toBeVisible();
    const problem=await page.locator('[data-panel="attention"]').boundingBox();
    const traffic=await page.locator('[data-panel="daily-requests"]').boundingBox();
    expect(problem!.y+problem!.height).toBeLessThanOrEqual(traffic!.y);
    await expect(page.locator('[data-attention-queue] [data-attention="client-failure"]')).toHaveCount(0);
    const attention = await page.locator('[data-attention="credential"] a').getAttribute("href");
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "home"; });
    worker.failRead("usage");
    await page.getByRole("navigation", {name: "UTC 时间范围"}).getByRole("link", {name: "30 天", exact: true}).click();
    const unknown = page.locator('[data-home-usage="unavailable"]');
    await expect(unknown).toBeVisible();
    await expect(unknown).toHaveAttribute("role", "alert");
    await expect(page.locator('[data-panel="daily-requests"] [data-request-day]')).toHaveCount(30);
    const newAttention = await page.locator('[data-attention="credential"] a').getAttribute("href");
    expect(new URL(newAttention!, worker.origin).searchParams.get("credential")).toBe(new URL(attention!, worker.origin).searchParams.get("credential"));
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
    expect(worker.readFailures("usage")).toBeGreaterThan(0);
    worker.restoreRead("usage");
    await unknown.getByRole("link", {name: "重试", exact: true}).click();
    await expect(page.locator('[data-home-usage="available"]')).toBeVisible();
    await expect(page.locator('[data-home-usage="unavailable"]')).toHaveCount(0);
    await expect(page).toHaveURL(/view=overview&range=30d/);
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
    await expect(row.locator('[data-service-blocker]')).toBeVisible();
    await expect(page.locator('p[data-service-blocker]')).toBeVisible();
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
