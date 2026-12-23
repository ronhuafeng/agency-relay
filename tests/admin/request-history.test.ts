import { describe, expect, it, onTestFinished, vi } from "vitest";
import { JSDOM } from "jsdom";
import { readRequestHistory } from "../../src/console/request-history";
import { parseAdminLocation } from "../../src/console/admin-location";
import { parseRequestHistoryQuery } from "../../src/console/request-history-query";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { makeFixture } from "../router/fixture";

const at = "2026-06-24T12:00:00.000Z";
function setup() {
  const reads: string[] = [];
  const db = createTestD1({ onPrepare: sql => reads.push(sql) });
  onTestFinished(() => db.close());
  const fixture = makeFixture({ env: { DB: db.binding } });
  for (const id of ["admin", "member", "other"]) seedUser(db, { id, email: `${id}@example.com`, role: id === "admin" ? "admin" : "user", at });
  seedKey(db, { id: "historical-key", user_id: "other", key_prefix: "display_only", key_hash: "must-not-render-key-hash", name: "Renamed workstation", at });
  seedCredential(db, { id: "saved-account", label: "Saved account", at });
  const seed = (id: string, changes: Record<string, string | number | null> = {}) => {
    const row = { id, request_id: "request-duplicate", plan_id: "codex.responses", user_id: "other", key_id: "historical-key", credential_id: "saved-account", status: "ok", upstream_status: 200, created_at: at, ...changes };
    const fields = Object.keys(row);
    db.sqlite.prepare(`INSERT INTO request_audit (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`).run(...Object.values(row));
  };
  const open = async (path: string, identity = "admin", cookie?: string, accept = "text/html") => {
    const session = cookie ?? await createConsoleSession(fixture.env, { id: identity, email: `${identity}@example.com`, sessionEpoch: 0 }, new Date(at));
    return handleRequest(new Request(`https://admin.example.test${path}`, { headers: { Cookie: `__Host-agency-console=${session}`, Accept: accept } }), fixture.env, fixture.ctx, { ...fixture.deps, now: () => new Date(at) });
  };
  return { ...fixture, db, reads, seed, open, url: (query = "") => new URL(`https://admin.example.test/admin?view=requests${query}`) };
}
/** The request filters the organization page grammar reads from one address. */
const parse = (url: URL) => parseAdminLocation(url, new Date(at)).requests!;
const read = (env: Env, url: URL) => readRequestHistory(env, parse(url), url.pathname + url.search);

