import type { Locator, Page, WebSocketRoute } from "@playwright/test";
import { test, expect, openNativeConfirmation, expectNoPageOverflow } from "./fixtures";

const target = "/admin?view=credentials&credential=chatgpt%3Afixture-codex";
const admission = (page: Page) => page.locator('[data-credential-detail="chatgpt:fixture-codex"] form[data-credential-admission-form]');
const pausedMark = (page: Page) => page.locator('[data-credential-detail="chatgpt:fixture-codex"] .connection-status [data-credential-admission]');
const admissionPosts = (requests: Array<{method: string; path: string}>) => requests.filter(request => request.method === "POST" && /\/admin\/ui\/credentials\/fixture-codex\/(pause|resume)$/.test(request.path));
async function confirm(page: Page, form: Locator, script: boolean, label: string) {
  if (!script) {await openNativeConfirmation(form); await form.locator('[data-confirmation-fallback] input').check();}
  await form.getByRole("switch", {name: "ChatGPT · Synthetic Codex：允许新请求", exact: true}).click();
  if (script) await page.getByRole("alertdialog").getByRole("button", {name: label, exact: true}).click();
}

// Protect a reversible, exact-account operation through the real router and SQL.
// Wrong implementations that logout, change bindings, or optimistically flip on
// cancelled confirmation must fail; equivalent layout changes remain acceptable.
for (const script of [true, false]) test.describe(`credential admission script ${script}`, () => {
  test.use({script, viewport: {width: script ? 1440 : 390, height: 900}, colorScheme: script ? "light" : "dark"});
  test("confirms pause and resume while preserving health, keys and stored defaults", async ({page, worker}) => {
    worker.seedAdminLayouts();
    const before = worker.credentialAdmissionFacts(); const keys = worker.keyMetadata();
    await page.goto(target);
    const form = admission(page);
    const toggle = form.getByRole("switch");
    if (script) {
      await expect(form.locator('[data-confirmation-fallback]')).toBeHidden();
      await expect(form).toHaveAttribute("data-impact-keys", "2");
      await expect(form).toHaveAttribute("data-impact-bindings", "2");
      await toggle.click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog).toContainText("Synthetic Codex（fixture-codex）");
      // The stored default is counted in the impact, and the dialog shows exactly the form's consequence details.
      await expect(form).toHaveAttribute("data-impact-defaults", "1");
      await expect(dialog).toContainText((await form.getAttribute("data-confirmation-details"))!);
      await dialog.getByRole("button", {name:"取消",exact:true}).click();
      await expect(toggle).toBeFocused();
    } else {
      await toggle.click();
      await expect(form.locator('[data-confirmation-fallback] input')).not.toBeChecked();
    }
    await expect(toggle).toBeChecked();
    expect(admissionPosts(worker.requests)).toHaveLength(0);
    expect(worker.credentialAdmissionFacts()).toEqual(before);

    await confirm(page, form, script, "暂停接收请求");
    await expect(page.locator('[data-mutation-flash="credential_admission"]')).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await expect(form).toHaveAttribute("action", "/admin/ui/credentials/fixture-codex/resume");
    await expect(page.locator('[data-capability-source="chatgpt"][data-credential-id="fixture-codex"][data-mgmt-state]')).toHaveAttribute("data-mgmt-state", "active");
    await expect(pausedMark(page)).toBeVisible();
    // The impact names the services it is the default for; their defaults live on the list.
    await page.getByRole("region", {name:"影响",exact:true}).getByRole("link", {name:"更改",exact:true}).click();
    await expect(page.locator('[data-credential-key="grok:fixture-grok"]')).toBeVisible();
    await expect(page.locator('[data-credential-key="grok:fixture-grok"] [data-credential-admission]:not([hidden])')).toHaveCount(0);
    await expect(page.locator('[data-credential-key="chatgpt:fixture-codex"] [data-credential-admission]')).toBeVisible();
    const currentDefault = page.locator('#default-codex-credential option[value="fixture-codex"]');
    await expect(currentDefault).toHaveJSProperty("selected", true);
    await expect(currentDefault).toBeDisabled();
    await page.goto(target);
    expect(worker.credentialAdmissionFacts()).toEqual({...before,credential:{...before.credential,admission_state:"paused"}});
    expect(worker.keyMetadata()).toEqual(keys);
    const read = await page.request.get("/admin/credentials");
    expect(read.status()).toBe(200);
    expect((await read.json()).credentials.find((credential: {id:string}) => credential.id === "fixture-codex")).toMatchObject({status:"active",admission_state:"paused"});

    await confirm(page, form, script, "恢复接收请求");
    await expect(page.locator('[data-mutation-flash="credential_admission"]')).toBeVisible();
    await expect(toggle).toBeChecked();
    expect(worker.credentialAdmissionFacts()).toEqual(before); expect(worker.keyMetadata()).toEqual(keys);
    expect(admissionPosts(worker.requests).map(request=>request.path)).toEqual(["/admin/ui/credentials/fixture-codex/pause","/admin/ui/credentials/fixture-codex/resume"]);
    await page.goto(target);
    await expect(toggle).toBeChecked();
    expect(new URL(page.url()).searchParams.get("credential")).toBe("chatgpt:fixture-codex");
    await expectNoPageOverflow(page);
  });

  test("checks the shared connection plan against remaining allowance", async ({page, worker}) => {
    worker.stubCodexAllowance(70, "2026-06-26T00:00:00Z");
    await page.goto(target);
    await expect(admission(page).getByRole("switch")).toBeVisible();
    // The state row links to the tab holding the rules.
    await page.locator('[data-connection-fact="daily-limit"]').getByRole("link", {name:"设置", exact:true}).click();
    await expect(page).toHaveURL(/section=usage/);
    const section = page.getByRole("region", { name: "每日用量", exact: true });
    await expect(section).toBeInViewport();
    const state = section.locator("[data-daily-usage-state]");
    await expect(state).toHaveAttribute("data-daily-usage-state", "off");
    await section.getByRole("combobox", { name: "每日上限", exact: true }).selectOption("1");
    const limit = section.getByRole("spinbutton", { name: "默认每日上限（%）" });
    await limit.fill("35");
    await section.getByRole("button", { name: "保存每日规则" }).click();
    const rejection = page.locator('[data-error-code="daily_usage_plan_exceeds_allowance"]');
    await expect(rejection).toContainText("70%");
    await expect(rejection).toContainText("30%");
    // A refused value is corrected in the form on this page; only a changed state asks for a new read.
    const recover = page.getByRole("link", {name:"查看每日用量",exact:true});
    await expect(recover).toHaveCount(0);
    await section.getByRole("combobox", { name: "每日上限", exact: true }).selectOption("1");
    await limit.fill("35");
    await section.locator('form[data-action="chatgpt-daily-usage-schedule"] input[name="revision"]').evaluate(input => { (input as HTMLInputElement).value = "99"; });
    await section.getByRole("button", { name: "保存每日规则" }).click();
    const changed = page.locator('[data-error-code="daily_usage_settings_changed"]');
    await expect(changed).toBeVisible();
    if (script) {
      const read = worker.hold({method:"GET",path:"/admin"});
      const navigation = recover.click();
      try {
        await read.entered;
        const mode = section.getByRole("combobox", {name:"每日上限"});
        if (await mode.count()) {
          await mode.focus();
          await expect(mode).not.toBeFocused();
        }
      } finally {
        read.release(503);
        await navigation;
      }
      const retry = page.getByRole("link", {name:"重新读取",exact:true});
      await expect(retry).toBeVisible();
      await expect(limit).toBeEditable();
      await expect(limit).toHaveValue("35");
      await retry.click();
      // The page now shows the saved state, with the refused rules kept as an unsaved edit.
      await expect(changed).toBeHidden();
      await expect(limit).toHaveValue("35");
      await expect(section.locator("[data-draft-state]").first()).toBeVisible();
    } else await recover.click();
    await expect(changed).toBeHidden();
    await expect(state).toHaveAttribute("data-daily-usage-state", "off");

    await section.getByRole("combobox", { name: "每日上限", exact: true }).selectOption("1");
    await section.getByRole("spinbutton", { name: "默认每日上限（%）" }).fill("12");
    await section.getByRole("spinbutton", { name: "周三" }).fill("18");
    await section.getByRole("button", { name: "保存每日规则" }).click();
    await expect(page.locator('[data-mutation-flash="credential_daily_usage"]')).toBeVisible();
    await expect(state).toHaveAttribute("data-daily-usage-state", "enabled");
    await expect(state).toContainText("18%");
    await expect(section.locator('[data-daily-usage-plan="fits"]')).toContainText("30%");

    await section.getByLabel("日期（UTC）").fill("2026-06-24");
    await section.getByRole("spinbutton", { name: "该日上限（%）" }).fill("0");
    await section.getByRole("button", { name: "保存指定日期" }).click();
    await expect(state).toHaveAttribute("data-daily-usage-state", "reached");
    await expect(section.locator('[data-daily-usage-plan="fits"]')).toContainText("12%");
    if (!script) await page.getByRole("link", {name:"查看每日用量",exact:true}).click();
    await expect(page.locator('[data-mutation-flash="credential_daily_usage"]')).toBeHidden();
    await expect(state).toHaveAttribute("data-daily-usage-state", "reached");

    await section.getByRole("button", { name: "移除 2026-06-24 的上限" }).click();
    await expect(state).toHaveAttribute("data-daily-usage-state", "enabled");
    await expect(state).toContainText("18%");
    await expectNoPageOverflow(page);

    worker.stubCodexAllowance(71, "2026-06-26T00:00:00Z");
    // Reading the connection's 每日用量 tab again picks up the new allowance.
    await page.goto(target + "&section=usage");
    await page.reload();
    await expect(section.locator('[data-daily-usage-plan="exceeds"]')).toContainText("30%");
    await expect(section.locator('[data-subscription-remaining="available"]')).toContainText("29%");
    await section.getByRole("button", { name: "保存每日规则" }).click();
    await expect(rejection).toContainText("30%");
    await expect(rejection).toContainText("29%");
  });
});

