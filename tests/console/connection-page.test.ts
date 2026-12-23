import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { unavailableCodexAccountSnapshot } from "../../src/codex/account";
import { readAttention } from "../../src/console/attention";
import { attentionCopy } from "../../src/console/attention-copy";
import { consoleResponse } from "../../src/console/dashboard";
import type { DashboardMutationFlash } from "../../src/console/dashboard-data";
import { policySnapshot } from "../../src/egress/settings";
import { catalog } from "../../src/verification/catalog";
import { seedCredential, seedKey, seedUser, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// The 上游连接 list and one connection's page, read from real rows: each expected number below is
// counted by hand from the seed, not taken from the code under test.

const NOW = new Date("2026-12-21T12:00:00.000Z");
const SEEDED = "2026-12-01T00:00:00.000Z";

async function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  // The token store holds a fresh token for every connection; a default is usable unless its row says otherwise.
  const tokens = { idFromName: (name: string) => name, get: () => ({ fresh: async () => ({ ok: true, value: { token: "synthetic-display-only" } }) }) };
  const env = { DB: db.binding, CONSOLE_HOST: "admin.example.test", TOKEN_AUTHORITY: tokens } as unknown as Env;
  for (const id of ["admin", "wang", "li"]) seedUser(db, { id, email: `${id}@example.test`, ...(id === "admin" ? { role: "admin" } : {}), at: SEEDED });
  seedUser(db, { id: "build", account_kind: "service", display_name: "Daily builds", at: SEEDED });
  seedCredential(db, { id: "team", label: "Team Codex", expires_at: "2027-01-01T00:00:00.000Z", at: SEEDED });
  seedCredential(db, { id: "spare", label: "Spare Codex", expires_at: "2027-01-01T00:00:00.000Z", at: SEEDED });
  seedCredential(db, { id: "grok-team", capability_source: "grok", label: "Grok Team", status: "reauth_required", at: SEEDED });
  // team: three unrevoked keys of three accounts (two members, one service account); one revoked key.
  seedKey(db, { id: "k-wang", user_id: "wang", bindings: { "surface:codex": "team" }, at: SEEDED });
  seedKey(db, { id: "k-build", user_id: "build", bindings: { "surface:codex": "team" }, at: SEEDED });
  seedKey(db, { id: "k-admin", user_id: "admin", bindings: { "surface:codex": "team" }, at: SEEDED });
  seedKey(db, { id: "k-old", user_id: "wang", status: "revoked", bindings: { "surface:codex": "team" }, at: SEEDED });
  // grok-team: one key serving Grok and xAI; its account is granted xAI through it.
  db.sqlite.prepare("INSERT INTO xai_connection_access (user_id, credential_id, granted, revision, updated_at) VALUES ('li', 'grok-team', 1, 1, ?)").run(SEEDED);
  seedKey(db, { id: "k-li", user_id: "li", bindings: { "surface:grok": "grok-team", "surface:xai": "grok-team" }, at: SEEDED });
  setDefaultCredential(db, "surface:codex", "team", SEEDED);
  setDefaultCredential(db, "surface:xai", "grok-team", SEEDED);

  const change = (id: string, at: string, actorKind: string, action: string, credential: string) => {
    // A console change is made by a signed-in administrator; a system change has no actor account.
    const byConsole = actorKind === "console";
    db.sqlite.prepare("INSERT INTO control_changes (id, at, actor_kind, actor_user_id, actor_email, actor_role, action, result, subjects) VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?)")
      .run(id, at, actorKind, byConsole ? "admin" : null, byConsole ? "admin@example.test" : null, byConsole ? "admin" : null, action, JSON.stringify([["credential", credential]]));
  };
  change("chg-create", "2026-12-20T09:00:00.000Z", "console", "credential.chatgpt_create", "team");
  change("chg-reauth", "2026-12-21T10:00:00.000Z", "system", "credential.reauth_required", "grok-team");
  db.sqlite.prepare(`INSERT INTO request_audit (id, created_at, user_id, key_id, plan_id, status, upstream_status, latency_ms, credential_id)
    VALUES (?, ?, 'wang', 'k-wang', 'codex.responses', ?, ?, 10, 'team')`).run("r-ok", "2026-12-21T11:00:00.000Z", "ok", 200);
  db.sqlite.prepare(`INSERT INTO request_audit (id, created_at, user_id, key_id, plan_id, status, upstream_status, latency_ms, credential_id)
    VALUES (?, ?, 'wang', 'k-wang', 'codex.responses', ?, ?, 10, 'team')`).run("r-later-error", "2026-12-21T11:30:00.000Z", "error", 500);

  // A connection test speaks for the connection while its generation, egress and route revision are current.
  const codexModels = catalog(await policySnapshot(env.DB, true)).find(item => item.id === "codex.models")!;
  const generation = (db.sqlite.prepare("SELECT updated_at FROM credentials WHERE id = 'team'").get() as { updated_at: string }).updated_at;
  const probe = db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, status, outcome)
    VALUES (?, 'admin', 'L2', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  probe.run("p-team", "chatgpt", "team", generation, codexModels.revision, codexModels.egress, "2026-12-21T11:40:00.000Z", "2026-12-21T11:40:01.000Z", 200, "success");
  // Recorded before the connection's current generation: no longer current.
  probe.run("p-grok", "grok_cli", "grok-team", "", "1", "direct", "2026-12-21T09:00:00.000Z", "2026-12-21T09:00:01.000Z", 401, "denied");

  const render = async (query: string, mutationFlash?: DashboardMutationFlash) => {
    const response = await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=credentials${query}`),
      identity: { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null },
      now: NOW, requestId: "connection-page", mutationFlash, loadCodexAccount: async () => unavailableCodexAccountSnapshot()
    });
    expect(response.status).toBe(200);
    return new JSDOM(await response.text()).window.document;
  };
  return { db, env, render };
}

const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? null;
/** The lines of a two-line cell or row. */
const lines = (element: Element | null | undefined) => [...element?.querySelectorAll(".two-line > *") ?? []].map(text);

describe("上游连接 list", () => {
  it("answers whether each connection serves and whom it affects, and holds each service's new-key default", async () => {
    const { render } = await setup();
    const document = await render("");
    const row = (key: string) => document.querySelector(`#credentials-list tr[data-credential-key="${key}"]`)!;
    expect([...document.querySelectorAll("#credentials-list tr[data-credential-key]")].map(item => item.getAttribute("data-credential-key")).sort())
      .toEqual(["chatgpt:spare", "chatgpt:team", "grok:grok-team"]);

    const team = row("chatgpt:team");
    expect(team.querySelector("[data-credential-status]")?.closest("[data-tone]")?.getAttribute("data-tone")).toBe("ok");
    expect(team.querySelector("a")?.getAttribute("href")).toBe("/admin?view=credentials&credential=chatgpt%3Ateam");
    expect(lines(team.children[3])).toEqual(["3 把密钥", "3 个账号"]);
    expect(team.children[4]?.textContent).toContain("11:00");
    expect(team.querySelector("[data-connection-test-outcome]")?.getAttribute("data-connection-test-outcome")).toBe("success");
    expect(team.querySelector("[data-connection-test-outcome]")?.getAttribute("data-connection-test-current")).toBe("true");

    const grok = row("grok:grok-team");
    expect(grok.querySelector("[data-credential-status]")?.closest("[data-tone]")?.getAttribute("data-tone")).toBe("bad");
    expect(grok.children[1]?.textContent).toContain("10:00");
    expect(lines(grok.children[3])).toEqual(["1 把密钥", "1 个账号"]);
    expect(text(grok.children[4])).toBe("30 天内没有");
    expect(grok.querySelector("[data-connection-test-outcome]")?.getAttribute("data-connection-test-outcome")).toBe("denied");
    expect(grok.querySelector("[data-connection-test-outcome]")?.getAttribute("data-connection-test-current")).toBe("false");
    expect(lines(row("chatgpt:spare").children[3])).toEqual(["0 把密钥", "0 个账号"]);

    const defaults = (surface: string) => document.querySelector(`#issuance-defaults [data-default-surface="${surface}"]`)!;
    expect(defaults("chatgpt").querySelector("a")?.getAttribute("href")).toContain("credential=chatgpt%3Ateam");
    expect(defaults("chatgpt").querySelector(".state-word")?.getAttribute("data-tone")).toBe("ok");
    expect(defaults("grok").querySelector("a[href*='credential=']")).toBeNull();
    expect(defaults("grok").querySelector(".state-word")?.getAttribute("data-tone")).toBe("bad");
    // xAI's default cannot serve while its connection needs reconnecting.
    expect(defaults("xai").querySelector("a")?.getAttribute("href")).toContain("credential=grok%3Agrok-team");
    expect(defaults("xai").querySelector(".state-word")?.getAttribute("data-tone")).toBe("bad");
    expect(defaults("xai").querySelector<HTMLFormElement>("form")?.getAttribute("action")).toBe("/admin/ui/credential-defaults/xai");
  });

  it("is where a service without a usable default is set, and where adding a connection starts", async () => {
    const { db, env, render } = await setup();
    seedCredential(db, { id: "grok-spare", capability_source: "grok", label: "Grok Spare", at: SEEDED });
    const grok = (await readAttention(env, { role: "admin" }, NOW)).items.find(item => item.id === "service:grok:no_usable_default")!;
    const href = attentionCopy(grok, NOW).action?.href;
    expect(href).toBe("/admin?view=credentials#issuance-defaults");
    const list = await render("");
    expect(list.getElementById("issuance-defaults")?.querySelector('[data-default-surface="grok"] form')?.getAttribute("action")).toBe("/admin/ui/credential-defaults/grok");
    const add = list.querySelector<HTMLAnchorElement>('a[href="/admin?view=credentials&task=add-credential"]');
    expect(text(add)).toBe("添加上游连接");
    const task = await render("&task=add-credential");
    expect(task.querySelector("#credential-detail form[action='/admin/ui/credentials']")).not.toBeNull();
    expect(task.querySelector("#credentials-list")).toBeNull();
  });

  it("asks for a new connection where the only ones a service has are retiring, and to restore one where that is possible", async () => {
    const { db, render } = await setup();
    const advice = async () => text((await render("")).querySelector('[data-default-surface="grok"] form p.caption'));
    const restore = await advice();
    db.sqlite.exec("UPDATE credentials SET status = 'retiring' WHERE id = 'grok-team'");
    const add = await advice();
    expect(restore).toContain("恢复");
    expect(add).toContain("添加");
    expect(add).not.toContain("恢复");
  });
});

