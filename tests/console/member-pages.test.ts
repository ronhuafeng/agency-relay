import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import type { ConsolePrincipal } from "../../src/auth/principal";
import { readOwnerKeyChoices } from "../../src/console/member-data";
import { readRequestRecord, readRequestRecords, type RequestRecordFilters } from "../../src/console/request-records";
import { loadMemberHome } from "../../src/console/member-home";
import type { TimelineRow } from "../../src/console/timeline-rows";
import { handleRequest } from "../../src/router";
import { makeFixture } from "../router/fixture";
import { seedCredential, seedCreditUsage, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const at = "2026-06-24T12:00:00.000Z";
const hour = (h: number) => `2026-06-24T${String(h).padStart(2, "0")}:00:00.000Z`;
const operator = { actorKind: "admin_secret" as const, userId: null, email: null, role: null, requestId: "setup" };
/** An owner's view of the retained request records. */
const own = (env: Env, ownerId: string, filters: RequestRecordFilters = {}) => readRequestRecords(env, { ownerId }, filters);
const ownRecord = (env: Env, ownerId: string, id: string) => readRequestRecord(env, { ownerId }, id);

/** Two members share one connection; each has their own key, requests and refusals. */
function fixture() {
  const db = createTestD1(); onTestFinished(() => db.close());
  const f = makeFixture({ env: { DB: db.binding } });
  for (const id of ["member", "other"]) seedUser(db, { id, email: `${id}@example.com`, at });
  setAllowance(db, 100);
  seedCredential(db, { id: "team-codex", label: "Team connection label", at: "t" });
  setDefaultCredential(db, "surface:codex", "team-codex", "t");
  seedKey(db, { id: "mine", user_id: "member", key_prefix: "display_mine", key_hash: "invalid-hash-mine", name: "Desk", family_id: "family:mine",
    expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "team-codex" } });
  seedKey(db, { id: "theirs", user_id: "other", key_prefix: "display_theirs", key_hash: "invalid-hash-theirs", name: "Their laptop", family_id: "family:theirs",
    expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "team-codex" } });
  const request = db.sqlite.prepare(`INSERT INTO request_audit (id,request_id,plan_id,user_id,key_id,credential_id,status,upstream_status,latency_ms,created_at)
    VALUES (?,?,'codex.responses',?,?,'team-codex',?,?,?,?)`);
  const open = async (path: string, identity = "member", status = 200) => {
    const session = await createConsoleSession(f.env, { id: identity, email: `${identity}@example.com`, sessionEpoch: 0 }, new Date(at));
    const response = await handleRequest(new Request(`https://admin.example.test${path}`, { headers: { Cookie: `__Host-agency-console=${session}`, Accept: "text/html" } }),
      f.env, f.ctx, { ...f.deps, now: () => new Date(at) });
    expect(response.status).toBe(status);
    const html = await response.text();
    return { html, doc: new JSDOM(html).window.document };
  };
  return { db, f, request, open };
}

