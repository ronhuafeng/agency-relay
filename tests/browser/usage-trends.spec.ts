import type { Page } from "@playwright/test";
import { test, expect, expectAccountRole, reopenRestoredConsolePage, expectNoPageOverflow } from "./fixtures";

const RANGES = {name: '时间范围', exact: true} as const;
const total = (page: Page, metric: string) => page.locator(`[aria-label="范围合计"] [data-metric="${metric}"]`);
const metricButton = (page: Page, name: '令牌' | '请求' | '图像和视频任务') => page.getByRole('group', {name: '图表指标', exact: true}).getByRole('button', {name, exact: true});

test.describe("Personal usage at phone width", () => {
  test.use({identity: "member", viewport: {width: 390, height: 820}, colorScheme: "light"});
  test("a model's record narrows the page and its export, beside this month's allowance", async({page,worker})=>{
    worker.seedUsageTrends();
    await page.goto("/admin?area=me&view=usage&range=30d");
    await page.getByRole("button", {name: "查看用量详情：Grok · grok-observed-zero", exact: true}).click();
    const detail = page.getByRole("dialog", {name: "grok-observed-zero", exact: true});
    await detail.getByRole("link").click();
    await expect(page).toHaveURL(url => url.searchParams.get("q") === "grok-observed-zero" && url.searchParams.get("range") === "30d");
    await expect(page.locator("[data-usage-record]")).toHaveCount(1);
    const href = await page.getByRole("link",{name:"导出 JSON"}).getAttribute("href");
    expect(href).toContain("q=grok-observed-zero");
    expect(href).toContain("from=2026-05-26");
    // This month's allowance is always shown beside the usage it limits.
    await expect(page.locator("[data-member-quota] [data-surface]")).toHaveCount(3);
    await page.locator("[data-usage-filter]").getByRole("link").click();
    await expect(page).toHaveURL(url => !url.searchParams.has("q") && url.searchParams.get("range") === "30d");
  });
  test("keeps the range, complete totals and readable daily dates ahead of the models", async ({page, worker}) => {
    worker.seedUsageTrends();
    await page.goto("/admin?area=me&view=usage&range=7d");
    await expect(metricButton(page, '请求')).toBeEnabled();
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const dates = Array.from(document.querySelectorAll<HTMLElement>("[data-days]>span>span"))
        .filter(label => label.checkVisibility({visibilityProperty: true}));
      const plot = box("[data-usage-plot]");
      return {
        ticks: dates.map(label => label.textContent),
        separated: dates.every((label, index) => !index || label.getBoundingClientRect().left > dates[index-1]!.getBoundingClientRect().right),
        rangeBeforeTotals: box('[aria-label="时间范围"]').bottom <= box('[aria-label="范围合计"]').top,
        totalsBeforeChart: box('[aria-label="范围合计"]').bottom <= box('[aria-label="图表指标"]').top,
        plotBelowMetric: plot.top >= box('[aria-label="图表指标"]').bottom,
        modelsAfterPlot: box('[data-usage-record]').top >= plot.bottom
      };
    });
    expect(boxes).toEqual({ticks:["18日","19日","20日","21日","22日","23日","今天"],
      separated:true, rangeBeforeTotals:true, totalsBeforeChart:true, plotBelowMetric:true, modelsAfterPlot:true});
    const facts = () => page.locator('[aria-label="范围合计"] strong').allTextContents();
    expect(await facts()).toEqual(["8","110","2"]);
    await expect(total(page, 'requests')).toHaveAttribute('data-failures', '1');
    await expect(total(page, 'tokens')).toHaveAttribute('data-recorded', '2');
    await expect(total(page, 'tokens')).toHaveAttribute('data-opportunities', '8');
    // The metric changes the plot, not the totals.
    await metricButton(page, '图像和视频任务').click();
    await expect(page.locator('[data-usage-plot]')).toHaveAttribute('data-usage-plot', 'tasks');
    expect(await facts()).toEqual(["8","110","2"]);
    await expectNoPageOverflow(page);
  });
});

