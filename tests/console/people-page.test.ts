import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedPersonalConnection, seedUser, setAllowance } from "../support/rows";

// Members and services as an administrator reads them: the account list ordered by today's refusals,
// the organization default allowance beside it, one account's state above its tabs (allowance, keys,
// permissions, identity, timeline),
// and one key's connections with its client configuration task.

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
  it("orders accounts by today's refusals, then today's requests, and names each with its state and manager", async () => {
    const { env } = setup();
    const doc = await open(env, "");
    expect(rows(doc).slice(0, 3)).toEqual(["wang", "li", "build"]);
    const wang = doc.querySelector('tr[data-user-id="wang"]');
    expect(text(wang?.querySelector('[data-label="今天被拒"]'))).toBe("至少 17 次 · 额度用完");
    expect(text(wang?.querySelector('[data-label="今天的请求"]'))).toBe("1 次");
    expect(text(doc.querySelector('tr[data-user-id="li"] [data-label="今天的请求"]'))).toBe("2 次，1 次失败");
    // Yesterday's request does not count as today's.
    expect(text(doc.querySelector('tr[data-user-id="zhao"] [data-label="今天的请求"]'))).toBe("0");
    expect(text(doc.querySelector('tr[data-user-id="build"] [data-owner-state]'))).toBe("服务账号 · 管理人 li@example.test");
    expect(href(doc.querySelector('tr[data-user-id="wang"] a')).search).toBe("?view=people&person=wang");
  });

  it("counts each kind on its chip and filters to the accounts refused today", async () => {
    const { env } = setup();
    const doc = await open(env, "");
    const chips = Object.fromEntries([...doc.querySelectorAll(".chip-group a")].map(chip => [chip.firstChild?.textContent, chip.querySelector("b")?.textContent]));
    expect(chips).toEqual({ 全部: "5", 成员: "3", 管理员: "1", 服务账号: "1", 今天被拒: "1", 没有有效密钥: "3", 已停用: "0" });
    const denied = await open(env, "&kind=denied");
    expect(rows(denied)).toEqual(["wang"]);
    expect(denied.querySelector('.chip-group [aria-current="true"]')?.firstChild?.textContent).toBe("今天被拒");
    expect(rows(await open(env, "&kind=service"))).toEqual(["build"]);
    expect(text(denied.querySelector(".people-head [data-page-tab][aria-current=page]"))).toBe("账号");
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
    expect(keyless.querySelector('.chip-group [aria-current="true"] b')?.textContent).toBe("4");
  });

  it("edits the organization default allowance on its own tab with each service's reach", async () => {
    const { db, env } = setup();
    db.sqlite.prepare("INSERT INTO user_surface_credit_policies (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at) VALUES ('li', 'surface:codex', 'limited', 70, ?, ?)").run(NOW.toISOString(), NOW.toISOString());
    const doc = await open(env, "&tab=defaults");
    expect(text(doc.querySelector(".people-head [data-page-tab][aria-current=page]"))).toBe("组织默认额度");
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
    await open(env, "&task=configure-client&person=wang", 400);
  });
});

