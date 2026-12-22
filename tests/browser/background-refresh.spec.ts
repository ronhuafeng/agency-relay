import { test, expect, openMemberCreate, openKeyEditor } from "./fixtures";
import { NOW } from "./worker";

test('quiet reads retain unchanged content and apply changed SQL data without moving focus or scroll', async ({page, worker}) => {
  await page.clock.install({time: new Date(NOW)});
  await page.setViewportSize({width: 1200, height: 420});
  worker.seedUsageTrends();
  const usageSearches: Array<string | null> = [];
  page.on('request', request => { const url = new URL(request.url()); if (request.method() === 'GET' && url.searchParams.get('view') === 'usage') usageSearches.push(url.searchParams.get('q')); });
  await page.goto('/admin?view=usage&range=7d&q=grok-observed-zero');
  const root = await page.locator('main#content').elementHandle();
  await page.locator('main#content').focus();
  await page.evaluate(() => scrollTo(0, 120));
  const scroll = await page.evaluate(() => scrollY);
  expect(scroll).toBeGreaterThan(0);
  const reads = () => worker.requests.filter(request => request.method === 'GET' && request.view === 'usage').length;
  // Establish a real failed-read status so the unchanged read has a visible
  // completion boundary. A 204 debugger body/finished event is not portable.
  const failed = worker.hold({method:'GET', path:'/admin', view:'usage'});
  try {
    worker.advanceClock(300000);
    await page.clock.fastForward(300000);
    await failed.entered;
  } finally { failed.release(503); }
  await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'error');
  const before = reads();
  const unchangedRead = page.waitForResponse(response => response.request().headers()["x-console-revision"] !== undefined);
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  const unchanged = await unchangedRead;
  expect(unchanged.status()).toBe(204);
  expect(unchanged.headers()["cache-control"]).toBe("private, no-store");
  // HTTP 204 has no content body; Chromium does not expose one through
  // Network.getResponseBody. Assert the wire status/headers and retained UI,
  // rather than treating an unavailable debugger body as a product failure.
  expect(unchanged.headers()["x-console-revision"]).toBe(unchanged.request().headers()["x-console-revision"]);
  expect(unchanged.headers()["x-console-actor-id"]).toBe("admin");
  expect(unchanged.headers()["content-length"]).toBeUndefined();
  expect(unchanged.headers()["transfer-encoding"]).toBeUndefined();
  await expect.poll(reads).toBeGreaterThan(before);
  expect(await root!.evaluate(node => node === document.querySelector('main#content'))).toBe(true);
  await expect(page.locator('[data-console-status]')).toBeHidden();

  worker.recordObservedRequest();
  const unchangedRevision = await page.locator('main').getAttribute('data-console-revision');
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  await expect.poll(() => page.locator('main').getAttribute('data-console-revision')).not.toBe(unchangedRevision);
  await expect(page.locator('[data-trend-plan="grok.responses"] dl')).toContainText('请求5');
  await expect(page.locator('[data-usage-search]')).toHaveAttribute('data-usage-search', 'grok-observed-zero');
  await expect(page.locator('[data-trend-plan]')).toHaveCount(1);
  expect(usageSearches.every(search => search === 'grok-observed-zero')).toBe(true);
  expect(await root!.evaluate(node => node.isConnected)).toBe(false);
  await expect(page.locator('main#content')).toBeFocused();
  expect(await page.evaluate(() => scrollY)).toBe(scroll);
  expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
});

test('changed ledger data waits while a chart control is focused', async ({page, worker}) => {
  await page.clock.install({time: new Date(NOW)});
  worker.seedUsageTrends();
  await page.goto('/admin?view=usage&range=7d');
  const metric = page.getByRole('combobox', {name: '图表指标', exact: true});
  await metric.focus();
  const revision = await page.locator('main').getAttribute('data-console-revision');
  worker.recordObservedRequest();
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'stale');
  await expect(metric).toBeFocused();
  expect(await page.locator('main').getAttribute('data-console-revision')).toBe(revision);
  await page.locator('main#content').focus();
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  await expect(page.locator('[data-trend-plan="grok.responses"] dl')).toContainText('请求5');
  await expect(page.locator('[data-console-status]')).toBeHidden();
});