for (const scenario of [
  {identity: "member", width: 390, colorScheme: "dark"},
  {identity: "member", width: 1440, colorScheme: "light"},
  {identity: "admin", width: 390, colorScheme: "light"},
  {identity: "admin", width: 1440, colorScheme: "dark"}
] as const) test.describe(`usage ${scenario.identity} ${scenario.width}px ${scenario.colorScheme}`, () => {
  test.use({identity: scenario.identity, viewport: {width: scenario.width, height: 900}, colorScheme: scenario.colorScheme});
  test("keeps full-range evidence readable through native search, competing range navigation and unavailable reads", async ({page, worker}, testInfo) => {
    worker.seedUsageTrends();
    const path = scenario.identity === "member" ? "/admin?area=me&view=usage&range=7d" : "/admin?view=usage&range=7d";
    await page.goto(path);
    // The organization report holds its chart and its details on two tabs; the member's report is one page.
    const tab = async (name: '每日用量' | '用量明细') => {
      if (scenario.identity !== 'admin') return;
      const link = page.getByRole('navigation', {name: '用量报告', exact: true}).getByRole('link', {name, exact: true});
      await link.click();
      await expect(link).toHaveAttribute('aria-current', 'page');
    };
    /** A group opens into its records; a search shows them at once. */
    const openGroups = async () => { for (const toggle of await page.locator('[data-usage-toggle][aria-expanded=false]').all()) await toggle.click(); };
    if (scenario.identity === 'member') await expect(page.locator('[data-member-quota]')).toBeVisible();
    await expect(page.locator('#usage-trends')).toBeVisible();
    // An amount belongs to a record, not to a service's days.
    await expect(page.locator('[data-usage-series="codex"]')).not.toContainText('$');
    await tab('用量明细');
    if (scenario.identity === 'admin') {
      await expect(page.locator('[data-usage-plan="codex.responses"]').filter({hasText: 'gpt-5.5'})).toBeHidden();
      await openGroups();
    }
    await expect(page.locator('[data-usage-plan="codex.responses"]').filter({hasText: 'gpt-5.5'})).toContainText('$0.0007');
    // Personal rows name no account and no team connection.
    const opener = page.getByRole('button', {name: scenario.identity === 'member' ? '查看用量详情：Codex · gpt-5.5' : '查看用量详情：Codex · gpt-5.5 · member@example.test · Synthetic Codex', exact: true});
    await opener.click();
    const detail = page.getByRole('dialog', {name: 'gpt-5.5', exact: true});
    await expect(detail).toBeVisible();
    if (scenario.identity === 'admin') await expect(detail).toContainText('member@example.test');
    else { await expect(detail).not.toContainText('@example.test'); await expect(page.locator('main')).not.toContainText('Synthetic Codex'); }
    await expect(detail.locator('[data-metric="cost"]')).toHaveAttribute('data-recorded', '1');
    // The record opens beside the row it belongs to, inside the window.
    const [box, row] = [await detail.boundingBox(), await opener.boundingBox()];
    expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(scenario.width);
    expect(box!.y >= row!.y + row!.height || box!.y + box!.height <= row!.y || box!.height > 300).toBe(true);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(opener).toBeFocused();
    if (scenario.identity === "member") expect((await page.locator('main').textContent())?.includes('other-private-model')).toBe(false);
    await expectNoPageOverflow(page);
    await tab('每日用量');
    await expect(metricButton(page, scenario.identity === 'member' ? '请求' : '令牌')).toHaveAttribute('aria-pressed', 'true');
    await metricButton(page, '请求').click();
    await expect(page.locator('[data-chart-day="2026-06-23"]')).toHaveAccessibleName(/^2026-06-23 .*Codex 2 次/);
    await metricButton(page, '图像和视频任务').click();
    await expect(page.locator('[data-chart-day="2026-06-24"]')).toHaveAccessibleName(/生成图像 2 个/);
    await expect(page.locator('[data-usage-series]')).toHaveCount(1);
    await expect(page.locator('[data-usage-series="image_generation"]')).toHaveAttribute('data-count', '2');
    await metricButton(page, '令牌').click();
    // Requests without recorded tokens are marked as unknown; a recorded zero still shows.
    const unknown = page.locator('[data-chart-day="2026-06-23"]');
    await expect(unknown.locator('[data-unknown-mark]')).toHaveCount(1);
    await expect(unknown.locator('[data-chart-series]')).toHaveCount(0);
    await expect(unknown).toHaveAccessibleName(/没有记录令牌/);
    if (scenario.identity === 'member') await expect(page.locator('[data-mark-label="unknown"]')).toHaveCount(1);
    await expect(page.locator('[data-chart-day="2026-06-21"]')).toHaveAccessibleName(/没有请求/);
    await expect(page.locator('[data-chart-day="2026-06-21"] [data-chart-series]')).toHaveCount(0);
    const service = page.locator('button.usage-key').filter({hasText: 'Codex'});
    await service.click();
    await expect(service).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-chart-day="2026-06-24"] [data-chart-series="codex"]')).toHaveCount(0);
    await service.click();
    const dayDetail = page.locator('[data-usage-day]');
    // The whole chart is one Tab stop, on the latest day; the arrow keys reach the others.
    const latest = page.locator('[data-chart-day="2026-06-24"]');
    await expect(page.locator('[data-chart-day][tabindex="0"]')).toHaveCount(1);
    await latest.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-chart-day="2026-06-23"]')).toBeFocused();
    await expect(dayDetail).toContainText('2026-06-23');
    await page.keyboard.press('Home');
    await expect(page.locator('[data-chart-day="2026-06-18"]')).toBeFocused();
    await expect(page.locator('[data-chart-day][tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press('End');
    await expect(latest).toBeFocused();
    await expect(dayDetail).toContainText('2026-06-24');
    await expect(dayDetail).toContainText('Grok 0（4 次请求中 1 次有记录）');
    await page.keyboard.press('Escape');
    await expect(dayDetail).toHaveCount(0);
    // Usage fixture has no secrets or real authority on screen. Capture this allowlisted view only.
    await page.evaluate(() => scrollTo(0, 0));
    expect(await page.locator("[data-one-time-key],[data-created-token]").count()).toBe(0);
    const image = testInfo.outputPath(`usage-${scenario.identity}-${scenario.width}-${scenario.colorScheme}.png`);
    await page.screenshot({path: image, fullPage: true, animations: 'disabled'});
    await testInfo.attach('safe usage range', {path: image, contentType: 'image/png'});

    // The same server filter changes the complete chart, original details and export.
    await tab('用量明细');
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = 'unfiltered-usage'; });
    if (scenario.identity === 'admin') {
      await page.getByRole('searchbox').fill('gpt-5.5');
      await page.getByRole('searchbox').press('Enter');
    } else {
      await opener.click();
      await detail.getByRole('link').click();
    }
    await expect(page.locator('html')).not.toHaveAttribute('data-navigation-probe');
    await expect(page.locator('[data-usage-plan]')).toHaveCount(1);
    await tab('每日用量');
    await expect(page.locator('[data-usage-series]')).toHaveCount(1);
    await expect(page.locator('[data-usage-series="codex"]')).toHaveAttribute('data-count', '2');
    await tab('用量明细');
    const exportHref = await page.getByRole('link', {name: '导出 JSON', exact: true}).getAttribute('href');
    const exportResponse = await page.request.get(exportHref!);
    expect(exportResponse.status()).toBe(200);
    const exported = await exportResponse.json();
    const usage = scenario.identity === "member" ? exported.usage : exported;
    const mediaRows = scenario.identity === "member" ? exported.media.rows : exported.media_rows;
    expect(usage.totals.requests).toBe(2);
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0].response_model).toBe('gpt-5.5');
    expect(mediaRows).toHaveLength(0);
    await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page.locator('[data-usage-search]')).toHaveAttribute('data-usage-search', 'gpt-5.5');
    await expect(total(page, 'requests').locator('strong')).toHaveText('2');
    await page.locator('[data-usage-filter]').getByRole('link', {name: '清除筛选', exact: true}).click();
    await expect(page.locator('[data-usage-filter]')).toHaveCount(0);
    await expect(page).toHaveURL(url => !new URL(url).searchParams.has('q'));
    await page.getByRole('navigation', RANGES).getByRole('link', {name: '7 天', exact: true}).click();
    await expect(page).toHaveURL(/range=7d/);

    // The report's period line names the range on either tab.
    const rangeDates = page.locator('[data-usage-range-label]');
    const sevenDays = page.getByRole('navigation', RANGES).getByRole('link', {name:'7 天',exact:true});
    await sevenDays.scrollIntoViewIfNeeded();
    await expect(sevenDays).toBeInViewport();
    await expect(page.getByRole('navigation', RANGES).getByRole('link', {name:'30 天',exact:true})).toBeInViewport();
    const sevenDayTarget = await sevenDays.boundingBox();
    expect(sevenDayTarget).not.toBeNull();
    const sevenDayUrl = page.url();
    const stale = worker.hold({method: 'GET', path: '/admin', view: 'usage'});
    const firstRead = page.waitForRequest(request => request.isNavigationRequest()
      && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get('range') === '30d');
    try {
      await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click({noWaitAfter:true});
      await stale.entered;
      const firstRequest = await firstRead;
      expect(page.url()).toBe(sevenDayUrl);
      // Both links were visible before the held native request. Use its real
      // mouse target without a locator's navigation-completion wait.
      const nextRead = page.waitForRequest(request => request.isNavigationRequest()
        && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get('range') === '7d');
      await Promise.all([
        page.waitForEvent('load'),
        page.mouse.click(sevenDayTarget!.x + sevenDayTarget!.width / 2, sevenDayTarget!.y + sevenDayTarget!.height / 2)
      ]);
      expect((await nextRead).method()).toBe('GET');
      await page.waitForURL(/range=7d/, {waitUntil:'load'});
      await expect.poll(() => firstRequest.failure()).not.toBeNull();
    } finally { stale.release(); }
    await expect(rangeDates).toHaveAttribute('data-usage-range-label', '2026-06-18 至 2026-06-24 UTC');
    expect((await page.locator('main').textContent())?.includes('older-observation')).toBe(false);

    await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
    await page.waitForURL(/range=30d/, {waitUntil:'load'});
    await expect(rangeDates).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
    expect((await page.locator('main').textContent())?.includes('older-observation')).toBe(true);
    await page.goBack({waitUntil:'load'});
    await reopenRestoredConsolePage(page, sevenDayUrl);
    await expect(rangeDates).toHaveAttribute('data-usage-range-label', '2026-06-18 至 2026-06-24 UTC');
    worker.failRead('usage');
    const failed = page.waitForResponse(response => response.request().isNavigationRequest()
      && new URL(response.url()).searchParams.get('range') === '30d');
    await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
    expect((await failed).status()).toBe(503);
    await expect(page).toHaveURL(/range=30d/);
    const unavailable = page.locator(scenario.identity === 'member' ? '[data-read-state="unavailable"]' : '[data-dashboard-unavailable]');
    await expect(unavailable).toBeVisible();
    await expect(page.locator('[data-usage-range-label],[data-usage-series],[data-trend-empty]')).toHaveCount(0);
    expect(worker.readFailures('usage')).toBeGreaterThan(0);
    worker.restoreRead('usage');
    await unavailable.getByRole('link', {name:'重新读取',exact:true}).click();
    await expect(rangeDates).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });
});