describe("retained request SQL projection", () => {
  it("shows personal Codex usage to administrators without exposing its connection ID", async () => {
    const f = setup();
    seedCredential(f.db, { id: "personal-private", kind: "personal", label: "ChatGPT", at });
    seedPersonalConnection(f.db, { credential_id: "personal-private", owner_user_id: "other", subject: "subject", upstream_account_id: "account", vault_id: null });
    f.seed("private-attempt", { credential_id: "personal-private", total_tokens: 42 });
    f.seed("shared-attempt");
    const result = await read(f.env, f.url("&record=private-attempt"));
    expect(result.detail).toMatchObject({ credentialId: null, userId: "other", keyId: "historical-key", tokens: 42 });
    expect(result.rows.find(row => row.id === "shared-attempt")?.credentialId).toBe("saved-account");
  });

  it("paginates stable timestamp ties by internal ID and preserves exact filter context", async () => {
    const f = setup();
    for (let n = 0; n < 53; n++) f.seed(`audit-${String(n).padStart(3, "0")}`);
    f.seed("different-service", { plan_id: "xai.responses" });
    const first = await read(f.env, f.url("&audit_plan=codex.responses&audit_user=other@example.com&audit_request=request-duplicate&audit_result=ok&audit_from=2026-06-24&audit_to=2026-06-24"));
    expect(first.rows).toHaveLength(25);
    expect(first.rows[0]?.id).toBe("audit-052");
    expect(first.nextUrl).toContain("audit_request=request-duplicate");
    const second = await read(f.env, new URL(first.nextUrl!, f.url()));
    const third = await read(f.env, new URL(second.nextUrl!, f.url()));
    const selectedUrl = new URL(first.nextUrl!, f.url()); selectedUrl.searchParams.set("record", "audit-052");
    const selected = await read(f.env, selectedUrl);
    expect(selected.detail?.id).toBe("audit-052");
    expect(selected.rows.map(row => row.id)).toEqual(second.rows.map(row => row.id));
    expect(selected.previousUrl).toBe(second.previousUrl);
    expect(selected.nextUrl).toBe(second.nextUrl);
    expect(third.rows).toHaveLength(3);
    expect(third.nextUrl).toBeNull();
    expect(new Set([...first.rows, ...second.rows, ...third.rows].map(row => row.id)).size).toBe(53);
    const back = await read(f.env, new URL(second.previousUrl!, f.url()));
    expect(back.rows.map(row => row.id)).toEqual(first.rows.map(row => row.id));
    expect(back.previousUrl).toBeNull();
    const historyReads = f.reads.filter(sql => /\bFROM request_audit\b/.test(sql));
    expect(historyReads.length).toBeGreaterThanOrEqual(5);
    expect(historyReads.filter(sql => !/LIMIT \?|WHERE a.id = \? LIMIT 1/.test(sql))).toEqual([]);
  });

  it("shows only a receipt with the same attempt, principal, key and plan, and preserves endpoint evidence on receipt failure", async () => {
    const f = setup();
    const receipt = f.db.sqlite.prepare("INSERT INTO credit_admissions (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at) VALUES (?,?,?,'surface:codex','2026-06-01',?,3,?)");
    const facts = async(id: string) => {
      const response = await f.open('/admin?view=requests&record=' + id);
      expect(response.status).toBe(200);
      const evidence = new JSDOM(await response.text()).window.document.querySelector('[aria-label="本次请求的证据"]')!;
      return Object.fromEntries([...evidence.querySelectorAll<HTMLElement>('[data-fact]')].map(node => [node.dataset.fact, node.dataset.factState]));
    };
    f.seed('match'); receipt.run('match','other','historical-key','codex.responses',at);
    expect(await facts('match')).toEqual({admission: 'charged:3', 'upstream-status': '200', 'relay-result': 'ok', 'client-result': 'client-check'});
    for(const [id,user,key,plan] of [['owner','member','historical-key','codex.responses'],['key','other','other-key','codex.responses'],['plan','other','historical-key','codex.models']]){
      f.seed(id!);receipt.run(id,user,key,plan,at);
      expect((await facts(id!)).admission).toBe('none');
    }
    f.seed('no-receipt',{status:'error',upstream_status:null});
    expect(await facts('no-receipt')).toMatchObject({admission: 'none', 'upstream-status': 'unrecorded', 'relay-result': 'error'});
    // An operation that never charges writes no receipt, so none is missing.
    f.seed('free',{plan_id:'codex.models'});
    expect((await facts('free')).admission).toBe('free');
    f.db.sqlite.exec('ALTER TABLE credit_admissions RENAME TO unavailable_admissions');
    expect(await facts('match')).toMatchObject({admission: 'unavailable', 'upstream-status': '200'});
  });

  it("keeps a copied Relay record number distinct from the same client-supplied correlation", async () => {
    const f = setup();
    const id = 'audit_23ad034c-ed24-4bf8-8843-bb105c3a6f25';
    f.seed(id, {request_id:'ordinary-client-correlation'});
    f.seed('different-record', {request_id:id});
    const lookup = async (type: string) => (await read(f.env, f.url(`&audit_request=${id}${type}`))).rows.map(row => row.id);
    expect((await read(f.env, f.url('&audit_record_id='+id))).rows.map(row=>row.id)).toEqual([id]);
    expect(await lookup('&audit_request_type=correlation')).toEqual(['different-record']);
    expect(new Set(await lookup(''))).toEqual(new Set([id,'different-record']));
  });

  it("reads the exact audit record despite duplicate correlations and renamed objects", async () => {
    const f = setup(); f.seed("audit-a", { latency_ms: 42, total_tokens: 0, provider_cost_usd_ticks: 0 }); f.seed("audit-b", { status: "error", upstream_status: null, error_code: "provider_upstream_transport_error" });
    const detail = await read(f.env, f.url("&record=audit-b&audit_request=request-duplicate"));
    expect(detail.detail).toMatchObject({ id: "audit-b", status: "error", requestId: "request-duplicate", latencyMs: null, credentialId: "saved-account", keyName: "Renamed workstation" });
    expect(detail.rows.map(row => row.id)).toEqual(["audit-b", "audit-a"]);
    f.db.sqlite.exec("UPDATE api_keys SET name = 'Laptop' WHERE id = 'historical-key'; UPDATE users SET email = 'renamed@example.com' WHERE id = 'other'");
    const reread = await read(f.env, f.url("&record=audit-a"));
    expect(reread.detail).toMatchObject({ keyId: "historical-key", keyName: "Laptop", account: "renamed@example.com", tokens: 0, costTicks: 0 });
    const historyReads = f.reads.filter(sql => /\bFROM request_audit\b/.test(sql));
    expect(historyReads.length).toBeGreaterThanOrEqual(3);
    expect(historyReads.filter(sql => /SELECT \*|credential_defaults|credit_|credentials/.test(sql))).toEqual([]);
  });

  it("finds one person by mailbox or by ID and rejects unrelated filters without guessing old authority", async () => {
    const f = setup();
    // A mailbox belongs to one person, so filtering by it never merges two people's rows.
    f.db.sqlite.exec("UPDATE users SET email = 'same@example.com' WHERE id = 'member'");
    seedKey(f.db, { id: "member-key", user_id: "member", at });
    f.seed("audit-member", { user_id: "member", status: "error", key_id: "member-key", created_at: "2026-06-23T12:00:00.000Z" });
    f.seed("audit-other", { upstream_status: 101 });
    expect((await read(f.env, f.url("&audit_user=same@example.com"))).rows.map(row => row.id)).toEqual(["audit-member"]);
    expect((await read(f.env, f.url("&audit_user=other"))).rows.map(row => row.id)).toEqual(["audit-other"]);
    expect((await read(f.env, f.url("&audit_user=member"))).rows.map(row => row.id)).toEqual(["audit-member"]);
    expect((await read(f.env, f.url("&audit_result=error"))).rows.map(row => row.id)).toEqual(["audit-member"]);
    expect((await read(f.env, f.url("&audit_from=2026-06-24&audit_result=error"))).rows).toEqual([]);
    expect((await read(f.env, f.url("&audit_to=2026-06-22"))).rows).toEqual([]);
    const result = await f.open("/admin?view=requests&record=audit-other");
    expect(new JSDOM(await result.text()).window.document.querySelector('[data-request-detail="audit-other"]')).not.toBeNull();
  });

  it("omits forbidden fields and an unsafe correlation without inventing missing measurements", async () => {
    const f = setup(); f.seed("audit-old", { upstream_status: null, status: "error", request_id: "https://temporary.invalid/token", latency_ms: null, input_tokens: 9, total_tokens: null });
    const history = await read(f.env, f.url("&record=audit-old"));
    expect(history.detail).toMatchObject({ credentialId: "saved-account", tokens: null, inputTokens: 9, latencyMs: null, requestId: null, errorCode: null, reasonKind: "unrecorded" });
    expect(JSON.stringify(history)).not.toMatch(/secret-|temporary.invalid|must-not-render/);
    expect(f.reads.find(sql => /\bFROM request_audit\b/.test(sql))).not.toMatch(/key_hash|upstream_account_id/);
  });

  it("validates bounds, duplicate parameters, dates, directions and filter scopes before SQL", () => {
    const f = setup();
    for (const query of ["&audit_from=2026-02-30", "&audit_from=2026-07-01&audit_to=2026-06-01", "&audit_result=anything", "&audit_result=unknown", "&record=a&record=b", "&audit_cursor=not%20a%20record", "&audit_direction=newer", "&audit_request=cfwd_secret", `&audit_user=${"x".repeat(255)}`]) expect(() => parse(f.url(query))).toThrow();
    expect(() => parseAdminLocation(new URL("https://admin.example.test/admin?view=usage&record=a"), new Date(at))).toThrow();
    expect(parse(f.url("&audit_from=2024-02-29"))).toMatchObject({ from: "2024-02-29" });
  });
});

