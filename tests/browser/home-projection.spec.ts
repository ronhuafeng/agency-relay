import type { Page } from "@playwright/test";
import { test, expect, expectAccountRole, expectLayout } from "./fixtures";

// seedRequestHistory retains 28 requests on 2026-06-24: 27 succeeded and 1 failed explicitly.
const SEEDED = {admitted: "28", failed: "1"};
const requestTotals = (page: Page) => page.getByRole("region", {name: "请求", exact: true});
/** The figure beside a link into the request records; its filter, not its wording, names the figure. */
const total = (page: Page, failed: boolean) => requestTotals(page).locator(".metric-row > div")
  .filter({has: page.locator(failed ? 'a[href*="view=requests"][href*="audit_result=error"]' : 'a[href*="view=requests"]:not([href*="audit_result"])')}).locator("strong");

for (const width of [320, 390, 1440]) test.describe(`organization inbox ${width}px`, () => {
  test.use({identity: "admin", viewport: {width, height: 900}, colorScheme: width === 390 ? "dark" : "light"});
  test("request totals follow the selected range as a fresh document, fit the width and open the same records", async ({page, worker}, testInfo) => {
    worker.seedRequestHistory();
    await page.goto("/admin?view=inbox&range=7d");
    await expect(total(page, false)).toHaveText(SEEDED.admitted);
    await expect(total(page, true)).toHaveText(SEEDED.failed);
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "inbox"; });
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");

    const ranges = requestTotals(page).getByRole("navigation", {name: "时段"});
    await ranges.getByRole("link", {name: "30 天", exact: true}).click();
    await expect(ranges.getByRole("link", {name: "30 天", exact: true})).toHaveAttribute("aria-current", "true");
    await expect(page).toHaveURL(/view=inbox&range=30d/);
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
    await expectAccountRole(page, "管理员");
    await expect(total(page, false)).toHaveText(SEEDED.admitted);
    await expectLayout(page);
    expect(await page.locator("[data-one-time-key],[data-created-token]").count()).toBe(0);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => scrollTo(0, 0));
    // Only this synthetic request ledger and connection metadata can emit pixels.
    const image = testInfo.outputPath(`safe-inbox-${width}.png`);
    await page.screenshot({path: image, fullPage: true, animations: "disabled"});
    await testInfo.attach(`safe organization inbox ${width}px`, {path: image, contentType: "image/png"});

    // The failure figure opens exactly the failed records of the same UTC range.
    await requestTotals(page).locator('a[href*="audit_result=error"]').click();
    await expect(page.locator('main[data-dashboard-view="requests"]')).toBeVisible();
    const url = new URL(page.url());
    expect([url.searchParams.get("audit_from"), url.searchParams.get("audit_to"), url.searchParams.get("audit_result")]).toEqual(["2026-05-26", "2026-06-24", "error"]);
    await expect(page.locator("[data-request-record]")).toHaveCount(Number(SEEDED.failed));
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});

test.describe("organization inbox partial read recovery", () => {
  test.use({identity: "admin", viewport: {width: 390, height: 900}, colorScheme: "dark"});
  test("keeps connection attention when request totals are unknown, then retries the selected range", async ({page, worker}) => {
    worker.seedRequestHistory();
    worker.setBoundCredentialStatus("reauth_required");
    await page.goto("/admin?view=inbox&range=7d");
    const attention = page.getByRole("region", {name: "待处理", exact: true});
    const reconnect = attention.locator('a[href*="view=credentials"][href*="credential=chatgpt%3Afixture-codex"]');
    await expect(reconnect).toBeVisible();
    // What needs action comes before the traffic summary.
    const problem = await attention.boundingBox();
    const traffic = await requestTotals(page).boundingBox();
    expect(problem!.y + problem!.height).toBeLessThanOrEqual(traffic!.y);
    await page.evaluate(() => { document.documentElement.dataset.navigationProbe = "inbox"; });
    worker.failRead("request-totals");
    await requestTotals(page).getByRole("navigation", {name: "时段"}).getByRole("link", {name: "30 天", exact: true}).click();
    const unknown = requestTotals(page).getByRole("alert");
    await expect(unknown).toBeVisible();
    await expect(total(page, false)).toHaveCount(0);
    await expect(reconnect).toBeVisible();
    await expect(page.locator("html")).not.toHaveAttribute("data-navigation-probe");
    await expect(page.locator("[data-console-actor-id]")).toHaveAttribute("data-console-actor-id", "admin");
    expect(worker.readFailures("request-totals")).toBeGreaterThan(0);
    worker.restoreRead("request-totals");
    await unknown.getByRole("link", {name: "重新读取", exact: true}).click();
    await expect(total(page, false)).toHaveText(SEEDED.admitted);
    await expect(requestTotals(page).getByRole("alert")).toHaveCount(0);
    await expect(page).toHaveURL(/view=inbox&range=30d/);
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});


test.describe('member connection recovery',()=>{
  test.use({identity:'member',viewport:{width:390,height:900},colorScheme:'dark'});
  test('distinguishes first-key prerequisites from existing bindings and read uncertainty',async({page,worker},testInfo)=>{
    const service=await worker.seedDelegatedService();
    worker.setBoundCredentialStatus('reauth_required');
    await page.goto(`/me/service-accounts/${service}?view=home`);
    const row=page.locator('[data-member-view="home"] [data-surface=codex]');
    // No key exists and the default connection is unusable: no first-key action is offered.
    await expect(row).toHaveAttribute('data-service-reason','default-unavailable');
    await expect(row.getByRole('link',{name:/创建密钥/})).toHaveCount(0);
    await page.screenshot({path:testInfo.outputPath('safe-member-connection-recovery.png'),fullPage:true,animations:'disabled'});
    await page.goto('/admin?area=me&view=home');
    // An existing key's binding is unusable: the member is told, and is not sent to replace the key.
    const own=page.locator('[data-member-view="home"] [data-surface=codex]');
    await expect(own).toHaveAttribute('data-service-reason','binding-unavailable');
    await expect(page.locator('[data-member-attention] [data-attention="service:codex:unavailable"]')).toHaveCount(1);
    await expect(own.getByRole('link',{name:/创建密钥/})).toHaveCount(0);
    worker.setBoundCredentialStatus('active');
    worker.failRead('defaults');
    await page.goto(`/me/service-accounts/${service}?view=home`);
    await expect(row).toHaveAttribute('data-service-reason','default-unknown');
    await expect(row.getByRole('link',{name:/创建密钥/})).toHaveCount(0);
    expect(worker.readFailures('defaults')).toBeGreaterThan(0);
    worker.restoreRead('defaults');
    await page.reload();
    await expect(row).toHaveAttribute('data-service-reason','no-key');
    await row.getByRole('link',{name:/创建密钥/}).click();
    await expect(page).toHaveURL(new RegExp(`/me/service-accounts/${service}\\?view=keys&client=codex#member-key-form`));
    await expect(page.locator('[data-member-key-create]').getByRole('checkbox',{name:'Codex',exact:true})).toBeChecked();
    expect(worker.requests.every(r=>r.method==='GET')).toBe(true);
  });
});