test.describe('personal native empty and unavailable usage', () => {
  test.use({identity: 'member', script: false, viewport: {width: 390, height: 900}});
  test('an empty ledger has one empty state; failed reads remain unavailable', async ({page, worker}) => {
    await page.goto('/admin?area=me&view=usage&range=7d');
    await expect(page.locator('[data-trend-empty]')).toHaveCount(1);
    await expect(page.locator('[data-usage-plot],a[download]')).toHaveCount(0);
    await expect(page.locator('#usage-trends [data-trend-empty]')).toHaveAttribute('data-trend-empty', 'none');
    expect(await page.locator('[data-usage-series]').count()).toBe(0);
    await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-06-18 至 2026-06-24 UTC');
    await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
    const query = 'A'.repeat(256);
    await page.goto(`/admin?area=me&view=usage&range=30d&q=${query}`);
    await expect(page.locator('[data-trend-empty]')).toHaveAttribute('data-trend-empty', 'filter');
    await expectNoPageOverflow(page);
    await page.locator('[data-usage-filter]').getByRole('link', {name: '清除筛选', exact: true}).click();
    await expect(page.locator('[data-usage-filter]')).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get('area')).toBe('me');
    expect(new URL(page.url()).searchParams.get('range')).toBe('30d');
    worker.failRead('usage');
    await page.reload();
    expect(worker.readFailures('usage')).toBeGreaterThan(0);
    expect(await page.locator('[data-trend-empty]').count()).toBe(0);
    expect((await page.locator('main').textContent())?.includes('暂时')).toBe(true);
  });
});

