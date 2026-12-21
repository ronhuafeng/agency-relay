import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/** One stubbed read of /me/verification; `state` is read on every request so a test can change it. */
interface Stub {
  egress: "proxy" | "direct";
  revision: string;
  outcome: string;
  origins: unknown[];
}
const route = { path: "/v1/models", grant: "surface:codex", aliases: [], scenario: "codex.models", reason: null };
const mcp = { path: "/v1/mcp", grant: "surface:codex", aliases: [], scenario: "codex.models", reason: null };
const evidence = {
  upstream: "chatgpt",
  connection: "a",
  generation: "1",
  started: 1,
  finished: 2,
  status: 200,
  colo: "MRS",
};
async function stub(page: Page, state: Stub) {
  await page.route("**/me/verification", (r) =>
    r.fulfill({
      json: {
        origins: state.origins,
        choices: ["a", "b"].map((connection) => ({
          connection,
          label: connection,
          grant: route.grant,
          generation: "1",
          kind: "personal",
        })),
        items: [
          { id: "codex.models", label: "目录", ref: "GET /models", route: { ...route, revision: state.revision } },
          { id: "codex.mcp#initialize", label: "MCP", ref: "POST /mcp initialize", route: { ...mcp, revision: "1" } },
          { id: "codex.mcp#tools/list", label: "MCP", ref: "POST /mcp tools/list", route: { ...mcp, revision: "1" } },
        ].map((item) => ({ ...item, upstream: "chatgpt", egress: state.egress })),
        history: [
          { ...evidence, operation: "codex.models", egress: "proxy", revision: "1", outcome: state.outcome },
          { ...evidence, operation: "codex.models", egress: "proxy", revision: "1", outcome: "success" },
          { ...evidence, operation: "codex.mcp#initialize", egress: "proxy", revision: "1", outcome: "success" },
        ],
      },
    }),
  );
}
const item = (page: Page, id: string) => page.locator(`[data-verification-item="${id}"]`);

test("route panel reads without testing and cancels an untested switch", async ({ page, worker }) => {
  worker.seedAdminLayouts();
  await page.goto("/admin?view=routes");
  const panel = page.locator('[data-verification-panel="chatgpt"]');
  await panel.locator(":scope > summary").click();
  const origin = panel.locator("[data-origin-egress]");
  await expect(origin).toHaveAttribute("data-egress-settled", "default");
  const current = await origin.getAttribute("data-origin-egress");
  const other = current === "proxy" ? "直连" : "代理";
  const switchButton = panel.getByRole("button", { name: "切换到" + other });
  await switchButton.click();
  const confirm = page.getByRole("group", { name: "确认操作" });
  await expect(confirm).toContainText("尚无记录");
  await expect(confirm.getByRole("button", { name: "取消" })).toBeFocused();
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(switchButton).toBeFocused();
  expect(worker.requests.filter((r) => r.path === "/me/verification").map((r) => r.method)).toEqual(["GET"]);
});

test("route panel shows when a stored switch reaches every request and scoped group coverage", async ({ page }) => {
  const state: Stub = {
    egress: "proxy",
    revision: "1",
    outcome: "success",
    // The page may run on a fixture clock: one bound far ahead, one long past.
    origins: [{ id: "chatgpt", seq: 1, egress: "proxy", settledAt: Date.parse("2100-01-01T00:00:00Z"), traffic: [] }],
  };
  await stub(page, state);
  await page.goto("/admin?view=routes");
  const panel = page.locator('[data-verification-panel="chatgpt"]');
  await panel.locator(":scope > summary").click();
  await expect(panel.locator("[data-origin-egress]")).toHaveAttribute("data-egress-settled", "pending");
  await panel.getByLabel("验证连接").selectOption({ index: 1 });
  // A successful MCP initialize leaves the group's other method unverified.
  await expect(item(page, "codex.mcp#initialize")).toHaveAttribute("data-verification-state", "verified");
  await expect(item(page, "codex.mcp#tools/list")).toHaveAttribute("data-verification-state", "unverified");
  await expect(item(page, "codex.mcp#tools/list").locator("summary")).toHaveAttribute("data-group-verified", "1");
  // The success was proven through the proxy: once the origin goes direct it is history, not current.
  state.egress = "direct";
  state.origins = [{ id: "chatgpt", seq: 2, egress: "direct", settledAt: 1, traffic: [] }];
  await panel.getByRole("button", { name: "刷新记录" }).click();
  await expect(panel.locator("[data-origin-egress]")).toHaveAttribute("data-egress-settled", "settled");
  await expect(item(page, "codex.models")).toHaveAttribute("data-verification-state", "unverified");
  await expect(item(page, "codex.mcp#initialize")).toHaveAttribute("data-verification-state", "unverified");
  await expect(item(page, "codex.mcp#tools/list").locator("summary")).toHaveAttribute("data-group-verified", "0");
  await item(page, "codex.models").locator("summary").click();
  await expect(item(page, "codex.models").locator("[data-verification-history]")).toHaveAttribute(
    "data-verification-history",
    "proxy",
  );
});

