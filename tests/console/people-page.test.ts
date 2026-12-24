import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedCreditUsage, seedKey, seedPersonalConnection, seedUser, setAllowance } from "../support/rows";

// Members and services as an administrator reads them: the account list ordered by today's refusals,
// the organization default allowance beside it, one account's trouble and actions above its tabs (allowance,
// keys, permissions, timeline), and one key's services with its client configuration task.

const NOW = new Date("2026-12-21T11:08:00.000Z");
const IDENTITY = { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null } as const;

function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = { DB: db.binding } as unknown as Env;
  seedUser(db, { id: "admin", email: "admin@example.test", role: "admin", at: "2026-11-01T00:00:00.000Z" });
  seedUser(db, { id: "wang", email: "wang@example.test", at: "2026-11-03T00:00:00.000Z" });
  seedUser(db, { id: "li", email: "li@example.test", at: "2026-11-04T00:00:00.000Z" });
  seedUser(db, { id: "zhao", email: "zhao@example.test", at: "2026-11-05T00:00:00.000Z" });
  seedUser(db, { id: "build", account_kind: "service", display_name: "Nightly build", at: "2026-11-06T00:00:00.000Z" });
  db.sqlite.prepare("INSERT INTO service_account_owners (service_user_id, owner_user_id, revision, updated_at) VALUES ('build', 'li', 1, ?)").run("2026-11-06T00:00:00.000Z");
  seedCredential(db, { id: "team", label: "Team Codex" });
  seedKey(db, { id: "k-wang", user_id: "wang", name: "Laptop", key_prefix: "display_wang", bindings: { "surface:codex": "team" } });
  seedKey(db, { id: "k-li", user_id: "li", name: "Desktop", key_prefix: "display_li", bindings: { "surface:codex": "team" } });
  const request = db.sqlite.prepare("INSERT INTO request_audit (id, plan_id, user_id, key_id, status, upstream_status, created_at) VALUES (?, 'codex.responses', ?, ?, ?, ?, ?)");
  request.run("r1", "li", "k-li", "ok", 200, "2026-12-21T09:00:00.000Z");
  request.run("r2", "li", "k-li", "error", 502, "2026-12-21T09:30:00.000Z");
  request.run("r3", "wang", "k-wang", "ok", 200, "2026-12-21T08:00:00.000Z");
  // Yesterday's request belongs to no one's today.
  request.run("r4", "zhao", null, "ok", 200, "2026-12-20T23:59:00.000Z");
  db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
    VALUES ('2026-12-21', 'k-wang', 'wang', 'surface:codex', 'team', 'surface_credit_exhausted', 17, '2026-12-21T08:12:00.000Z', '2026-12-21T11:00:00.000Z')`).run();
  const change = (id: string, action: string, subjects: string, meta: object) =>
    db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, meta, subjects)
      VALUES (?, '2026-12-21T10:00:00.000Z', 'console', 'admin@example.test', 'admin', 'admin', ?, 'ok', ?, ?)`).run(id, action, JSON.stringify(meta), subjects);
  change("chg_wang", "credit_policy.set", '[["user","wang"]]', { user_id: "wang", surface_grant: "surface:codex", monthly_allowance: 50 });
  change("chg_li", "credit_policy.set", '[["user","li"]]', { user_id: "li", surface_grant: "surface:codex", monthly_allowance: 70 });
  return { db, env };
}