describe("one account", () => {
  it("leads with state and the next action above tabs that each hold one task region", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang");
    const head = doc.querySelector(".object-head")!;
    // The account is the page's one heading; the shell adds no view title above the crumb.
    expect([...doc.querySelectorAll("h1")].map(text)).toEqual(["wang@example.test"]);
    expect(text(head.querySelector("h1"))).toBe("wang@example.test");
    expect(text(head.querySelector(".object-meta"))).toMatch(/^成员账号 · 自 \d{4}-\d{2}-\d{2} 加入$/);
    expect(text(head.querySelector("[data-denied-today]"))).toBe("需要留意：今天至少 17 次请求被拒：Codex 额度用完。");
    // Refusals for want of allowance make raising it the first action.
    const actions = [...head.querySelectorAll(".object-actions > a, .object-actions [type=submit]")].map(text);
    expect(actions).toEqual(["调整 Codex 额度", "创建密钥", "停用账号"]);
    expect(href(head.querySelector(".object-actions a")).hash).toBe("#credit-codex");
    expect(doc.querySelector("details#credit-codex")).not.toBeNull();
    expect(head.querySelector<HTMLElement>('[data-action="user-status"]')?.dataset.nextStatus).toBe("disabled");

    // Each tab is an address; the default one, allowances, is not written in it.
    const tabs = [...doc.querySelectorAll<HTMLElement>("[data-page-tab]")];
    expect(tabs.map(tab => [tab.dataset.pageTab, href(tab).search])).toEqual([
      ["credits", "?view=people&person=wang"], ["keys", "?view=people&person=wang&section=keys"], ["access", "?view=people&person=wang&section=access"],
      ["identity", "?view=people&person=wang&section=identity"], ["timeline", "?view=people&person=wang&section=timeline"]]);
    expect(doc.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("credits");
    expect(text(doc.querySelector('[data-page-tab="keys"] .page-tab-count'))).toBe("1");

    const codex = doc.querySelector('[data-credit-allowances] [data-credit-surface="codex"]')!;
    expect(text(codex.querySelector('[data-label="连接"]'))).toBe("Team Codex");
    expect(text(codex.querySelector('[data-label="今天"]'))).toBe("至少 17 次被拒 · 额度用完");
    expect(doc.querySelector('#credit-policy-wang-codex-editor form[data-action="credit-set"]')?.getAttribute("action")).toBe("/admin/ui/users/wang/credits/codex");
    // Only the open tab's region is on the page.
    expect(doc.querySelector("[data-advanced-keys]")).toBeNull();
    expect(doc.querySelector(".object-timeline")).toBeNull();

    const keys = await open(env, "&person=wang&section=keys");
    expect([...keys.querySelectorAll("[data-advanced-keys] [data-key-id]")].map(key => key.getAttribute("data-key-id"))).toEqual(["k-wang"]);
    expect(keys.querySelector("[data-credit-allowances]")).toBeNull();
    const access = await open(env, "&person=wang&section=access");
    expect(access.querySelector("#xai-access-title")).not.toBeNull();
    expect(access.querySelector("[data-tool-eligibility]")).not.toBeNull();
    expect(access.querySelector("[data-service-manager]")).toBeNull();

    // The timeline is this account's own: another account's change is not in it.
    const timeline = (await open(env, "&person=wang&section=timeline")).querySelector(".object-timeline")!;
    expect(text(timeline)).toContain("50");
    expect(text(timeline)).not.toContain("70");
    expect(Object.fromEntries(href(timeline.querySelector(".sheet-foot a")).searchParams)).toEqual({ view: "timeline", subject: "user:wang", window: "30d" });
    expect(text((await open(env, "&person=wang&section=identity")).querySelector("#identity-title")?.closest("section")?.querySelector(".fact-list"))).toContain("最近请求");
  });

  it("keeps today's refusals as a plain fact once the allowance is raised", async () => {
    const { db, env } = setup();
    setAllowance(db, 100, { user_id: "wang", surface_grant: "surface:codex" });
    const head = (await open(env, "&person=wang")).querySelector(".object-head")!;
    expect(head.querySelector<HTMLElement>("[data-denied-today]")?.dataset).toMatchObject({ deniedToday: "17" });
    expect(head.querySelector("[data-denied-today]")?.hasAttribute("data-tone")).toBe(false);
    expect([...head.querySelectorAll(".object-actions > a")].map(text)).toEqual(["创建密钥"]);
  });

  it("rejects a tab that is not the account's, and a key search outside its keys tab", async () => {
    const { env } = setup();
    await open(env, "&person=wang&section=usage", 400);
    await open(env, "&section=keys", 400);
    await open(env, "&person=wang&key=k-wang&section=keys", 400);
    await open(env, "&person=wang&key_q=Laptop", 400);
    await open(env, "&person=wang&task=give-access", 400);
  });

  it("scopes today's figures to the account in SQL", async () => {
    const { env } = setup();
    const li = await open(env, "&person=li");
    expect(text(li.querySelector('[data-credit-allowances] [data-credit-surface="codex"] [data-label="今天"]'))).toBe("2 次请求，1 次失败");
    expect(li.querySelector("[data-denied-today]")).toBeNull();
    expect([...li.querySelectorAll(".object-head .object-actions > a, .object-head .object-actions [type=submit]")].map(text)).toEqual(["创建密钥", "停用账号"]);
    const zhao = await open(env, "&person=zhao");
    expect(text(zhao.querySelector('[data-credit-allowances] [data-credit-surface="codex"] [data-label="今天"]'))).toBe("尚无请求");
  });

  it("shows a service account's manager and the services a member manages", async () => {
    const { env } = setup();
    const service = await open(env, "&person=build&section=access");
    expect(text(service.querySelector(".object-head .object-meta"))).toMatch(/^服务账号 · /);
    const manager = service.querySelector("[data-service-manager]")!;
    expect(text(manager.querySelector("[data-owner-status]"))).toBe("li@example.test");
    const owner = manager.querySelector('form[action="/admin/ui/services/build/owner"]')!;
    expect(owner.querySelector('select[name="owner_selection"]')).not.toBeNull();
    // A change of manager returns to the tab that shows it.
    expect(owner.querySelector('input[name="return"]')?.getAttribute("value")).toBe("/admin?view=people&person=build&section=access");
    expect(service.querySelector("[data-tool-eligibility]")).toBeNull();
    const managed = await open(env, "&person=li&section=access");
    expect(text(managed.querySelector("[data-assigned-service-impact] [data-service-id=build] a"))).toBe("Nightly build");
  });

  it("opens the key creation task on the keys tab and closes it back to that tab", async () => {
    const { env } = setup();
    const account = await open(env, "&person=wang");
    expect(Object.fromEntries(href(account.querySelector('.object-actions a[href*="task=give-access"]')).searchParams)).toEqual({ view: "people", person: "wang", section: "keys", task: "give-access" });
    const doc = await open(env, "&person=wang&section=keys&task=give-access");
    const task = doc.querySelector("#give-access")!;
    expect(task.querySelector('form[action="/admin/ui/keys"] input[name="user_id"]')?.getAttribute("value")).toBe("wang");
    expect(href(task.querySelector(".person-form-actions a")).search).toBe("?view=people&person=wang&section=keys");
    expect(doc.querySelector('[data-page-tab][aria-current="page"]')?.getAttribute("data-page-tab")).toBe("keys");
    expect(doc.querySelector('.object-actions a[href*="task=give-access"]')).toBeNull();
  });

  it("reports a missing account without another account's controls", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=nobody");
    expect(doc.querySelector("[data-person-missing]")).not.toBeNull();
    expect(doc.querySelector("main [data-action], main form[method=post]")).toBeNull();
  });
});

