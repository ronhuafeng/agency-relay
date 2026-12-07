import { expect, test } from "./fixtures";

test.use({ identity: "member", viewport: { width: 390, height: 760 } });

test("opens and cancels the member Codex authorization task, then recovers from an invalid callback", async ({ page, worker }) => {
  const subscriptions = "/admin?area=me&view=subscriptions";
  await page.goto(subscriptions);
  const connect = page.getByRole("button", { name: "连接 ChatGPT", exact: true });
  await connect.click();

  const provider = page.getByRole("link", { name: "打开 ChatGPT 授权", exact: true });
  const callback = page.getByRole("textbox", { name: "回调地址", exact: true });
  await expect(provider).toBeVisible();
  await expect(callback).toBeVisible();
  const opensExistingCodexFlow = await provider.evaluate(link => {
    const url = new URL((link as HTMLAnchorElement).href);
    return url.origin === "https://auth.openai.com" && url.pathname === "/oauth/authorize" &&
      url.searchParams.get("redirect_uri") === "http://localhost:1455/auth/callback";
  });
  expect(opensExistingCodexFlow).toBe(true);
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page).toHaveURL(new RegExp("/admin\\?area=me&view=subscriptions$"));
  await expect(callback).toHaveCount(0);

  await connect.click();
  await callback.fill("http://localhost:1455/auth/callback");
  await page.getByRole("button", { name: "提交授权", exact: true }).click();
  await expect(page.getByRole("link", { name: "返回我的订阅", exact: true })).toHaveAttribute("href", subscriptions);
  await expect(callback).toHaveCount(0);
  expect(worker.requests.filter(r => r.method === "POST" && r.path.startsWith("/me/subscriptions/")).map(r => r.path))
    .toEqual(["/me/subscriptions/connect", "/me/subscriptions/cancel", "/me/subscriptions/connect", "/me/subscriptions/complete"]);
});
