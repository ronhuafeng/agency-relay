import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { unavailableCodexAccountSnapshot, type CodexAccountSnapshot, type CodexUsage } from "../../src/codex/account";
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

  const render = async (query: string, mutationFlash?: DashboardMutationFlash, snapshot: CodexAccountSnapshot = unavailableCodexAccountSnapshot()) => {
    const response = await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=credentials${query}`),
      identity: { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null },
      now: NOW, requestId: "connection-page", mutationFlash, loadCodexAccount: async () => snapshot
    });
    expect(response.status).toBe(200);
    return new JSDOM(await response.text()).window.document;
  };
  return { db, env, render };
}

const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ").trim() ?? null;
describe("上游连接 list", () => {
  it("answers whether each connection serves and whom it affects, and holds each service's new-key default", async () => {
    const { render } = await setup();
    const document = await render("");
    const row = (key: string) => document.querySelector(`#credentials-list tr[data-credential-key="${key}"]`)!;
    expect([...document.querySelectorAll("#credentials-list tr[data-credential-key]")].map(item => item.getAttribute("data-credential-key")).sort())
      .toEqual(["chatgpt:spare", "chatgpt:team", "grok:grok-team"]);

    const facts = (key: string) => ["last-ok", "keys", "users"].map(name => text(row(key).querySelector(`[data-fact="${name}"]`)));
    const tone = (key: string) => row(key).querySelector("[data-credential-status]")?.closest("[data-tone]")?.getAttribute("data-tone");
    expect(tone("chatgpt:team")).toBe("ok");
    expect(row("chatgpt:team").querySelector("a")?.getAttribute("href")).toBe("/admin?view=credentials&credential=chatgpt%3Ateam");
    // The latest successful request is 11:00; the later request failed.
    expect(facts("chatgpt:team")).toEqual(["11:00 UTC", "3", "3"]);
    expect(row("chatgpt:team").querySelector("[data-credential-repair],[data-connection-exception]")).toBeNull();
    expect(tone("grok:grok-team")).toBe("bad");
    expect(text(row("grok:grok-team").querySelector("[data-credential-since]"))).toContain("10:00");
    expect(facts("grok:grok-team")).toEqual(["30 天内没有", "1", "1"]);
    expect(row("grok:grok-team").querySelector("[data-credential-repair]")?.getAttribute("href")).toBe("/admin?view=credentials&credential=grok%3Agrok-team");
    expect(facts("chatgpt:spare")).toEqual(["30 天内没有", "0", "0"]);

    const defaults = (surface: string) => document.querySelector<HTMLElement>(`#issuance-defaults [data-default-surface="${surface}"]`)!;
    expect(defaults("chatgpt").querySelector("a")?.getAttribute("href")).toContain("credential=chatgpt%3Ateam");
    expect(defaults("chatgpt").dataset.defaultUsable).toBe("true");
    expect(defaults("grok").querySelector("a[href*='credential=']")).toBeNull();
    expect(defaults("grok").dataset.defaultUsable).toBe("false");
    // xAI's default cannot serve while its connection needs reconnecting.
    expect(defaults("xai").querySelector("a")?.getAttribute("href")).toContain("credential=grok%3Agrok-team");
    expect(defaults("xai").dataset.defaultUsable).toBe("false");
    // Only Codex has another usable connection, so only its default can be changed.
    expect([...document.querySelectorAll('#issuance-defaults a[href*="task="]')].map(link => link.getAttribute("href")))
      .toEqual(["/admin?view=credentials&task=default-codex#default-codex-credential"]);
  });

  it("puts what stopped first, and says a pause, a used-up day and a refused test beside a connected state", async () => {
    const { db, render } = await setup();
    const order = async () => [...(await render("")).querySelectorAll("#credentials-list tr[data-credential-key]")].map(item => item.getAttribute("data-credential-key"));
    expect((await order())[0]).toBe("grok:grok-team");
    db.sqlite.exec("UPDATE credentials SET status = 'revoked' WHERE id = 'grok-team'");
    expect((await order()).at(-1)).toBe("grok:grok-team");
    db.sqlite.exec("UPDATE probes SET outcome = 'denied', status = 401 WHERE id = 'p-team'");
    const states = async () => { const row = (await render("")).querySelector('tr[data-credential-key="chatgpt:team"]')!;
      return { connected: !row.querySelector<HTMLElement>("[data-credential-state]")!.hidden, paused: !row.querySelector<HTMLElement>("[data-credential-admission]")!.hidden,
        others: [...row.querySelectorAll("[data-connection-exception]")].map(item => item.getAttribute("data-connection-exception")) }; };
    expect(await states()).toEqual({ connected: false, paused: false, others: ["test"] });
    db.sqlite.exec("UPDATE probes SET outcome = 'success', status = 200 WHERE id = 'p-team'");
    expect(await states()).toEqual({ connected: true, paused: false, others: [] });
    db.sqlite.exec("UPDATE credentials SET admission_state = 'paused' WHERE id = 'team'");
    expect(await states()).toMatchObject({ connected: false, paused: true });
  });

  it("changes a default in its own row through a native form, preselecting a connection that can serve", async () => {
    const { db, render } = await setup();
    db.sqlite.exec("UPDATE credentials SET admission_state = 'paused' WHERE id = 'team'");
    const editor = async (task: string) => {
      const document = await render(`&task=${task}`), form = document.querySelector<HTMLFormElement>('form[data-action="credential-default"]');
      return { document, form, select: form?.elements.namedItem("credential_id") as HTMLSelectElement | null };
    };
    const { document, form, select } = await editor("default-codex");
    expect(form!.getAttribute("action")).toBe("/admin/ui/credential-defaults/codex");
    expect(form!.closest("tr")?.dataset.defaultSurface).toBe("chatgpt");
    expect(select!.id).toBe("default-codex-credential");
    expect([...select!.options].map(option => [option.value, option.disabled]).sort()).toEqual([["spare", false], ["team", true]]);
    expect(select!.value).toBe("spare");
    expect(form!.querySelector<HTMLInputElement>('input[name="return"]')?.value).toBe("/admin?view=credentials");
    expect(form!.checkValidity()).toBe(false); // The unscripted confirmation is still unchecked.
    expect(form!.querySelector("a[data-task-close]")?.getAttribute("href")).toBe("/admin?view=credentials#issuance-defaults");
    expect(document.querySelectorAll('#issuance-defaults form')).toHaveLength(1);
    // A service with no other usable connection has nothing to choose, whatever the address says.
    expect((await editor("default-grok")).form).toBeNull();
  });

  it("is where a service without a usable default is set, and where adding a connection starts", async () => {
    const { db, env, render } = await setup();
    seedCredential(db, { id: "grok-spare", capability_source: "grok", label: "Grok Spare", at: SEEDED });
    const grok = (await readAttention(env, { role: "admin" }, NOW)).items.find(item => item.id === "service:grok:no_usable_default")!;
    const href = attentionCopy(grok, NOW).action?.href;
    expect(href).toBe("/admin?view=credentials#issuance-defaults");
    const list = await render("");
    expect(list.getElementById("issuance-defaults")?.querySelector('[data-default-surface="grok"] a[href*="task=default-grok"]')).not.toBeNull();
    const add = list.querySelector<HTMLAnchorElement>('a[href="/admin?view=credentials&task=add-credential"]');
    expect(text(add)).toBe("添加上游连接");
    const task = await render("&task=add-credential");
    expect(task.querySelector("form[action='/admin/ui/credentials'] a[data-task-close]")?.getAttribute("href")).toBe("/admin?view=credentials");
    expect(task.querySelector("#credentials-list")).not.toBeNull();
  });

  it("asks for a new connection where the only ones a service has are retiring, and to restore one where that is possible", async () => {
    const { db, render } = await setup();
    const adds = async () => (await render("")).querySelector('[data-default-surface="grok"] [data-default-add]')?.getAttribute("href") ?? null;
    expect(await adds()).toBeNull();
    db.sqlite.exec("UPDATE credentials SET status = 'retiring' WHERE id = 'grok-team'");
    expect(await adds()).toBe("/admin?view=credentials&task=add-credential");
  });

  it("offers only the first connection while there is none", async () => {
    const { db, render } = await setup();
    db.sqlite.exec("DELETE FROM api_key_surface_credentials; DELETE FROM xai_connection_access; DELETE FROM organization_surface_credential_defaults; DELETE FROM credentials");
    const list = await render("");
    expect(list.querySelector('[data-empty="none"] a')?.getAttribute("href")).toBe("/admin?view=credentials&task=add-credential");
    expect(list.querySelector("#issuance-defaults")).toBeNull();
    expect((await render("&task=add-credential")).querySelector("form[action='/admin/ui/credentials']")).not.toBeNull();
  });
});