test('changed ledger data waits while keyboard focus is on a compared day bar', async ({page, worker}) => {
  await page.clock.install({time: new Date(NOW)});
  worker.seedUsageTrends();
  await page.goto('/admin?view=usage&range=7d');
  const bar = page.locator('[data-chart-day="2026-06-24"] [data-daily-plan="codex.responses"] rect[data-series-color]');
  expect(Number(await bar.getAttribute('height'))).toBeGreaterThan(0);
  await bar.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(bar).toBeFocused();
  const originalBar = await bar.elementHandle();
  const revision = await page.locator('main').getAttribute('data-console-revision');

  worker.recordObservedRequest();
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'stale');
  await expect(bar).toBeFocused();
  expect(await originalBar!.evaluate(node => node.isConnected)).toBe(true);
  expect(await page.locator('main').getAttribute('data-console-revision')).toBe(revision);

  await page.locator('main#content').focus();
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  await expect(page.locator('[data-trend-plan="grok.responses"] dl')).toContainText('请求5');
  await expect.poll(() => page.locator('main').getAttribute('data-console-revision')).not.toBe(revision);
  await expect(page.locator('main#content')).toBeFocused();
  await expect(page.locator('[data-console-status]')).toBeHidden();
  expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
});

test.describe('member draft during background reads', () => {
  test.use({identity: 'member'});
  test('keeps the exact key and unfinished name when fresh lifecycle data arrives', async ({page, worker}) => {
    await page.clock.install({time: new Date(NOW)});
    await page.goto('/admin?area=me&view=keys&key=member-key');
    await openKeyEditor(page, 'rename');
    const name = page.locator('form[action$="/rename"] input[name=name]');
    await name.fill('Unfinished name');
    await page.locator('main#content').focus();
    const revision = await page.locator('main').getAttribute('data-console-revision');
    worker.expireKey('member-key');
    worker.advanceClock(120000);
    await page.clock.fastForward(120000);
    await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'stale');
    await expect(name).toHaveValue('Unfinished name');
    await expect(page.locator('[data-key-detail="member-key"]')).toBeVisible();
    expect(await page.locator('main').getAttribute('data-console-revision')).toBe(revision);
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });

  test('discards retained service content when a background read confirms lost management authority', async ({page, worker}) => {
    const id = await worker.seedDelegatedService();
    await page.clock.install({time: new Date(NOW)});
    await page.goto(`/me/service-accounts/${id}?view=keys`);
    await openMemberCreate(page);
    await page.locator('[data-member-key-create] input[name=name]').fill('Unfinished service key');
    worker.withdrawServiceOwner(id);
    worker.advanceClock(120000);
    await page.clock.fastForward(120000);
    await expect(page.locator('[data-console-recovery]')).toBeVisible();
    await expect(page.locator('[data-member-key-create]')).toHaveCount(0);
    // The draft was a form value: no surviving control or browser storage may hold it.
    expect(await page.evaluate(held => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input,textarea')].some(control => control.value.includes(held))
      || [localStorage, sessionStorage].some(store => Object.values(store).some(value => String(value).includes(held))), 'Unfinished service key')).toBe(false);
    expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
  });
});

// An edge or gateway failure in front of the console answers with its own HTML, which
// carries no console identity. Wrong: treating it as a changed account, which replaces
// the page and discards the reader's work. The double stands at that external seam only.
test('an identity-less gateway error during a quiet read is unavailable, not a changed account', async ({page, worker}) => {
  await page.clock.install({time: new Date(NOW)});
  worker.seedUsageTrends();
  await page.goto('/admin?view=usage&range=7d');
  const root = await page.locator('main#content').elementHandle();
  await page.route(url => url.pathname === '/admin', async route => {
    if (route.request().headers()['x-console-revision'] === undefined) { await route.fallback(); return; }
    await route.fulfill({status: 502, contentType: 'text/html; charset=utf-8', body: '<!doctype html><html><head><title>502</title></head><body><h1>Bad gateway</h1></body></html>'});
  });
  const failed = page.waitForResponse(response => response.status() === 502);
  worker.advanceClock(300000);
  await page.clock.fastForward(300000);
  await failed;
  await expect(page.locator('[data-console-status]')).toHaveAttribute('data-state', 'error');
  await expect(page.locator('[data-console-recovery]')).toHaveCount(0);
  await expect(page.locator('[data-slot=sidebar-wrapper]')).toBeVisible();
  expect(await page.evaluate(node => node === document.querySelector('main#content'), root)).toBe(true);
  expect(worker.requests.every(request => request.method === 'GET')).toBe(true);
});
