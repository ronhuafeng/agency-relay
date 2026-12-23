import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import { readOwnerKeyChoices } from "../../src/console/member-data";
import { readRequestRecords, type RequestRecordFilters } from "../../src/console/request-records";
import { handleRequest } from "../../src/router";
import { makeFixture } from "../router/fixture";
import { seedCredential, seedCreditUsage, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const at = "2026-06-24T12:00:00.000Z";
const hour = (h: number) => `2026-06-24T${String(h).padStart(2, "0")}:00:00.000Z`;
const operator = { actorKind: "admin_secret" as const, userId: null, email: null, role: null, requestId: "setup" };
/** An owner's view of the retained request records. */
const own = (env: Env, ownerId: string, filters: RequestRecordFilters = {}) => readRequestRecords(env, { ownerId }, filters);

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
    expect([...requests.querySelectorAll(".member-heading [data-page-tab]")].map(link => [link.textContent, link.getAttribute("aria-current")]))
      .toEqual([["时间线", null], ["我的请求", "page"], ["用量与额度", null]]);
    expect([...(await open("/admin?area=me&view=keys")).doc.querySelectorAll(".member-heading [data-page-tab]")].map(link => link.getAttribute("href")))
      .toEqual(["/admin?area=me&view=keys", "/admin?area=me&view=credentials", "/admin?area=me&view=integrations"]);
    // The retired pages are not pages any more.
    for (const view of ["setup", "credits"]) await open(`/admin?area=me&view=${view}`, "member", 404);
  });

  it("puts the member's blocked service first with its start, own refusals and a step that is not a key change", async () => {
    const { db, open } = fixture();
    db.sqlite.prepare("UPDATE credentials SET status='reauth_required', updated_at=? WHERE id='team-codex'").run(hour(9));
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24',?,?,'surface:codex','team-codex','reauth_required',?,?,?)`);
    deny.run("mine", "member", 3, hour(10), hour(11));
    deny.run("theirs", "other", 40, hour(10), hour(11));
    const { html, doc } = await open("/admin?area=me&view=home");
    const item = doc.querySelector('[data-member-attention] [data-attention="service:codex:unavailable"]')!;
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
    expect(both.textContent).toContain("Grok、xAI API：");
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
      return [home.querySelector('[data-surface="codex"]')?.getAttribute("data-service-reason"), catalog.querySelector("[data-selected-operation] [data-access]")?.getAttribute("data-access")];
    };
    const item = (await open("/admin?area=me&view=home")).doc.querySelector('[data-attention="service:codex:unavailable"]')!;
    expect(item.querySelector("[data-tone]")?.getAttribute("data-tone")).toBe("warn");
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
    const next = async () => (await open("/admin?area=me&view=home")).doc.querySelector('[data-surface="codex"] a')?.getAttribute("href");
    db.sqlite.exec("UPDATE api_keys SET expires_at='2026-06-24T00:00:00.000Z' WHERE id='mine'");
    expect(await next()).toBe("/admin?area=me&view=keys&key=mine");
    expect((await open("/admin?area=me&view=keys&key=mine")).doc.querySelector('[data-key-detail="mine"] form[action="/me/keys/mine/replace"]')).not.toBeNull();
    db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-06-24T01:00:00.000Z' WHERE id='mine'");
    expect(await next()).toBe("/admin?area=me&view=keys&client=codex#member-key-form");
  });

  it("names replacing an expiring key only while its services' allowances permit it, and says which one does not", async () => {
    const { db, open } = fixture();
    db.sqlite.exec("UPDATE api_keys SET expires_at='2026-06-30T00:00:00.000Z', last_used_at='2026-06-24T00:00:00.000Z' WHERE id='mine'");
    const read = async () => {
      const link = (await open("/admin?area=me&view=home")).doc.querySelector('[data-attention="api_keys:expiring_in_use"] a')!;
      expect(link.getAttribute("href")).toBe("/admin?area=me&view=keys&key=mine");
      return [link.textContent, (await open(link.getAttribute("href")!)).doc.querySelector('[data-key-detail="mine"] [data-replacement-state]')?.textContent];
    };
    expect(await read()).toEqual(["更换密钥", undefined]);
    setAllowance(db, 0, { user_id: "member", surface_grant: "surface:codex" });
    const [label, hint] = await read();
    expect(label).toBe("查看密钥");
    expect(hint).toContain("Codex 额度为 0");
  });

  it("gives each service's reason in place of the setup task when a key has no usable service", async () => {
    const { db, open } = fixture();
    const setup = async () => {
      const section = (await open("/admin?area=me&view=keys&key=mine")).doc.querySelector("#member-client-setup")!;
      return [section.querySelectorAll("[data-setup-client-unavailable]").length, section.querySelectorAll('input[name="existing_key"]').length];
    };
    expect(await setup()).toEqual([0, 1]);
    db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='team-codex'");
    expect(await setup()).toEqual([1, 0]);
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

  it("lists the four latest events, newest first by the time each row shows", async () => {
    const { db, request, open } = fixture();
    // The refusals began first and happened last; the merged request row began early too.
    db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24','mine','member','surface:codex','team-codex','surface_credit_exhausted',9,?,?)`).run(hour(1), hour(11));
    request.run("early", null, "member", "mine", "ok", 200, 5, hour(2));
    request.run("late", null, "member", "mine", "ok", 200, 5, hour(10));
    const change = db.sqlite.prepare(`INSERT INTO control_changes (id,at,actor_kind,actor_user_id,actor_email,actor_role,action,result,subjects)
      VALUES (?,?,'console','member','member@example.com','user','key.rename','ok','[["api_key","mine"],["user","member"]]')`);
    for (const h of [5, 6, 7]) change.run(`chg-${h}`, hour(h));
    const rows = [...(await open("/admin?area=me&view=home")).doc.querySelectorAll('section[aria-labelledby="member-recent"] .timeline-row')];
    expect(rows.map(row => /\d\d:\d\d/.exec(row.textContent!)?.[0])).toEqual(["11:00", "10:00", "07:00", "06:00"]);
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
    const foreign = await own(f.env, "member", { record: "their-ok" });
    expect(foreign.detail).toBeNull();
    expect(foreign.charge).toBeNull();
    expect((await own(f.env, "member", { key: "theirs" })).rows).toEqual([]);
    expect((await own(f.env, "member", { cursor: "their-ok" })).rows).toEqual([]);
    expect((await own(f.env, "member", { cursor: "their-ok", direction: "newer" })).rows).toEqual([]);
    expect((await own(f.env, "member", { cursor: "own-later" })).rows.map(row => row.id)).toEqual(["own-ok"]);
    // The charge is the owner's admission of this very request; one without a receipt is unknown.
    const counted = await own(f.env, "member", { record: "own-ok" });
    expect(counted.charge).toEqual({ credits: 2, confirmed: true });
    expect(counted.detail!.via).toBe("team");
    // The owner's view never names the connection that served the request; the organization's does.
    expect(counted.detail!.credentialId).toBeNull();
    expect(page.rows.map(row => row.credentialId)).toEqual([null, null]);
    expect((await readRequestRecords(f.env, {}, { record: "own-ok" })).detail!.credentialId).toBe("team-codex");
    expect((await own(f.env, "member", { record: "own-later" })).charge).toBeNull();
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

  it("renders the request list and detail for the owner and states whether it was counted", async () => {
    const { db, request, open } = fixture();
    db.sqlite.prepare(`INSERT INTO credit_admissions (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at)
      VALUES ('own-ok','member','mine','surface:codex','2026-06-01','codex.responses',1,?)`).run(hour(10));
    request.run("own-ok", "client-correlation", "member", "mine", "ok", 200, 640, hour(10));
    request.run("their-ok", "their-correlation", "other", "theirs", "ok", 200, 10, hour(11));
    const { html, doc } = await open("/admin?area=me&view=requests&record=own-ok");
    expect([...doc.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"))).toEqual(["own-ok"]);
    expect(doc.querySelector("[data-request-charge]")?.getAttribute("data-request-charge")).toBe("counted");
    expect(html).toContain("client-correlation");
    for (const hidden of ["their-correlation", "Their laptop", "team-codex"]) expect(html).not.toContain(hidden);
    expect((await open("/admin?area=me&view=requests&record=their-ok")).doc.querySelector("[data-request-charge]")).toBeNull();
    // A charged request without a receipt is unknown, never uncharged.
    request.run("own-later", null, "member", "mine", "ok", 200, 640, hour(12));
    expect((await open("/admin?area=me&view=requests&record=own-later")).doc.querySelector("[data-request-charge]")?.getAttribute("data-request-charge")).toBe("unknown");
  });

  it("keeps the timeline to the member's own subjects and explains a refusal of their own key", async () => {
    const { db, open } = fixture();
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
      VALUES ('2026-06-24',?,?,'surface:codex','team-codex','surface_credit_exhausted',?,?,?)`);
    deny.run("mine", "member", 4, hour(9), hour(10));
    deny.run("theirs", "other", 9, hour(9), hour(11));
    const { html, doc } = await open("/admin?area=me&view=timeline&kind=denials");
    const rows = [...doc.querySelectorAll(".timeline-row")];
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
    request.run("service-ok", null, service.id, "service-key", "ok", 200, 5, hour(10));
    request.run("own-ok", null, "member", "mine", "ok", 200, 5, hour(10));
    const prefix = `/me/service-accounts/${service.id}`;
    const keys = (await open(`${prefix}?view=keys`)).doc;
    expect(keys.querySelector(".member-heading [data-page-tab]")).toBeNull();
    expect(keys.querySelector("#member-client-setup [data-local-config-sync]")).not.toBeNull();
    for (const view of ["credentials", "integrations"]) await open(`${prefix}?view=${view}`, "member", 404);
    // Disabling the account stops its unexpired key: both pages count none and home names the account, not the key.
    const count = (doc: Document, heading: string) => doc.querySelector(`#${heading}`)?.closest(".sheet-head")?.querySelector(".caption")?.textContent;
    expect([count((await open(`${prefix}?view=home`)).doc, "member-keys"), count(keys, "member-key-title")]).toEqual(["1 / 5", "1 / 5"]);
    db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id=?").run(service.id);
    const stopped = (await open(`${prefix}?view=home`)).doc;
    expect([count(stopped, "member-keys"), count((await open(`${prefix}?view=keys`)).doc, "member-key-title")]).toEqual(["0 / 5", "0 / 5"]);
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
