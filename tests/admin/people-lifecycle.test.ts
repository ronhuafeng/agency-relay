import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { resolveConsolePrincipal } from "../../src/auth/principal";
import { handleRequest } from "../../src/router";
import { makeFixture, consoleCookie, type Fixture } from "../router/fixture";
import { createTestD1, type TestD1 } from "../support/sqlite-d1";
import { seedUser } from "../support/rows";

const host = "https://admin.example.test";
function form(fixture: Fixture, token: string, id: string, action: string, values: Record<string, string>): Promise<Response> {
  return handleRequest(new Request(`${host}/admin/ui/users/${encodeURIComponent(id)}/${action}`, {
    method: "POST", headers: { Cookie: `__Host-agency-console=${token}`, Origin: host, Accept: "text/html", "Sec-Fetch-Dest": "document", "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ confirm: "1", ...values })
  }), fixture.env, fixture.ctx, fixture.deps);
}

it("returns native role/email outcomes to the exact member and bounded list context", async () => {
  const fixture = makeFixture();
  seedUser(fixture.db, { id: "admin", email: "admin@example.com", role: "admin" });
  seedUser(fixture.db, { id: "target", email: "target@example.com" });
  const token = await consoleCookie(fixture, "admin@example.com");
  // Role and email are in the account's menu, on every tab; their results return to the tab they were opened from.
  const returnTo = "/admin?view=people&person=target&section=keys&q=target&page=2";
  for (const [action, input] of [["role", { role: "admin" }], ["email", { email: " Next+Work@Example.com " }]] as const) {
    const response = await form(fixture, token, "target", action, { ...input, return: returnTo });
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    const destination = new URL(doc.querySelector("main")?.getAttribute("data-dashboard-url") ?? "", host);
    expect(destination.searchParams.get("person")).toBe("target");
    expect(destination.searchParams.get("section")).toBe("keys");
    expect(destination.searchParams.has("task")).toBe(false);
    expect(destination.searchParams.get("q")).toBe("target");
    expect(destination.searchParams.get("page")).toBe("2");
    expect(doc.querySelector(`[data-mutation-flash="user_${action}"]`)).not.toBeNull();
  }
  const invalid = await form(fixture, token, "target", "email", { email: "new@other.test", return: returnTo });
  expect(invalid.status).toBe(400);
  const invalidDoc = new JSDOM(await invalid.text()).window.document;
  // A refused address stays in the task that sent it.
  expect(new URL(invalidDoc.querySelector("main")?.getAttribute("data-dashboard-url") ?? "", host).searchParams.get("task")).toBe("change-email");
  expect(invalidDoc.querySelector('form[action="/admin/ui/users/target/email"] input[name="email"]')?.getAttribute("value")).toBe("new@other.test");
  expect(invalidDoc.querySelector('form[action="/admin/ui/users/target/email"] [role=alert][data-error-code]')?.getAttribute("data-error-code")).toBe("invalid_email_domain");
  expect(fixture.db.users.get("target")?.email).toBe("next+work@example.com");
  const outside = await form(fixture, token, "target", "role", { role: "user", return: "https://evil.test/admin?view=people&person=target" });
  const outsideDoc = new JSDOM(await outside.text()).window.document;
  expect(outsideDoc.querySelector("main")?.getAttribute("data-dashboard-url")).toBe("/admin?view=people&person=target");
});

it("finishes self-demotion without loading a forbidden management page", async () => {
  const fixture = makeFixture();
  seedUser(fixture.db, { id: "admin", email: "admin@example.com", role: "admin" });
  seedUser(fixture.db, { id: "other", email: "other@example.com", role: "admin" });
  const token = await consoleCookie(fixture, "admin@example.com");
  const response = await form(fixture, token, "admin", "role", { role: "user" });
  expect(response.status).toBe(200);
  const doc = new JSDOM(await response.text()).window.document;
  expect(doc.querySelector('[data-console-terminal-result]')?.getAttribute("data-console-terminal-result")).toBe("confirmed");
  expect(doc.querySelector('[data-console-terminal-result]')?.getAttribute("data-console-next")).toBe("/admin?area=me&view=keys");
  expect(fixture.db.users.get("admin")?.role).toBe("user");
  expect(doc.querySelector('a[href="/admin?area=me&view=keys"]')).not.toBeNull();
  expect(doc.querySelector('[data-dashboard-nav]')).toBeNull();
  const rejected = await form(fixture, token, "other", "role", { role: "user" });
  expect(rejected.status).toBe(403);
  expect(new JSDOM(await rejected.text()).window.document.querySelector('[data-console-terminal-result]')?.getAttribute("data-console-terminal-result")).toBe("rejected");
  expect(fixture.db.users.get("other")?.role).toBe("admin");
});

it("ends self-email migration at reauthentication and renders login for the stale cookie", async () => {
  const fixture = makeFixture();
  seedUser(fixture.db, { id: "admin", email: "admin@example.com", role: "admin" });
  const token = await consoleCookie(fixture, "admin@example.com");
  const response = await form(fixture, token, "admin", "email", { email: "new@example.com" });
  expect(response.status).toBe(200);
  expect(response.headers.get("Set-Cookie")).toContain("Max-Age=0");
  const html = await response.text();
  const outcome = new JSDOM(html).window.document.querySelector('[data-console-terminal-result]');
  expect(outcome?.getAttribute("data-console-terminal-result")).toBe("confirmed");
  expect(outcome?.getAttribute("data-console-next")).toBe("/login");
  expect(html).not.toContain("data-dashboard-nav");
  const login = await handleRequest(new Request(`${host}/login`, { headers: { Cookie: `__Host-agency-console=${token}` } }), fixture.env, fixture.ctx, fixture.deps);
  expect(login.status).toBe(200);
  expect(login.headers.has("Location")).toBe(false);
  const rejected = await form(fixture, token, "admin", "email", { email: "again@example.com" });
  expect(rejected.status).toBe(403);
  expect(new JSDOM(await rejected.text()).window.document.querySelector('[data-console-terminal-result]')?.getAttribute("data-console-terminal-result")).toBe("rejected");
  expect(fixture.db.users.get("admin")?.email).toBe("new@example.com");
});

it("retains a confirmed mailbox change when its follow-up inventory read fails", async () => {
  // Once the change is recorded, the account page that follows cannot read the account.
  let failure: ReturnType<TestD1["failReads"]> | undefined;
  const db: TestD1 = createTestD1({ beforeRun: sql => {
    if (!failure && sql.includes("INSERT INTO control_changes")) failure = db.failReads("api_key_surface_credentials");
  } });
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const fixture = makeFixture({ env: { DB: db.binding } });
  try {
    const principal = await resolveConsolePrincipal(fixture.env, "admin@example.com", fixture.deps.now());
    const target = await resolveConsolePrincipal(fixture.env, "target@example.com", fixture.deps.now());
    db.sqlite.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(principal.id);
    const token = await createConsoleSession(fixture.env, principal, fixture.deps.now());
    const response = await form(fixture, token, target.id, "email", { email: "changed@example.com" });
    expect(failure?.fired).toBeGreaterThan(0);
    failure?.restore();
    expect(response.status).toBe(503);
    const html = await response.text();
    expect(html).toContain('data-mutation-flash="user_email"');
    expect(html).toContain("data-dashboard-unavailable");
    expect(db.sqlite.prepare("SELECT email FROM users WHERE id = ?").get(target.id)).toEqual({ email: "changed@example.com" });
  } finally { log.mockRestore(); db.close(); }
});

it("gives native human creation a known rejection when authority changes before its committing insert", async () => {
  let revoke = false;
  const db = createTestD1({ onBind: (sql, values) => {
    if (revoke && sql.startsWith("INSERT INTO users") && values[1] === "new@example.com") {
      revoke = false;
      db.sqlite.exec("UPDATE users SET role = 'user' WHERE email = 'admin@example.com'");
    }
  } });
  const fixture = makeFixture({ env: { DB: db.binding } });
  try {
    const principal = await resolveConsolePrincipal(fixture.env, "admin@example.com", fixture.deps.now());
    db.sqlite.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(principal.id);
    const token = await createConsoleSession(fixture.env, principal, fixture.deps.now());
    revoke = true;
    const response = await handleRequest(new Request(`${host}/admin/ui/users`, {
      method: "POST", headers: { Cookie: `__Host-agency-console=${token}`, Origin: host, Accept: "text/html", "Sec-Fetch-Dest": "document", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "new@example.com" })
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(403);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    const doc = new JSDOM(await response.text()).window.document;
    expect(doc.querySelector('[data-console-terminal-result]')?.getAttribute("data-console-terminal-result")).toBe("rejected");
    expect(doc.querySelector("[data-error-code]")?.getAttribute("data-error-code")).toBe("admin_required");
    expect(doc.querySelector('[data-console-terminal-result]')?.getAttribute("data-console-next")).toBe("/");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM users WHERE email = 'new@example.com'").get()).toEqual({ count: 0 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM control_changes WHERE action = 'user.create'").get()).toEqual({ count: 0 });
  } finally { db.close(); }
});
