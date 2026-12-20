import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import { handleRequest } from "../../src/router";
import { consoleCookie, createUser, makeFixture } from "../router/fixture";
import { createTestD1 } from "../support/sqlite-d1";

const origin = "https://admin.example.test";
const operator = {kind: "admin_secret" as const, userId: null, email: null, role: null, subject: null, requestId: "setup"};

async function homeFixture(options: Parameters<typeof createTestD1>[0] = {}) {
  const db = createTestD1(options);
  onTestFinished(() => db.close());
  const fixture = makeFixture({env: {DB: db.binding}});
  const owner = await createUser(fixture, "home-owner@example.com");
  const foreign = await createUser(fixture, "foreign-home@example.com");
  const cookie = await consoleCookie(fixture, "home-owner@example.com");
  const at = fixture.deps.now().toISOString();
  const insertKey = db.sqlite.prepare(`INSERT INTO api_keys
    (id,user_id,key_prefix,key_hash,status,scopes,name,family_id,created_at,expires_at)
    VALUES (?,?,?,?,'active','["surface:codex:production"]',?,?,?,'2099-01-01T00:00:00.000Z')`);
  insertKey.run("home-key", owner.user.id, "display-home", "invalid-home-hash", "Personal desk", "family:home", at);
  insertKey.run("foreign-key", foreign.user.id, "display-foreign", "invalid-foreign-hash", "Foreign-only key", "family:foreign", at);
  db.sqlite.prepare(`INSERT INTO user_surface_credit_policies
    (user_id,surface_grant,mode,monthly_allowance,created_at,updated_at)
    VALUES (?,'surface:codex:production','limited',40,?,?)`).run(owner.user.id, at, at);
  db.sqlite.prepare(`INSERT INTO user_surface_credit_usage
    (user_id,surface_grant,period_start,consumed_credits,admitted_attempts,last_seen_at)
    VALUES (?,'surface:codex:production','2026-06-01',9,1,?)`).run(owner.user.id, at);
  db.sqlite.prepare(`INSERT INTO request_audit
    (id,request_id,plan_id,user_id,key_id,status,upstream_status,created_at)
    VALUES ('home-task','home-correlation','codex.responses',?,'home-key','ok',200,?)`).run(owner.user.id, at);
  const open = (path = "/admin?area=me&view=home") => handleRequest(new Request(origin + path, {
    headers: {Cookie: `__Host-agency-console=${cookie}`, Accept: "text/html"}
  }), fixture.env, fixture.ctx, fixture.deps);
  return {db, fixture, owner, foreign, open};
}