describe("request history protected router and HTML", () => {
  it("returns an editable date-order error without dropping valid filters or querying history", async () => {
    const f = setup();
    f.seed("matching-error", {status:"error"});
    f.seed("other-result");
    const path = "/admin?view=requests&audit_from=2026-06-25&audit_to=2026-06-24&audit_plan=codex.responses&audit_user=other&audit_result=error&audit_request=request-duplicate";
    const response = await f.open(path);
    expect(response.status).toBe(400);
    const document = new JSDOM(await response.text()).window.document;
    const form = document.querySelector<HTMLFormElement>('form[aria-label="筛选请求记录"]')!;
    expect(form).not.toBeNull();
    for (const [name, value] of new URL(path, f.url()).searchParams) {
      expect((form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value).toBe(value);
    }
    expect(document.querySelector('[role="alert"]')?.id).toBe("request-date-error");
    expect(document.querySelector('[data-request-empty],[data-request-record]')).toBeNull();
    expect(f.reads.some(sql => /\bFROM request_audit\b/.test(sql))).toBe(false);
    const corrected = new URL(path, f.url());
    corrected.searchParams.set("audit_from", "2026-06-24");
    const recovered = await f.open(`${corrected.pathname}${corrected.search}`);
    expect(recovered.status).toBe(200);
    const rows = new JSDOM(await recovered.text()).window.document.querySelectorAll('[data-request-record]');
    expect(Array.from(rows, row => row.getAttribute('data-request-record'))).toEqual(['matching-error']);
  });

  it("uses one canonical task address after native GET filtering and history return", async () => {
    const f = setup();
    f.seed("audit-native", {status:"error"});
    f.seed("different-person", {status:"error", user_id:"member"});
    f.seed("different-result", {status:"ok"});
    // Native forms include empty controls in DOM order, so both addresses use one
    // canonical task URL. A range is not a request-history field and is rejected.
    const native = "/admin?view=requests&audit_from=&audit_to=&audit_plan=codex.responses&audit_result=error&audit_user=other&audit_request=request-duplicate";
    const canonical = "/admin?view=requests&audit_plan=codex.responses&audit_user=other&audit_result=error&audit_request=request-duplicate";
    expect((await f.open(`${canonical}&range=7d`)).status).toBe(400);
    const filters = {view:"requests", audit_plan:"codex.responses", audit_user:"other", audit_result:"error", audit_request:"request-duplicate"};
    const taskLinks: string[] = [];
    for (const path of [native, canonical]) {
      const response = await f.open(path);
      expect(response.status).toBe(200);
      const doc = new JSDOM(await response.text()).window.document;
      const pageUrl = new URL(doc.querySelector('main')!.getAttribute('data-dashboard-url')!, 'https://admin.example.test');
      expect(Object.fromEntries(pageUrl.searchParams)).toEqual(filters);
      expect(Array.from(doc.querySelectorAll('[data-request-record]'), row => row.getAttribute('data-request-record'))).toEqual(['audit-native']);
      taskLinks.push(doc.querySelector('a[aria-label="查看请求 audit-native"]')!.getAttribute('href')!);
    }
    // Identity is stable across equivalent addresses; parameter ordering itself
    // is not prescribed. Different objects and filters must still stay distinct.
    expect(taskLinks[0]).toBe(taskLinks[1]);
    const detail = new URL(taskLinks[0]!, 'https://admin.example.test');
    expect(detail.pathname).toBe('/admin');
    expect(detail.hash).toBe('#request-detail');
    expect(Object.fromEntries(detail.searchParams)).toEqual({...filters, record:'audit-native'});
    const response = await f.open(taskLinks[0]!);
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    expect(doc.querySelector('[data-request-detail="audit-native"]')).not.toBeNull();
    const close = new URL(doc.querySelector('a[aria-label="收起请求详情"]')!.getAttribute('href')!, 'https://admin.example.test');
    expect(close.pathname).toBe('/admin');
    expect(close.hash).toBe('#request-history');
    expect(Object.fromEntries(close.searchParams)).toEqual(filters);
  });

  it("shows independent results and unknown evidence in SSR, preserving detail return context", async () => {
    const f = setup(); f.seed("audit-safe", { latency_ms: null, status: "error", error_code: "upstream_redirect_rejected" });
    const response = await f.open("/admin?view=requests&audit_result=error&audit_request=request-duplicate&record=audit-safe");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text(); const doc = new JSDOM(html).window.document;
    expect(doc.querySelector('[data-request-detail="audit-safe"]')).not.toBeNull();
    expect(doc.querySelector('[data-request-record="audit-safe"]')).not.toBeNull();
    expect(doc.querySelector('form[data-dashboard-search]')?.getAttribute("action")).toBe("/admin#request-history");
    expect(doc.querySelector('form[data-dashboard-search] input[name="view"]')?.getAttribute("value")).toBe("requests");
    expect(doc.querySelector('form[data-dashboard-search] input[name="audit_request"]')?.getAttribute("value")).toBe("request-duplicate");
    expect(doc.querySelector('form[data-dashboard-search] input[type="hidden"][name="audit_result"]')?.getAttribute("value")).toBe("error");
    expect(doc.querySelector('[data-result-filter="error"]')?.getAttribute("aria-current")).toBe("true");
    expect(doc.querySelector('a[aria-label="收起请求详情"]')?.getAttribute("href")).toContain("audit_result=error");
    expect(doc.querySelector('[data-request-detail="audit-safe"] [popover][id="request-detail-fields"]')).not.toBeNull();
    expect(doc.querySelector('[data-request-detail="audit-safe"] [aria-label="处理结果"]')?.getAttribute("data-error-code")).toBe("upstream_redirect_rejected");
    const recorded = (fact: string) => doc.querySelector<HTMLElement>(`[data-request-detail="audit-safe"] [data-fact="${fact}"]`)?.dataset.factState;
    expect(recorded("method")).toBe("unrecorded");
    expect(recorded("latency")).toBe("unrecorded");
    expect(html).not.toContain("must-not-render-key-hash");
    expect(f.fetchCalls).toHaveLength(0);
  });

  it("explains an uncoded failure by its recorded upstream rejection, and only by that", async () => {
    const f = setup();
    f.seed("rejected", { status: "error", upstream_status: 401 });
    f.seed("coded", { status: "error", upstream_status: 502, error_code: "provider_upstream_transport_error" });
    f.seed("accepted", { status: "error", upstream_status: 200 });
    f.seed("unrecorded", { status: "error", upstream_status: null });
    const outcome = async (id: string) => {
      const doc = new JSDOM(await (await f.open(`/admin?view=requests&record=${id}`)).text()).window.document;
      const node = doc.querySelector<HTMLElement>(`[data-request-detail="${id}"] [aria-label="处理结果"]`)!;
      return { kind: node.dataset.outcomeReason, code: node.dataset.errorCode, text: node.querySelector("p")!.textContent! };
    };
    const rejected = await outcome("rejected");
    expect(rejected).toMatchObject({ kind: "upstream-status", code: undefined });
    expect(rejected.text).toContain("401");
    expect(await outcome("coded")).toMatchObject({ kind: "error-code", code: "provider_upstream_transport_error" });
    for (const id of ["accepted", "unrecorded"]) {
      const result = await outcome(id);
      expect(result.kind).toBe("unrecorded");
      expect(result.text).not.toMatch(/\d/);
    }
  });

  it("distinguishes missing records, empty results, invalid input and failed reads", async () => {
    const f = setup();
    const missing = new JSDOM(await (await f.open("/admin?view=requests&record=absent")).text()).window.document;
    expect(missing.querySelector("[data-request-missing]")).not.toBeNull();
    expect(missing.querySelector("[data-request-detail]")).toBeNull();
    const empty = new JSDOM(await (await f.open("/admin?view=requests&audit_request=absent")).text()).window.document;
    expect(empty.querySelector("[data-request-empty]")?.getAttribute("data-request-empty")).toBe("filter");
    expect(empty.querySelector("[data-request-record]")).toBeNull();
    expect((await f.open("/admin?view=requests&audit_from=bad")).status).toBe(400);
    f.db.sqlite.exec("DROP TABLE request_audit");
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => log.mockRestore());
    const failed = await f.open("/admin?view=requests&record=absent");
    expect(failed.status).toBe(503);
    const unavailable = new JSDOM(await failed.text()).window.document.querySelector("[data-dashboard-unavailable]");
    expect(unavailable?.getAttribute("role")).toBe("alert");
    expect(unavailable?.querySelector("a[data-dashboard-link]")).not.toBeNull();
  });

  it.each(["not a record", "x".repeat(300)])("rejects a cursor that is not a record number as invalid input: %s", async cursor => {
    const f = setup(); f.seed("audit-retained");
    const path = `/admin?view=requests&audit_cursor=${encodeURIComponent(cursor)}&audit_direction=older`;
    expect(() => parseRequestHistoryQuery(new URL(path, "https://admin.example.test"))).toThrow("invalid request history cursor");
    const response = await f.open(path);
    expect(response.status).toBe(400);
    const document = new JSDOM(await response.text()).window.document;
    expect(document.querySelector("[data-dashboard-unavailable]")).toBeNull();
    expect(document.querySelector("[data-request-record]")).toBeNull();
    expect(document.querySelector("[data-error-code]")?.getAttribute("data-error-code")).toBe("invalid_query");
    const recovery = [...document.querySelectorAll("a")].find(link => link.textContent === "打开默认页面");
    expect(recovery?.getAttribute("href")).toBe("/admin?view=requests");
    expect((await f.open(recovery!.getAttribute("href")!)).status).toBe(200);
  });

  it("rechecks D1 role/status for HTML and JSON Accept deep links and rejects members", async () => {
    const f = setup(); f.seed("audit-private");
    for (const accept of ["text/html", "application/json"]) {
      const denied = await f.open("/admin?view=requests&record=audit-private", "member", undefined, accept);
      expect(denied.status).toBe(404);
      expect(await denied.text()).not.toMatch(/saved-account|audit-private|other@example.com|historical-key/);
    }
    const cookie = await createConsoleSession(f.env, { id: "admin", email: "admin@example.com", sessionEpoch: 0 }, new Date(at));
    f.db.sqlite.exec("UPDATE users SET role='user' WHERE id='admin'");
    expect((await f.open("/admin?view=requests&record=audit-private", "admin", cookie)).status).toBe(404);
    f.db.sqlite.exec("UPDATE users SET role='admin', status='disabled' WHERE id='admin'");
    expect((await f.open("/admin?view=requests&record=audit-private", "admin", cookie, "application/json")).status).toBe(403);
  });
});

