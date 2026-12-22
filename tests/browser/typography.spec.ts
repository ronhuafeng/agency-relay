import { readFileSync } from "node:fs";
import type { Locator } from "@playwright/test";
import { test, expect, REVIEW_WIDTHS } from "./fixtures";

const source = JSON.parse(readFileSync("tokens/shared.tokens.json", "utf8"));
type TypographyRole = "body" | "label" | "input-phone" | "page-title" | "section-title";

async function expectTypography(element: Locator, role: TypographyRole): Promise<void> {
  const token = source.typography[role].$value;
  const computed = await element.evaluate(node => {
    const style = getComputedStyle(node);
    return {fontSize: style.fontSize, fontWeight: style.fontWeight, lineHeight: parseFloat(style.lineHeight), letterSpacing: style.letterSpacing, fontFamily: style.fontFamily};
  });
  expect(computed.fontSize).toBe(`${token.fontSize.value}${token.fontSize.unit}`);
  expect(computed.fontWeight).toBe(String(token.fontWeight));
  expect(computed.lineHeight).toBeCloseTo(token.fontSize.value * token.lineHeight, 1);
  // Browsers may serialize zero extra tracking as normal. Nonzero tokens remain exact.
  const letterSpacing = computed.letterSpacing === "normal" && token.letterSpacing.value === 0 ? "0px" : computed.letterSpacing;
  expect(letterSpacing).toBe(`${token.letterSpacing.value}${token.letterSpacing.unit}`);
  expect(computed.fontFamily).toContain(source.font.sans.$value[0]);
}

for (const width of REVIEW_WIDTHS) test.describe(`semantic typography ${width}px`, () => {
  test.use({viewport: {width, height: 900}});
  test("uses canonical fonts in the body and shared form primitives", async ({page}) => {
    await page.goto("/admin?view=requests");
    await expectTypography(page.locator("body"), "body");
    await expectTypography(page.getByRole("button", {name: "筛选请求", exact: true}), "label");
    await expectTypography(page.locator("#request-from"), width === 390 ? "input-phone" : "body");
    // Request-filter captions are an explicit compact composition. Use a standard FieldLabel.
    await page.goto("/admin?view=people&task=add-person");
    await expectTypography(page.locator('[data-slot="field-label"]').first(), "label");
  });
  test("uses the full canonical title role after authority expires", async ({page,worker}) => {
    // The native document renders before client enhancement. Its first authorized
    // credential read proves that the foreground listener has been installed.
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/admin/credential-status' && r.status() === 200),
      page.goto('/admin?view=credentials')
    ]);
    worker.expireSessions();
    const [identity] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/me'),
      page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    ]);
    expect(identity.status()).toBe(403);
    expect((await identity.json()).error.code).toBe('admin_auth_required');
    const recovery = page.locator('[data-console-recovery]');
    await expect(recovery).toHaveAttribute('data-recovery-state','login');
    await expectTypography(recovery.getByRole('heading',{level:1}), 'page-title');
  });
});

test.describe("shared title typography", () => {
  test.use({viewport: {width: 1440, height: 900}});
  test("uses canonical titles in page and section compositions", async ({page}) => {
    await page.goto("/admin?view=people&person=member&section=keys&task=give-access");
    // The page and the object it opens carry page titles; the task inside it is a section.
    await expectTypography(page.locator("main h1"), "page-title");
    await expectTypography(page.locator('[data-person-detail="member"]').getByRole("heading", {name:"member@example.test",exact:true}), "page-title");
    await expectTypography(page.getByRole("heading", {name:"创建密钥",exact:true}), "section-title");
    await page.goto("/admin?view=inbox");
    await expectTypography(page.locator("main h2").first(), "section-title");
  });
});
