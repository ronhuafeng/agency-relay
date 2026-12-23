import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { unavailableCodexAccountSnapshot } from "../../src/codex/account";
import { readAttention } from "../../src/console/attention";
import { attentionCopy } from "../../src/console/attention-copy";
import { consoleResponse } from "../../src/console/dashboard";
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

  const render = async (query: string) => {
    const response = await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=credentials${query}`),
      identity: { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null },
      now: NOW, requestId: "connection-page", loadCodexAccount: async () => unavailableCodexAccountSnapshot()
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
    const { env, render } = await setup();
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
});

describe("one connection", () => {
  it("shows its state and actions above tabs for impact, daily usage, limits, facts and timeline", async () => {
    const { render } = await setup();
    const tab = async (section: string) => (await render(`&credential=chatgpt%3Ateam${section ? `&section=${section}` : ""}`)).querySelector('[data-credential-detail="chatgpt:team"]')!;
    const page = await tab("");
    expect(page.querySelector("#connection-title")?.textContent).toBe("Team Codex");

    // 1 状态
    expect(page.querySelector("[data-credential-status]")?.textContent).toBe("已连接");
    expect(page.querySelector("[data-credential-expiry] dd")?.textContent).toBe("2027-01-01 00:00 UTC");
    const test = page.querySelector("[data-connection-test-row] [data-connection-test-outcome]");
    expect([test?.getAttribute("data-connection-test-outcome"), test?.getAttribute("data-connection-test-current")]).toEqual(["success", "true"]);
    // The viewer holds an active key bound to it, so the test is offered.
    expect(page.querySelector("button[data-connection-test]")?.getAttribute("data-connection")).toBe("team");

    // Each tab is an address; the default one, impact, is not written in it.
    expect([...page.querySelectorAll<HTMLElement>("[data-page-tab]")].map(link => [link.dataset.pageTab, link.getAttribute("href")])).toEqual([
      ["impact", "/admin?view=credentials&credential=chatgpt%3Ateam"], ["usage", "/admin?view=credentials&credential=chatgpt%3Ateam&section=usage"],
      ["limits", "/admin?view=credentials&credential=chatgpt%3Ateam&section=limits"],
      ["facts", "/admin?view=credentials&credential=chatgpt%3Ateam&section=facts"], ["timeline", "/admin?view=credentials&credential=chatgpt%3Ateam&section=timeline"]]);
    expect(page.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("impact");
    // The head's daily usage fact opens the tab that controls it.
    expect(page.querySelector('.object-head a[href*="section=usage"]')?.getAttribute("href")).toBe("/admin?view=credentials&credential=chatgpt%3Ateam&section=usage");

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
    // A daily usage change returns to this tab.
    expect(usage.querySelector('form[data-action="chatgpt-daily-usage-schedule"] input[name="return"]')?.getAttribute("value")).toBe("/admin?view=credentials&credential=chatgpt%3Ateam&section=usage");
    expect(usage.querySelector("[aria-labelledby='impact-title']")).toBeNull();
    // Daily usage and the provider's limits are separate tabs: each holds one of the two regions.
    expect(usage.querySelector("[data-chatgpt-upstream]")).toBeNull();
    const limits = await tab("limits");
    expect(limits.querySelector("[data-chatgpt-upstream]")).not.toBeNull();
    expect(limits.querySelector('[aria-labelledby="daily-usage-title"]')).toBeNull();
    // Disconnect stays with the impact it ends: it waits until its three live keys move; the
    // replacement offered is the other ChatGPT connection.
    expect(page.querySelector('[aria-labelledby="impact-title"] form[data-action="logout-chatgpt"]')?.getAttribute("action")).toBe("/admin/ui/credentials/team/logout");
    expect(page.querySelector<HTMLButtonElement>('[data-action="logout-chatgpt"] button')?.dataset.disconnectBlock).toBe("live-keys");
    expect((await tab("facts")).querySelector('[data-action="logout-chatgpt"]')).toBeNull();
    expect([...page.querySelectorAll<HTMLOptionElement>("#retirement-replacement option[value]:not([value=''])")].map(option => option.value)).toEqual(["spare"]);

    // 3 影响
    const impact = page.querySelector("[aria-labelledby='impact-title']")!;
    const rows = [...impact.querySelectorAll(".value-rows > li")].map(lines);
    expect(rows[0]).toEqual(["3 把密钥", "有效，绑定到这条连接"]);
    expect(rows[1]).toEqual(["3 个账号", "2 个成员、1 个服务账号"]);
    expect(rows[2]?.[0]).toBe("Codex 新密钥的默认连接");
    expect(impact.querySelector(".connection-xai")).toBeNull();
    expect(impact.querySelector(`a[href="/admin?view=credentials#issuance-defaults"]`)).not.toBeNull();
    expect([...page.querySelectorAll("#credential-keys [data-linked-key]")].map(row => row.getAttribute("data-linked-key")).sort())
      .toEqual(["k-admin", "k-build", "k-old", "k-wang"]);

    // 4 时间线: this connection's records, ending in the full timeline, read only on its tab.
    expect(page.querySelector("[aria-labelledby='timeline-title']")).toBeNull();
    const timeline = (await tab("timeline")).querySelector("[aria-labelledby='timeline-title']")!;
    expect(timeline.textContent).toContain("09:00");
    expect(timeline.querySelector("a")?.getAttribute("href")).toBe("/admin?view=timeline&subject=credential%3Ateam");
  });

  it("counts only live keys, and offers the test only to a viewer whose bound key is live", async () => {
    const { db, render } = await setup();
    // The administrator's only key bound to team expired a minute ago.
    db.sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = 'k-admin'").run("2026-12-21T11:59:00.000Z");
    const list = await render("");
    expect(lines(list.querySelector('#credentials-list tr[data-credential-key="chatgpt:team"]')!.children[3])).toEqual(["2 把密钥", "2 个账号"]);
    const page = (await render("&credential=chatgpt%3Ateam")).querySelector('[data-credential-detail="chatgpt:team"]')!;
    expect(page.querySelector("button[data-connection-test]")).toBeNull();
    const rows = [...page.querySelectorAll("[aria-labelledby='impact-title'] .value-rows > li")].map(lines);
    expect(rows[0]?.[0]).toBe("2 把密钥");
    expect(rows[1]).toEqual(["2 个账号", "1 个成员、1 个服务账号"]);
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
    // The viewer has no key bound to it.
    expect(page.querySelector("button[data-connection-test]")).toBeNull();
    expect(page.querySelector("[data-connection-test-row]")?.textContent).toContain("需要条件");

    const xai = page.querySelector(".connection-xai")!;
    expect(text(xai)).toContain("1 个账号有 xAI 权限");
    expect([...xai.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["/admin?view=people&person=li&section=access"]);
    expect(page.querySelector("[aria-labelledby='impact-title']")?.textContent).toContain("xAI API 新密钥的默认连接");
    // No pause for a Grok connection: admission is a ChatGPT control.
    expect(page.querySelector('[data-action^="chatgpt-"]')).toBeNull();
    // A Grok connection has no usage and limits tab; asking for it opens the default tab.
    expect([...page.querySelectorAll<HTMLElement>("[data-page-tab]")].map(link => link.dataset.pageTab)).toEqual(["impact", "facts", "timeline"]);
    const usage = (await render("&credential=grok%3Agrok-team&section=usage")).querySelector('[data-page-tab][aria-current="page"]');
    expect(usage?.getAttribute("data-page-tab")).toBe("impact");
    const timeline = (await render("&credential=grok%3Agrok-team&section=timeline")).querySelector("[aria-labelledby='timeline-title']");
    expect(timeline?.textContent).toContain("10:00");
  });
});
