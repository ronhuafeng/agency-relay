import { test, expect, expectNoPageOverflow } from "./fixtures";

for (const script of [true, false]) test.describe(`wide tables, script ${script}`, () => {
  test.use({script, viewport: {width: 768, height: 900}});
  for (const width of [768, 1000, 1280]) test(`catalog origins fit the page with every action in reach at ${width}px`, async ({page}) => {
    await page.setViewportSize({width, height: 900});
    await page.goto("/admin?view=catalog&by=source");
    const rows = page.locator("tr[data-source]");
    await expect(rows).toHaveCount(6);
    // A cell pushed past its sheet would be cut there without widening the document.
    expect(await rows.evaluateAll(elements => elements.flatMap(row => {
      const sheet = row.closest("section")!.getBoundingClientRect();
      return [...row.querySelectorAll("a,button")].filter(control => control.checkVisibility()).filter(control => { const rect = control.getBoundingClientRect(); return rect.left < sheet.left || rect.right > sheet.right + 1; }).map(control => control.textContent);
    }))).toEqual([]);
    // The two actions of a row stand apart: a click on one never lands on the other, which would switch the egress.
    expect(await rows.locator("button.link").evaluateAll(buttons => buttons.filter(button => {
      button.scrollIntoView({block: "center"});
      const rect = button.getBoundingClientRect(), x = rect.left + rect.width / 2;
      return [rect.top + 2, rect.top + rect.height / 2, rect.bottom - 2].some(y => !button.contains(document.elementFromPoint(x, y)));
    }).map(button => button.getAttribute("aria-label")))).toEqual([]);
    await expectNoPageOverflow(page);
  });
});
