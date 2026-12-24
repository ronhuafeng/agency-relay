import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import { handleRequest } from "../../src/router";
import { consoleCookie, createUser, makeFixture } from "../router/fixture";
import { seedCredential, seedCreditUsage, seedKey, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const origin = "https://admin.example.test";
const operator = {actorKind: "admin_secret" as const, userId: null, email: null, role: null, requestId: "setup"};

async function homeFixture(options: Parameters<typeof createTestD1>[0] = {}) {
  const db = createTestD1(options);
  onTestFinished(() => db.close());
  const fixture = makeFixture({env: {DB: db.binding}});
  const owner = await createUser(fixture, "home-owner@example.com");
  const foreign = await createUser(fixture, "foreign-home@example.com");
  const cookie = await consoleCookie(fixture, "home-owner@example.com");
  const at = fixture.deps.now().toISOString();
  seedCredential(db, {id: "home-codex", at});
  seedKey(db, {id: "home-key", user_id: owner.user.id, key_prefix: "display-home", key_hash: "invalid-home-hash", name: "Personal desk", family_id: "family:home", at, bindings: {"surface:codex": "home-codex"}});
  seedKey(db, {id: "foreign-key", user_id: foreign.user.id, key_prefix: "display-foreign", key_hash: "invalid-foreign-hash", name: "Foreign-only key", family_id: "family:foreign", at, bindings: {"surface:codex": "home-codex"}});
  setAllowance(db, 40, {user_id: owner.user.id, surface_grant: "surface:codex", at});
  seedCreditUsage(db, {user_id: owner.user.id, surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 9});
  db.sqlite.prepare(`INSERT INTO request_audit
    (id,request_id,plan_id,user_id,key_id,status,upstream_status,created_at)
    VALUES ('home-task','home-correlation','codex.responses',?,'home-key','ok',200,?)`).run(owner.user.id, at);
  const open = (path = "/admin?area=me&view=home") => handleRequest(new Request(origin + path, {
    headers: {Cookie: `__Host-agency-console=${cookie}`, Accept: "text/html"}
  }), fixture.env, fixture.ctx, fixture.deps);
  return {db, fixture, owner, foreign, open};
}

describe("independent member Home reads", () => {
  it("reads keys, allowance and refusals of the current member only", async () => {
    const {db, fixture, foreign, open} = await homeFixture();
    const at = fixture.deps.now().toISOString();
    db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES (?, 'foreign-key', ?, 'surface:codex', 'home-codex', 'surface_credit_exhausted', 7, ?, ?)`).run(at.slice(0, 10), foreign.user.id, at, at);
    setAllowance(db, 3, {user_id: foreign.user.id, surface_grant: "surface:codex", at});
    seedCreditUsage(db, {user_id: foreign.user.id, surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 3});
    const response = await open();
    expect(response.status).toBe(200);
    const html = await response.text();
    const main = new JSDOM(html).window.document.querySelector("main")!;
    expect(main.querySelector('a[href="/admin?area=me&view=keys&key=home-key"]')?.textContent).toBe("Personal desk");
    expect(main.querySelector('[data-surface="codex"]')?.textContent).toContain("9 / 40");
    expect(main.querySelector('[data-attention]')).toBeNull();
    expect(html).not.toContain("Foreign-only key");
    expect(html).not.toContain("foreign-key");
  });
  it("keeps known personal keys, quota and task results when the delegated inventory SQL read fails", async () => {
    const {db, open} = await homeFixture();
    db.sqlite.exec("DROP TABLE service_account_owners");
    const response = await open();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const html = await response.text();
    const doc = new JSDOM(html).window.document;
    const personal = doc.querySelector('[data-member-view="home"]')!;
    expect(personal).not.toBeNull();
    expect(personal.querySelector('[data-surface="codex"]')?.textContent).toContain("9 / 40");
    expect(personal.querySelector('a[href="/admin?area=me&view=keys&key=home-key"]')?.textContent).toContain("Personal desk");
    expect(personal.querySelector('[data-surface="codex"]')?.getAttribute("data-latest-result")).toBe("success");
    const unavailable = doc.querySelector('[data-delegated-read-state="unknown"]')!;
    expect(unavailable.getAttribute("role")).toBe("alert");
    expect(unavailable.querySelector("a")?.getAttribute("href")).toBe("/admin?area=me&view=home");
    expect(doc.querySelector('main')?.getAttribute('data-console-read-url')).toBe('/admin?area=me&view=home');
    expect(html).not.toContain("Foreign-only key");
    expect(html).not.toContain("invalid-home-hash");
  });

  it("hides a verified-empty delegated inventory while preserving personal Home", async () => {
    const {open} = await homeFixture();
    const response = await open();
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    // Nothing needs the member, so no row or line asks for anything.
    expect(doc.querySelectorAll('[data-member-view="home"] [data-surface]')).toHaveLength(3);
    expect(doc.querySelector('[data-attention]')).toBeNull();
    expect(doc.querySelector('#member-delegated')).toBeNull();
    expect(doc.querySelector('[data-delegated-read-state="unknown"]')).toBeNull();
  });

  it("identifies each delegated service, skips delegated inventory in their Home and rejects withdrawn assignments", async () => {
    const {db, fixture, owner, open} = await homeFixture();
    const service = await commitServiceAccount(fixture.env, operator, "Scoped automation", fixture.deps.now());
    const otherService = await commitServiceAccount(fixture.env, operator, "Scoped automation (staging)", fixture.deps.now());
    await commitServiceOwner(fixture.env, operator, service.id, {owner_user_id: owner.user.id, expected_revision: 0}, fixture.deps.now());
    await commitServiceOwner(fixture.env, operator, otherService.id, {owner_user_id: owner.user.id, expected_revision: 0}, fixture.deps.now());
    const personal = await open();
    expect(personal.status).toBe(200);
    const personalDoc = new JSDOM(await personal.text()).window.document;
    for (const assigned of [service, otherService]) {
      const link = personalDoc.querySelector(`section[aria-labelledby="member-delegated"] a[href="/me/service-accounts/${assigned.id}?view=home"]`)!;
      expect(link.textContent).toContain(assigned.display_name);
      expect(link.getAttribute("aria-label")).toContain(assigned.id);
    }
    const inventory = db.failReads(/FROM service_account_owners AS d\b/);
    const path = `/me/service-accounts/${service.id}?view=home`;
    const response = await open(path);
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    expect(doc.querySelector('[data-service-id]')?.getAttribute('data-service-id')).toBe(service.id);
    // The heading names whose space this is, and the way back to the member's own stands above it.
    expect(doc.querySelector("h1")?.textContent).toBe("Scoped automation");
    expect(doc.querySelector("[data-leaves-service]")?.getAttribute("href")).toBe("/admin?area=me&view=home");
    expect(doc.querySelector("main")?.textContent).not.toContain(otherService.id);
    expect(doc.querySelectorAll('[data-member-view="home"] [data-surface]')).toHaveLength(3);
    expect(doc.querySelector('[data-attention]')).toBeNull();
    expect(doc.querySelector('#member-delegated')).toBeNull();
    expect(doc.querySelector('[data-delegated-read-state="unknown"]')).toBeNull();
    expect(doc.querySelector('a[href="/admin?area=me&view=keys&key=home-key"]')).toBeNull();
    // A service's Home never reads the delegated inventory.
    expect(inventory.fired).toBe(0);
    db.sqlite.prepare("DELETE FROM service_account_owners WHERE service_user_id = ?").run(service.id);
    expect((await open(path)).status).toBe(404);
  });
});
