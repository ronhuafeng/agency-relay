import { test, expect } from "./fixtures";

const KEY = "member-setup-old";
const timeline = "/admin?area=me&view=timeline&kind=change&window=30d";

test.describe("timeline key filter", () => {
  test.use({ identity: "member", viewport: { width: 390, height: 900 } });

  test("choosing a key reads its records and keeps the other filters", async ({ page, worker }) => {
    worker.seedSetupOverlap("member");
    await page.goto(timeline);
    const filter = page.getByRole("combobox", { name: "密钥", exact: true });
    await filter.selectOption(KEY);
    await expect(page).toHaveURL(new RegExp(`key=${KEY}`));
    const query = new URL(page.url()).searchParams;
    expect([query.get("area"), query.get("view"), query.get("kind"), query.get("window")]).toEqual(["me", "timeline", "change", "30d"]);
    await expect(filter).toHaveValue(KEY);
    // The list shown again is the list that was chosen for.
    await page.goBack();
    await expect(filter).toHaveValue("");
    expect(worker.requests.every(request => request.method === "GET")).toBe(true);
  });
});

test.describe("timeline key filter without script", () => {
  test.use({ identity: "member", script: false });

  test("applies the choice with its button", async ({ page, worker }) => {
    worker.seedSetupOverlap("member");
    await page.goto(timeline);
    const form = page.getByRole("form", { name: "按密钥筛选", exact: true });
    await form.getByRole("combobox").selectOption(KEY);
    await form.getByRole("button").click();
    await expect(page).toHaveURL(new RegExp(`key=${KEY}`));
  });
});