test("an uncertain pause blocks replay and reconciles the exact committed account", async ({page, worker}) => {
  await page.goto(target);
  await expect(admission(page).locator('[data-confirmation-fallback]')).toBeHidden();
  const write = worker.hold({method:"POST",path:"/admin/ui/credentials/fixture-codex/pause"});
  try {
    await confirm(page, admission(page), true, "暂停接收请求");
    await write.entered;
    expect(worker.credentialAdmissionFacts().credential?.admission_state).toBe("paused");
    // The server has committed, but no success response has arrived in this page.
    await expect(admission(page).getByRole("switch")).toBeChecked();
    await page.getByRole("button", {name:"停止等待",exact:true}).click();
    await expect(page.locator('[data-dashboard-notice]')).toContainText("操作结果尚未确认");
    write.release();
    await expect(admission(page).getByRole("switch")).toBeDisabled();
    await admission(page).evaluate(form=>(form as HTMLFormElement).requestSubmit());
    expect(admissionPosts(worker.requests)).toHaveLength(1);
    await page.locator('[data-dashboard-notice]').getByRole("link", {name:"查看当前状态",exact:true}).click();
    await expect(admission(page).getByRole("switch")).not.toBeChecked();
    await expect(admission(page).getByRole("switch")).toBeEnabled();
    await expect(admission(page)).toHaveAttribute("action","/admin/ui/credentials/fixture-codex/resume");
    expect(admissionPosts(worker.requests)).toHaveLength(1);
  } finally { write.release(); }
});