describe("one connection", () => {
  it("shows its state, facts and maintenance above tabs for impact, daily usage, upstream usage and timeline", async () => {
    const { render } = await setup();
    const tab = async (section: string) => (await render(`&credential=chatgpt%3Ateam${section ? `&section=${section}` : ""}`)).querySelector('[data-credential-detail="chatgpt:team"]')!;
    const page = await tab("");
    expect(page.querySelector("#connection-title")?.textContent).toBe("Team Codex");

    // 1 状态: one grid of facts below the title line.
    expect(page.querySelector("[data-credential-status]")?.textContent).toBe("已连接");
    const facts = page.querySelector(".object-head [data-connection-facts]")!;
    expect(facts.querySelector("[data-credential-expiry] dd")?.textContent).toBe("2027-01-01 00:00 UTC");
    const test = facts.querySelector("[data-connection-test-row] [data-connection-test-outcome]");
    expect([test?.getAttribute("data-connection-test-outcome"), test?.getAttribute("data-connection-test-current")]).toEqual(["success", "true"]);
    // The viewer holds an active key bound to it, so the test is offered beside its result.
    expect(facts.querySelector("[data-connection-test-row] button[data-connection-test]")?.getAttribute("data-connection")).toBe("team");
    // The latest successful request is 11:00; the later request failed.
    expect(text(facts.querySelector('[data-connection-fact="last-ok"] dd'))).toBe("11:00 UTC");
    expect(text(facts.querySelector('[data-connection-fact="id"] code'))).toBe("team");
    // The seeded connection reports no upstream account, so that fact is absent rather than a placeholder.
    expect(facts.querySelector('[data-connection-fact="upstream-account"]')).toBeNull();
    // The head's daily limit opens the tab that controls it.
    expect(facts.querySelector('[data-connection-fact="daily-limit"] a')?.getAttribute("href")).toBe("/admin?view=credentials&credential=chatgpt%3Ateam&section=usage");
    // The head's actions are maintenance only: disconnect waits with the keys it would strand.
    expect([...page.querySelectorAll(".object-head .object-actions form[data-action]")].map(form => form.getAttribute("data-action"))).toEqual(["refresh-chatgpt", "oauth-chatgpt-start"]);

    // Each tab is an address; the default one, impact, is not written in it.
    expect([...page.querySelectorAll<HTMLElement>("[data-page-tab]")].map(link => [link.dataset.pageTab, link.getAttribute("href")])).toEqual([
      ["impact", "/admin?view=credentials&credential=chatgpt%3Ateam"], ["usage", "/admin?view=credentials&credential=chatgpt%3Ateam&section=usage"],
      ["limits", "/admin?view=credentials&credential=chatgpt%3Ateam&section=limits"], ["timeline", "/admin?view=credentials&credential=chatgpt%3Ateam&section=timeline"]]);
    expect(page.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("impact");

    // 2 动作: every task posts to its existing endpoint, each on the tab that holds its region.
    const actions = async (section: string) => [...(await tab(section)).querySelectorAll("form[data-action]")].map(form => [form.getAttribute("data-action"), form.getAttribute("action")]);
    expect(await actions("")).toEqual(expect.arrayContaining([
      ["refresh-chatgpt", "/admin/ui/credentials/team/refresh"],
      ["oauth-chatgpt-start", "/admin/ui/credentials/team/oauth/start"],
      ["chatgpt-pause", "/admin/ui/credentials/team/pause"],
      ["credential-migrate", "/admin/ui/credentials/team/migrate"]
    ]));
    const usage = await tab("usage");
    expect(usage.querySelector('form[data-action="chatgpt-daily-usage-schedule"]')?.getAttribute("action")).toBe("/admin/ui/credentials/team/daily-usage");
    // Typed rules and a typed date survive leaving the tab, each as its own draft.
    expect([...usage.querySelectorAll("form[data-dashboard-draft]")].map(form => [form.getAttribute("data-action"), form.getAttribute("data-dashboard-draft")]))
      .toEqual([["chatgpt-daily-usage-schedule", "daily-usage"], ["chatgpt-daily-usage-set-date", "daily-usage-date"]]);
    // A daily usage change returns to this tab.
    expect(usage.querySelector('form[data-action="chatgpt-daily-usage-schedule"] input[name="return"]')?.getAttribute("value")).toBe("/admin?view=credentials&credential=chatgpt%3Ateam&section=usage");
    expect(usage.querySelector("[data-retirement]")).toBeNull();
    // Daily usage and the provider's usage are separate tabs: each holds one of the two regions.
    expect(usage.querySelector("[data-chatgpt-upstream]")).toBeNull();
    const limits = await tab("limits");
    expect(limits.querySelector("[data-chatgpt-upstream]")).not.toBeNull();
    expect(limits.querySelector('[aria-labelledby="daily-usage-title"]')).toBeNull();
    // Disconnect sits in the bound keys' header: it waits until its three live keys move; the
    // replacement offered is the other ChatGPT connection.
    const keys = page.querySelector("#credential-keys")!;
    expect(keys.querySelector('form[data-action="logout-chatgpt"]')?.getAttribute("action")).toBe("/admin/ui/credentials/team/logout");
    expect(keys.querySelector<HTMLButtonElement>('[data-action="logout-chatgpt"] button')?.disabled).toBe(true);
    expect(keys.querySelector<HTMLButtonElement>('[data-action="logout-chatgpt"] button')?.dataset.disconnectBlock).toBe("live-keys");
    expect(keys.querySelector<HTMLElement>("[data-retirement-block]")?.dataset).toMatchObject({ liveKeys: "3", defaultConnections: "1" });
    expect((await tab("timeline")).querySelector('[data-action="logout-chatgpt"]')).toBeNull();
    expect([...keys.querySelectorAll<HTMLOptionElement>("#retirement-replacement option[value]:not([value=''])")].map(option => option.value)).toEqual(["spare"]);

    // 3 影响: one strip, then every bound key (the revoked one included) directly below it.
    const impact = page.querySelector('[data-retirement="true"]')!;
    const cell = (name: string) => text(impact.querySelector(`[data-impact="${name}"]`));
    expect(cell("keys")).toBe("3把有效密钥");
    expect(cell("accounts")).toBe("3个账号 · 2 成员 · 1 服务账号");
    expect(cell("defaults")).toBe("Codex新密钥的默认连接 · 更改");
    expect(impact.querySelector('[data-impact="defaults"] a')?.getAttribute("href")).toBe("/admin?view=credentials#issuance-defaults");
    expect(impact.querySelector(".connection-xai")).toBeNull();
    expect(impact.nextElementSibling).toBe(keys);
    expect([...keys.querySelectorAll("[data-linked-key]")].map(row => row.getAttribute("data-linked-key")).sort())
      .toEqual(["k-admin", "k-build", "k-old", "k-wang"]);

    // 4 时间线: this connection's records, ending in the full timeline, read only on its tab.
    expect(page.querySelector("[aria-labelledby='timeline-title']")).toBeNull();
    const timeline = (await tab("timeline")).querySelector("[aria-labelledby='timeline-title']")!;
    // Its creation is the timeline's event; today's requests are one row of two, one failed.
    expect(timeline.querySelector('[data-action="credential.chatgpt_create"]')?.textContent).toContain("09:00");
    const requests = timeline.querySelector('[data-record-kind="requests"]')!;
    expect(text(requests.querySelector(".connection-record-count"))).toBe("2 次请求");
    expect(text(requests.querySelector(".state-word"))).toBe("1 失败");
    expect(requests.querySelector("a")?.getAttribute("href")).toBe("/admin?view=requests&audit_from=2026-12-21&audit_to=2026-12-21&audit_credential=team");
    expect(timeline.querySelector(".sheet-head a")?.getAttribute("href")).toBe("/admin?view=timeline&subject=credential%3Ateam");
  });

  it("says a reached daily limit in the list and the head, from the same rule as the refusal", async () => {
    const { db, render } = await setup();
    const reached = async () => {
      const list = await render(""), page = await render("&credential=chatgpt%3Ateam&section=usage");
      return { list: [...list.querySelectorAll("[data-daily-limit-reached]")].map(mark => mark.closest("tr")?.getAttribute("data-credential-key")),
        head: page.querySelector(".object-head [data-daily-limit-reached]") !== null, tab: page.querySelector("[data-daily-usage-state]")?.getAttribute("data-daily-usage-state") };
    };
    db.sqlite.prepare("UPDATE credentials SET daily_usage_policy = ? WHERE id = 'team'").run(JSON.stringify({ enabled: true, defaultPercent: 10, weekdays: {}, dates: {} }));
    const used = (bps: number) => db.sqlite.prepare(`INSERT INTO codex_daily_usage_observations (credential_id, day, reset_at, window_seconds, low_bps, high_bps, observed_at)
      VALUES ('team', '2026-12-21', ?, 604800, 2000, ?, '2026-12-21T11:00:00.000Z') ON CONFLICT DO UPDATE SET high_bps = excluded.high_bps`).run(Date.parse("2026-12-24T00:00:00.000Z") / 1000, 2000 + bps);
    // One hundredth of a percent short of the 10% limit, then exactly at it.
    used(999);
    expect(await reached()).toEqual({ list: [], head: false, tab: "enabled" });
    used(1000);
    expect(await reached()).toEqual({ list: ["chatgpt:team"], head: true, tab: "reached" });
  });

  it("keeps the upstream usage tab while paused and says why it holds nothing", async () => {
    const { db, render } = await setup();
    db.sqlite.exec("UPDATE credentials SET admission_state = 'paused' WHERE id = 'team'");
    const page = await render("&credential=chatgpt%3Ateam&section=limits");
    expect(page.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("limits");
    expect(page.querySelector('[data-read-state="paused"]')).not.toBeNull();
    expect((await render("&credential=chatgpt%3Ateam&section=usage")).querySelector("[data-subscription-remaining]")?.getAttribute("data-subscription-remaining")).toBe("paused");
  });

  it("shows only the sign-in while authorizing, so no link of the page but 取消 leaves it", async () => {
    const { render } = await setup();
    const page = (await render("&credential=chatgpt%3Ateam", { kind: "credential_oauth_started", capability_source: "chatgpt", credential_id: "team",
      session_id: "synthetic-session", authorize_url: "https://provider.example.test/login", redirect_uri: "http://localhost/callback" })).querySelector('[data-credential-detail="chatgpt:team"]')!;
    expect(page.querySelector("[data-authorizing]")).not.toBeNull();
    expect(page.querySelectorAll("[data-page-tab],#credential-keys,[data-connection-facts]")).toHaveLength(0);
    expect([...page.querySelectorAll<HTMLAnchorElement>("a[href]:not([hidden])")].filter(link => !link.closest("nav")).map(link => link.dataset.action ?? link.getAttribute("href")))
      .toEqual(["https://provider.example.test/login", "oauth-cancel"]);
  });

  it("tells keys to migrate apart by name and account, and chooses none of them beforehand", async () => {
    const { db, render } = await setup();
    db.sqlite.exec("UPDATE api_keys SET name = 'Laptop' WHERE id IN ('k-wang', 'k-admin')");
    const form = (await render("&credential=chatgpt%3Ateam")).querySelector('form[data-action="credential-migrate"]')!;
    const choices = [...form.querySelectorAll<HTMLInputElement>("input[data-migration-choice]")];
    const named = (id: string) => { const choice = choices.find(item => item.value === id)!; return [choice.dataset.migrationChoice, text(choice.closest("label"))]; };
    for (const [id, account] of [["k-wang", "wang@example.test"], ["k-admin", "admin@example.test"], ["k-build", "Daily builds"]] as const) {
      for (const words of named(id)) expect(words).toContain(account);
      if (id !== "k-build") for (const words of named(id)) expect(words).toContain("Laptop");
    }
    expect(choices.filter(choice => choice.checked)).toEqual([]);
    // 全选 needs script, so without it the control is not shown.
    expect(form.querySelector<HTMLElement>("[data-migration-all]")?.hidden).toBe(true);
  });

  it("has no connection-facts tab: section=facts is an unknown section", async () => {
    const { env } = await setup();
    const response = await consoleResponse({
      env, url: new URL("https://admin.example.test/admin?view=credentials&credential=chatgpt%3Ateam&section=facts"),
      identity: { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null },
      now: NOW, requestId: "connection-page", loadCodexAccount: async () => unavailableCodexAccountSnapshot()
    });
    expect(response.status).toBe(400);
  });

  it("counts only live keys, and offers the test only to a viewer whose bound key is live", async () => {
    const { db, render } = await setup();
    // The administrator's only key bound to team expired a minute ago.
    db.sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = 'k-admin'").run("2026-12-21T11:59:00.000Z");
    const list = await render("");
    expect(lines(list.querySelector('#credentials-list tr[data-credential-key="chatgpt:team"]')!.children[3])).toEqual(["2 把密钥", "2 个账号"]);
    const page = (await render("&credential=chatgpt%3Ateam")).querySelector('[data-credential-detail="chatgpt:team"]')!;
    expect(page.querySelector("[data-connection-test-row]")).not.toBeNull();
    expect(page.querySelector("button[data-connection-test]")).toBeNull();
    expect(text(page.querySelector('[data-impact="keys"] strong'))).toBe("2");
    expect(text(page.querySelector('[data-impact="accounts"]'))).toBe("2个账号 · 1 成员 · 1 服务账号");
  });

  it("names the accounts with xAI access for a Grok connection and why its stale test cannot be rerun", async () => {
    const { render } = await setup();
    const document = await render("&credential=grok%3Agrok-team");
    const page = document.querySelector('[data-credential-detail="grok:grok-team"]')!;
    expect(page.querySelector("[data-credential-status]")?.textContent).toBe("需要重新连接");
    expect(page.querySelector("[data-credential-status]")?.closest("[data-tone]")?.getAttribute("data-tone")).toBe("bad");
    expect(page.querySelector('[data-mgmt-actions]')?.getAttribute("data-mgmt-actions")).toContain("reauth");
    const test = page.querySelector("[data-connection-test-row] [data-connection-test-outcome]");
    expect([test?.getAttribute("data-connection-test-outcome"), test?.getAttribute("data-connection-test-current")]).toEqual(["denied", "false"]);
    // It must be reconnected before the viewer's own key matters.
    expect(page.querySelector("button[data-connection-test]")).toBeNull();
    expect(page.querySelector("[data-connection-test-row]")?.textContent).toContain("需要重新连接");
    // Admission and the daily limit are ChatGPT facts: a Grok head has neither.
    expect(page.querySelector('[data-connection-fact="admission"]')).toBeNull();
    expect(page.querySelector('[data-connection-fact="daily-limit"]')).toBeNull();

    const xai = page.querySelector(".connection-xai")!;
    expect(text(xai)).toContain("1个账号有 xAI 权限");
    expect([...xai.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["/admin?view=people&person=li&section=access"]);
    expect(text(page.querySelector('[data-impact="defaults"] strong'))).toBe("xAI API");
    // No pause for a Grok connection: admission is a ChatGPT control.
    expect(page.querySelector('[data-action^="chatgpt-"]')).toBeNull();
    // A Grok connection has no daily usage or upstream usage tab; asking for it opens the default tab.
    expect([...page.querySelectorAll<HTMLElement>("[data-page-tab]")].map(link => link.dataset.pageTab)).toEqual(["impact", "timeline"]);
    const usage = (await render("&credential=grok%3Agrok-team&section=usage")).querySelector('[data-page-tab][aria-current="page"]');
    expect(usage?.getAttribute("data-page-tab")).toBe("impact");
    const timeline = (await render("&credential=grok%3Agrok-team&section=timeline")).querySelector("[aria-labelledby='timeline-title']");
    expect(timeline?.querySelector('[data-action="credential.reauth_required"]')?.textContent).toContain("10:00");
  });
});
