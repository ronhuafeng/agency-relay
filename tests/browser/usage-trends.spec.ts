import { test, expect, expectAccountRole, reopenRestoredConsolePage, expectNoPageOverflow } from "./fixtures";
import { COST_LABELS } from '../../src/console/usage-cost';

test.describe("Personal usage at phone width", () => {
  test.use({identity: "member", viewport: {width: 390, height: 820}, colorScheme: "light"});
  test("quota detail preserves the committed model, dates and export", async({page,worker})=>{
    worker.seedUsageTrends();
    const path="/admin?area=me&view=usage&range=30d&q=grok";
    await page.goto(path);
    const link=page.getByRole("link",{name:"导出数据"});
    const href=await link.getAttribute("href");
    expect(href).toContain("q=grok");
    expect(href).toContain("from=2026-05-26");
    // This month's allowance is always shown beside the usage it limits.
    const quota=page.locator("[data-member-quota]");
    await expect(quota.locator("[data-surface]")).toHaveCount(3);
    await expect(page.getByRole("searchbox")).toHaveValue("grok");
    await expect(link).toHaveAttribute("href",href!);
    expect(new URL(page.url()).search).toBe(path.slice(path.indexOf("?")));
  });
  test("keeps the active period, complete totals and readable daily dates ahead of the service breakdown", async ({page, worker}) => {
    worker.seedUsageTrends();
    await page.goto("/admin?area=me&view=usage&range=7d");
    const metric = page.getByRole("combobox", {name: "图表指标"});
    await expect(metric).toBeEnabled();
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const dates = Array.from(document.querySelectorAll<HTMLElement>("[data-days] span>span"))
        .filter(label => label.checkVisibility({visibilityProperty: true}));
      const plot = box("[aria-label^=分组柱状图]");
      return {
        ticks: dates.map(label => label.textContent),
        separated: dates.every((label, index) => !index || label.getBoundingClientRect().left > dates[index-1]!.getBoundingClientRect().right),
        periodBeforeChart: box('[aria-label="UTC 时间范围"]').bottom <= box("[aria-label=显示的服务]").top,
        legendAfterMetric: box("[data-usage-chart-context]").bottom <= box("[aria-label=显示的服务]").top,
        plotBelowRange: plot.top >= box('[aria-label="UTC 时间范围"]').bottom,
        breakdownAfterPlot: box('[aria-label="按服务计量"]').top >= plot.bottom
      };
    });
    expect(boxes).toEqual({ticks:["06-18","06-19","06-20","06-21","06-22","06-23","06-24"],
      separated:true, periodBeforeChart:true, legendAfterMetric:true, plotBelowRange:true, breakdownAfterPlot:true});
    const totals = page.locator('[aria-label="范围合计"]');
    await expect(totals.getByRole("definition")).toHaveText(["8","1","110","2","1","0"]);
    await expect(page.getByRole("complementary", {name: "计量完整性"})).toHaveAttribute("data-unrecorded-tokens", "6");
    await metric.selectOption("starts");
    await expect(totals.getByRole("definition")).toHaveText(["8","1","110","2","1","0"]);
    await page.getByRole("searchbox").fill("gpt-5.5");
    await page.getByRole("button", {name:"搜索", exact:true}).click();
    await expect(totals.getByRole("definition")).toHaveText(["2","0","110"]);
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
    const tab = async (name: '按服务' | '用量明细') => {
      if (scenario.identity !== 'admin') return;
      await page.getByRole('navigation', {name: '用量报告', exact: true}).getByRole('link', {name, exact: true}).click();
      await expect(page.getByRole('navigation', {name: '用量报告', exact: true}).getByRole('link', {name, exact: true})).toHaveAttribute('aria-current', 'page');
    };
    if (scenario.identity === 'member') {
      await expect(page.locator('[data-member-quota]')).toBeVisible();
    }
    await expect(page.locator('#usage-trends')).toBeVisible();
    await expect(page.locator('[data-trend-plan="codex.responses"]')).not.toContainText('OpenAI Standard');
    await expect(page.locator('[data-trend-plan="codex.responses"]')).not.toContainText(COST_LABELS.api_equivalent);
    await tab('用量明细');
    await expect(page.locator('[data-usage-plan="codex.responses"]').filter({hasText: 'gpt-5.5'})).toContainText('$0.0007');
    // Personal rows name no account: every row is the member's own.
    const usageDetail = page.getByRole('button', {name: scenario.identity === 'member' ? '查看用量详情：Codex · gpt-5.5' : '查看用量详情：Codex · gpt-5.5 · member@example.test · Synthetic Codex', exact: true});
    await usageDetail.click();
    const detail = page.getByRole('complementary', {name: '用量详情'});
    if (scenario.identity === 'admin') await expect(detail.getByText('member@example.test', {exact: true})).toBeVisible();
    else await expect(detail).not.toContainText('@example.test');
    await expect(detail.locator('[data-cost-basis="api_equivalent"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    if (scenario.identity === "member") expect((await page.locator('main').textContent())?.includes('other-private-model')).toBe(false);
    await expectNoPageOverflow(page);
    // The organization groups usage per service and connection: Codex, Grok and xAI through the two seeded connections.
    await expect(page.getByRole('table', {name: scenario.identity === 'member' ? '按服务和模型的用量' : '按账号和服务的用量'})).toHaveCount(scenario.identity === 'member' ? 1 : 3);
    await tab('按服务');
    const metric = page.getByRole('combobox', {name: '图表指标', exact: true});
    await expect(metric).toHaveValue(scenario.identity === 'member' ? 'count' : 'tokens');
    await metric.selectOption('count');
    await expect(page.locator('[data-chart-day="2026-06-23"]')).toHaveAccessibleName(/^2026-06-23 UTC.*请求（次）.*Codex 2(，|$)/);
    await metric.selectOption('starts');
    await expect(page.locator('[data-chart-day="2026-06-24"]')).toHaveAccessibleName(/媒体开始（次）.*图像 2(，|$)/);
    await expect(page.locator('[aria-label^=分组柱状图] [data-daily-plan="codex.responses"]')).toHaveCount(0);
    const mediaLegend = await page.locator('[aria-label=显示的服务]').ariaSnapshot();
    expect(mediaLegend).toContain('图像');
    expect(mediaLegend).not.toContain('令牌');
    await metric.selectOption('tokens');
    const bars = page.locator('[data-chart-day="2026-06-24"] rect[data-series-color]');
    expect(await bars.nth(0).getAttribute('x')).not.toBe(await bars.nth(1).getAttribute('x'));
    await expect(page.locator('[data-chart-day="2026-06-23"] [data-daily-plan="codex.responses"] rect')).not.toHaveAttribute('data-series-color');
    await expect(page.locator('[data-chart-day="2026-06-23"]')).toHaveAccessibleName(/Codex 未记录/);
    await expect(page.locator('[aria-label^=分组柱状图] text')).toHaveCount(0);
    await expect(page.locator('[data-days] i')).toHaveCount(await page.locator('[data-chart-day]').count());
    const zero = page.locator('[data-chart-day="2026-06-24"] [data-daily-plan="grok.responses"] rect[data-series-color]');
    expect((await zero.boundingBox())!.height).toBeGreaterThan(0);
    const withoutRequests = page.locator('[data-chart-day="2026-06-21"] [data-daily-plan="grok.responses"]');
    await expect(withoutRequests.locator('rect')).toHaveCount(0);
    await expect(page.locator('[data-chart-day="2026-06-21"]')).toHaveAccessibleName(/没有请求记录/);
    await expect(page.locator('[data-usage-marker-key]')).toBeVisible();
    const dayDetail = page.getByRole('region', {name: '当日用量'});
    // The whole chart is one Tab stop, on the latest day; the arrow keys reach the others.
    const latest = page.locator('[data-chart-day="2026-06-24"]');
    await expect(page.locator('[data-chart-day][tabindex="0"]')).toHaveCount(1);
    await latest.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('[data-chart-day="2026-06-23"]')).toBeFocused();
    await expect(dayDetail).toContainText('2026-06-23 UTC');
    await page.keyboard.press('Home');
    await expect(page.locator('[data-chart-day="2026-06-18"]')).toBeFocused();
    await expect(page.locator('[data-chart-day][tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press('End');
    await expect(latest).toBeFocused();
    await expect(dayDetail).toContainText('2026-06-24 UTC');
    await expect(dayDetail.getByRole('definition').filter({hasText: /^0\D+1\s*\/\s*4\D*$/})).toBeVisible();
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
    await page.getByRole('searchbox').fill('gpt-5.5');
    await page.getByRole('button', {name: '搜索', exact: true}).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-navigation-probe');
    await expect(page.locator('[data-usage-plan]')).toHaveCount(1);
    await tab('按服务');
    await expect(page.locator('[data-trend-plan]')).toHaveCount(1);
    await expect(page.locator('[data-trend-plan="codex.responses"] [data-metric="requests"] dd')).toHaveText('2');
    await tab('用量明细');
    const exportLink = page.getByRole('link', {name: '导出数据', exact: true});
    // A committed query keeps the export reachable after the search control is left.
    // Focusing that control hides it; the value alone must not.
    const away = page.locator(scenario.identity === 'admin' ? 'main#content' : '#usage-details');
    await away.focus();
    await expect(exportLink).toBeVisible();
    await page.getByRole('searchbox').focus();
    await expect(exportLink).toBeHidden();
    await away.focus();
    await expect(exportLink).toBeVisible();
    await exportLink.click({ trial: true });
    const exportHref = await exportLink.getAttribute('href');
    const exportResponse = await page.request.get(exportHref!);
    expect(exportResponse.status()).toBe(200);
    const exported = await exportResponse.json();
    const usage = scenario.identity === "member" ? exported.usage : exported;
    const mediaRows = scenario.identity === "member" ? exported.media.rows : exported.media_rows;
    expect(usage.totals.requests).toBe(2);
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0].response_model).toBe('gpt-5.5');
    expect(mediaRows).toHaveLength(0);
    await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page.getByRole('searchbox')).toHaveValue('gpt-5.5');
    await tab('按服务');
    await expect(page.locator('[data-trend-plan="codex.responses"] [data-metric="requests"] dd')).toHaveText('2');
    await tab('用量明细');
    await page.getByRole('link', {name: '清除', exact: true}).click();
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await expect(page).toHaveURL(url => !new URL(url).searchParams.has('q'));
    await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '7 天', exact: true}).click();

    // The report's period line names the range on either tab.
    const rangeDates = page.locator('.usage-dates').first();
    const sevenDays = page.getByRole('navigation', {name:'UTC 时间范围'}).getByRole('link', {name:'7 天',exact:true});
    await sevenDays.scrollIntoViewIfNeeded();
    await expect(sevenDays).toBeInViewport();
    await expect(page.getByRole('navigation', {name:'UTC 时间范围'}).getByRole('link', {name:'30 天',exact:true})).toBeInViewport();
    const sevenDayTarget = await sevenDays.boundingBox();
    expect(sevenDayTarget).not.toBeNull();
    const sevenDayUrl = page.url();
    const stale = worker.hold({method: 'GET', path: '/admin', view: 'usage'});
    const firstRead = page.waitForRequest(request => request.isNavigationRequest()
      && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get('range') === '30d');
    try {
      await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click({noWaitAfter:true});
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
    await expect(rangeDates).toContainText('2026-06-18 至 2026-06-24 UTC');
    expect((await page.locator('main').textContent())?.includes('older-observation')).toBe(false);

    await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click();
    await page.waitForURL(/range=30d/, {waitUntil:'load'});
    await expect(rangeDates).toContainText('2026-05-26 至 2026-06-24 UTC');
    expect((await page.locator('main').textContent())?.includes('older-observation')).toBe(true);
    await page.goBack({waitUntil:'load'});
    await reopenRestoredConsolePage(page, sevenDayUrl);
    await expect(rangeDates).toContainText('2026-06-18 至 2026-06-24 UTC');
    worker.failRead('usage');
    const failed = page.waitForResponse(response => response.request().isNavigationRequest()
      && new URL(response.url()).searchParams.get('range') === '30d');
    await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click();
    expect((await failed).status()).toBe(503);
    await expect(page).toHaveURL(/range=30d/);
    const unavailable = page.locator(scenario.identity === 'member' ? '[data-read-state="unavailable"]' : '[data-dashboard-unavailable]');
    await expect(unavailable).toBeVisible();
    await expect(page.locator('[data-usage-range-label],[data-trend-plan],[data-trend-empty]')).toHaveCount(0);
    expect(worker.readFailures('usage')).toBeGreaterThan(0);
    worker.restoreRead('usage');
    await unavailable.getByRole('link', {name:'重新读取',exact:true}).click();
    await expect(rangeDates).toContainText('2026-05-26 至 2026-06-24 UTC');
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });
});