describe("one key", () => {
  it("shows its state, actions, the connection each service uses and its own timeline", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang&key=k-wang");
    const head = doc.querySelector('[data-key-detail="k-wang"] .object-head')!;
    expect([...doc.querySelectorAll(".object-crumb a")].map(text)).toEqual(["成员与服务", "wang@example.test"]);
    expect(text(head.querySelector("h1"))).toBe("Laptop");
    expect(text(head.querySelector(".object-meta"))).toMatch(/^密钥 · \S+$/);
    expect(head.querySelector<HTMLElement>(".key-state")?.dataset.keyState).toBe("active");
    expect(Object.fromEntries(href(head.querySelector('a[href*="task=configure-client"]')).searchParams)).toEqual({ view: "people", person: "wang", key: "k-wang", task: "configure-client" });
    expect(head.querySelector('form[data-action="revoke-key"]')?.getAttribute("action")).toBe("/admin/ui/keys/k-wang/revoke");
    const codex = doc.querySelector('[data-key-binding="codex"]')!;
    expect(codex.getAttribute("data-credential-id")).toBe("team");
    expect(text(codex.querySelector(".key-binding-connection"))).toBe("Team Codex");
    expect(codex.querySelector('form[data-action="credential-binding-set"]')?.getAttribute("action")).toBe("/admin/ui/keys/k-wang/credential-bindings/codex");
    expect(Object.fromEntries(href(doc.querySelector(".object-timeline .sheet-foot a")).searchParams)).toMatchObject({ subject: "api_key:k-wang" });
    expect(href(doc.querySelector(".object-crumb a[href*='person=wang']")).search).toBe("?view=people&person=wang");
  });

  it("tells an administrator the state of a shared connection, and never that of a member's personal one", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "own", kind: "personal", label: "Private subscription" });
    seedPersonalConnection(db, { credential_id: "own", owner_user_id: "li" });
    seedKey(db, { id: "k-own", user_id: "li", bindings: { "surface:codex": "own" } });
    db.sqlite.exec("UPDATE credentials SET status = 'reauth_required' WHERE id IN ('team', 'own')");
    const account = await open(env, "&person=li");
    const key = await open(env, "&person=li&key=k-own");
    expect(text((await open(env, "&person=li&key=k-li")).querySelector("[data-connection-state]"))).toBe("需要重新连接");
    // The account uses both connections; only the shared one has a state here.
    expect([...account.querySelectorAll('[data-access-client="codex"] [data-connection-issue]')].map(text)).toEqual(["需要重新连接"]);
    expect(text(account.querySelector('[data-access-client="codex"]'))).toContain("个人连接");
    expect(key.querySelector("[data-connection-state]")).toBeNull();
    for (const doc of [account, key]) expect(doc.documentElement.outerHTML).not.toContain("Private subscription");
  });

  it("configures a client from the key page and closes back to it", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang&key=k-wang&task=configure-client");
    expect(doc.querySelector("title")?.textContent).toContain("配置客户端");
    const workbench = doc.querySelector(".key-configure")!;
    expect(workbench).not.toBeNull();
    expect(workbench.querySelector('[data-setup-selected-key="k-wang"]')).not.toBeNull();
    expect(doc.querySelector('.object-actions a[href*="task=configure-client"]')).toBeNull();
  });

  it("never shows another account's key under this account", async () => {
    const { env } = setup();
    const doc = await open(env, "&person=wang&key=k-li");
    expect(doc.querySelector("[data-key-missing]")).not.toBeNull();
    expect(doc.querySelector("[data-key-detail]")).toBeNull();
    expect(doc.querySelector('form[data-action="revoke-key"]')).toBeNull();
  });
});
