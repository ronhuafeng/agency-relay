import { test, expect } from "./fixtures";

test.use({ identity: "member" });
test("personal tools stay with their subscription and never run on discovery or edit", async ({ page, worker }) => {
  for (const id of ["personal-one", "personal-two"]) {
    worker.connectPersonal(id, "ChatGPT · onal-one");
    worker.bindPersonal(id);
  }
  const calls: string[] = [];
  await page.route(worker.origin + "/me/verification", async (route) => {
    const { action, connection, tool, execute } = route.request().postDataJSON();
    calls.push([action, connection, tool, execute].join(":"));
    await route.fulfill({
      json:
        action === "mcp.list"
          ? {
              tools:
                connection === "personal-one"
                  ? [
                      {
                        group: "first",
                        connector: "Custom",
                        id: "custom",
                        name: "custom.read",
                        documentation: {
                          title: "Read item",
                          description: "Lookup <img src='/invalid'>",
                          _meta: { connector_description: "Sample app" },
                          annotations: { openWorldHint: false },
                          inputSchema: { properties: { item: { type: "string", description: "Document identifier" } } },
                          outputSchema: { properties: { ok: { type: "boolean" } } },
                        },
                        accounts: [
                          { id: "work", label: "Work" },
                          { id: "home", label: "Home" },
                        ],
                        parameters: ["item"],
                        required: ["item"],
                        readOnly: true,
                      },
                      {
                        group: "second",
                        connector: "Sound",
                        id: "sound",
                        documentation: { _meta: {} },
                        name: "sound.list_voices",
                        parameters: [],
                        required: [],
                        readOnly: true,
                      },
                    ]
                  : [],
            }
          : { id: tool, latest: { outcome: "success", started: "2026-01-01T00:00:00Z" } },
    });
  });
  await page.goto("/admin?area=me&view=catalog&op=codex.personal_mcp");
  const area = page.getByRole("region", { name: "MCP 工具" });
  // The generated subscription name already ends with its short ID. A namesake still needs its own ID.
  const subscriptions = area.getByLabel("个人订阅");
  await expect(subscriptions.getByRole("option", { name: "ChatGPT · onal-one", exact: true })).toHaveCount(1);
  await expect(subscriptions.getByRole("option", { name: /^onal-two/ })).toHaveCount(1);
  await subscriptions.selectOption("personal-one");
  await area.getByRole("button", { name: "发现工具" }).click();
  await expect(area.getByText("sound.list_voices")).toBeVisible();
  await area.getByText("sound.list_voices").click();
  await expect(area.getByText("输出 Schema · 上游未提供")).toBeVisible();
  await area.getByLabel("查找工具").fill("identifier");
  await expect(area.getByText("sound.list_voices")).toHaveCount(0);
  await area.getByText("custom.read").click();
  await expect(area.getByRole("button", { name: "在线验证" })).toBeDisabled();
  await expect(area.getByText("Lookup <img src='/invalid'>")).toBeVisible();
  await expect(area.locator("img")).toHaveCount(0);
  await expect(area.getByText("item · 必填 · string")).toBeVisible();
  for (const [label, text] of [
    ["输入 Schema", "Document identifier"],
    ["输出 Schema", "boolean"],
    ["工具元数据", '"openWorldHint": false'],
  ] as const) {
    await area.getByText(label, { exact: true }).click();
    await expect(area.locator("pre").filter({ hasText: text })).toBeVisible();
  }
  await area.getByLabel("关联账号").selectOption("home");
  await area.getByLabel("调用参数（JSON）").fill('{"item":"sample"}');
  await area.getByRole("button", { name: "在线验证" }).click();
  await expect(area.getByRole("button", { name: "确认执行一次" })).toBeVisible();
  await expect(area.getByText(/ChatGPT · onal-one(?! · onal-one).*custom\.read/)).toBeVisible();
  await area.getByRole("button", { name: "取消" }).press("Enter");
  await expect(area.getByRole("button", { name: "在线验证" })).toBeFocused();
  await area.getByRole("button", { name: "在线验证" }).click();
  expect(calls).toEqual(["mcp.list:personal-one::"]);
  await area.getByRole("button", { name: "确认执行一次" }).click();
  await expect(area.getByRole("button", { name: /custom.read.*调用成功/ })).toBeVisible();
  await area.getByLabel("个人订阅").selectOption("personal-two");
  await expect(area.getByText("custom.read")).toHaveCount(0);
  await area.getByRole("button", { name: "发现工具" }).click();
  await expect(area.getByLabel("筛选应用")).toBeVisible();
  expect(calls).toEqual(["mcp.list:personal-one::", "mcp.call:personal-one:home:true", "mcp.list:personal-two::"]);
});

test("narrow catalog searches long descriptions and preserves literal defaults", async ({ page, worker }) => {
  worker.connectPersonal("personal-one", "Test");
  worker.bindPersonal("personal-one");
  await page.setViewportSize({ width: 360, height: 800 });
  const size = Number(process.env.MCP_DIRECTORY_SIZE || 3);
  const tools = Array.from({ length: size }, (_, i) => ({
    group: "one",
    connector: "Example",
    id: String(i),
    name: "example.tool" + i,
    required: [],
    parameters: ["flag"],
    documentation: {
      _meta: {},
      description: "a".repeat(1024) + (i === size - 1 ? "Unique" : ""),
      inputSchema: { properties: { flag: { type: "boolean", default: false, enum: [true, false] } } },
    },
  }));
  await page.route(worker.origin + "/me/verification", (route) => route.fulfill({ json: { tools } }));
  await page.goto("/admin?area=me&view=catalog&op=codex.personal_mcp");
  const area = page.getByRole("region", { name: "MCP 工具" });
  await area.getByRole("button", { name: "发现工具" }).click();
  await area.getByLabel("查找工具").fill("unique");
  await area.getByText("example.tool" + (size - 1), { exact: true }).click();
  await expect(area.getByText("默认值 false")).toBeVisible();
  await expect(area.getByText("可选值 [true,false]")).toBeVisible();
  expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