test("a metadata pause invalidates the stale control and keeps the exact recovery target", async ({page, worker}) => {
  let channel: WebSocketRoute | undefined;
  await page.routeWebSocket("**/admin/events/credentials", socket=>{channel=socket;socket.send(JSON.stringify({type:"connected"}));});
  await page.goto(target + "&section=usage");
  await expect.poll(()=>Boolean(channel)).toBe(true);
  await expect.poll(()=>worker.requests.filter(request=>request.path === "/admin/credential-status").length).toBeGreaterThan(0);
  // An unfinished edit elsewhere on the page survives the status push.
  const draft = page.getByRole("region", {name:"每日用量",exact:true}).getByRole("spinbutton", {name:"默认每日上限（%）"});
  await draft.fill("35");
  worker.setBoundCredentialAdmission("paused"); channel!.send(JSON.stringify({type:"credentials-changed"}));
  // The switch keeps agreeing with the words beside it until the page is read again.
  await expect(admission(page).getByRole("switch")).toBeDisabled();
  await expect(admission(page).getByRole("switch")).toBeChecked();
  await expect(pausedMark(page)).toBeVisible();
  await expect(page.locator('[data-capability-source="chatgpt"][data-credential-id="fixture-codex"][data-mgmt-state]')).toHaveAttribute("data-mgmt-state", "active");
  await expect(page.locator('[data-action="refresh-chatgpt"] button')).toBeEnabled();
  await expect(admission(page)).toHaveAttribute("action","/admin/ui/credentials/fixture-codex/pause");
  await expect(draft).toHaveValue("35");
  await admission(page).getByRole("link", {name:"查看当前状态",exact:true}).click();
  await expect(admission(page).getByRole("switch")).not.toBeChecked();
  await expect(admission(page).getByRole("switch")).toBeEnabled();
  await expect(draft).toHaveValue("35");
  expect(new URL(page.url()).searchParams.get("credential")).toBe("chatgpt:fixture-codex");
  expect(admissionPosts(worker.requests)).toHaveLength(0);
});