test.describe('native daily ledger', () => {
  test.use({identity: 'member', script: false, viewport: {width: 390, height: 900}});
  test('exposes scoped bars and complete daily text without script', async ({page, worker}) => {
    worker.seedUsageTrends();
    await page.goto('/admin?area=me&view=usage&range=7d');
    await expect(page.locator('[data-usage-plot]')).toBeVisible();
    await expect(page.locator('[data-chart-day="2026-06-24"]')).toHaveAccessibleName(/Grok 4 次（1 次失败）/);
    // A control that needs script is off, and a record still opens.
    await expect(metricButton(page, '令牌')).toBeDisabled();
    await page.getByRole('button', {name: '查看用量详情：Grok · grok-observed-zero', exact: true}).click();
    const tokens = page.getByRole('dialog').locator('[data-metric="tokens"]');
    await expect(tokens).toHaveAttribute('data-recorded', '1');
    await expect(tokens).toHaveAttribute('data-opportunities', '4');
    await page.keyboard.press('Escape');
    await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page).toHaveURL(url => url.hash === '#usage-trends' && url.searchParams.get('range') === '30d');
    await expect(page.getByRole('navigation', RANGES)).toBeInViewport();
    await expectNoPageOverflow(page);
    expect((await page.locator('main').textContent())?.includes('other-private-model')).toBe(false);
  });
});