async function open(env: Env, search: string, status = 200) {
  const response = await consoleResponse({ env, url: new URL(`https://admin.example.test/admin?view=people${search}`), identity: IDENTITY, now: NOW,
    requestId: "req_people", loadCodexAccount: async () => { throw new Error("No ChatGPT account in this test"); } });
  expect(response.status).toBe(status);
  return new JSDOM(await response.text()).window.document;
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim();
const rows = (doc: Document) => [...doc.querySelectorAll<HTMLElement>("tr[data-user-id]")].map(row => row.dataset.userId);
const href = (node: Element | null | undefined) => new URL(node?.getAttribute("href") ?? "", "https://admin.example.test");

describe("account list", () => {
  it("orders accounts by today's refusals, then today's requests, then what they can still use, and names each with its manager", async () => {
    const { db, env } = setup();
    // An idle account with a live key comes before one without, and a disabled account last.
    seedUser(db, { id: "chen", email: "chen@example.test", at: "2026-11-02T00:00:00.000Z" });
    seedKey(db, { id: "k-chen", user_id: "chen", bindings: { "surface:codex": "team" } });
    db.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = 'build'").run();
    const doc = await open(env, "");
    expect(rows(doc)).toEqual(["wang", "li", "chen", "zhao", "admin", "build"]);
    const wang = doc.querySelector('tr[data-user-id="wang"]');
    expect(text(wang?.querySelector('td:last-child [data-tone="warn"]'))).toBe("至少 17 次，额度用完");
    expect(text(wang?.querySelector("[data-requests-today]"))).toBe("1");
    expect(text(doc.querySelector('tr[data-user-id="li"] [data-requests-today]'))).toBe("2 其中 1 次失败");
    // Yesterday's request does not count as today's.
    expect(doc.querySelector('tr[data-user-id="zhao"] [data-requests-today]')?.getAttribute("data-requests-today")).toBe("0");
    const manager = doc.querySelector('tr[data-user-id="build"] [data-owner-state]');
    expect(manager?.getAttribute("data-owner-state")).toBe("assigned");
    expect(text(manager)).toContain("li@example.test");
    expect(href(doc.querySelector('tr[data-user-id="wang"] a')).search).toBe("?view=people&person=wang");
  });

  it("says which service account has no working manager, as a warning only while the account is in use", async () => {
    const { db, env } = setup();
    const state = async () => (await open(env, "")).querySelector('tr[data-user-id="build"] [data-owner-state]');
    db.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = 'li'").run();
    expect((await state())?.getAttribute("data-owner-state")).toBe("missing");
    expect(text((await state())?.querySelector('[data-tone="warn"]'))).toContain("li@example.test");
    db.sqlite.prepare("UPDATE service_account_owners SET owner_user_id = NULL WHERE service_user_id = 'build'").run();
    expect((await state())?.querySelector('[data-tone="warn"]')).not.toBeNull();
    db.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = 'build'").run();
    expect((await state())?.getAttribute("data-owner-state")).toBe("missing");
    expect((await state())?.querySelector("[data-tone]")).toBeNull();
  });

  it("counts each kind on its filter and filters to the accounts refused today", async () => {
    const { env } = setup();
    const doc = await open(env, "");
    const chips = Object.fromEntries([...doc.querySelectorAll("[data-choice]")].map(chip => [chip.getAttribute("data-choice"), chip.querySelector("span")?.textContent]));
    expect(chips).toEqual({ everyone: "5", denied: "1", keyless: "3", disabled: "0", human: "3", admin: "1", service: "1" });
    const denied = await open(env, "&kind=denied");
    expect(rows(denied)).toEqual(["wang"]);
    expect(denied.querySelector('[data-choice][aria-current="true"]')?.getAttribute("data-choice")).toBe("denied");
    expect(rows(await open(env, "&kind=service"))).toEqual(["build"]);
    expect(denied.querySelector("[data-page-tab][aria-current=page]")?.getAttribute("data-page-tab")).toBe("accounts");
  });

  it("lists every account under 全部 and finds those without a live key or disabled", async () => {
    const { db, env } = setup();
    // A revoked key and an expired key leave their accounts without a live key.
    db.sqlite.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = 'k-li'").run("2026-12-20T00:00:00.000Z");
    db.sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = 'k-wang'").run("2026-12-21T11:07:00.000Z");
    db.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = 'build'").run();
    const all = await open(env, "");
    expect(rows(all).sort()).toEqual(["admin", "build", "li", "wang", "zhao"]);
    expect(rows(await open(env, "&kind=keyless")).sort()).toEqual(["admin", "build", "li", "wang", "zhao"]);
    expect(rows(await open(env, "&kind=disabled"))).toEqual(["build"]);
    db.sqlite.prepare("UPDATE api_keys SET expires_at = ? WHERE id = 'k-wang'").run("2027-01-21T00:00:00.000Z");
    const keyless = await open(env, "&kind=keyless");
    expect(rows(keyless).sort()).toEqual(["admin", "build", "li", "zhao"]);
    expect(keyless.querySelector('[data-choice][aria-current="true"] span')?.textContent).toBe("4");
  });

  it("edits the organization default allowance on its own tab with each service's reach", async () => {
    const { db, env } = setup();
    db.sqlite.prepare("INSERT INTO user_surface_credit_policies (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at) VALUES ('li', 'surface:codex', 'limited', 70, ?, ?)").run(NOW.toISOString(), NOW.toISOString());
    const doc = await open(env, "&tab=defaults");
    expect(doc.querySelector("[data-page-tab][aria-current=page]")?.getAttribute("data-page-tab")).toBe("defaults");
    // Accounts are created from their list, not from this tab.
    expect(doc.querySelector("#add-person, #add-service")).toBeNull();
    expect(rows(doc)).toEqual([]);
    const form = doc.querySelector('form[action="/admin/ui/credit-defaults"]')!;
    expect([...form.querySelectorAll<HTMLElement>("[data-quota-default]")].map(cell => cell.dataset.quotaDefault)).toEqual(["codex", "grok", "xai"]);
    for (const surface of ["codex", "grok", "xai"]) {
      expect(form.querySelector(`input[name="${surface}"]`)).not.toBeNull();
      expect(form.querySelector(`input[type="hidden"][name="expected_${surface}"]`)).not.toBeNull();
    }
    const codex = form.querySelector<HTMLElement>('[data-quota-default="codex"] [data-inherited]');
    expect(codex?.dataset).toMatchObject({ inherited: "4", overridden: "1" });
    expect(form.querySelector('button[type="submit"]')?.hasAttribute("disabled")).toBe(false);
    expect(form.getAttribute("data-confirmation")).toBeTruthy();
  });

  it("rejects a tab or a refused-today filter outside the list", async () => {
    const { env } = setup();
    await open(env, "&tab=defaults&person=wang", 400);
    await open(env, "&tab=other", 400);
    await open(env, "&tab=defaults&task=add-person", 400);
    await open(env, "&person=wang&task=add-service", 400);
    await open(env, "&task=configure-client&person=wang", 400);
  });
});

describe("one account", () => {
  it("leads with what is wrong and the next action above tabs that each hold one task region", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang");
    const head = doc.querySelector(".page-head")!;
    // The account is the page's one heading; the shell adds no view title above the crumb.
    expect([...doc.querySelectorAll("h1")].map(text)).toEqual(["wang@example.test"]);
    expect(text(head.querySelector(".identity"))).toMatch(/^成员，2026-11-03 加入/);
    expect(text(doc.querySelector('[data-denied-today="17"][data-tone="warn"]'))).toBe("今天至少 17 次请求被拒：Codex 额度用完。");
    // Refusals for want of allowance make raising it the first action.
    const actions = [...head.querySelectorAll<HTMLElement>(".page-actions > a")].map(action => [text(action), action.dataset.variant]);
    expect(actions).toEqual([["创建密钥", "outline"], ["调整 Codex 额度", "default"]]);
    expect(href(head.querySelector('.page-actions > a[data-variant="default"]')).hash).toBe("#credit-codex");
    // The rarely used actions are in the menu, disabling the account last.
    expect([...head.querySelectorAll("[popover] > a, [popover] > form")].map(item => item.getAttribute("data-action") ?? href(item).searchParams.get("task"))).toEqual(["change-email", "user-status"]);
    expect(doc.querySelector("details#credit-codex")).not.toBeNull();
    expect(head.querySelector<HTMLElement>('[data-action="user-status"]')?.dataset.nextStatus).toBe("disabled");

    // Each tab is an address; the default one, allowances, is not written in it.
    const tabs = [...doc.querySelectorAll<HTMLElement>("[data-page-tab]")];
    expect(tabs.map(tab => [tab.dataset.pageTab, href(tab).search])).toEqual([
      ["credits", "?view=people&person=wang"], ["keys", "?view=people&person=wang&section=keys"], ["access", "?view=people&person=wang&section=access"],
      ["timeline", "?view=people&person=wang&section=timeline"]]);
    expect(doc.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("credits");
    expect(text(doc.querySelector('[data-page-tab="keys"] .quiet'))).toBe("1");

    const codex = doc.querySelector('[data-credit-allowances] [data-credit-surface="codex"]')!;
    expect(text(codex.querySelector('[data-access-client="codex"]'))).toBe("Team Codex");
    expect(text(codex.querySelector('[data-refusals-today] [data-tone="warn"]'))).toBe("至少 17 次，额度用完");
    // A refusal does not hide the requests that were admitted, and their number leads to them.
    expect(Object.fromEntries(href(codex.querySelector("[data-requests-today='1'] a")).searchParams)).toMatchObject({ view: "requests", audit_user: "wang", audit_from: "2026-12-21", audit_to: "2026-12-21" });
    expect(href(doc.querySelector("[data-credit-allowances] .sheet-foot a")).searchParams.get("audit_user")).toBe("wang");
    expect(doc.querySelector('#credit-policy-wang-codex-editor form[data-action="credit-set"]')?.getAttribute("action")).toBe("/admin/ui/users/wang/credits/codex");
    // Only the open tab's region is on the page.
    expect(doc.querySelector("[data-advanced-keys]")).toBeNull();
    expect(doc.querySelector("[aria-labelledby='object-timeline']")).toBeNull();

    const keys = await open(env, "&person=wang&section=keys");
    expect([...keys.querySelectorAll("[data-advanced-keys] [data-key-id]")].map(key => key.getAttribute("data-key-id"))).toEqual(["k-wang"]);
    expect(keys.querySelector("[data-credit-allowances]")).toBeNull();
    const access = await open(env, "&person=wang&section=access");
    expect(access.querySelector("[data-permissions]")).not.toBeNull();
    expect(access.querySelector("[data-service-manager]")).toBeNull();

    // The timeline is this account's own: another account's change is not in it.
    const timeline = (await open(env, "&person=wang&section=timeline")).querySelector("[aria-labelledby='object-timeline']")!;
    expect(text(timeline)).toContain("50");
    expect(text(timeline)).not.toContain("70");
    expect(Object.fromEntries(href(timeline.querySelector(".sheet-foot a")).searchParams)).toEqual({ view: "timeline", subject: "user:wang", window: "30d" });
  });

  it("keeps today's refusals as a plain fact once the allowance is raised", async () => {
    const { db, env } = setup();
    setAllowance(db, 100, { user_id: "wang", surface_grant: "surface:codex" });
    const doc = await open(env, "&person=wang");
    expect(doc.querySelector<HTMLElement>("[data-denied-today]")?.dataset).toMatchObject({ deniedToday: "17" });
    expect(doc.querySelector("[data-denied-today]")?.hasAttribute("data-tone")).toBe(false);
    expect(doc.querySelector("[data-refusals-today] [data-tone=warn]")).toBeNull();
    expect([...doc.querySelectorAll(".page-actions > a")].map(text)).toEqual(["创建密钥"]);
  });

  it("rejects a tab that is not the account's, and a key search outside its keys tab", async () => {
    const { env } = setup();
    await open(env, "&person=wang&section=usage", 400);
    await open(env, "&person=wang&section=identity", 400);
    await open(env, "&section=keys", 400);
    await open(env, "&person=wang&key=k-wang&section=keys", 400);
    await open(env, "&person=wang&key_q=Laptop", 400);
    await open(env, "&person=wang&task=give-access", 400);
  });

  it("scopes today's figures to the account in SQL", async () => {
    const { env } = setup();
    const li = await open(env, "&person=li");
    expect(text(li.querySelector('[data-credit-surface="codex"] [data-requests-today]'))).toBe("2 其中 1 次失败");
    expect(li.querySelector("[data-denied-today]")).toBeNull();
    expect([...li.querySelectorAll(".page-actions > a")].map(text)).toEqual(["创建密钥"]);
    const zhao = await open(env, "&person=zhao");
    expect(zhao.querySelector('[data-credit-surface="codex"] [data-requests-today]')?.getAttribute("data-requests-today")).toBe("0");
  });

  it("shows a service account's manager and the services a member manages", async () => {
    const { env } = setup();
    const service = await open(env, "&person=build&section=access");
    expect(href(service.querySelector('.identity [data-owner-status="active"] a')).searchParams.get("person")).toBe("li");
    const manager = service.querySelector("[data-service-manager]")!;
    const owner = manager.querySelector('form[action="/admin/ui/services/build/owner"]')!;
    expect(owner.querySelector('select[name="owner_selection"]')).not.toBeNull();
    // A change of manager returns to the tab that shows it.
    expect(owner.querySelector('input[name="return"]')?.getAttribute("value")).toBe("/admin?view=people&person=build&section=access");
    const managed = await open(env, "&person=li&section=access");
    expect(text(managed.querySelector("[data-assigned-service-impact] [data-service-id=build] a"))).toBe("Nightly build");
  });

  it("opens the key creation task on the keys tab and closes it back to that tab", async () => {
    const { env } = setup();
    const account = await open(env, "&person=wang");
    expect(Object.fromEntries(href(account.querySelector('.page-actions a[href*="task=give-access"]')).searchParams)).toEqual({ view: "people", person: "wang", section: "keys", task: "give-access" });
    const doc = await open(env, "&person=wang&section=keys&task=give-access");
    const task = doc.querySelector("#give-access")!;
    expect(task.querySelector('form[action="/admin/ui/keys"] input[name="user_id"]')?.getAttribute("value")).toBe("wang");
    expect(href(task.querySelector(".person-form-actions a")).search).toBe("?view=people&person=wang&section=keys");
    expect(doc.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("keys");
    expect(doc.querySelector('.page-actions a[href*="task=give-access"]')).toBeNull();
  });

  it("puts each key of a managed service beside its own end", async () => {
    const { db, env } = setup();
    seedKey(db, { id: "k-ci", user_id: "build", name: "CI", expires_at: "2026-12-26T00:00:00.000Z", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k-nightly", user_id: "build", name: "Nightly", expires_at: "2027-06-01T00:00:00.000Z", bindings: { "surface:codex": "team" } });
    const service = (await open(env, "&person=li&section=access")).querySelector("[data-service-id=build]")!;
    const ends = Object.fromEntries([...service.querySelectorAll("a[href*='key=']")].map(key => [href(key).searchParams.get("key"), text(key.closest("p"))]));
    expect(ends["k-ci"]).toContain("2026-12-26");
    expect(ends["k-nightly"]).toContain("2027-06-01");
    expect(ends["k-ci"]).not.toContain("2027-06-01");
  });

  it("states a missing xAI permission once, and as a plain fact once it is granted", async () => {
    const { db, env } = setup();
    setAllowance(db, 20);
    seedCredential(db, { id: "shared-xai", label: "Shared xAI", capability_source: "grok" });
    db.sqlite.exec("INSERT OR REPLACE INTO xai_connection_access (user_id, credential_id, updated_at, granted, revision) VALUES ('li', 'shared-xai', '2026-12-20T08:00:00.000Z', 1, 1)");
    seedKey(db, { id: "k-xai", user_id: "li", bindings: { "surface:xai": "shared-xai" } });
    db.sqlite.exec(`UPDATE xai_connection_access SET granted = 0, revision = 2 WHERE user_id = 'li' AND credential_id = 'shared-xai';
      INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
      VALUES ('2026-12-21', 'k-xai', 'li', 'surface:xai', 'shared-xai', 'xai_access_denied', 3, '2026-12-21T08:12:00.000Z', '2026-12-21T11:00:00.000Z')`);
    const tones = async () => [...(await open(env, "&person=li")).querySelectorAll('[data-credit-surface="xai"] [data-refusals-today] [data-tone]')].map(word => word.getAttribute("data-tone"));
    expect(await tones()).toEqual(["warn"]);
    db.sqlite.exec("UPDATE xai_connection_access SET granted = 1, revision = 3 WHERE user_id = 'li' AND credential_id = 'shared-xai'");
    expect(await tones()).toEqual(["no"]);
  });

  it("reports a missing account without another account's controls", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=nobody");
    expect(doc.querySelector("[data-person-missing]")).not.toBeNull();
    expect(doc.querySelector("main [data-action], main form[method=post]")).toBeNull();
  });

  it("opens an account's own tasks over the tab they were opened from, and none that the account cannot have", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang&section=keys&task=change-email");
    const form = doc.querySelector('form[action="/admin/ui/users/wang/email"]')!;
    expect(form.querySelector('input[name="return"]')?.getAttribute("value")).toBe("/admin?view=people&person=wang&section=keys");
    expect(form.querySelector('input[name="email"]')?.hasAttribute("autofocus")).toBe(true);
    expect(doc.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("keys");
    expect((await open(env, "&person=build&task=rename-service")).querySelector('form[action="/admin/ui/services/build/name"] input[name="display_name"]')?.getAttribute("value")).toBe("Nightly build");
    expect((await open(env, "&person=build&task=change-email")).querySelector('form[action$="/email"]')).toBeNull();
    expect((await open(env, "&person=wang&task=rename-service")).querySelector('form[action$="/name"]')).toBeNull();
    await open(env, "&task=change-email", 400);
  });

  it("offers an xAI permission only where the connection could serve it, and names each failed read", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "x-ok", label: "Shared xAI", capability_source: "grok" });
    seedCredential(db, { id: "x-broken", label: "Broken xAI", capability_source: "grok" });
    db.sqlite.prepare("UPDATE credentials SET status = 'reauth_required' WHERE id = 'x-broken'").run();
    const doc = await open(env, "&person=wang&section=access");
    expect(doc.querySelector('[data-xai-connection="x-ok"] form input[name="action"]')?.getAttribute("value")).toBe("grant");
    expect(doc.querySelector('[data-xai-connection="x-broken"] form')).toBeNull();
    expect(doc.querySelector('[data-xai-connection="x-broken"] [data-connection-state]')?.getAttribute("data-connection-state")).toBe("reauth_required");
    db.sqlite.exec("DROP TABLE xai_connection_access");
    const unread = await open(env, "&person=wang&section=access");
    expect(unread.querySelector('[data-permissions] [role="alert"][data-read-state="unknown"] a')?.getAttribute("href")).toBe("/admin?view=people&person=wang&section=access");
    expect(unread.querySelector("[data-permissions] [data-empty]")).toBeNull();
  });
});