describe("member console pages", () => {
  it("names four sections and marks the section of a tab as the current location", async () => {
    const { open } = fixture();
    const nav = (doc: Document) => [...doc.querySelectorAll("[data-member-nav] .primary-nav a")].map(link => [link.textContent, link.getAttribute("aria-current")]);
    expect(nav((await open("/admin?area=me&view=home")).doc)).toEqual([["首页", "page"], ["接口", null], ["记录", null], ["设置", null]]);
    // 我的请求 is a tab of 记录, so 记录 is the current location rather than the current page.
    const requests = (await open("/admin?area=me&view=requests")).doc;
    expect(nav(requests)).toEqual([["首页", null], ["接口", null], ["记录", "location"], ["设置", null]]);
    expect([...requests.querySelectorAll(".tabs [data-page-tab]")].map(link => [link.textContent, link.getAttribute("aria-current")]))
      .toEqual([["时间线", null], ["我的请求", "page"], ["用量与额度", null]]);
    expect([...(await open("/admin?area=me&view=keys")).doc.querySelectorAll(".tabs [data-page-tab]")].map(link => link.getAttribute("href")))
      .toEqual(["/admin?area=me&view=keys", "/admin?area=me&view=credentials", "/admin?area=me&view=integrations"]);
    // The retired pages are not pages any more.
    for (const view of ["setup", "credits"]) await open(`/admin?area=me&view=${view}`, "member", 404);
  });

  it("states the member's blocked service in its row with its start, own refusals and a step that is not a key change", async () => {
    const { db, open } = fixture();
    db.sqlite.prepare("UPDATE credentials SET status='reauth_required', updated_at=? WHERE id='team-codex'").run(hour(9));
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24',?,?,'surface:codex','team-codex','reauth_required',?,?,?)`);
    deny.run("mine", "member", 3, hour(10), hour(11));
    deny.run("theirs", "other", 40, hour(10), hour(11));
    const { html, doc } = await open("/admin?area=me&view=home");
    // It stands in the row of the service it concerns, and the page opens by saying so.
    const item = doc.querySelector('[data-surface="codex"] [data-attention="service:codex:unavailable"]')!;
    expect(doc.querySelector("h1")?.textContent).toMatch(/Codex.*不可用/);
    expect(item.textContent).toContain("09:00 UTC 起");
    expect(item.textContent).toContain("至少 3 次");
    expect(item.textContent).not.toContain("43");
    expect(item.querySelector("a")?.getAttribute("href")).toBe("/admin?area=me&view=timeline&kind=denials&window=1d&entry=denials%3A2026-06-24%3Areauth_required");
    expect(doc.querySelector('[data-surface="codex"]')?.getAttribute("data-service-reason")).toBe("binding-unavailable");
    // A member never learns which shared connection serves them, nor another person's key.
    for (const hidden of ["Team connection label", "team-codex", "Their laptop", "display_theirs"]) expect(html).not.toContain(hidden);
  });

  it("explains the very refusals an attention item counts, not a later group", async () => {
    const { db, open } = fixture();
    db.sqlite.prepare("UPDATE credentials SET status='reauth_required', updated_at=? WHERE id='team-codex'").run(hour(9));
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24','mine','member','surface:codex',?,?,?,?,?)`);
    deny.run("team-codex", "reauth_required", 3, hour(10), hour(10));
    deny.run("", "scope_denied", 8, hour(11), hour(11));
    const item = (await open("/admin?area=me&view=home")).doc.querySelector('[data-attention="service:codex:unavailable"] a')!;
    const page = (await open(item.getAttribute("href")!)).doc;
    expect([...page.querySelectorAll("[data-denial-reason]")].map(node => node.getAttribute("data-denial-reason"))).toEqual(["reauth_required"]);
    // One connection serves Grok and xAI API, so one group can hold the refusals of both.
    for (const surface of ["surface:grok", "surface:xai"]) db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-23','mine','member',?,'team-grok','reauth_required',2,?,?)`).run(surface, "2026-06-23T10:00:00.000Z", "2026-06-23T10:00:00.000Z");
    const both = (await open("/admin?area=me&view=timeline&window=7d&entry=denials:2026-06-23:reauth_required")).doc.querySelector("[data-denial-reason]")!;
    expect(both.querySelector("h2")?.textContent).toContain("Grok、xAI API");
    expect(both.textContent).toContain("至少 4 次");
  });

  it("keeps a service usable while one key's connection works, whether or not the attention read succeeds", async () => {
    const { db, open } = fixture();
    seedCredential(db, { id: "second-codex", label: "Second team label", at });
    seedKey(db, { id: "ci", user_id: "member", key_prefix: "display_ci", key_hash: "invalid-hash-ci", name: "CI", family_id: "family:ci",
      expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "second-codex" } });
    db.sqlite.prepare("UPDATE credentials SET admission_state='paused' WHERE id='second-codex'").run();
    const states = async () => {
      const home = (await open("/admin?area=me&view=home")).doc, catalog = (await open("/admin?area=me&view=catalog&op=codex.responses")).doc;
      return [home.querySelector('[data-surface="codex"]')?.getAttribute("data-service-reason"), catalog.querySelector("[data-selected-operation]")?.getAttribute("data-access")];
    };
    const item = (await open("/admin?area=me&view=home")).doc.querySelector('[data-attention="service:codex:unavailable"]')!;
    expect(item.getAttribute("data-tone")).toBe("bad");
    expect(item.querySelector("a")?.getAttribute("href")).toBe("/admin?area=me&view=keys");
    expect(await states()).toEqual(["metadata-ready", "metadata-ready"]);
    db.sqlite.prepare("UPDATE credentials SET admission_state='paused' WHERE id='team-codex'").run();
    expect(await states()).toEqual(["paused", "paused"]);
    // Only the attention read follows a connection's changes.
    const attention = db.failReads("control_change_subjects");
    expect(await states()).toEqual(["paused", "paused"]);
    expect(attention.fired).toBeGreaterThan(0);
  });

  it("sends an expired key to its replacement, and offers a new key only when none can be replaced", async () => {
    const { db, open } = fixture();
    // Without a live key the one step stands beside the page's answer.
    const next = async () => (await open("/admin?area=me&view=home")).doc.querySelector(".page-actions a")?.getAttribute("href");
    db.sqlite.exec("UPDATE api_keys SET expires_at='2026-06-24T00:00:00.000Z' WHERE id='mine'");
    expect(await next()).toBe("/admin?area=me&view=keys&key=mine");
    expect((await open("/admin?area=me&view=keys&key=mine")).doc.querySelector('.page-head a[href="/admin?area=me&view=keys&key=mine&task=replace"]')).not.toBeNull();
    db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-06-24T01:00:00.000Z' WHERE id='mine'");
    expect(await next()).toBe("/admin?area=me&view=keys&client=codex#member-key-form");
  });

  it("names replacing an expiring key only while its services' allowances permit it, and says which one does not", async () => {
    const { db, open } = fixture();
    db.sqlite.exec("UPDATE api_keys SET expires_at='2026-06-30T00:00:00.000Z', last_used_at='2026-06-24T00:00:00.000Z' WHERE id='mine'");
    const read = async () => {
      const row = (await open("/admin?area=me&view=home")).doc.querySelector('[data-key-state][data-attention="api_keys:expiring_in_use"]')!;
      const link = [...row.querySelectorAll('a[href="/admin?area=me&view=keys&key=mine"]')].at(-1)!;
      return [link.textContent, (await open(link.getAttribute("href")!)).doc.querySelector<HTMLElement>('[data-key-detail="mine"] [data-replacement-state]')];
    };
    expect(await read()).toEqual(["更换密钥", null]);
    setAllowance(db, 0, { user_id: "member", surface_grant: "surface:codex" });
    const [label, hint] = await read();
    expect(label).toBe("查看密钥");
    expect((hint as HTMLElement).dataset.replacementState).toBe("policy");
    expect((hint as HTMLElement).textContent).toContain("Codex 额度");
  });

  it("gives each service's reason in place of the setup task when a key has no usable service", async () => {
    const { db, open } = fixture();
    const setup = async () => {
      const section = (await open("/admin?area=me&view=keys&key=mine&task=setup")).doc.querySelector('[data-member-view="keys"]')!;
      return [section.querySelectorAll("[data-setup-client-unavailable]").length, section.querySelectorAll('input[name="existing_key"]').length];
    };
    expect(await setup()).toEqual([0, 1]);
    db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='team-codex'");
    expect(await setup()).toEqual([1, 0]);
    // The key still lives, so a file can be written for the time its connection is back; no client is presumed.
    expect((await open("/admin?area=me&view=keys")).doc.querySelector('.page-actions a[href="/admin?area=me&view=keys&task=setup"]')).not.toBeNull();
    db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-06-24T01:00:00.000Z' WHERE id='mine'");
    expect((await open("/admin?area=me&view=keys")).doc.querySelector('a[href*="task=setup"]')).toBeNull();
  });

  it("refuses a sixth key and an unread list with their own reason, and keeps local setup open in both", async () => {
    const { db, open } = fixture();
    for (const id of ["two", "three", "four", "five"]) seedKey(db, { id, user_id: "member", key_prefix: `display_${id}`, key_hash: `invalid-hash-${id}`, name: id, family_id: `family:${id}`,
      expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "team-codex" } });
    const creation = (doc: Document) => [doc.querySelector("#member-key-form")?.getAttribute("data-key-creation"), doc.querySelectorAll('[data-member-key-create],a[href="#member-key-form"]').length];
    const full = (await open("/admin?area=me&view=keys")).doc;
    expect(creation(full)).toEqual(["key_family_cap", 0]);
    expect(full.querySelectorAll("tr[data-key-id]")).toHaveLength(5);
    db.sqlite.exec("DROP TABLE api_key_surface_credentials; DROP TABLE api_keys;");
    const unread = (await open("/admin?area=me&view=keys")).doc;
    expect(creation(unread)).toEqual(["unknown", 0]);
    expect(unread.querySelector('[role=alert][data-read-state="unknown"]')).not.toBeNull();
    // No key is claimed absent while the list is unread, and a file needs only the saved plaintext.
    expect(unread.querySelector("[data-first-key]")).toBeNull();
    expect(unread.querySelector('a[href="/admin?area=me&view=keys&task=setup"]')).not.toBeNull();
    const setup = (await open("/admin?area=me&view=keys&key=mine&task=setup")).doc;
    expect(setup.querySelector('[role=alert][data-read-state="unknown"]')).not.toBeNull();
    expect(setup.querySelector("form[data-local-config-sync]")).not.toBeNull();
    expect(setup.querySelector('[data-key-state="missing"]')).toBeNull();
  });

  it("says a key's connection could not be read instead of claiming there is no key", async () => {
    const { db, open } = fixture();
    const connections = db.failReads("api_key_surface_credentials AS b");
    const row = (await open("/admin?area=me&view=home")).doc.querySelector('[data-surface="codex"]')!;
    expect(connections.fired).toBeGreaterThan(0);
    expect(row.getAttribute("data-service-reason")).toBe("binding-unknown");
    expect(row.querySelector("a")?.getAttribute("href")).toBe("/admin?area=me&view=home");
    const catalog = (await open("/admin?area=me&view=catalog", "member", 503)).doc;
    expect(catalog.querySelector('[data-empty="services"]')).toBeNull();
    expect(catalog.querySelector('[data-read-state="unavailable"] a')?.getAttribute("href")).toBe("/admin?area=me&view=catalog");
  });

  it("says the tools could not be read without losing the services and keys beside them", async () => {
    const { f, open } = fixture();
    const memberData = vi.fn(async () => { throw new Error("runtime state unavailable"); });
    Object.assign(f.env, { RUNTIME_MCP_ORIGIN: "https://mcp.example.test", RUNTIME_OAUTH: { getByName: () => ({ memberData }) } });
    const home = (await open("/admin?area=me&view=home")).doc;
    expect(memberData).toHaveBeenCalled();
    expect(home.querySelector('[data-tools-read-state="unknown"] a')?.getAttribute("href")).toBe("/admin?area=me&view=home");
    expect(home.querySelector('[data-surface="codex"]')?.getAttribute("data-service-reason")).toBe("metadata-ready");
    expect(home.querySelector('a[href="/admin?area=me&view=keys&key=mine"]')).not.toBeNull();
  });

  it("lists a service account's four latest events, newest first by the time each row shows", async () => {
    const { db, f, request, open } = fixture();
    // Older than the list reaches, so setting the account up is not one of its latest events.
    const created = new Date("2026-06-10T00:00:00.000Z");
    const service = await commitServiceAccount(f.env, operator, "Nightly automation", created);
    await commitServiceOwner(f.env, operator, service.id, { owner_user_id: "member", expected_revision: 0 }, created);
    seedKey(db, { id: "service-key", user_id: service.id, key_prefix: "display_service", key_hash: "invalid-hash-service", name: "Build", family_id: "family:service-key",
      expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "team-codex" } });
    // The refusals began first and happened last; the merged request row began early too.
    db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24','service-key',?,'surface:codex','team-codex','surface_credit_exhausted',9,?,?)`).run(service.id, hour(1), hour(11));
    request.run("early", null, service.id, "service-key", "ok", 200, 5, hour(2));
    request.run("late", null, service.id, "service-key", "ok", 200, 5, hour(10));
    const change = db.sqlite.prepare(`INSERT INTO control_changes (id,at,actor_kind,actor_user_id,actor_email,actor_role,action,result,subjects)
      VALUES (?,?,'console','member','member@example.com','user','key.rename','ok',?)`);
    for (const h of [5, 6, 7]) change.run(`chg-${h}`, hour(h), JSON.stringify([["api_key", "service-key"], ["user", service.id]]));
    const recent = (doc: Document) => [...doc.querySelectorAll('section[aria-labelledby="member-recent"] li')];
    const home = (await open(`/me/service-accounts/${service.id}?view=home`)).doc;
    expect(recent(home).map(row => /\d\d:\d\d/.exec(row.textContent!)?.[0])).toEqual(["11:00", "10:00", "07:00", "06:00"]);
    const { recent: [refused] } = await loadMemberHome(f.env, { ownerId: service.id, principal: { id: "member" } as ConsolePrincipal, service: { ...service, display_name: "Nightly automation", status: "active" } }, new Date(at), () => {}) as { recent: TimelineRow[] };
    expect(refused!.link?.href).toContain("entry=denials%3A2026-06-24%3Asurface_credit_exhausted");
    // A member's own records are the first tab of 记录, so their home repeats none.
    expect(recent((await open("/admin?area=me&view=home")).doc)).toEqual([]);
  });

  it("never offers a personal subscription as the way past a spent allowance, which every connection draws on", async () => {
    const { db, open } = fixture();
    seedCredential(db, { id: "personal-codex", kind: "personal", label: "ChatGPT · own", at });
    seedPersonalConnection(db, { credential_id: "personal-codex", owner_user_id: "member" });
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 100 });
    const row = (await open("/admin?area=me&view=home")).doc.querySelector('[data-surface="codex"]')!;
    expect(row.getAttribute("data-service-reason")).toBe("exhausted");
    expect([...row.querySelectorAll("a")].map(link => link.getAttribute("href"))).not.toContain("/admin?area=me&view=credentials");
    db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24','mine','member','surface:codex','team-codex','surface_credit_exhausted',4,?,?)`).run(hour(9), hour(10));
    // Neither the refusal on home nor its explanation in the records points at the subscription.
    const home = (await open("/admin?area=me&view=home")).doc;
    const records = (await open("/admin?area=me&view=timeline&kind=denials&entry=denials:2026-06-24:surface_credit_exhausted")).doc;
    expect(records.querySelector('[data-denial-reason="surface_credit_exhausted"]')).not.toBeNull();
    for (const doc of [home, records]) expect(doc.querySelector('main a[href^="/admin?area=me&view=credentials"]')).toBeNull();
  });

  it("reads requests of the owner only, in SQL, including cursor, record and charge", async () => {
    const { db, f, request } = fixture();
    // The same client identifier is reused by another person: only the owner's row may answer it.
    // Admissions precede their request records, as the data plane writes them.
    const admit = db.sqlite.prepare(`INSERT INTO credit_admissions (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at)
      VALUES (?,?,?,'surface:codex','2026-06-01','codex.responses',?,?)`);
    admit.run("own-ok", "member", "mine", 2, hour(10));
    admit.run("their-ok", "other", "theirs", 5, hour(12));
    request.run("own-ok", "shared-correlation", "member", "mine", "ok", 200, 640, hour(10));
    db.sqlite.prepare(`INSERT INTO request_audit (id,request_id,plan_id,user_id,key_id,credential_id,status,upstream_status,latency_ms,created_at,is_probe)
      VALUES ('own-error','own-correlation','codex.responses','member','mine','team-codex','error',502,NULL,?,1)`).run(hour(11));
    request.run("their-ok", "shared-correlation", "other", "theirs", "ok", 200, 10, hour(12));
    request.run("own-later", null, "member", "mine", "ok", 200, 50, hour(12));

    const page = await own(f.env, "member");
    // A probe is the console's own check, not one of the member's requests.
    expect(page.rows.map(row => row.id)).toEqual(["own-later", "own-ok"]);
    expect((await readOwnerKeyChoices(f.env, "member")).map(key => key.id)).toEqual(["mine"]);
    expect((await own(f.env, "member", { request: "shared-correlation" })).rows.map(row => row.id)).toEqual(["own-ok"]);
    expect((await own(f.env, "other", { request: "shared-correlation" })).rows.map(row => row.id)).toEqual(["their-ok"]);
    // Another person's record, cursor or key never opens anything for this owner, nor charges it.
    expect(await ownRecord(f.env, "member", "their-ok")).toBeNull();
    expect(await ownRecord(f.env, "member", "own-error")).toBeNull();
    expect((await own(f.env, "member", { key: "theirs" })).rows).toEqual([]);
    expect((await own(f.env, "member", { cursor: "their-ok" })).rows).toEqual([]);
    expect((await own(f.env, "member", { cursor: "their-ok", direction: "newer" })).rows).toEqual([]);
    expect((await own(f.env, "member", { cursor: "own-later" })).rows.map(row => row.id)).toEqual(["own-ok"]);
    // The charge is the owner's admission of this very request; one without a receipt is unknown.
    const counted = (await ownRecord(f.env, "member", "own-ok"))!;
    expect(counted.charge).toEqual({ credits: 2, confirmed: true });
    expect(counted.record.via).toBe("team");
    // The owner's view never names the connection that served the request; the organization's does.
    expect(counted.record.credentialId).toBeNull();
    expect(page.rows.map(row => row.credentialId)).toEqual([null, null]);
    expect((await readRequestRecord(f.env, {}, "own-ok"))!.record.credentialId).toBe("team-codex");
    expect((await ownRecord(f.env, "member", "own-later"))!.charge).toBeNull();
    expect((await own(f.env, "member", { result: "error" })).rows).toEqual([]);
  });

  it("pages requests in a stable order when they share an instant", async () => {
    const { f, request } = fixture();
    for (let i = 0; i < 27; i++) request.run(`same-${String(i).padStart(2, "0")}`, null, "member", "mine", "ok", 200, 1, hour(10));
    const first = await own(f.env, "member");
    expect(first.rows).toHaveLength(25);
    const second = await own(f.env, "member", { cursor: first.older });
    expect(second.older).toBeNull();
    expect(new Set([...first.rows, ...second.rows].map(row => row.id)).size).toBe(27);
  });

  it("opens one of the owner's records on a page of its own, states whether it was counted and returns to the same list", async () => {
    const { db, request, open } = fixture();
    db.sqlite.prepare(`INSERT INTO credit_admissions (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at)
      VALUES ('own-ok','member','mine','surface:codex','2026-06-01','codex.responses',1,?)`).run(hour(10));
    request.run("own-ok", "client-correlation", "member", "mine", "ok", 200, 640, hour(10));
    request.run("own-failed", null, "member", "mine", "error", 502, 640, hour(9));
    request.run("their-ok", "their-correlation", "other", "theirs", "ok", 200, 10, hour(11));
    const shown = (doc: Document) => [...doc.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"));
    const list = await open("/admin?area=me&view=requests&key=mine&result=ok");
    expect(shown(list.doc)).toEqual(["own-ok"]);
    const { html, doc } = await open(list.doc.querySelector('[data-request-record="own-ok"] a')!.getAttribute("href")!);
    expect(shown(doc)).toEqual([]);
    expect(doc.querySelector('[data-request-detail="own-ok"] [data-request-charge]')?.getAttribute("data-request-charge")).toBe("counted");
    expect(html).toContain("client-correlation");
    for (const page of [list.html, html]) for (const hidden of ["their-correlation", "Their laptop", "team-codex", "Team connection label"]) expect(page).not.toContain(hidden);
    const back = new URL(doc.querySelector(".crumb a")!.getAttribute("href")!, "https://admin.example.test");
    const returned = (await open(back.pathname + back.search)).doc;
    expect(shown(returned)).toEqual(["own-ok"]);
    expect(returned.querySelector(back.hash)?.closest("[data-request-record]")).not.toBeNull();
    expect(returned.querySelector('select[name="key"] option[selected]')?.getAttribute("value")).toBe("mine");
    // Another person's record is a missing one, beside the owner's own list.
    const foreign = (await open("/admin?area=me&view=requests&record=their-ok")).doc;
    expect(foreign.querySelector("[data-request-charge]")).toBeNull();
    expect(foreign.querySelector("[data-request-detail]")?.getAttribute("data-request-detail")).toBe("missing");
    expect(shown(foreign)).toEqual(["own-ok", "own-failed"]);
    expect((await open("/admin?area=me&view=requests&record=own-failed")).doc.querySelector("[data-request-result]")?.getAttribute("data-outcome-reason")).toBe("upstream-status");
    // A charged request without a receipt is unknown, never uncharged.
    request.run("own-later", null, "member", "mine", "ok", 200, 640, hour(12));
    expect((await open("/admin?area=me&view=requests&record=own-later")).doc.querySelector("[data-request-charge]")?.getAttribute("data-request-charge")).toBe("unknown");
  });

  it("names a key by its prefix only when another key has the same name", async () => {
    const { db, f } = fixture();
    const labels = async () => Object.fromEntries((await readOwnerKeyChoices(f.env, "member")).map(key => [key.id, key.label]));
    expect(await labels()).toEqual({ mine: "Desk" });
    seedKey(db, { id: "second", user_id: "member", key_prefix: "display_second", key_hash: "invalid-hash-second", name: "Desk", at });
    seedKey(db, { id: "laptop", user_id: "member", key_prefix: "display_laptop", key_hash: "invalid-hash-laptop", name: "Laptop", at });
    expect(await labels()).toEqual({ mine: "Desk（display_mine）", second: "Desk（display_second）", laptop: "Laptop" });
  });

  it("keeps the timeline to the member's own subjects and explains a refusal of their own key", async () => {
    const { db, open } = fixture();
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24',?,?,'surface:codex','team-codex','surface_credit_exhausted',?,?,?)`);
    deny.run("mine", "member", 4, hour(9), hour(10));
    deny.run("theirs", "other", 9, hour(9), hour(11));
    const { html, doc } = await open("/admin?area=me&view=timeline&kind=denials");
    const rows = [...doc.querySelectorAll("[data-record-kind]")];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("至少 4 次");
    // The list alone explains nothing; its row opens the explanation, from the owner's rows only.
    expect(doc.querySelector("[data-denial-reason]")).toBeNull();
    const link = rows[0]!.querySelector("a")!.getAttribute("href")!;
    expect(link).toContain("entry=denials%3A2026-06-24%3Asurface_credit_exhausted");
    const opened = await open(link);
    const aside = opened.doc.querySelector("aside[data-denial-reason]")!;
    expect(aside.textContent).toContain("surface_credit_exhausted");
    expect(aside.textContent).toContain("至少 4 次");
    for (const hidden of ["Their laptop", "至少 9 次", "Team connection label"]) for (const page of [html, opened.html]) expect(page).not.toContain(hidden);
  });

  it("adds up a member's refusals for one reason without saying that several connections refused them", async () => {
    const { db, open } = fixture();
    seedCredential(db, { id: "second-codex", label: "Second team label", at });
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24','mine','member','surface:codex',?,'credential_paused',?,?,?)`);
    deny.run("team-codex", 3, hour(8), hour(9));
    deny.run("second-codex", 2, hour(9), hour(10));
    const { doc } = await open("/admin?area=me&view=timeline&kind=denials");
    const rows = [...doc.querySelectorAll('[data-record-kind="denials"]')];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("至少 5 次");
    expect(rows[0]!.querySelector("time")?.textContent).toBe("08:00 – 10:00");
  });

  it("asks for nothing about a refusal that time or a new key has settled", async () => {
    const { db, open } = fixture();
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES (?,'mine','member','surface:codex','',?,2,?,?)`);
    for (const [day, reason] of [["2026-05-30", "surface_credit_exhausted"], ["2026-06-24", "surface_credit_exhausted"], ["2026-06-23", "scope_denied"]] as const) deny.run(day, reason, `${day}T08:00:00.000Z`, `${day}T08:00:00.000Z`);
    const explained = async (day: string, reason: string) => (await open(`/admin?area=me&view=timeline&window=30d&entry=denials:${day}:${reason}`)).doc.querySelector("[data-denial-reason]")!;
    const current = await explained("2026-06-24", "surface_credit_exhausted"), past = await explained("2026-05-30", "surface_credit_exhausted");
    expect(current.textContent).toContain("2026-07-01 00:00 UTC");
    expect(current.querySelector("[data-denial-next]")).not.toBeNull();
    // May's allowance came back on the first of June.
    expect(past.textContent).toContain("2026-06-01 00:00 UTC");
    expect(past.querySelector("[data-denial-next]")).toBeNull();
    expect((await explained("2026-06-23", "scope_denied")).querySelector('[data-denial-next="keys"] a')).not.toBeNull();
    // A version made before the refusals did not settle them: the old one was still in use after it. A later one does.
    const family = (db.sqlite.prepare("SELECT family_id FROM api_keys WHERE id='mine'").get() as { family_id: string }).family_id;
    const version = (id: string, created: string) => seedKey(db, { id, user_id: "member", key_prefix: `display_${id}`, key_hash: `invalid-hash-${id}`, name: "Version", family_id: family, expires_at: "2026-09-01T00:00:00.000Z", at: created });
    version("before", "2026-01-01T00:00:00.000Z");
    db.sqlite.exec("UPDATE api_keys SET created_at='2026-06-01T00:00:00.000Z' WHERE id='mine'");
    version("unused", "2026-06-23T07:00:00.000Z");
    expect((await explained("2026-06-23", "scope_denied")).querySelector('[data-denial-next="keys"] a')).not.toBeNull();
    version("after", "2026-06-24T12:00:00.001Z");
    expect((await explained("2026-06-23", "scope_denied")).querySelector("[data-denial-next]")).toBeNull();
    db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-06-24T01:00:00.000Z' WHERE user_id='member'");
    expect((await explained("2026-06-23", "scope_denied")).querySelector("[data-denial-next]")).toBeNull();
  });

  it("filters by key only when there are several, and names two keys of one name apart", async () => {
    const { db, open } = fixture();
    const options = async () => [...(await open("/admin?area=me&view=timeline")).doc.querySelectorAll('form[data-submit-on-change] select[name="key"] option')].map(option => option.textContent);
    expect(await options()).toEqual([]);
    const name = (db.sqlite.prepare("SELECT name FROM api_keys WHERE id='mine'").get() as { name: string }).name;
    seedKey(db, { id: "twin", user_id: "member", key_prefix: "display_twin", key_hash: "invalid-hash-twin", name, family_id: "family:twin", expires_at: "2026-09-01T00:00:00.000Z", at });
    seedKey(db, { id: "ci", user_id: "member", key_prefix: "display_ci", key_hash: "invalid-hash-ci", name: "CI", family_id: "family:ci", expires_at: "2026-09-01T00:00:00.000Z", at });
    const shown = await options();
    expect(shown).toContain("CI");
    expect(shown.filter(label => label?.startsWith(name)).map(label => label?.includes("display_"))).toEqual([true, true]);
  });

  it("reads an empty filter as no filter and ignores space around a pasted ID", async () => {
    const { request, open } = fixture();
    request.run("own-ok", "client-correlation", "member", "mine", "ok", 200, 640, hour(10));
    request.run("own-later", null, "member", "mine", "ok", 200, 640, hour(11));
    const shown = async (query: string) => [...(await open(`/admin?area=me&view=requests${query}`)).doc.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"));
    // A native form submits every field it has, chosen or not.
    expect(await shown("&key=&request=")).toEqual(["own-later", "own-ok"]);
    expect(await shown("&request=+client-correlation+")).toEqual(["own-ok"]);
    await open("/admin?area=me&view=timeline&key=");
    await open("/admin?area=me&view=requests&key=not%20an%20id", "member", 400);
  });

  it("promises a repair by the administrator only for a refusal one resolves", async () => {
    const { db, open } = fixture();
    const next = async (reason: string) => {
      db.sqlite.exec("DELETE FROM admission_denials");
      db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
        VALUES ('2026-06-24','mine','member','surface:codex','team-codex',?,1,?,?)`).run(reason, hour(9), hour(10));
      return (await open(`/admin?area=me&view=timeline&kind=denials&entry=denials:2026-06-24:${reason}`)).doc.querySelector("[data-denial-next]")?.getAttribute("data-denial-next") ?? null;
    };
    expect(await next("credential_paused")).toBe("administrator");
    expect(await next("api_key_expired")).toBe("keys");
    // Only the client can correct its request method.
    expect(await next("method_not_allowed")).toBeNull();
  });

  it("names a shared connection only as the team's in the member's own records", async () => {
    const { db, open } = fixture();
    seedUser(db, { id: "admin", email: "admin@example.com", role: "admin", at });
    db.sqlite.prepare(`INSERT INTO control_changes (id,at,actor_kind,actor_user_id,actor_role,action,result,meta,subjects)
      VALUES ('chg_xai',?,'console','admin','admin','xai_access.grant','ok','{"previous_granted":false,"granted":true,"revision":2}','[["user","member"],["credential","team-codex"]]')`).run(hour(8));
    const { html, doc } = await open("/admin?area=me&view=timeline&entry=chg_xai");
    expect(doc.querySelector("#member-entry")?.textContent).toContain("团队连接");
    expect(html).not.toContain("Team connection label");
    // An entry outside the window is said to be missing, and the wider window keeps asking for it.
    const missing = (await open("/admin?area=me&view=timeline&window=1d&entry=chg_gone")).doc.querySelector('[data-timeline-entry="missing"]');
    expect(missing?.querySelector("a")?.getAttribute("href")).toContain("entry=chg_gone");
  });

  it("states the 30-day request window", async () => {
    const { open } = fixture();
    const caption = (await open("/admin?area=me&view=timeline")).doc.querySelector('section[aria-label="记录"] .sheet-foot')!.textContent!;
    expect(caption).toContain("请求与被拒保留 30 天");
  });

  it("keeps a delegated service's settings to its keys and its records to its own requests", async () => {
    const { db, f, request, open } = fixture();
    const service = await commitServiceAccount(f.env, operator, "Nightly automation", new Date(at));
    await commitServiceOwner(f.env, operator, service.id, { owner_user_id: "member", expected_revision: 0 }, new Date(at));
    seedKey(db, { id: "service-key", user_id: service.id, key_prefix: "display_service", key_hash: "invalid-hash-service", name: "Build", family_id: "family:service-key",
      expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "team-codex" } });
    setAllowance(db, 100, { user_id: service.id, surface_grant: "surface:codex" });
    request.run("service-ok", null, service.id, "service-key", "ok", 200, 5, hour(10));
    request.run("own-ok", null, "member", "mine", "ok", 200, 5, hour(10));
    const prefix = `/me/service-accounts/${service.id}`;
    const keys = (await open(`${prefix}?view=keys`)).doc;
    expect(keys.querySelector(".tabs [data-page-tab]")).toBeNull();
    expect((await open(`${prefix}?view=keys&task=setup`)).doc.querySelector("[data-local-config-sync]")).not.toBeNull();
    for (const view of ["credentials", "integrations"]) await open(`${prefix}?view=${view}`, "member", 404);
    // Disabling the account stops its unexpired key: the keys page counts none and home says it of the account, not of each service.
    const state = (doc: Document) => [...doc.querySelectorAll("[data-key-state]")].map(row => row.getAttribute("data-key-state"));
    const active = (await open(`${prefix}?view=home`)).doc;
    expect([state(active), keys.querySelector("[data-active-keys]")?.getAttribute("data-active-keys")]).toEqual([["active"], "1"]);
    expect(active.querySelector(`a[href="${prefix}?view=keys#member-key-form"]`)).not.toBeNull();
    expect(active.querySelector("[data-service-disabled]")).toBeNull();
    db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id=?").run(service.id);
    const stopped = (await open(`${prefix}?view=home`)).doc;
    expect([state(stopped), (await open(`${prefix}?view=keys`)).doc.querySelector("[data-active-keys]")?.getAttribute("data-active-keys")]).toEqual([["paused"], "0"]);
    expect(stopped.querySelector("[data-service-disabled]")).not.toBeNull();
    expect(stopped.querySelector('a[href*="member-key-form"]')).toBeNull();
    const rows = [...stopped.querySelectorAll("[data-service-reason]")];
    expect(rows.map(row => row.getAttribute("data-service-reason"))).toEqual(["owner-disabled", "owner-disabled", "owner-disabled"]);
    expect(rows.flatMap(row => [...row.querySelectorAll("a")])).toHaveLength(0);
    db.sqlite.prepare("UPDATE users SET status='active' WHERE id=?").run(service.id);
    const requests = (await open(`${prefix}?view=requests`)).doc;
    expect([...requests.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"))).toEqual(["service-ok"]);
    const personal = (await open("/admin?area=me&view=requests")).doc;
    expect([...personal.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"))).toEqual(["own-ok"]);
    await open(`${prefix}?view=requests`, "other", 404);
  });
});
