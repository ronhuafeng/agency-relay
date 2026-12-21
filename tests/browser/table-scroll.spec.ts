import { test, expect, expectNoPageOverflow } from "./fixtures";

for (const script of [true, false]) test.describe(`table keyboard access, script ${script}`, () => {
  test.use({script, viewport: {width: 768, height: 900}});
  for (const view of ["requests", "catalog-source"] as const) test(`${view} exposes reachable rows and uses scrolling only for wide content`, async ({page, worker}) => {
    if (view === "requests") worker.seedRequestHistory();
    await page.goto(view === "requests" ? "/admin?view=requests" : "/admin?view=catalog&by=source");
    // The upstream source table is the catalog's wide content; its scroller is the table's own parent.
    const region = view === "requests"
      ? page.getByRole("region", {name: "保留的请求记录", exact: true}).first()
      : page.getByRole("region", {name: "上游来源与出口", exact: true}).locator("table").locator("xpath=..");
    if (view === "requests") await expect(region).toHaveAttribute("data-slot", "table-container");
    const geometry = await region.evaluate(element => ({
      clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
      parentWidth: element.parentElement?.clientWidth,
      overflowX: getComputedStyle(element).overflowX
    }));
    expect(geometry.overflowX).toBe("auto");
    if(view === "requests") expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth+1);
    else expect(geometry.scrollWidth, JSON.stringify(geometry)).toBeGreaterThan(geometry.clientWidth);
    await region.focus();
    await expect(region).toBeFocused();
    // Hold one native key through a render frame; WebKit starts keyboard scrolling asynchronously.
    await page.keyboard.press("ArrowRight", {delay: 80});
    if(view === "requests") expect(await region.evaluate(element=>element.scrollLeft)).toBe(0);
    else await expect.poll(() => region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    await expectNoPageOverflow(page);
    if (view === "requests") {
      const request = region.getByRole('link', {name: /^查看请求/}).first();
      await request.focus(); await page.keyboard.press('Enter');
      await expect(page.locator('[data-request-detail]')).toBeVisible();
      await expect(region).toBeVisible();
      await expectNoPageOverflow(page);
    }
  });
});