describe("one connection", () => {
  it("shows its evidence and maintenance above tabs for impact, daily usage, upstream usage and timeline", async () => {
    const { render } = await setup();
    const tab = async (section: string) => (await render(`&credential=chatgpt%3Ateam${section ? `&section=${section}` : ""}`)).querySelector('[data-credential-detail="chatgpt:team"]')!;
    const page = await tab("");
    expect(page.querySelector("#connection-title")?.textContent).toBe("Team Codex");

    // 1 状态: a serving connection has no note, only what it last did and how long its authorization lasts.
    expect(page.querySelector("[data-connection-note]")).toBeNull();
    const evidence = page.querySelector<HTMLElement>("[data-connection-evidence]")!;
    // The latest successful request is 11:00; the later request failed.
    expect(evidence.dataset).toMatchObject({ lastOk: "2026-12-21T11:00:00.000Z", connectionTestOutcome: "success", connectionTestCurrent: "true" });
    expect(text(evidence)).toContain("11:00 UTC");
    expect(text(evidence.querySelector("[data-credential-authorization]"))).toContain("2027-01-01 00:00 UTC 到期");
    // The viewer holds an active key bound to it, so the test is offered beside 管理, described by the evidence.
    const test = page.querySelector(".page-head button[data-connection-test]");
    expect([test?.getAttribute("data-connection"), test?.getAttribute("aria-describedby")]).toEqual(["team", evidence.id]);
    expect(text(page.querySelector("#connection-actions [data-runtime-snippet] code"))).toBe("team");
    // The seeded connection reports no upstream account, so that fact is absent rather than a placeholder.
    expect(page.querySelector(".page-head")?.textContent).not.toContain("上游账号");
    // Every maintenance action of a serving connection is in 管理.
    expect([...page.querySelectorAll("form[data-action]")].map(form => [form.closest("[popover]")?.id, form.getAttribute("data-action")]))
      .toEqual(["refresh-chatgpt", "oauth-chatgpt-start", "chatgpt-pause", "logout-chatgpt"].map(action => ["connection-actions", action]));

    // Each tab is an address; the default one, impact, is not written in it.
    expect([...page.querySelectorAll<HTMLElement>("[data-page-tab]")].map(link => [link.dataset.pageTab, link.getAttribute("href")])).toEqual([
      ["impact", "/admin?view=credentials&credential=chatgpt%3Ateam"], ["usage", "/admin?view=credentials&credential=chatgpt%3Ateam&section=usage"],
      ["limits", "/admin?view=credentials&credential=chatgpt%3Ateam&section=limits"], ["timeline", "/admin?view=credentials&credential=chatgpt%3Ateam&section=timeline"]]);
    expect(page.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("impact");

    // 2 动作: every task posts to its existing endpoint; migration needs input, so it is a page address.
    const actions = async (section: string) => [...(await tab(section)).querySelectorAll("form[data-action]")].map(form => [form.getAttribute("data-action"), form.getAttribute("action")]);
    expect(await actions("")).toEqual(expect.arrayContaining([
      ["refresh-chatgpt", "/admin/ui/credentials/team/refresh"],
      ["oauth-chatgpt-start", "/admin/ui/credentials/team/oauth/start"],
      ["chatgpt-pause", "/admin/ui/credentials/team/pause"]
    ]));
    const migrate = page.querySelector('#connection-actions a[href*="task=migrate-credential"]')!.getAttribute("href")!;
    expect(migrate).toBe("/admin?view=credentials&credential=chatgpt%3Ateam&task=migrate-credential");
    const migration = (await render(migrate.replace("/admin?view=credentials", ""))).querySelector<HTMLFormElement>('form[data-action="credential-migrate"]')!;
    expect(migration.getAttribute("action")).toBe("/admin/ui/credentials/team/migrate");
    // The replacement offered is the other ChatGPT connection; leaving the task returns to the page.
    expect([...migration.querySelectorAll<HTMLOptionElement>("#retirement-replacement option[value]:not([value=''])")].map(option => option.value)).toEqual(["spare"]);
    expect([migration.querySelector<HTMLInputElement>('input[name="return"]')?.value, migration.querySelector("a[data-task-close]")?.getAttribute("href")])
      .toEqual(Array(2).fill("/admin?view=credentials&credential=chatgpt%3Ateam"));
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
    // Disconnect waits until its three live keys move, and says so beside the action.
    const disconnect = page.querySelector<HTMLFormElement>('form[data-action="logout-chatgpt"]')!;
    expect(disconnect.getAttribute("action")).toBe("/admin/ui/credentials/team/logout");
    expect([disconnect.querySelector("button")?.disabled, disconnect.dataset.disconnectBlock]).toEqual([true, "live-keys"]);

    // 3 影响: how many live keys and whose, the services it is the default of, then every bound key, ended ones last.
    const impact = page.querySelector<HTMLElement>('#credential-keys[data-retirement="true"]')!;
    expect(impact.dataset).toMatchObject({ boundKeys: "3", boundMembers: "2", boundServices: "1", defaultServices: "codex" });
    expect(impact.querySelector('.sheet-head a')?.getAttribute("href")).toBe("/admin?view=credentials#issuance-defaults");
    expect(impact.querySelector("[data-xai-accounts]")).toBeNull();
    const keys = [...impact.querySelectorAll("[data-linked-key]")].map(row => row.getAttribute("data-linked-key"));
    expect([...keys].sort()).toEqual(["k-admin", "k-build", "k-old", "k-wang"]);
    expect(keys.at(-1)).toBe("k-old");

    // 4 时间线: this connection's records, ending in the full timeline, read only on its tab.
    expect(page.querySelector("[aria-labelledby='object-timeline']")).toBeNull();
    const timeline = (await tab("timeline")).querySelector("[aria-labelledby='object-timeline']")!;
    // Its creation is the timeline's event; today's two requests, one failed, stand in the day's heading.
    expect(timeline.querySelector('[data-action="credential.chatgpt_create"]')?.textContent).toContain("09:00");
    const requests = timeline.querySelector("[data-day-requests]")!;
    expect(text(requests)).toBe("2 次 Codex 请求，1 次失败");
    expect(requests.querySelector("a")?.getAttribute("href")).toBe("/admin?view=requests&audit_from=2026-12-21&audit_to=2026-12-21&audit_credential=team");
    expect(timeline.querySelector(".sheet-foot a")?.getAttribute("href")).toBe("/admin?view=timeline&subject=credential%3Ateam");
  });

  it("says a reached daily limit in the list and the head, from the same rule as the refusal", async () => {
    const { db, render } = await setup();
    const reached = async () => {
      const list = await render(""), page = await render("&credential=chatgpt%3Ateam&section=usage");
      return { list: [...list.querySelectorAll("[data-daily-limit-reached]")].map(mark => mark.closest("tr")?.getAttribute("data-credential-key")),
        head: page.querySelector(".connection-notes [data-daily-limit-reached]") !== null, tab: page.querySelector("[data-daily-usage-state]")?.getAttribute("data-daily-usage-state") };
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

  it("words a used-up upstream limit as a limit, and only a refusal without one as the provider's", async () => {
    const { render } = await setup();
    const tab = async (rateLimit: CodexUsage["rateLimit"]) => {
      const usage: CodexUsage = { planType: "team", rateLimit, credits: null, spendControl: null, additionalRateLimits: [], rateLimitReachedType: null, resetCreditAvailableCount: null };
      const page = await render("&credential=chatgpt%3Ateam&section=limits", undefined, { ...unavailableCodexAccountSnapshot(), usage: { status: "available", data: usage } });
      return [...page.querySelectorAll("[data-upstream-limits] [data-tone]")].map(word => [word.closest("[data-upstream-window]")?.getAttribute("data-upstream-window") ?? null, word.getAttribute("data-tone")]);
    };
    const five = { usedPercent: 98, windowSeconds: 18000, resetAfterSeconds: 60, resetsAt: null }, week = { ...five, usedPercent: 40, windowSeconds: 604800 };
    // The provider stops allowing use while a limit is reached; that is the limit itself.
    expect(await tab({ allowed: false, limitReached: true, primaryWindow: five, secondaryWindow: week })).toEqual([["primary", "warn"]]);
    // Without a reported window there is no row to carry it.
    expect(await tab({ allowed: false, limitReached: true, primaryWindow: null, secondaryWindow: null })).toEqual([[null, "warn"]]);
    expect(await tab({ allowed: false, limitReached: false, primaryWindow: five, secondaryWindow: null })).toEqual([[null, "bad"]]);
    expect(await tab({ allowed: true, limitReached: false, primaryWindow: five, secondaryWindow: null })).toEqual([]);
  });

  it("claims that no key can use a service only while no other connection serves any key", async () => {
    const { db, render } = await setup();
    const note = async (key: string, kind: string) => text((await render(`&credential=${encodeURIComponent(key)}`)).querySelector(`[data-connection-note="${kind}"]`));
    expect(await note("grok:grok-team", "reauth_required")).toContain("任何密钥都不能使用 Grok 和 xAI API");
    // A retiring connection keeps serving the keys bound to it.
    seedCredential(db, { id: "grok-old", capability_source: "grok", label: "Grok Old", status: "retiring", at: SEEDED });
    expect(await note("grok:grok-team", "reauth_required")).toContain("绑定它的 1 把密钥不能使用 Grok 和 xAI API");
    // Members' personal connections serve Codex beside the team's, so only the bound keys stop.
    db.sqlite.exec("DELETE FROM credentials WHERE id = 'spare'; UPDATE credentials SET admission_state = 'paused' WHERE id = 'team'");
    expect(await note("chatgpt:team", "paused")).toContain("绑定它的 3 把密钥不能使用 Codex");
    // An expired authorization may still be refreshable, so nothing says its keys are stopped.
    db.sqlite.exec("UPDATE credentials SET admission_state = 'enabled', expires_at = '2026-12-21T11:00:00.000Z' WHERE id = 'team'");
    expect(await note("chatgpt:team", "expired")).not.toContain("不能使用");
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
    expect(page.querySelectorAll("[data-page-tab],#credential-keys,[data-connection-evidence],#connection-actions")).toHaveLength(0);
    expect([...page.querySelectorAll<HTMLAnchorElement>("a[href]:not([hidden])")].filter(link => !link.closest("nav")).map(link => link.dataset.action ?? link.getAttribute("href")))
      .toEqual(["https://provider.example.test/login", "oauth-cancel"]);
  });

  it("tells keys to migrate apart by name and account, and chooses none of them beforehand", async () => {
    const { db, render } = await setup();
    db.sqlite.exec("UPDATE api_keys SET name = 'Laptop' WHERE id IN ('k-wang', 'k-admin')");
    const form = (await render("&credential=chatgpt%3Ateam&task=migrate-credential")).querySelector('form[data-action="credential-migrate"]')!;
    const choices = [...form.querySelectorAll<HTMLInputElement>("input[data-migration-choice]")];
    const named = (id: string) => { const choice = choices.find(item => item.value === id)!; return [choice.dataset.migrationChoice, text(choice.closest("label"))]; };
    for (const [id, account] of [["k-wang", "wang@example.test"], ["k-admin", "admin@example.test"], ["k-build", "Daily builds"]] as const) {
      for (const words of named(id)) expect(words).toContain(account);
      if (id !== "k-build") for (const words of named(id)) expect(words).toContain("Laptop");
    }
    expect(choices.filter(choice => choice.checked)).toEqual([]);
    // Spacing a name that mixes scripts neither drops nor repeats part of it.
    db.sqlite.exec("UPDATE users SET display_name = '每日build' WHERE id = 'build'; UPDATE api_keys SET name = '发布' WHERE id = 'k-build'");
    const mixed = await render("&credential=chatgpt%3Ateam&task=migrate-credential");
    expect(text(mixed.querySelector('input[value="k-build"]')!.closest("label"))).toMatch(/^每日 build 的发布/);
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
    expect(["keys", "users"].map(name => text(list.querySelector(`#credentials-list tr[data-credential-key="chatgpt:team"] [data-fact="${name}"]`)))).toEqual(["2", "2"]);
    const page = (await render("&credential=chatgpt%3Ateam")).querySelector('[data-credential-detail="chatgpt:team"]')!;
    expect(page.querySelector("[data-connection-test-outcome]")).not.toBeNull();
    expect(page.querySelector("button[data-connection-test]")).toBeNull();
    expect(page.querySelector<HTMLElement>("#credential-keys")?.dataset).toMatchObject({ boundKeys: "2", boundMembers: "1", boundServices: "1" });
  });

  it("names the accounts with xAI access for a Grok connection and why its stale test cannot be rerun", async () => {
    const { render } = await setup();
    const document = await render("&credential=grok%3Agrok-team");
    const page = document.querySelector('[data-credential-detail="grok:grok-team"]')!;
    expect(page.querySelector('[data-connection-note="reauth_required"]')?.textContent).toContain("10:00 UTC");
    expect(page.querySelector('[data-connection-note="reauth_required"]')?.classList.contains("bad")).toBe(true);
    expect(page.getAttribute("data-mgmt-actions")).toContain("reauth");
    // Signing in is the head's action, outside 管理.
    expect(page.querySelector('.page-head form[data-action="oauth-grok-start"]')?.closest("[popover]")).toBeNull();
    const evidence = page.querySelector<HTMLElement>("[data-connection-evidence]")!;
    expect(evidence.dataset).toMatchObject({ connectionTestOutcome: "denied", connectionTestCurrent: "false" });
    // It must be reconnected before the viewer's own key matters.
    expect(page.querySelector("button[data-connection-test]")).toBeNull();
    expect(evidence.textContent).toContain("恢复后才能再测试");

    const impact = page.querySelector<HTMLElement>("#credential-keys")!;
    const xai = impact.querySelector<HTMLElement>("[data-xai-accounts]")!;
    expect(xai.dataset.xaiAccounts).toBe("1");
    expect(xai.textContent).toContain("互不隔离");
    expect([...xai.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["/admin?view=people&person=li&section=access"]);
    expect(impact.dataset.defaultServices).toBe("xai");
    // No pause for a Grok connection: admission is a ChatGPT control.
    expect(page.querySelector('[data-action^="chatgpt-"]')).toBeNull();
    // A Grok connection has no daily usage or upstream usage tab; asking for it opens the default tab.
    expect([...page.querySelectorAll<HTMLElement>("[data-page-tab]")].map(link => link.dataset.pageTab)).toEqual(["impact", "timeline"]);
    const usage = (await render("&credential=grok%3Agrok-team&section=usage")).querySelector('[data-page-tab][aria-current="page"]');
    expect(usage?.getAttribute("data-page-tab")).toBe("impact");
    const timeline = (await render("&credential=grok%3Agrok-team&section=timeline")).querySelector("[aria-labelledby='object-timeline']");
    expect(timeline?.querySelector('[data-action="credential.reauth_required"]')?.textContent).toContain("10:00");
  });
});