it("shows service names across history, grouping and export without widening personal usage", async () => {
  const f = setup();
  seedUser(f.db, { id: "usr_service_record", account_kind: "service", display_name: "Daily builds", at: "t" });
  seedKey(f.db, { id: "service-record-key", user_id: "usr_service_record", at: "t" });
  seedCredential(f.db, { id: "test-a", label: "Primary", at: "t" });
  seedCredential(f.db, { id: "test-b", label: "Reserve", at: "t" });
  for (const [connection, tokens] of [["test-a", 50], ["test-b", 20]] as const) {
    f.seed(connection, {user_id:"usr_service_record", key_id:"service-record-key", credential_id:connection, usage_observer:"responses", response_model:"model-a", total_tokens:tokens});
  }
  const report = "/admin?view=usage&range=7d&section=details&q=builds";
  const page = async (path:string) => {
    const response = await f.open(path);
    expect(response.status).toBe(200);
    return new JSDOM(await response.text()).window.document;
  };
  const history = await page("/admin?view=requests");
  expect(history.querySelector(".request-table tbody")?.textContent).toContain("Daily builds");
  const doc = await page(report);
  expect([...doc.querySelectorAll(".usage-group summary strong")].map(node=>node.textContent)).toEqual(["Codex · Primary","Codex · Reserve"]);
  expect([...doc.querySelectorAll(".usage-record-identity > .record-subline:first-of-type")].map(node=>node.textContent))
    .toEqual(["Codex · Daily builds","Codex · Daily builds"]);
  const controls = [...doc.querySelectorAll(".usage-record-inspect")].map(button=>button.getAttribute("aria-label"));
  expect(controls).toEqual([expect.stringContaining("Primary"),expect.stringContaining("Reserve")]);
  const exportHref=doc.querySelector<HTMLAnchorElement>("a[download]")!.getAttribute("href")!;
  const exported=await (await f.open(exportHref,"admin",undefined,"application/json")).json();
  expect(exported).toMatchObject({granularity:"user_plan_model_credential", totals:{requests:2,total_tokens:70},
    rows:[{display_name:"Daily builds",credential_label:"Primary",total_tokens:50},{display_name:"Daily builds",credential_label:"Reserve",total_tokens:20}]});
  for (const [group,label] of [["user","Daily builds"],["model","Codex · model-a"]]) {
    const grouped = await page(report+"&group="+group);
    expect(grouped.querySelectorAll(".usage-group")).toHaveLength(1);
    expect(grouped.querySelector("summary strong")?.textContent).toBe(label);
    expect(grouped.querySelectorAll(".usage-record")).toHaveLength(2);
    expect(grouped.querySelector(".usage-period-links a")?.getAttribute("href")).toContain("group="+group);
    expect(grouped.querySelector("a[download]")?.getAttribute("href")).toBe(exportHref);
  }
  for (const suffix of ["&group=other", "&group=model&group=user"]) expect((await f.open(report+suffix)).status).toBe(400);
  expect((await f.open("/me/usage?breakdown=credential", "member", undefined, "application/json")).status).toBe(400);
  expect((await f.open(exportHref, "member", undefined, "application/json")).status).toBe(403);
});