describe("one key", () => {
  it("shows its end, actions, the connection each service uses and its own timeline", async () => {
    const { db, env } = setup();
    setAllowance(db, 20, { user_id: "wang", surface_grant: "surface:codex" });
    seedCreditUsage(db, { user_id: "wang", surface_grant: "surface:codex", period_start: "2026-12-01", consumed_credits: 20 });
    const doc = await open(env, "&person=wang&key=k-wang");
    const head = doc.querySelector('[data-key-detail="k-wang"][data-key-state="active"] .page-head')!;
    expect([...doc.querySelectorAll(".crumb a")].map(text)).toEqual(["成员与服务", "wang@example.test"]);
    expect(text(head.querySelector("h1"))).toBe("Laptop");
    expect(text(head.querySelector(".identity code"))).toBe("display_wang");
    // Raising the used-up allowance comes before replacing a key that works.
    expect([...head.querySelectorAll<HTMLElement>(".page-actions > a")].map(action => action.dataset.variant)).toEqual(["outline", "default"]);
    expect(href(head.querySelector('.page-actions > a[data-variant="default"]')).hash).toBe("#credit-codex");
    expect(Object.fromEntries(href(head.querySelector('[popover] a')).searchParams)).toMatchObject({ key: "k-wang", task: "configure-held-key" });
    expect(Object.fromEntries(href(head.querySelector('a[href*="task=configure-client"]')).searchParams)).toEqual({ view: "people", person: "wang", key: "k-wang", task: "configure-client" });
    expect(head.querySelector('form[data-action="revoke-key"]')?.getAttribute("action")).toBe("/admin/ui/keys/k-wang/revoke");
    const codex = doc.querySelector('[data-key-binding="codex"]')!;
    expect(codex.getAttribute("data-credential-id")).toBe("team");
    expect(text(codex.querySelector("[data-connection-state]"))).toBe("Team Codex");
    expect(codex.querySelector('form[data-action="credential-binding-set"]')?.getAttribute("action")).toBe("/admin/ui/keys/k-wang/credential-bindings/codex");
    expect(Object.fromEntries(href(doc.querySelector("[aria-labelledby='object-timeline'] .sheet-head a")).searchParams)).toMatchObject({ subject: "api_key:k-wang" });
    expect(href(doc.querySelector(".crumb a[href*='person=wang']")).search).toBe("?view=people&person=wang");
  });

  it("tells an administrator the state of a shared connection, and never that of a member's personal one", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "own", kind: "personal", label: "Private subscription" });
    seedPersonalConnection(db, { credential_id: "own", owner_user_id: "li" });
    seedKey(db, { id: "k-own", user_id: "li", bindings: { "surface:codex": "own" } });
    db.sqlite.exec("UPDATE credentials SET status = 'reauth_required' WHERE id IN ('team', 'own')");
    const account = await open(env, "&person=li");
    const key = await open(env, "&person=li&key=k-own");
    const shared = await open(env, "&person=li&key=k-li");
    expect(shared.querySelector("[data-connection-state]")?.getAttribute("data-connection-state")).toBe("reauth_required");
    expect(text(shared.querySelector('[data-key-binding="codex"] [data-tone="bad"]'))).toBe("需要重新连接");
    // The page already knows a replacement would be refused, so it says why instead of offering one.
    expect(shared.querySelector('a[href*="task=configure-client"]')).toBeNull();
    // The account uses both connections; only the shared one has a state here.
    expect([...account.querySelectorAll('[data-credit-surface="codex"] [data-refusals-today] [data-tone="bad"]')].map(text)).toEqual(["Team Codex 需要重新连接"]);
    expect(text(account.querySelector('[data-access-client="codex"]'))).toContain("个人连接");
    expect(key.querySelector("[data-connection-state]")).toBeNull();
    for (const doc of [account, key]) expect(doc.documentElement.outerHTML).not.toContain("Private subscription");
  });

  it("still reports a connection that does not serve when today's figures cannot be read", async () => {
    const { db, env } = setup();
    db.sqlite.exec("UPDATE credentials SET status = 'reauth_required' WHERE id = 'team'; DROP TABLE admission_denials");
    const doc = await open(env, "&person=wang&key=k-wang");
    expect(doc.querySelector('[role="alert"][data-read-state="unknown"] a')).not.toBeNull();
    expect(text(doc.querySelector('[data-key-binding="codex"] [data-tone="bad"]'))).toBe("需要重新连接");
  });

  it("leaves what refused a revoked key or a disabled account as plain facts", async () => {
    const { db, env } = setup();
    const tones = async (search: string) => [...(await open(env, search)).querySelectorAll("[data-key-binding] [data-tone], [data-refusals-today] [data-tone]")].map(word => word.getAttribute("data-tone"));
    expect(await tones("&person=wang&key=k-wang")).toEqual(["warn"]);
    db.sqlite.exec("UPDATE users SET status = 'disabled' WHERE id = 'wang'");
    expect(await tones("&person=wang")).toEqual(["no"]);
    expect(await tones("&person=wang&key=k-wang")).toEqual(["no"]);
    db.sqlite.exec("UPDATE users SET status = 'active' WHERE id = 'wang'; UPDATE api_keys SET revoked_at = '2026-12-21T11:01:00.000Z' WHERE id = 'k-wang'");
    expect(await tones("&person=wang&key=k-wang")).toEqual(["no"]);
  });

  it("configures a client from the key page and closes back to it", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang&key=k-wang&task=configure-client");
    expect(doc.querySelector("title")?.textContent).toContain("配置客户端");
    expect(doc.querySelector('[data-setup-selected-key="k-wang"]')).not.toBeNull();
    expect(href(doc.querySelector(".crumb [data-task-close]")).search).toBe("?view=people&person=wang&key=k-wang");
    // The task is the page: the key's services, actions and timeline are one step back.
    expect(doc.querySelector("[data-key-binding], .page-actions, [aria-labelledby='object-timeline']")).toBeNull();
    const mode = async (task: string) => {
      const page = await open(env, `&person=wang&key=k-wang&task=${task}`);
      return [page.querySelector(".tabs [aria-current]")?.getAttribute("data-page-tab"), page.querySelector<HTMLElement>("[data-configuration-mode]")?.dataset.configurationMode];
    };
    expect([await mode("configure-client"), await mode("configure-held-key")]).toEqual([["configure-client", "replace"], ["configure-held-key", "held"]]);
  });

  it("never shows another account's key under this account", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang&key=k-li");
    expect(doc.querySelector("[data-key-missing]")).not.toBeNull();
    expect(doc.querySelector("[data-key-detail]")).toBeNull();
    expect(doc.querySelector('form[data-action="revoke-key"]')).toBeNull();
  });
});
