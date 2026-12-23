import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import { seedCredential, seedCreditUsage, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { makeFixture } from "../router/fixture";
import { CREDENTIAL_COLUMNS } from "../../src/auth/credentials";

// Both providers' credentials come from one inventory read; other reads of the table stay available.
const CREDENTIAL_READ = `SELECT ${CREDENTIAL_COLUMNS} FROM credentials`;

function failCredentialInventory(db: ReturnType<typeof createTestD1>) {
  const prepare = db.binding.prepare.bind(db.binding);
  const failure = { fired: 0 };
  vi.spyOn(db.binding, "prepare").mockImplementation(sql => {
    if (!sql.includes(CREDENTIAL_READ)) return prepare(sql);
    failure.fired += 1;
    throw new Error("synthetic credential inventory failure");
  });
  return failure;
}

function inventoryFixture(populated = true) {
  const db = createTestD1({ onBind: (_sql, values) => {
    if (values.length > 100) throw new Error("D1 query exceeds the bound-parameter limit");
  } });
  onTestFinished(() => db.close());
  const instant = "2026-09-12T12:00:00.000Z";
  const person = (id: string, email: string | null = null, created = instant) => seedUser(db, {
    id, email, account_kind: email ? "human" : "service", display_name: email ? null : id, at: created
  });
  // A key's grant is its binding, so every seeded key is bound to one of these connections.
  seedCredential(db, { id: "seeded-codex", label: "Seeded Codex", at: instant });
  seedCredential(db, { id: "seeded-grok", capability_source: "grok", label: "Seeded Grok", at: instant });
  const key = (id: string, owner: string, client: string, created = instant) => {
    if (client === "xai") db.sqlite.prepare(`INSERT OR IGNORE INTO xai_connection_access (user_id,credential_id,updated_at)
      VALUES (?, 'seeded-grok', ?)`).run(owner, created);
    seedKey(db, { id, user_id: owner, key_hash: `private_hash_${id}`, at: created,
      bindings: { [`surface:${client}`]: client === "codex" ? "seeded-codex" : "seeded-grok" } });
  };
  if (populated) {
    for (let i = 0; i < 101; i++) person(`person-${String(i).padStart(3, "0")}`, `person${i}@example.test`, i ? instant : "2020-01-01T00:00:00.000Z");
    for (let i = 0; i < 201; i++) key(`key-${String(i).padStart(3, "0")}`, i ? "person-100" : "person-000", i > 1 ? "grok" : "codex", i > 1 ? instant : "2020-01-01T00:00:00.000Z");
  }
  const enableCodexSetup = () => {
    seedCredential(db, { id: "inventory-codex", label: "Inventory Codex", at: "2026-01-01" });
    // key-000 already exists; its binding moves to this connection later than the key itself.
    db.sqlite.exec(`UPDATE api_key_surface_credentials SET credential_id='inventory-codex', updated_at='2026-01-01'
      WHERE api_key_id='key-000' AND surface_grant='surface:codex'`);
    setDefaultCredential(db, "surface:codex", "inventory-codex", "2026-01-01");
    setAllowance(db, 20, { surface_grant: "surface:codex" });
  };
  const render = async (query: string) => {
    const response = await consoleResponse({
      env: makeFixture({env: {DB: db.binding, CONSOLE_HOST: "admin.example.test"}}).env,
      url: new URL(`https://admin.example.test/admin?${query}`),
      identity: { actorKind: "console", email: "operator@example.test", userId: null, role: "admin", requestId: null },
      now: new Date(instant), requestId: "inventory-check",
      loadCodexAccount: async () => { throw new Error("No credentials seeded"); }
    });
    return { status: response.status, html: await response.text() };
  };
  return { db, person, key, render, enableCodexSetup };
}

const ids = (html: string, attribute: string) => [...html.matchAll(new RegExp(`${attribute}="([^"]+)"`, "g"))].map(match => match[1]);
const hrefs = (html: string) => [...html.matchAll(/<a\b[^>]*>/g)].flatMap((match) => {
  const tag = match[0];
  if (!tag.includes("data-dashboard-link")) return [];
  const href = tag.match(/\bhref="([^"]+)"/);
  return href?.[1] ? [new URL(href[1].replaceAll("&amp;", "&"), "https://admin.example.test")] : [];
});

