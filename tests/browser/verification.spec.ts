import { test, expect } from "./fixtures";

test("route panel reads without testing and cancels an untested switch", async ({ page, worker }) => {
  worker.seedAdminLayouts();
  await page.goto("/admin?view=routes");
  await page.getByText("出口测试与接口验证", { exact: true }).first().click();
  await expect(page.getByText("切换到直连", { exact: true })).toBeVisible();
  await page.getByText("切换到直连", { exact: true }).click();
  const confirm = page.getByRole("group", { name: "确认操作" });
  await expect(confirm).toContainText("尚无记录");
  await expect(confirm.getByText("取消")).toBeFocused();
  await confirm.getByText("取消").click();
  await expect(page.getByText("切换到直连", { exact: true })).toBeFocused();
  expect(worker.requests.filter((r) => r.path === "/me/verification").map((r) => r.method)).toEqual(["GET"]);
});

test.describe("member verification", () => {
  test.use({ identity: "member", viewport: { width: 390, height: 850 } });
  test("catalog and server keep privileged controls out", async ({ page }) => {
    await page.goto("/admin?area=me&view=home");
    await page.getByText("逐项验证 API", { exact: true }).click();
    await page.getByLabel("筛选接口").fill("/api/pull");
    await expect(page.getByText(/Ollama · 尚未接入/)).toBeVisible();
    await expect(page.getByRole("button", { name: "立即验证" })).toHaveCount(0);
    expect(
      await page.evaluate(
        async () =>
          (
            await fetch("/me/verification", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "L1", upstream: "chatgpt", egress: "direct", confirm: true }),
            })
          ).status,
      ),
    ).toBe(403);
  });
  test("same operation has separate current and historical proof", async ({ page }) => {
    const route = {
      path: "/v1/models",
      grant: "surface:codex",
      aliases: [],
      scenario: "codex.models",
      revision: "1",
    };
    const row = {
      operation: "codex.models",
      upstream: "chatgpt",
      egress: "proxy",
      connection: "a",
      generation: "1",
      revision: "1",
      started: 1,
      finished: 2,
      status: 200,
      colo: "MRS",
      outcome: "success",
    };
    let outcome = "running";
    let revision = "1";
    await page.route("**/me/verification", (r) =>
      r.fulfill({
        json: {
          origins: [],
          choices: ["a", "b"].map((connection) => ({
            connection,
            label: connection,
            grant: route.grant,
            generation: "1",
            kind: "personal",
          })),
          items: [
            {
              id: row.operation,
              label: "目录",
              upstream: row.upstream,
              egress: row.egress,
              ref: "GET /models",
              route: { ...route, revision },
            },
          ],
          history: [{ ...row, outcome }, row],
        },
      }),
    );
    await page.goto("/admin?area=me&view=home");
    await page.getByText("逐项验证 API", { exact: true }).click();
    const item = page.locator("#verification-root .capability-paths summary");
    await expect(item).toContainText("需要条件");
    const select = page.getByLabel("验证连接");
    await select.selectOption({ index: 1 });
    await expect(item).toContainText("验证中");
    for (const [result, state] of [
      ["invalid", "验证未通过"],
      ["success", "已验证"],
    ]) {
      outcome = result!;
      await page.getByText("刷新记录").click();
      await expect(item).toContainText(state!);
    }
    await select.selectOption({ index: 2 });
    await expect(item).toContainText("未验证");
    await select.selectOption({ index: 1 });
    revision = "2";
    await page.getByText("刷新记录").click();
    await expect(item).toContainText("未验证");
    await item.click();
    await expect(page.getByText(/历史记录 · 代理/)).toBeVisible();
  });
});
