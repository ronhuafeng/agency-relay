import { expect, test } from "./fixtures";
import { NOW } from "./worker";

test.use({ identity: "member", viewport: { width: 390, height: 760 } });

test("opens and cancels the member Codex authorization task, then recovers from an invalid callback", async ({ page, worker }) => {
  const subscriptions = "/admin?area=me&view=credentials";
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
  await expect(page).toHaveURL(new RegExp("/admin\\?area=me&view=credentials$"));
  await expect(callback).toHaveCount(0);

  await connect.click();
  await callback.fill("http://localhost:1455/auth/callback");
  await page.getByRole("button", { name: "提交授权", exact: true }).click();
  await expect(page.locator('[data-console-terminal-result="rejected"] a')).toHaveAttribute("href", subscriptions);
  await expect(callback).toHaveCount(0);
  expect(worker.requests.filter(r => r.method === "POST" && r.path.startsWith("/me/credentials/")).map(r => r.path))
    .toEqual(["/me/credentials/connect", "/me/credentials/cancel", "/me/credentials/connect", "/me/credentials/complete"]);
});

test("loads the remaining allowance after the page, recovers from a failed read and asks ChatGPT no more than once", async ({ page, worker }) => {
  const id = "personal_00000000-0000-4000-8000-000000000001", path = `/me/credentials/${id}/allowance`;
  worker.connectPersonal(id);
  worker.stubCodexAllowance(70, "2026-06-26T00:00:00Z");
  const reads = () => worker.requests.filter(request => request.path === path).length;
  await page.clock.install({ time: new Date(NOW) });
  const held = worker.hold({ method: "GET", path });
  try {
    await page.goto("/admin?area=me&view=credentials");
    await held.entered;
    // The connection and its actions are usable while ChatGPT has not answered.
    await expect(page.locator('[data-allowance="pending"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "重新授权", exact: true })).toBeEnabled();
  } finally { held.release(503); }
  await expect(page.locator('[data-allowance="unread"]')).toBeVisible();
  await expect(page.getByRole("progressbar")).toHaveCount(0);

  const retry = page.getByRole("button", { name: "重新读取", exact: true });
  await retry.focus();
  await page.keyboard.press("Enter");
  const allowance = page.getByRole("group", { name: "剩余额度", exact: true });
  await expect(allowance.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
  await expect(allowance).toBeFocused();
  await expect(allowance.locator("time")).toHaveAttribute("datetime", "2026-06-26T00:00:00.000Z");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(reads()).toBe(2);

  // A background refresh replaces the page and keeps the figure already read.
  const main = await page.locator("main#content").elementHandle();
  worker.connectPersonal("personal_00000000-0000-4000-8000-000000000002");
  // What the reader sees at the moment the page is replaced, before anything loads.
  await page.evaluate(id => {
    const old = document.querySelector("main#content")!, seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    new MutationObserver(() => { if (!old.isConnected) seen.push(document.getElementById(`${id}-allowance`)?.dataset.allowance ?? "absent"); })
      .observe(document.body, { childList: true, subtree: true });
  }, id);
  worker.advanceClock(120_000);
  await page.clock.fastForward(120_000);
  await expect.poll(() => main!.evaluate(node => node.isConnected)).toBe(false);
  expect(await page.evaluate(() => [...new Set((window as unknown as { seen: string[] }).seen)])).toEqual(["read"]);
  await expect(page.locator(`#${id}-allowance`)).toBeFocused();
  await expect(page.locator(`#${id}`).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
  expect(reads()).toBe(2);

  // Its wait keeps up with the clock, and once the limit has reset the old share is no longer shown.
  const shown = page.locator(`#${id}`);
  const wait = await shown.locator("[data-allowance]").innerText();
  await page.clock.fastForward(3_600_000);
  await expect.poll(() => shown.locator("[data-allowance]").innerText()).not.toBe(wait);
  await page.clock.fastForward(36 * 3_600_000);
  await expect(shown.locator('[data-allowance="passed"]')).toBeVisible();
  await expect(shown.getByRole("progressbar")).toHaveCount(0);
  await expect(shown.getByRole("button", { name: "重新读取", exact: true })).toBeVisible();
  expect(reads()).toBe(2);
});

test("reads the allowance again after the connection is authorized again under an open page", async ({ page, worker }) => {
  const id = "personal_00000000-0000-4000-8000-000000000001";
  worker.connectPersonal(id);
  worker.stubCodexAllowance(70, "2026-06-26T00:00:00Z");
  await page.clock.install({ time: new Date(NOW) });
  await page.goto("/admin?area=me&view=credentials");
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "30");
  worker.reconnectPersonal(id);
  worker.stubCodexAllowance(10, "2026-06-26T00:00:00Z");
  worker.advanceClock(120_000);
  await page.clock.fastForward(120_000);
  await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "90");
  expect(worker.requests.filter(request => request.path === `/me/credentials/${id}/allowance`)).toHaveLength(2);
});

test("a page whose runtime cannot load does not claim that the allowance is being read", async ({ page, worker }) => {
  worker.connectPersonal("personal_00000000-0000-4000-8000-000000000001");
  await page.route("**/*.js", route => route.abort());
  await page.goto("/admin?area=me&view=credentials");
  await expect(page.locator("html")).toHaveAttribute("data-runtime", "failed");
  await expect(page.getByText("正在读取剩余额度", { exact: false })).toBeHidden();
  await expect(page.locator("[data-allowance]").getByText("暂时无法读取", { exact: false })).toBeVisible();
});