describe("complete dashboard inventories", () => {
  it.each([
    ["active", "2099-01-01T00:00:00.000Z", "Codex、Grok"],
    ["active", "2020-01-01T00:00:00.000Z", "—"],
    ["disabled", "2099-01-01T00:00:00.000Z", "—"]
  ] as const)("names the services a %s account with expiry %s can use now", async (status, expiry, services) => {
    const f = inventoryFixture();
    setAllowance(f.db, 20);
    f.db.sqlite.prepare("UPDATE users SET status=? WHERE id='person-100'").run(status);
    f.db.sqlite.prepare("UPDATE api_keys SET expires_at=? WHERE user_id='person-100'").run(expiry);
    const { html } = await f.render("view=people&q=person-100");
    const doc = new JSDOM(html).window.document;
    const cell = doc.querySelector('[data-user-id="person-100"] [data-label="服务"]');
    expect(cell?.textContent).toBe(services);
    expect(doc.querySelector('[data-user-id="person-100"] [data-label="状态"]')?.textContent).toBe(status === "active" ? "已启用" : "已停用");
    expect(doc.querySelectorAll('[data-slot="badge"][aria-label]')).toHaveLength(0);
  });

  it("follows each account's own allowance and xAI permission in the services it lists", async () => {
    const f = inventoryFixture();
    setAllowance(f.db, 20);
    f.key("xai-key", "person-100", "xai");
    f.db.sqlite.prepare("UPDATE api_keys SET expires_at='2099-01-01T00:00:00.000Z' WHERE user_id IN ('person-000','person-100')").run();
    const services = async (id: string) => new JSDOM((await f.render(`view=people&q=${id}`)).html).window.document
      .querySelector(`[data-user-id="${id}"] [data-label="服务"]`)?.textContent;
    const codex = { user_id: "person-100", surface_grant: "surface:codex" };
    expect(await services("person-100")).toBe("Codex、Grok、xAI API");
    // Closing one account's service leaves its other services and every other account alone.
    setAllowance(f.db, "disabled", codex);
    expect(await services("person-100")).toBe("Grok、xAI API");
    expect(await services("person-000")).toBe("Codex");
    setAllowance(f.db, 0, codex);
    expect(await services("person-100")).toBe("Grok、xAI API");
    setAllowance(f.db, "unlimited", codex);
    expect(await services("person-100")).toBe("Codex、Grok、xAI API");
    f.db.sqlite.exec("UPDATE xai_connection_access SET granted=0 WHERE user_id='person-100'");
    expect(await services("person-100")).toBe("Codex、Grok");
    setAllowance(f.db, 20, codex);
    seedCreditUsage(f.db, { ...codex, period_start: "2026-08-01", consumed_credits: 20 });
    expect(await services("person-100")).toBe("Codex、Grok");
    seedCreditUsage(f.db, { ...codex, period_start: "2026-09-01", consumed_credits: 20 });
    expect(await services("person-100")).toBe("Grok");
  });

  it("lists a service only while a live key's connection serves it", async () => {
    const f = inventoryFixture(false);
    setAllowance(f.db, 20);
    f.person("owner", "owner@example.test");
    f.key("shared-key", "owner", "codex");
    const services = async () => new JSDOM((await f.render("view=people&q=owner")).html).window.document
      .querySelector('[data-user-id="owner"] [data-label="服务"]')?.textContent;
    const shared = (change: string) => f.db.sqlite.exec(`UPDATE credentials SET ${change} WHERE id='seeded-codex'`);
    expect(await services()).toBe("Codex");
    shared("status='reauth_required'");
    expect(await services()).toBe("—");
    shared("status='active', admission_state='paused'");
    expect(await services()).toBe("—");
    // A second key on a connection that serves keeps the service, until that connection stops too.
    seedCredential(f.db, { id: "own", kind: "personal", label: "Own", at: "2026-09-12T12:00:00.000Z" });
    seedPersonalConnection(f.db, { credential_id: "own", owner_user_id: "owner" });
    seedKey(f.db, { id: "own-key", user_id: "owner", key_hash: "private_hash_own", at: "2026-09-12T12:00:00.000Z", bindings: { "surface:codex": "own" } });
    expect(await services()).toBe("Codex");
    f.db.sqlite.exec("UPDATE users SET console_session_epoch = console_session_epoch + 1 WHERE id='owner'");
    expect(await services()).toBe("—");
    shared("admission_state='enabled'");
    expect(await services()).toBe("Codex");
  });

  it("filters disjoint account categories before search and pagination and retains exact selection", async () => {
    const f = inventoryFixture();
    f.db.sqlite.exec("UPDATE users SET role='admin' WHERE id BETWEEN 'person-001' AND 'person-015'");
    f.person("build-service");
    f.db.sqlite.exec("UPDATE users SET account_kind='service', display_name='Nightly build' WHERE id='build-service'");
    const kind = (doc: Document) => doc.querySelector('.chip-group [aria-current="true"]')?.firstChild?.textContent;
    const humans = await f.render("view=people&kind=human&page=3&page_size=20");
    expect(ids(humans.html, "data-user-id")).toHaveLength(20);
    expect(ids(humans.html, "data-user-id").every(id => id > "person-015")).toBe(true);
    expect(kind(new JSDOM(humans.html).window.document)).toBe("成员");
    const admins = await f.render("view=people&kind=admin&page_size=10&page=2");
    expect(ids(admins.html, "data-user-id")).toEqual(["person-011", "person-012", "person-013", "person-014", "person-015"]);
    expect(kind(new JSDOM(admins.html).window.document)).toBe("管理员");
    // Each row opens its account's own page.
    const adminLinks = hrefs(admins.html).filter(url => url.searchParams.get("person"));
    expect(adminLinks.map(url => url.searchParams.get("person"))).toEqual(["person-011", "person-012", "person-013", "person-014", "person-015"]);
    expect(ids((await f.render("view=people&kind=admin&q=person-005")).html, "data-user-id")).toEqual(["person-005"]);
    expect(ids((await f.render("view=people&kind=human&q=person-005")).html, "data-user-id")).toEqual([]);
    expect(ids((await f.render("view=people&kind=service&q=Nightly")).html, "data-user-id")).toEqual(["build-service"]);
    const categories = new URLSearchParams("view=people&kind=everyone");
    const listed: string[] = [];
    const total = (f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get() as {n: number}).n;
    for (let page = 1; page <= Math.ceil(total/40); page++) {
      categories.set("page", String(page));
      categories.set("page_size", "40");
      const doc = new JSDOM((await f.render(categories.toString())).html).window.document;
      expect(kind(doc)).toBe("全部");
      const rows = [...doc.querySelectorAll<HTMLTableRowElement>("tr[data-user-id]")];
      listed.push(...rows.map(row => row.dataset.userId!));
    }
    expect(listed).toHaveLength(total);
    expect(new Set(listed).size).toBe(total);
    expect(listed).toEqual(expect.arrayContaining(["person-000","person-005","person-025","build-service"]));
    expect((await f.render("view=people&kind=all")).status).toBe(400);
    expect((await f.render("view=people&kind=unknown")).status).toBe(400);
    expect((await f.render("view=inbox&kind=human")).status).toBe(400);
  });

  it("keeps list, creation and person tasks readable when unrelated provider inventories fail", async () => {
    const f = inventoryFixture();
    const failure = f.db.failReads("credentials");
    for (const query of ["view=people", "view=people&task=add-person", "view=people&task=add-service", "view=people&person=person-000"]) {
      const result = await f.render(query);
      expect(result.status).toBe(200);
      expect(ids(result.html, "data-user-id")).toHaveLength(query.includes("person=") ? 0 : 20);
      expect(result.html).not.toContain("data-dashboard-unavailable");
      // Services that were not read never look like none.
      const cells = [...new JSDOM(result.html).window.document.querySelectorAll('[data-label="服务"] [data-read-state="unavailable"]')];
      expect(cells).toHaveLength(query.includes("person=") ? 0 : 20);
      if (query.includes("person=person-000")) {
        const doc = new JSDOM(result.html).window.document;
        expect(doc.querySelector('[data-action="user-status"]')).not.toBeNull();
        expect(doc.querySelectorAll('[data-credit-surface]')).toHaveLength(3);
        const keys = new JSDOM((await f.render(`${query}&section=keys`)).html).window.document;
        expect(keys.querySelector('[data-key-id="key-000"]')).not.toBeNull();
      }
    }
    expect(failure.fired).toBeGreaterThan(0);
  });

  it("shows every provider's choices as unknown when the credential inventory is unread, keeping key operations available", async () => {
    const f = inventoryFixture();
    f.db.sqlite.exec(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at)
      VALUES ('key-000','surface:grok','seeded-grok','2020-01-01','2020-01-01')`);
    const failure = failCredentialInventory(f.db);
    const result = await f.render("view=people&person=person-000&key=key-000&q=absent");
    expect(result.status).toBe(200);
    const doc = new JSDOM(result.html).window.document;
    expect(doc.querySelector('[data-key-detail="key-000"]')).not.toBeNull();
    const unknown = [...doc.querySelectorAll('[data-credential-read-state="unknown"]')];
    expect(unknown.map(fact => fact.querySelector("strong")?.textContent)).toEqual(expect.arrayContaining(["Codex", "Grok"]));
    for (const fact of unknown) {
      expect(fact.textContent).toContain("暂时无法读取");
      expect(fact.querySelector("form,select")).toBeNull();
    }
    const recovery = new URL(unknown[0]!.querySelector("a")!.getAttribute("href")!, "https://admin.example.test");
    expect(Object.fromEntries(recovery.searchParams)).toMatchObject({ view: "people", person: "person-000", key: "key-000", q: "absent" });
    expect(doc.querySelector('[data-action="credential-binding-set"]')).toBeNull();
    expect(doc.querySelector('a[href*="task=configure-client"]')).not.toBeNull();
    expect(doc.querySelector('[data-action="revoke-key"]')).not.toBeNull();
    expect(failure.fired).toBeGreaterThan(0);
  });

  it("keeps a known provider's binding confirmed like a default change", async () => {
    const f = inventoryFixture();
    seedCredential(f.db, { id: "grok-known", capability_source: "grok", label: "Known Grok", at: "2026-09-12T12:00:00.000Z" });
    f.db.sqlite.exec(`UPDATE api_key_surface_credentials SET surface_grant='surface:grok', credential_id='grok-known'
      WHERE api_key_id='key-000'`);
    const doc = new JSDOM((await f.render("view=people&person=person-000&key=key-000")).html).window.document;
    const binding = doc.querySelector('[data-action="credential-binding-set"][action*="/grok"]');
    expect(binding).not.toBeNull();
    // Rebinding moves this key's future requests to another credential, so it confirms like the default change.
    expect(binding?.getAttribute("data-confirmation")).toBeTruthy();
    expect(binding?.hasAttribute("data-confirm-credential")).toBe(true);
    expect(binding?.querySelector('[data-confirmation-fallback] input[type="checkbox"][required]')).not.toBeNull();
  });

  it("offers no service choice in the creation task while the credential inventory is unread", async () => {
    const f = inventoryFixture();
    const at = "2026-09-12T12:00:00.000Z";
    seedCredential(f.db, { id: "grok-known", capability_source: "grok", label: "Known Grok", at });
    setAllowance(f.db, 50, { surface_grant: "surface:grok" });
    const failure = failCredentialInventory(f.db);
    const result = await f.render("view=people&person=person-000&section=keys&task=give-access");
    expect(result.status).toBe(200);
    const doc = new JSDOM(result.html).window.document;
    const form = doc.querySelector('#give-access form[action="/admin/ui/keys"]')!;
    const unknown = [...form.querySelectorAll('[data-credential-read-state="unknown"]')].map(fact => fact.querySelector("strong")?.textContent);
    expect(unknown).toEqual(expect.arrayContaining(["Codex", "Grok"]));
    expect(form.querySelector('[name="clients"], [name$="_credential_id"]')).toBeNull();
    expect(form.textContent).not.toContain("Known Grok");
    expect(failure.fired).toBeGreaterThan(0);
  });

  it("preserves known key coverage while a failed quota read shows no fabricated zero or policy control", async () => {
    const f = inventoryFixture();
    const failure = f.db.failReads("user_surface_credit_policies");
    const result = await f.render("view=people&person=person-000&section=keys&task=give-access");
    expect(failure.fired).toBeGreaterThan(0);
    expect(result.status).toBe(200);
    const task = new JSDOM(result.html).window.document;
    expect(task.querySelector('[data-key-id="key-000"]')).not.toBeNull();
    const form = task.querySelector('#give-access form[action="/admin/ui/keys"]')!;
    expect(form.querySelector('button[type="submit"]:disabled')).not.toBeNull();
    const retry = form.querySelector('[data-issuance-read-state="unknown"] a')!.getAttribute("href")!;
    expect(Object.fromEntries(new URL(retry, "https://admin.example.test").searchParams)).toMatchObject({ view: "people", person: "person-000", section: "keys", task: "give-access" });
    const doc = new JSDOM((await f.render("view=people&person=person-000")).html).window.document;
    expect(doc.querySelector('[data-access-client="codex"]')?.getAttribute("data-access-state")).toBe("granted");
    const rows = [...doc.querySelectorAll('[data-credit-surface]')];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.querySelector<HTMLElement>("[data-credit-source]")?.dataset.creditSource).toBe("unread");
      expect(row.querySelector('[role="alert"]')).not.toBeNull();
      expect(row.querySelector("form,input,button")).toBeNull();
      // An unread policy shows no fabricated usage figure.
      expect(row.querySelector("[data-credit-used]")?.textContent).not.toMatch(/\d/);
    }
    expect(doc.querySelector('[data-credit-allowances] [data-action="credit-set"]')).toBeNull();
  });

  it("retains an exact service key when neighboring owner and quota reads are unavailable", async () => {
    const f = inventoryFixture(false);
    f.person("build-service");
    f.db.sqlite.exec("UPDATE users SET account_kind='service', display_name='Nightly build' WHERE id='build-service'");
    f.key("build-key", "build-service", "grok");
    const failures = [f.db.failReads("service_account_owners"), f.db.failReads("user_surface_credit_policies")];
    const result = await f.render("view=people&kind=service&person=build-service&key=build-key");
    for (const failure of failures) expect(failure.fired).toBeGreaterThan(0);
    expect(result.status).toBe(200);
    const doc = new JSDOM(result.html).window.document;
    expect(doc.querySelector('[data-key-detail="build-key"] [data-key-state="active"], [data-key-detail="build-key"][data-key-state="active"]')).not.toBeNull();
    expect(result.html).not.toContain("data-dashboard-unavailable");
  });

  it("keeps key rows read-only and opens an exact key beyond the current search and page", async () => {
    const f = inventoryFixture();
    const list = await f.render("view=people&person=person-100&section=keys&key_page=5");
    const row = new JSDOM(list.html).window.document.querySelector('[data-key-id="key-001"]')?.outerHTML;
    expect(row).toContain('aria-label="key key-001 · prefix_key-001"');
    expect(row).not.toContain("<form");
    expect(row).not.toContain("<button");
    expect(Object.fromEntries(hrefs(row!).find(url => url.searchParams.get("key") === "key-001")!.searchParams)).toEqual({ view: "people", person: "person-100", key: "key-001" });
    const detail = await f.render("view=people&person=person-100&key=key-001&q=absent");
    expect(detail.status).toBe(200);
    const doc = new JSDOM(detail.html).window.document;
    expect(doc.querySelector('[data-key-detail="key-001"]')).not.toBeNull();
    expect(doc.querySelector('a[href*="task=configure-client"]')).not.toBeNull();
    expect(detail.html).toContain('action="/admin/ui/keys/key-001/credential-bindings/codex"');
    expect(detail.html).not.toContain('data-key-id=');
    // The key page owns the key; the account's own controls stay on the account page.
    expect(doc.querySelector('[data-action="credit-set"],[data-action="user-status"]')).toBeNull();
    const parent = new URL(doc.querySelector('.object-crumb a[href*="person=person-100"]')!.getAttribute("href")!, "https://console.invalid");
    expect(Object.fromEntries(parent.searchParams)).toEqual({ view: "people", person: "person-100" });
    expect(detail.html).not.toContain("private_hash_");
  });

  it.each(["missing", "key-000"])("never substitutes controls for a missing or foreign key: %s", async key => {
    const { html } = await inventoryFixture().render(`view=people&person=person-100&key=${key}`);
    expect(new JSDOM(html).window.document.querySelector('[data-key-missing]')).not.toBeNull();
    expect(html).not.toContain('data-action="replace-key"');
    expect(html).not.toContain('data-action="credential-binding-set"');
    expect(html).not.toContain('data-action="revoke-key"');
    expect(new JSDOM(html).window.document.querySelector('[data-key-detail]')).toBeNull();
  });

  it.each(["active", "expired", "revoked", "paused"])("preserves exact-key controls and facts for %s", async state => {
    const f = inventoryFixture();
    if (state === "expired") f.db.sqlite.prepare("UPDATE api_keys SET expires_at='2026-09-12T12:00:00.000Z' WHERE id='key-000'").run();
    if (state === "revoked") f.db.sqlite.prepare("UPDATE api_keys SET revoked_at='2026-09-12T12:00:00.000Z' WHERE id='key-000'").run();
    if (state === "paused") f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='person-000'").run();
    const { html } = await f.render("view=people&person=person-000&key=key-000");
    expect(html).toContain('data-key-detail="key-000"');
    const doc = new JSDOM(html).window.document;
    // The crumb names the account; the head names the key and says it is one.
    expect([...doc.querySelectorAll('.object-crumb a')].map(link => link.textContent)).toContain('person0@example.test');
    expect(doc.querySelector('.object-head .object-meta')?.textContent).toMatch(/^密钥 · \S+$/);
    expect(html).toContain("2020-01-01 00:00 UTC");
    const keyState = doc.querySelector<HTMLElement>('.object-head .key-state');
    expect(keyState?.dataset.keyState).toBe(state);
    // A paused key here is paused because its owner was disabled above.
    expect(keyState?.dataset.ownerActive).toBe(String(state !== "paused"));
    const detail = doc.querySelector('[data-key-detail="key-000"]')!;
    expect(Boolean(detail.querySelector('a[href*="task=configure-client"]'))).toBe(state === "active" || state === "expired");
    expect(Boolean(detail.querySelector('[data-issuance-blocker="account-disabled"]'))).toBe(state === "paused");
    expect(html.includes('data-action="credential-binding-set"')).toBe(state === "active" || state === "paused");
    expect(html.includes('data-action="revoke-key"')).toBe(state !== "revoked");
  });

  // Every key read projects its bindings; only the exact key read also joins their connections.
  it.each(["api_key_surface_credentials", "credentials"])("reports unavailable when exact key data cannot be read: %s", async table => {
    const f = inventoryFixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const failure = f.db.failReads(table);
    const result = await f.render("view=people&person=person-000&key=key-000");
    expect(failure.fired).toBeGreaterThan(0);
    expect(result.status).toBe(503);
    expect(result.html).toContain("data-dashboard-unavailable");
    expect(result.html).not.toContain("data-key-missing");
    expect(result.html).not.toContain('data-action="revoke-key"');
  });

  it("traverses the whole inventory in bounded pages without duplicates at tied timestamps", async () => {
    const f = inventoryFixture();
    // 101 accounts, and person-100's 200 keys, nearly all created at the same instant.
    for (const [base, field, attribute, size, pages, total] of [
      ["view=people", "page", "data-user-id", 20, 6, 101], ["view=people&person=person-100&section=keys", "key_page", "data-key-id", 40, 5, 200]
    ] as const) {
      const all: string[] = [];
      for (let page = 1; page <= pages; page++) {
        const { status, html } = await f.render(`${base}&${field}=${page}`);
        expect(status).toBe(200);
        const visible = ids(html, attribute);
        expect(visible.length).toBeLessThanOrEqual(size);
        expect(visible.length).toBeGreaterThan(0);
        all.push(...visible as string[]);
        expect(html).not.toContain("private_hash_");
        const next = hrefs(html).find(url => url.searchParams.get(field) === String(page + 1));
        expect(Boolean(next)).toBe(page < pages);
      }
      expect(all).toHaveLength(total);
      expect(new Set(all).size).toBe(total);
    }
  });

  it("loads an older exact person and their key state independently of the visible list", async () => {
    const f = inventoryFixture();
    f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='person-000'").run();
    const { html } = await f.render("view=people&q=person-100&person=person-000");
    expect(ids(html, "data-user-id")).toEqual([]);
    expect(html).toContain('data-person-detail="person-000"');
    expect(html).toContain('data-access-client="codex" data-access-state="paused"');
    expect(html).not.toContain("data-person-missing");
    const keys = await f.render("view=people&q=person-100&person=person-000&section=keys");
    expect(new JSDOM(keys.html).window.document.querySelector('[data-key-id="key-000"] [data-key-state="paused"]')).not.toBeNull();
    const missing = await f.render("view=people&person=missing&section=keys&task=give-access");
    expect(missing.html).toContain('data-person-missing=""');
    expect(missing.html).not.toContain('name="user_id"');
  });

  it("keeps complete grant summaries apart from the keys tab's page and search", async () => {
    const f = inventoryFixture();
    const { html } = await f.render("view=people&person=person-100");
    expect(html).toContain('data-access-client="codex" data-access-state="granted"');
    expect(html).toContain('data-access-client="grok" data-access-state="granted"');
    for (const suffix of ["", "&key_page=5", "&key_q=absent"]) {
      expect(ids((await f.render(`view=people&person=person-100&section=keys${suffix}`)).html, "data-key-id").length).toBeLessThanOrEqual(40);
    }
    const last = await f.render("view=people&person=person-100&section=keys&key_page=5");
    expect(ids(last.html, "data-key-id")).toContain("key-001");
    const filtered = await f.render("view=people&person=person-100&section=keys&key_q=prefix_key-001");
    expect(ids(filtered.html, "data-key-id")).toEqual(["key-001"]);
  });

  it("preserves expiry, revocation and disabled-person meanings regardless of key filters", async () => {
    const f = inventoryFixture();
    f.key("expired", "person-098", "codex");
    f.key("live", "person-098", "grok");
    f.key("revoked", "person-098", "xai");
    f.db.sqlite.prepare("UPDATE api_keys SET expires_at=? WHERE id='expired'").run("2026-09-12T12:00:00.000Z");
    f.db.sqlite.prepare("UPDATE api_keys SET revoked_at='2026-09-12T12:00:00.000Z' WHERE id='revoked'").run();
    const { html } = await f.render("view=people&person=person-098");
    expect(html).toContain('data-access-client="codex" data-access-state="expired"');
    expect(html).toContain('data-access-client="grok" data-access-state="granted"');
    expect(html).toContain('data-access-client="xai" data-access-state="none"');
    expect((await f.render("view=people&person=person-098&section=keys&key_q=absent")).html).toContain('data-empty="filter"');
  });

  it("offers replacement only for the selected key's own clients and keeps an unreadable request record unverified", async () => {
    const f = inventoryFixture();
    f.enableCodexSetup();
    const task = "view=people&person=person-000&task=configure-client&key=key-000";
    const detail = await f.render(task);
    expect(detail.status).toBe(200);
    const doc = new JSDOM(detail.html).window.document;
    const selected = doc.querySelector('[data-setup-selected-key="key-000"]')!;
    expect(selected.querySelector('form[data-action="create-setup-package"]')?.getAttribute("action")).toBe("/admin/ui/keys/key-000/replace");
    // key-000 is granted Codex only: no other client is verified or packaged for it.
    expect([...selected.querySelectorAll("[data-client-verification]")].map(node => node.getAttribute("data-client-verification"))).toEqual(["codex"]);
    const failure = f.db.failReads("request_audit");
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const failed = await f.render(task);
    expect(failure.fired).toBeGreaterThan(0);
    expect(failed.status).toBe(200);
    const observation = new JSDOM(failed.html).window.document.querySelector('[data-setup-selected-key="key-000"] [data-client-verification="codex"]');
    expect(observation?.getAttribute("data-read-state")).toBe("unavailable");
    expect(observation?.getAttribute("data-result")).toBe("not-verified");
    expect(observation?.hasAttribute("data-recorded-at")).toBe(false);
  });

  it.each(["missing", "key-001"])("does not substitute a key to configure for a missing or foreign selection %s", async key => {
    const result = await inventoryFixture().render(`view=people&person=person-000&task=configure-client&key=${key}`);
    expect(result.status).toBe(200);
    expect(new JSDOM(result.html).window.document.querySelector('[data-key-missing]')).not.toBeNull();
    expect(result.html).not.toContain('data-action="create-setup-package"');
    expect(result.html).not.toContain('data-client-verification=');
    expect(result.html).not.toContain('data-setup-selected-key=');
  });

  it.each(["active", "paused", "expired", "revoked"])("keeps client configuration state and actions accurate for %s", async state => {
    const f = inventoryFixture();
    f.enableCodexSetup();
    if (state === "paused") f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='person-000'").run();
    if (state === "expired") f.db.sqlite.prepare("UPDATE api_keys SET expires_at='2020-01-01T00:00:00.000Z' WHERE id='key-000'").run();
    if (state === "revoked") f.db.sqlite.prepare("UPDATE api_keys SET revoked_at='2026-09-12T12:00:00.000Z' WHERE id='key-000'").run();
    const { html } = await f.render("view=people&person=person-000&task=configure-client&key=key-000");
    const doc = new JSDOM(html).window.document;
    const selected = doc.querySelector('[data-setup-selected-key="key-000"]')!;
    expect(doc.querySelector('.object-head .key-state')?.getAttribute('data-key-state')).toBe(state);
    expect(Boolean(selected.querySelector('form[action="/admin/ui/keys/key-000/replace"]'))).toBe(state === "active" || state === "expired");
    expect(Boolean(selected.querySelector('[data-issuance-blocker="account-disabled"]'))).toBe(state === "paused");
    // The selected key is the initial mode; a held key's files need scripts, so without them its choice is disabled.
    const modes = [...selected.querySelectorAll('[aria-label="配置方式"] button')];
    expect(modes.map(mode => [mode.getAttribute("aria-pressed"), mode.hasAttribute("disabled")])).toEqual([["true", true], ["false", true]]);
  });

  it("keeps the held-key configuration local, with only a non-secret client draft", async () => {
    const { html, status } = await inventoryFixture().render("view=people&person=person-000&task=configure-client&key=key-000");
    expect(status).toBe(200);
    const doc = new JSDOM(html).window.document;
    const local = doc.querySelector('[data-setup-selected-key="key-000"] form[data-local-config-sync]')!;
    // The pasted key is never submitted: the form has no server action and stays disabled until enhanced.
    expect(local.getAttribute("method")).toBeNull();
    expect(local.getAttribute("action")).toBeNull();
    expect(local.querySelector("fieldset")?.hasAttribute("disabled")).toBe(true);
    expect(local.querySelector('input[name="existing_key"]')?.getAttribute("type")).toBe("password");
    expect(Array.from(local.querySelectorAll('select[name="client"] option'), option => option.getAttribute("value"))).toEqual(["", "codex", "grok", "xai"]);
  });

  it("attributes real-task evidence to the displayed key only", async () => {
    const f = inventoryFixture();
    f.db.sqlite.prepare("INSERT INTO request_audit(id,plan_id,user_id,key_id,status,upstream_status,created_at) VALUES('proof','codex.responses','person-000','key-000','ok',200,'2026-09-12T11:00:00.000Z')").run();
    const { html } = await f.render("view=people&person=person-000&task=configure-client&key=key-000");
    expect(new JSDOM(html).window.document.querySelector<HTMLElement>('[data-client-verification="codex"]')?.dataset).toMatchObject({result: "works", recordedAt: "2026-09-12T11:00:00.000Z"});
    const other = await f.render("view=people&person=person-100&task=configure-client&key=key-001");
    expect(new JSDOM(other.html).window.document.querySelector('[data-setup-selected-key="key-001"]')).not.toBeNull();
    expect(new JSDOM(other.html).window.document.querySelector('[data-client-verification][data-recorded-at]')).toBeNull();
  });

  it("treats punctuation and non-ASCII search as literal input without HTML or SQL injection", async () => {
    const f = inventoryFixture();
    const literal = "张 %_'\"<& OR 1=1 --";
    f.person(literal, "literal@example.test");
    f.key("literal", literal, "codex");
    f.db.sqlite.prepare("UPDATE api_keys SET name=? WHERE id='literal'").run(literal);
    for (const [query, attribute] of [
      [`view=people&q=${encodeURIComponent(literal)}`, "data-user-id"],
      [`view=people&person=${encodeURIComponent(literal)}&section=keys&key_q=${encodeURIComponent(literal)}`, "data-key-id"]
    ] as const) {
      const { status, html } = await f.render(query);
      expect(status).toBe(200);
      expect(ids(html, attribute)).toHaveLength(1);
      expect(html).not.toContain(literal);
      expect(html).toContain("&lt;&amp;");
    }
    expect(ids((await f.render("view=people&q=PERSON100@EXAMPLE.TEST")).html, "data-user-id")).toEqual(["person-100"]);
    // A wildcard character matches itself, not every key.
    expect(ids((await f.render("view=people&person=person-100&section=keys&key_q=%25")).html, "data-key-id")).toEqual([]);
  });

  it("keeps list context in GET search and pagination, and returns a task to its account", async () => {
    const f = inventoryFixture();
    const { html } = await f.render("view=people&kind=human&q=person-&page=2&page_size=10");
    const searchForm = html.match(/<form class="inventory-search"[\s\S]*?<\/form>/)?.[0];
    expect(searchForm).toContain('method="get"');
    expect(searchForm).toContain('action="/admin#people-list"');
    for (const [name, value] of [["view", "people"], ["kind", "human"], ["page_size", "10"]]) {
      expect(searchForm).toContain(`name="${name}" value="${value}"`);
    }
    expect(searchForm).not.toContain('name="page"');
    const next = hrefs(html).find(url => url.searchParams.get("page") === "3");
    expect(Object.fromEntries(next!.searchParams)).toEqual({ view: "people", kind: "human", q: "person-", page: "3", page_size: "10" });
    const task = await f.render("view=people&person=person-100&section=keys&task=give-access&key_q=prefix&key_page=3");
    const keySearch = task.html.match(/<form class="inventory-search"[\s\S]*?<\/form>/)?.[0];
    expect(keySearch).toContain('action="/admin#person-detail"');
    expect(keySearch).toContain('name="section" value="keys"');
    expect(keySearch).toContain('name="task" value="give-access"');
    const cancel = new JSDOM(task.html).window.document.querySelector("#give-access .person-form-actions a")?.getAttribute("href");
    if (!cancel) throw new Error("Missing access-task cancel link");
    expect(Object.fromEntries(new URL(cancel, "https://admin.example.test").searchParams)).toEqual({ view: "people", person: "person-100", section: "keys" });
  });

  it.each([10, 20, 40])("traverses the filtered member inventory at %i per page and exposes a native size form", async pageSize => {
    const f = inventoryFixture();
    f.db.sqlite.exec("UPDATE users SET role='admin' WHERE id BETWEEN 'person-001' AND 'person-015'");
    const all: string[] = [];
    for (let page = 1; page <= Math.ceil(86 / pageSize); page++) {
      const {status, html} = await f.render(`view=people&kind=human&q=person-&page_size=${pageSize}&page=${page}`);
      expect(status).toBe(200);
      const visible = ids(html, "data-user-id");
      expect(visible.length).toBeLessThanOrEqual(pageSize);
      all.push(...visible);
      const doc = new JSDOM(html).window.document;
      const form = doc.querySelector('form.inventory-page-size');
      expect(form?.getAttribute("method")).toBe("get");
      expect(form?.querySelector('[name="page_size"] option[selected]')?.getAttribute("value")).toBe(String(pageSize));
      expect(form?.querySelector('[name="page"]')).toBeNull();
      for (const [name, value] of [["q", "person-"], ["kind", "human"]]) {
        expect(form?.querySelector(`[name="${name}"]`)?.getAttribute("value")).toBe(value);
      }
      expect(form?.querySelector('[name="range"]')).toBeNull();
      expect(hrefs(html).filter(url => url.searchParams.get("page")).every(url => url.searchParams.get("page_size") === String(pageSize))).toBe(true);
    }
    expect(all).toHaveLength(86);
    expect(new Set(all).size).toBe(86);
    expect(all.some(id => id >= "person-001" && id <= "person-015")).toBe(false);
  });

  it.each(["view=people&page_size=0", "view=people&page_size=15", "view=people&page_size=10.0", "view=people&page_size=20&page_size=40", "view=inbox&page_size=20", "view=timeline&page_size=10", "view=people&page_size="])("rejects an invalid or cross-route people page size: %s", async query => {
    expect((await inventoryFixture(false).render(query)).status).toBe(400);
  });

  it("distinguishes no matches, an empty page and an empty inventory with recovery controls", async () => {
    const f = inventoryFixture(false);
    expect((await f.render("view=people")).html).toContain('data-empty="none"');
    expect((await f.render("view=people&q=absent")).html).toContain('data-empty="filter"');
    const page = await f.render("view=people&page=2");
    expect(page.html).toContain('data-empty="page"');
    expect(page.html).toContain("上一页</a>");
    expect(page.html).not.toContain("Next ");
    f.person("lonely", "lonely@example.test");
    const keys = async (query: string) => new JSDOM((await f.render(`view=people&person=lonely&section=keys${query}`)).html).window.document.querySelector("[data-advanced-keys] [data-empty]")?.getAttribute("data-empty");
    expect(await keys("")).toBe("none");
    expect(await keys("&key_q=absent")).toBe("filter");
    expect(await keys("&key_page=2")).toBe("page");
  });

  it.each(["view=people&page=0", "view=people&page=1.5", "view=people&page=9999999999999999", "view=people&q=a&q=b", "view=inbox&q=a", "view=people&key_page=2", "view=people&key_q=a", `view=people&q=${"x".repeat(257)}`, "view=people&q=%00", "view=people&key=key-000", "view=people&person=p&key=", "view=people&person=p&task=configure-client", "view=people&task=configure-client&key=k", "view=people&person=p&key=k&task=sync-configuration", "view=setup", "view=setup&person=p&key=k", "view=people&person=p&key=k&task=give-access", "view=people&person=p&key=k&key=j", "view=people&person=p&key_q=a", "view=people&person=p&section=access&key_page=2", "view=people&person=p&task=give-access", "view=people&person=p&section=other"])("rejects invalid inventory query: %s", async query => {
    expect((await inventoryFixture(false).render(query)).status).toBe(400);
  });

  it("returns unavailable when an exact person or a key's owner cannot be read", async () => {
    for (const query of ["view=people&person=person-000", "view=people&person=person-000&key=key-000", "view=people&person=person-000&task=configure-client&key=key-000"]) {
      const f = inventoryFixture();
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      onTestFinished(() => log.mockRestore());
      const failure = f.db.failReads("users", { message: "private read failure" });
      const result = await f.render(query);
      expect(failure.fired).toBeGreaterThan(0);
      expect(result.status).toBe(503);
      expect(result.html).toContain("data-dashboard-unavailable");
      expect(result.html).not.toContain("private read failure");
      expect(result.html).not.toContain("data-empty=");
    }
  });
});