describe("independent member Home reads", () => {
  it("links only to the current member's granted tool and keeps known keys when those grants cannot be read", async () => {
    const {db, fixture, owner, foreign, open} = await homeFixture();
    fixture.env.RUNTIME_MCP_ORIGIN = "https://tools.example.test";
    const stamp = fixture.deps.now().toISOString();
    const install = db.sqlite.prepare(`INSERT INTO runtime_installations
      (id,resource,profile,profile_revision,label,state,revision,authority_revision,credential_ref,credential_revision,created_at,updated_at)
      VALUES (?, ?, ?, 1, ?, 'enabled', 1, 1, 'synthetic-ref', 1, ?, ?)`);
    install.run("google-stitch", "https://tools.example.test/google-stitch", "google.stitch", "Design workspace", stamp, stamp);
    install.run("lark-doc", "https://tools.example.test/feishu-docs", "lark.doc", "Foreign documents", stamp, stamp);
    const grant = db.sqlite.prepare("INSERT INTO runtime_installation_access VALUES (?, ?, 1, 'granted', NULL, ?)");
    grant.run("google-stitch", owner.user.id, stamp);
    grant.run("lark-doc", foreign.user.id, stamp);
    const main = async () => {
      const response = await open();
      expect(response.status).toBe(200);
      return new JSDOM(await response.text()).window.document.querySelector("main")!;
    };
    const own = await main();
    expect(own.querySelector('a[href="/admin?area=me&view=integrations&installation=google-stitch"]')?.textContent).toContain("Design workspace");
    expect(own.textContent).not.toContain("Foreign documents");
    db.sqlite.exec("DROP TABLE runtime_installation_access");
    const partial = await main();
    expect(partial.querySelector('[data-tool-read-state="unknown"] a')?.getAttribute("href")).toBe("/admin?area=me&view=home");
    expect(partial.querySelector('a[href="/admin?area=me&view=keys&key=home-key"]')?.textContent).toContain("Personal desk");
  });
  it("keeps known personal keys, quota and task results when the delegated inventory SQL read fails", async () => {
    const {db, open} = await homeFixture();
    db.sqlite.exec("DROP TABLE service_account_owners");
    const response = await open();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const html = await response.text();
    const doc = new JSDOM(html).window.document;
    const personal = doc.querySelector('[data-member-home="true"]')!;
    expect(personal).not.toBeNull();
    expect(personal.querySelector('[data-surface="codex"]')?.textContent).toContain("9 / 40");
    expect(personal.querySelector('a[href="/admin?area=me&view=keys&key=home-key"]')?.textContent).toContain("Personal desk");
    expect(personal.querySelector('[data-surface="codex"] time[datetime="2026-06-24T00:00:00.000Z"]')).not.toBeNull();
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
    expect(doc.querySelector('[data-member-home="true"]')).not.toBeNull();
    expect(doc.querySelector('.member-delegated-services')).toBeNull();
    expect(doc.querySelector('[data-delegated-read-state="unknown"]')).toBeNull();
  });

  it("identifies each delegated service, skips delegated inventory in their Home and rejects withdrawn assignments", async () => {
    let rejectInventory = false;
    const {db, fixture, owner, open} = await homeFixture({onPrepare: sql => {
      if (rejectInventory && /FROM service_account_owners AS d\b/.test(sql)) throw new Error("Delegated inventory unavailable");
    }});
    const service = await commitServiceAccount(fixture.env, operator, "Scoped automation", fixture.deps.now());
    const otherService = await commitServiceAccount(fixture.env, operator, "Scoped automation (staging)", fixture.deps.now());
    await commitServiceOwner(fixture.env, operator, service.id, {owner_user_id: owner.user.id, expected_revision: 0}, fixture.deps.now());
    await commitServiceOwner(fixture.env, operator, otherService.id, {owner_user_id: owner.user.id, expected_revision: 0}, fixture.deps.now());
    const personal = await open();
    expect(personal.status).toBe(200);
    const personalDoc = new JSDOM(await personal.text()).window.document;
    for (const assigned of [service, otherService]) {
      const link = personalDoc.querySelector(`.member-delegated-services a[href="/me/service-accounts/${assigned.id}?view=home"]`)!;
      expect(link.textContent).toContain(assigned.display_name);
      expect(link.getAttribute("aria-label")).toContain(assigned.id);
    }
    rejectInventory = true;
    const path = `/me/service-accounts/${service.id}?view=home`;
    const response = await open(path);
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    expect(doc.querySelector('[data-service-id]')?.getAttribute('data-service-id')).toBe(service.id);
    expect(doc.querySelector('[aria-label="当前服务账号"] code')?.textContent).toBe(service.id);
    expect(doc.querySelector('[aria-label="当前服务账号"]')?.textContent).not.toContain(otherService.id);
    expect(doc.querySelector('[data-member-home="true"]')).not.toBeNull();
    expect(doc.querySelector('.member-delegated-services')).toBeNull();
    expect(doc.querySelector('[data-delegated-read-state="unknown"]')).toBeNull();
    expect(doc.querySelector('a[href="/admin?area=me&view=keys&key=home-key"]')).toBeNull();
    db.sqlite.prepare("DELETE FROM service_account_owners WHERE service_user_id = ?").run(service.id);
    expect((await open(path)).status).toBe(404);
  });
});