test.describe("member verification", () => {
  test.use({ identity: "member", viewport: { width: 390, height: 850 } });
  test("catalog and server keep privileged controls out", async ({ page }) => {
    await page.goto("/admin?area=me&view=home");
    await page.locator('[data-verification-panel="catalog"] > summary').click();
    await page.getByLabel("筛选接口").fill("/api/pull");
    const missing = page.locator('[data-route-implemented="false"]');
    await expect(missing).toHaveCount(1);
    await expect(missing).toContainText("Ollama");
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
  test("the state filter narrows the list and an empty result resets both filters", async ({ page }) => {
    await stub(page, { egress: "proxy", revision: "1", outcome: "success", origins: [] });
    await page.goto("/admin?area=me&view=home");
    await page.locator('[data-verification-panel="catalog"] > summary').click();
    await page.getByLabel("验证连接").selectOption({ index: 1 });
    const rows = page.locator("[data-verification-item]");
    await expect(rows).toHaveCount(3);
    await page.locator('[data-state-filter="verified"]').click();
    await expect(rows).toHaveCount(2);
    await expect(item(page, "codex.mcp#tools/list")).toHaveCount(0);
    await page.getByLabel("筛选接口").fill("tools/list");
    const empty = page.locator('[data-empty="verification"]');
    await expect(empty).toBeVisible();
    await empty.getByRole("button").click();
    await expect(page.getByLabel("筛选接口")).toHaveValue("");
    await expect(rows).toHaveCount(3);
  });
  test("each connection and operation keeps its own current and historical proof", async ({ page }) => {
    const state: Stub = { egress: "proxy", revision: "1", outcome: "running", origins: [] };
    await stub(page, state);
    await page.goto("/admin?area=me&view=home");
    await page.locator('[data-verification-panel="catalog"] > summary').click();
    const models = item(page, "codex.models");
    await expect(models).toHaveAttribute("data-verification-state", "conditions");
    const select = page.getByLabel("验证连接");
    await select.selectOption({ index: 1 });
    await expect(models).toHaveAttribute("data-verification-state", "running");
    for (const [result, code] of [
      ["invalid", "failed"],
      ["success", "verified"],
    ] as const) {
      state.outcome = result;
      await page.getByRole("button", { name: "刷新记录" }).click();
      await expect(models).toHaveAttribute("data-verification-state", code);
    }
    // Mixed outcomes in one group: initialize verified, tools/list untested.
    await expect(item(page, "codex.mcp#initialize")).toHaveAttribute("data-verification-state", "verified");
    await expect(item(page, "codex.mcp#tools/list")).toHaveAttribute("data-verification-state", "unverified");
    const group = item(page, "codex.mcp#tools/list").locator("summary");
    await expect(group).toHaveAttribute("data-group-total", "2");
    await expect(group).toHaveAttribute("data-group-verified", "1");
    // Another connection carries over nothing.
    await select.selectOption({ index: 2 });
    await expect(models).toHaveAttribute("data-verification-state", "unverified");
    await expect(item(page, "codex.mcp#initialize")).toHaveAttribute("data-verification-state", "unverified");
    await select.selectOption({ index: 1 });
    state.revision = "2";
    await page.getByRole("button", { name: "刷新记录" }).click();
    await expect(models).toHaveAttribute("data-verification-state", "unverified");
    await models.locator("summary").click();
    await expect(models.locator("[data-verification-history]")).toHaveAttribute("data-verification-history", "proxy");
  });
});