test.describe('native organization ledger', () => {
  test.use({script: false, viewport: {width: 1280, height: 900}});
  test('shows every record of a group where none can be opened, and searches by Enter', async ({page, worker}) => {
    worker.seedUsageTrends();
    await page.goto('/admin?view=usage&range=7d&section=details');
    await expect(page.locator('[data-usage-record]').filter({hasText: 'gpt-5.5'})).toBeVisible();
    await page.getByRole('searchbox').fill('gpt-5.5');
    await page.getByRole('searchbox').press('Enter');
    await expect(page).toHaveURL(url => url.searchParams.get('q') === 'gpt-5.5' && url.searchParams.get('section') === 'details');
    await expect(page.locator('[data-usage-record]')).toHaveCount(1);
  });
});

test('personal Usage updates the identity header from the current server role after demotion', async ({page, worker}) => {
  await page.goto('/admin?area=me&view=usage&range=7d');
  await expectAccountRole(page,'管理员');
  const changed = await page.evaluate(async () => (await fetch('/admin/ui/users/admin/role', {
    method: 'POST', headers: {Accept: 'text/html'}, body: new URLSearchParams({role: 'user', confirm: '1'})
  })).ok);
  expect(changed).toBe(true);
  expect(worker.person('admin@example.test')?.role).toBe('user');
  await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
  await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
  await expectAccountRole(page,'成员');
  await expect(page.getByRole('heading', {name: '记录', exact: true, level: 1})).toBeVisible();
  await expect(page.getByRole('link', {name: '组织管理', exact: true})).toHaveCount(0);
});

test.describe('Compare usage from the details', () => {
  test.use({viewport: {width: 390, height: 740}});
  test('organization: a range change keeps the tab and the chosen grouping', async ({page, worker}) => {
    worker.seedUsageTrends(await worker.seedDelegatedService());
    await page.goto('/admin?view=usage&range=7d&section=details');
    await expect(page.locator('[data-usage-toggle]').filter({hasText: 'Nightly build'})).toBeVisible();
    const groups = page.getByRole('navigation', {name: '明细分组', exact: true});
    await groups.getByRole('link', {name: '按模型', exact: true}).click();
    await expect(page).toHaveURL(url => url.searchParams.get('group') === 'model');
    await page.waitForLoadState('load');
    await page.getByRole('navigation', RANGES).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page).toHaveURL(url => url.searchParams.get('range') === '30d' && url.searchParams.get('group') === 'model' && url.searchParams.get('section') === 'details');
    await expect(groups.getByRole('link', {name: '按模型', exact: true})).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('[data-usage-record]').filter({hasText: 'older-observation'})).toBeVisible();
  });
  test.describe('member', () => {
    test.use({identity: 'member'});
    test('a range change returns to the usage it changed, past the allowance', async ({page, worker}) => {
      worker.seedUsageTrends();
      await page.goto('/admin?area=me&view=usage&range=7d');
      const range = page.getByRole('navigation', RANGES);
      await range.getByRole('link', {name: '30 天', exact: true}).click();
      await expect(page).toHaveURL(url => url.hash === '#usage-trends' && url.searchParams.get('range') === '30d');
      await expect(range).toBeInViewport({ratio: 1});
      await expect(page.locator('[data-usage-record]').filter({hasText: 'older-observation'})).toBeVisible();
    });
  });
});