test.describe('personal native empty and unavailable usage', () => {
  test.use({identity: 'member', script: false, viewport: {width: 390, height: 900}});
  test('an empty ledger has one empty state; failed reads remain unavailable', async ({page, worker}) => {
    await page.goto('/admin?area=me&view=usage&range=7d');
    await expect(page.locator('[data-trend-empty]')).toHaveCount(1);
    await expect(page.locator('#usage-trends [aria-label^=分组柱状图]')).toHaveCount(0);
    await expect(page.locator('#usage-trends [data-trend-empty]')).toHaveAttribute('data-trend-empty', 'none');
    expect(await page.locator('[data-trend-plan]').count()).toBe(0);
    await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-06-18 至 2026-06-24 UTC');
    await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click();
    await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
    const query = 'A'.repeat(256);
    await page.getByRole('searchbox').fill(query);
    await page.getByRole('button', {name: '搜索', exact: true}).click();
    const exportHref = await page.getByRole('link', {name: '导出数据', exact: true}).getAttribute('href');
    expect(new URL(exportHref!, page.url()).searchParams.get('q')).toBe(query);
    await expectNoPageOverflow(page);
    await page.getByRole('link', {name: '清除', exact: true}).click();
    await expect(page.getByRole('searchbox')).toHaveValue('');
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
    await expect(page.locator('[aria-label^=分组柱状图]')).toBeVisible();
    const grokTokens = page.locator('[data-trend-plan="grok.responses"] [data-metric="tokens"]');
    await expect(grokTokens).toHaveAttribute('data-recorded', '1');
    await expect(grokTokens).toHaveAttribute('data-opportunities', '4');
    const detailDates = page.getByRole("navigation", {name:"明细时间范围"});
    await detailDates.getByRole("link", {name:"30 天",exact:true}).click();
    await expect(page).toHaveURL(url => url.hash === "#usage-details" && url.searchParams.get("range") === "30d");
    await expect(detailDates).toBeInViewport();
    await expect(page.getByRole("navigation",{name:"UTC 时间范围"})).not.toBeInViewport();
    await expectNoPageOverflow(page);
    expect((await page.locator('main').textContent())?.includes('other-private-model')).toBe(false);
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
  await page.getByRole('navigation', {name: 'UTC 时间范围'}).getByRole('link', {name: '30 天', exact: true}).click();
  await expect(page.locator('[data-usage-range-label]')).toHaveAttribute('data-usage-range-label', '2026-05-26 至 2026-06-24 UTC');
  await expectAccountRole(page,'成员');
  await expect(page.getByRole('heading', {name: '记录', exact: true, level: 1})).toBeVisible();
  await expect(page.getByRole('link', {name: '组织管理', exact: true})).toHaveCount(0);
});

for (const identity of ["admin", "member"] as const) test.describe(`Compare ${identity} usage from details`, () => {
  test.use({identity, viewport: {width: 390, height: 740}});
  test("keeps the period available and returns to the detail task with the selected grouping", async ({page,worker}) => {
    worker.seedUsageTrends(identity === "admin" ? await worker.seedDelegatedService() : "member");
    // The organization's details are its report's 用量明细 tab; the member's follow the chart.
    await page.goto(identity === "admin" ? "/admin?view=usage&range=7d&section=details" : "/admin?area=me&view=usage&range=7d");
    if (identity === "member") await expect(page.getByRole("combobox", {name:"图表指标"})).toBeEnabled();
    const details = page.locator(identity === "admin" ? ".usage-details" : "#usage-details");
    await details.evaluate(element=>element.scrollIntoView());
    const groups = page.getByRole("navigation",{name:"用量明细分组"});
    if (identity === "admin") {
      await groups.getByRole("link", {name:"按账号"}).click();
      await expect(page.locator("details>summary").filter({hasText:"Nightly build"})).toBeVisible();
      // Grouping is a native document load of the same tab; scroll away only after the
      // reader has arrived.
      await page.waitForLoadState("load");
      await expect(groups).toBeInViewport();
    } else await expect(groups).toHaveCount(0);
    const range = page.getByRole("navigation", {name:"UTC 时间范围"});
    if (identity === "admin") {
      // The organization report keeps its range above the chart and does not follow the
      // reader; the chosen grouping survives a range change.
      await page.evaluate(()=>window.scrollTo(0,0));
      await expect(range).toBeInViewport({ratio:1});
      await range.getByRole("link", {name:"30 天",exact:true}).click();
      await expect(page).toHaveURL(url => url.searchParams.get("range") === "30d" && url.searchParams.get("group") === "user" && url.searchParams.get("section") === "details");
      await expect(groups.getByRole("link", {name:"按账号"})).toHaveAttribute("aria-current","true");
      await expect(page.locator("[data-usage-plan]").filter({hasText:"older-observation"})).toBeVisible();
      return;
    }
    await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await expect(range).toBeInViewport({ratio:1});
    await range.getByRole("link", {name:"30 天",exact:true}).click();
    await expect(page).toHaveURL(url => url.hash === "#usage-details" && url.searchParams.get("range") === "30d");
    await expect(details.getByRole("heading",{name:"用量明细"})).toBeInViewport();
    await expect(range).toBeInViewport({ratio:1});
    expect(await details.evaluate(node=>node.getBoundingClientRect().top >= document.querySelector('nav[aria-label="UTC 时间范围"]')!.parentElement!.getBoundingClientRect().bottom)).toBe(true);
    await expect(page.locator("[data-usage-plan]").filter({hasText:"older-observation"})).toBeVisible();
  });
});
