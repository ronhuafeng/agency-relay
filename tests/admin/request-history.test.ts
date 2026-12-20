import { describe, expect, it, onTestFinished, vi } from "vitest";
import { JSDOM } from "jsdom";
import { readRequestHistory, parseRequestHistoryQuery } from "../../src/console/request-history";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { createTestD1 } from "../support/sqlite-d1";
import { makeFixture } from "../router/fixture";

const at = "2026-06-24T12:00:00.000Z";
function setup() {
  const reads: string[] = [];
  const db = createTestD1({ onPrepare: sql => reads.push(sql) });
  onTestFinished(() => db.close());
  const fixture = makeFixture({ env: { DB: db.binding } });
  for (const id of ["admin", "member", "other"]) db.sqlite.prepare(`INSERT INTO users (id, email, canonical_email, login_capable, account_kind, role, status, created_at, updated_at) VALUES (?, ?, ?, 1, 'human', ?, 'active', ?, ?)`)
    .run(id, `${id}@example.com`, `${id}@example.com`, id === "admin" ? "admin" : "user", at, at);
  db.sqlite.prepare(`INSERT INTO api_keys (id, user_id, key_prefix, key_hash, name, status, scopes, created_at) VALUES ('historical-key', 'other', 'display_only', 'must-not-render-key-hash', 'Renamed workstation', 'active', '[]', ?)`).run(at);
  const seed = (id: string, changes: Record<string, string | number | null> = {}) => {
    const row = { id, request_id: "request-duplicate", route_profile_id: "codex.responses", route: "/v1/responses", user_id: "other", key_id: "historical-key", codex_auth_id: "saved-account", status: "ok", upstream_status: 200, created_at: at, ...changes };
    const fields = Object.keys(row);
    db.sqlite.prepare(`INSERT INTO request_audit (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`).run(...Object.values(row));
  };
  const open = async (path: string, identity = "admin", cookie?: string, accept = "text/html") => {
    const session = cookie ?? await createConsoleSession(fixture.env, { id: identity, email: `${identity}@example.com`, sessionEpoch: 0 }, new Date(at));
    return handleRequest(new Request(`https://admin.example.test${path}`, { headers: { Cookie: `__Host-agency-console=${session}`, Accept: accept } }), fixture.env, fixture.ctx, { ...fixture.deps, now: () => new Date(at) });
  };
  return { ...fixture, db, reads, seed, open, url: (query = "") => new URL(`https://admin.example.test/admin?view=audit${query}`) };
}

describe("retained request SQL projection", () => {
  it("shows personal Codex usage to administrators without exposing its connection ID", async () => {
    const f = setup();
    f.db.sqlite.prepare("INSERT INTO codex_auths (id,kind,status,created_at,updated_at) VALUES ('personal-private','personal','active',?,?)").run(at, at);
    f.db.sqlite.prepare(`INSERT INTO personal_codex_connections
      (codex_auth_id,owner_user_id,client_id,subject,upstream_account_id,session_epoch,credential_generation)
      VALUES ('personal-private','other','fixture','subject','account',0,1)`).run();
    f.seed("private-attempt", { codex_auth_id: "personal-private", subscription_account_id: "personal-private",
      total_tokens: 42 });
    f.seed("shared-attempt");
    const result = await readRequestHistory(f.env, f.url("&record=private-attempt"));
    expect(result.detail).toMatchObject({ credentialId: null, userId: "other", keyId: "historical-key", tokens: 42 });
    expect(result.rows.find(row => row.id === "shared-attempt")?.credentialId).toBe("saved-account");
  });

  it("paginates stable timestamp ties by internal ID and preserves exact filter context", async () => {
    const f = setup();
    for (let n = 0; n < 53; n++) f.seed(`audit-${String(n).padStart(3, "0")}`);
    f.seed("different-service", { route_profile_id: "xai.responses" });
    const first = await readRequestHistory(f.env, f.url("&audit_plan=codex.responses&audit_user=other@example.com&audit_request=request-duplicate&audit_result=ok&audit_from=2026-06-24&audit_to=2026-06-24"));
    expect(first.rows).toHaveLength(25);
    expect(first.rows[0]?.id).toBe("audit-052");
    expect(first.nextUrl).toContain("audit_request=request-duplicate");
    const second = await readRequestHistory(f.env, new URL(first.nextUrl!, f.url()));
    const third = await readRequestHistory(f.env, new URL(second.nextUrl!, f.url()));
    const selectedUrl = new URL(first.nextUrl!, f.url()); selectedUrl.searchParams.set("record", "audit-052");
    const selected = await readRequestHistory(f.env, selectedUrl);
    expect(selected.detail?.id).toBe("audit-052");
    expect(selected.rows.map(row => row.id)).toEqual(second.rows.map(row => row.id));
    expect(selected.previousUrl).toBe(second.previousUrl);
    expect(selected.nextUrl).toBe(second.nextUrl);
    expect(third.rows).toHaveLength(3);
    expect(third.nextUrl).toBeNull();
    expect(new Set([...first.rows, ...second.rows, ...third.rows].map(row => row.id)).size).toBe(53);
    const back = await readRequestHistory(f.env, new URL(second.previousUrl!, f.url()));
    expect(back.rows.map(row => row.id)).toEqual(first.rows.map(row => row.id));
    expect(back.previousUrl).toBeNull();
    expect(f.reads.filter(sql => sql.includes("FROM request_audit a")).every(sql => /LIMIT \?|WHERE a.id = \? LIMIT 1/.test(sql))).toBe(true);
  });

  it("shows only a receipt with the same attempt, principal, key and plan, and preserves endpoint evidence on receipt failure", async () => {
    const f = setup();
    const receipt = f.db.sqlite.prepare("INSERT INTO credit_admissions (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at) VALUES (?,?,?,'surface:codex:production','2026-06-01',?,3,?)");
    const facts = async(id: string) => {
      const response = await f.open('/admin?view=audit&record=' + id);
      expect(response.status).toBe(200);
      return new JSDOM(await response.text()).window.document.querySelector('[aria-label="本次请求的证据"]')!;
    };
    f.seed('match'); receipt.run('match','other','historical-key','codex.responses',at);
    expect((await facts('match')).textContent).toContain('准入计次3 credits上游 HTTP 状态200Relay 终态记录成功客户端结果需在客户端核对');
    for(const [id,user,key,plan] of [['owner','member','historical-key','codex.responses'],['key','other','other-key','codex.responses'],['plan','other','historical-key','codex.models']]){
      f.seed(id!);receipt.run(id,user,key,plan,at);
      expect((await facts(id!)).textContent).toContain('未读到计次回执');
    }
    f.seed('no-receipt',{status:'error',upstream_status:null});
    expect((await facts('no-receipt')).textContent).toContain('未读到计次回执上游 HTTP 状态未记录Relay 终态记录失败');
    f.db.sqlite.exec('ALTER TABLE credit_admissions RENAME TO unavailable_admissions');
    expect((await facts('match')).textContent).toContain('暂时无法读取回执上游 HTTP 状态200');
  });

  it("keeps a copied Relay record number distinct from the same client-supplied correlation", async () => {
    const f = setup();
    const id = 'audit_23ad034c-ed24-4bf8-8843-bb105c3a6f25';
    f.seed(id, {request_id:'ordinary-client-correlation'});
    f.seed('different-record', {request_id:id});
    const lookup = async (type: string) => (await readRequestHistory(f.env, f.url(`&audit_request=${id}${type}`))).rows.map(row => row.id);
    expect((await readRequestHistory(f.env,f.url('&audit_record_id='+id))).rows.map(row=>row.id)).toEqual([id]);
    expect(await lookup('&audit_request_type=correlation')).toEqual(['different-record']);
    expect(new Set(await lookup(''))).toEqual(new Set([id,'different-record']));
  });

  it("reads the exact audit record despite duplicate correlations, renamed and deleted objects", async () => {
    const f = setup(); f.seed("audit-a", { latency_ms: 42, total_tokens: 0, provider_cost_usd_ticks: 0 }); f.seed("audit-b", { status: "error", upstream_status: null, error_code: "provider_upstream_transport_error" });
    const detail = await readRequestHistory(f.env, f.url("&record=audit-b&audit_request=request-duplicate"));
    expect(detail.detail).toMatchObject({ id: "audit-b", status: "error", requestId: "request-duplicate", latencyMs: null, credentialId: "saved-account", currentKeyName: "Renamed workstation" });
    expect(detail.rows.map(row => row.id)).toEqual(["audit-b", "audit-a"]);
    f.db.sqlite.exec("DELETE FROM api_keys WHERE id = 'historical-key'; UPDATE users SET email = 'renamed@example.com' WHERE id = 'other'");
    const reread = await readRequestHistory(f.env, f.url("&record=audit-a"));
    expect(reread.detail).toMatchObject({ keyId: "historical-key", currentKeyName: null, currentEmail: "renamed@example.com", tokens: 0, costTicks: 0 });
    f.db.sqlite.exec("PRAGMA foreign_keys=OFF; DELETE FROM users WHERE id = 'other'");
    expect((await readRequestHistory(f.env, f.url("&record=audit-a"))).detail).toMatchObject({ userId: "other", currentEmail: null });
    expect(f.reads.filter(sql => sql.includes("FROM request_audit a")).every(sql => !/SELECT \*|credential_defaults|surface_credentials|credit_|codex_auths|subscription_accounts/.test(sql))).toBe(true);
  });

  it("keeps same-label people distinct and rejects unrelated filters without guessing old authority", async () => {
    const f = setup();
    f.db.sqlite.exec("UPDATE users SET email = 'same@example.com' WHERE id IN ('member', 'other')");
    f.seed("audit-member", { user_id: "member", status: "old-verdict", key_id: null, created_at: "2026-06-23T12:00:00.000Z" });
    f.seed("audit-other", { upstream_status: 101, key_id: "missing-key" });
    expect((await readRequestHistory(f.env, f.url("&audit_user=same@example.com"))).rows.map(row => row.id)).toEqual(["audit-other", "audit-member"]);
    expect((await readRequestHistory(f.env, f.url("&audit_user=member"))).rows.map(row => row.id)).toEqual(["audit-member"]);
    expect((await readRequestHistory(f.env, f.url("&audit_result=unknown"))).rows[0]?.status).toBe("unknown");
    expect((await readRequestHistory(f.env, f.url("&audit_from=2026-06-24&audit_result=unknown"))).rows).toEqual([]);
    expect((await readRequestHistory(f.env, f.url("&audit_to=2026-06-22"))).rows).toEqual([]);
    const result = await f.open("/admin?view=audit&record=audit-other");
    expect(await result.text()).toContain("WebSocket 会话完成");
  });

  it("omits forbidden fields and unsafe historical values without inventing missing measurements", async () => {
    const f = setup(); f.seed("audit-old", { route_profile_id: "retired.plan", route: "/v1/files/raw-provider-resource", key_id: null, codex_auth_id: null, upstream_status: null, error_code: "secret-error-contents", request_id: "https://temporary.invalid/token", session_id: "secret-session", response_id: "secret-provider-resource", thread_id: "secret-thread", latency_ms: null, input_tokens: 9, total_tokens: null });
    const history = await readRequestHistory(f.env, f.url("&record=audit-old"));
    expect(history.detail).toMatchObject({ path: null, catalogMethod: null, credentialId: null, tokens: null, inputTokens: 9, latencyMs: null, requestId: null, errorCode: null, unrecognizedError: true });
    expect(JSON.stringify(history)).not.toMatch(/secret-|temporary.invalid|raw-provider-resource|must-not-render/);
    expect(f.reads.find(sql => sql.includes("FROM request_audit a"))).not.toMatch(/session_id|thread_id|response_id|key_hash|upstream_account_id/);
  });

  it("validates bounds, duplicate parameters, dates, directions and filter scopes before SQL", () => {
    const f = setup();
    for (const query of ["&audit_from=2026-02-30", "&audit_from=2026-07-01&audit_to=2026-06-01", "&audit_result=anything", "&record=a&record=b", "&audit_cursor=garbage", "&audit_direction=newer", "&audit_request=cfwd_secret", `&audit_user=${"x".repeat(255)}`]) expect(() => parseRequestHistoryQuery(f.url(query))).toThrow();
    expect(() => parseRequestHistoryQuery(new URL("https://admin.example.test/admin?view=usage&record=a"))).toThrow();
    expect(parseRequestHistoryQuery(f.url("&audit_from=2024-02-29"))).toMatchObject({ from: "2024-02-29" });
  });
});

describe("request history protected router and HTML", () => {
  it("returns an editable date-order error without dropping valid filters or querying history", async () => {
    const f = setup();
    f.seed("matching-error", {status:"error"});
    f.seed("other-result");
    const path = "/admin?view=audit&audit_from=2026-06-25&audit_to=2026-06-24&audit_plan=codex.responses&audit_user=other&audit_result=error&audit_request=request-duplicate";
    const response = await f.open(path);
    expect(response.status).toBe(400);
    const document = new JSDOM(await response.text()).window.document;
    const form = document.querySelector<HTMLFormElement>('form[aria-label="筛选请求记录"]')!;
    expect(form).not.toBeNull();
    for (const [name, value] of new URL(path, f.url()).searchParams) {
      expect((form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement).value).toBe(value);
    }
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("结束日期不能早于开始日期。");
    expect(document.querySelector('[data-request-empty],[data-request-record]')).toBeNull();
    expect(f.reads.some(sql => sql.includes("FROM request_audit a"))).toBe(false);
    const corrected = new URL(path, f.url());
    corrected.searchParams.set("audit_from", "2026-06-24");
    const recovered = await f.open(`${corrected.pathname}${corrected.search}`);
    expect(recovered.status).toBe(200);
    const rows = new JSDOM(await recovered.text()).window.document.querySelectorAll('[data-request-record]');
    expect(Array.from(rows, row => row.getAttribute('data-request-record'))).toEqual(['matching-error']);
    const invalidPage = await f.open(`${path}&range=unsupported`);
    expect(invalidPage.status).toBe(400);
    const ignoredRange = new JSDOM(await invalidPage.text()).window.document;
    expect(ignoredRange.querySelector('[role="alert"]')?.textContent).toBe("结束日期不能早于开始日期。");
    expect(ignoredRange.querySelector('form[aria-label="筛选请求记录"]')).not.toBeNull();
    expect(ignoredRange.querySelector('[name="range"]')).toBeNull();
  });

  it("uses one canonical task address after native GET filtering and history return", async () => {
    const f = setup();
    f.seed("audit-native", {status:"error"});
    f.seed("different-person", {status:"error", user_id:"member"});
    f.seed("different-result", {status:"ok"});
    // Native forms include empty controls in DOM order. A leftover range is not
    // part of request history, so both addresses use one canonical task URL.
    const native = "/admin?view=audit&audit_from=&audit_to=&audit_plan=codex.responses&audit_result=error&audit_user=other&audit_request=request-duplicate";
    const canonical = "/admin?view=audit&range=7d&audit_plan=codex.responses&audit_user=other&audit_result=error&audit_request=request-duplicate";
    const filters = {view:"audit", audit_plan:"codex.responses", audit_user:"other", audit_result:"error", audit_request:"request-duplicate"};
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
    const f = setup(); f.seed("audit-safe", { latency_ms: null, status: "error", error_code: "response_observation_parse_failed" });
    const response = await f.open("/admin?view=audit&audit_result=error&audit_request=request-duplicate&record=audit-safe");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const html = await response.text(); const doc = new JSDOM(html).window.document;
    expect(doc.querySelector('[data-request-detail="audit-safe"]')).not.toBeNull();
    expect(doc.querySelector('[data-request-record="audit-safe"]')).not.toBeNull();
    expect(doc.querySelector('form[data-dashboard-search]')?.getAttribute("action")).toBe("/admin#request-history");
    expect(doc.querySelector('form[data-dashboard-search] input[name="view"]')?.getAttribute("value")).toBe("audit");
    expect(doc.querySelector('form[data-dashboard-search] input[name="audit_request"]')?.getAttribute("value")).toBe("request-duplicate");
    expect(doc.querySelector('select[name="audit_result"]')?.getAttribute("name")).toBe("audit_result");
    expect(doc.querySelector('a[aria-label="收起请求详情"]')?.getAttribute("href")).toContain("audit_result=error");
    expect(html).toContain("不单独证明 SSE 终止成功");
    expect(html).toContain("不单独证明客户任务失败");
    expect(html).toContain("请求方法（记录）</dt><dd>未记录");
    expect(html).toContain("记录耗时</dt><dd>未记录");
    expect(html).not.toContain("must-not-render-key-hash");
    expect(f.fetchCalls).toHaveLength(0);
  });

  it("distinguishes missing records, empty results, invalid input and failed reads", async () => {
    const f = setup();
    expect(await (await f.open("/admin?view=audit&record=absent")).text()).toContain("未找到保留记录");
    expect(await (await f.open("/admin?view=audit&audit_request=absent")).text()).toContain("没有符合筛选的保留记录");
    expect((await f.open("/admin?view=audit&audit_from=bad")).status).toBe(400);
    f.db.sqlite.exec("DROP TABLE request_audit");
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => log.mockRestore());
    const failed = await f.open("/admin?view=audit&record=absent");
    expect(failed.status).toBe(503);
    expect(new JSDOM(await failed.text()).window.document.querySelector("[data-dashboard-unavailable]")?.textContent).toContain("当前数据读取失败");
  });

  it.each(["2026-02-30T12:00:00.000Z", "2026-06-24T24:00:00.000Z"])("rejects a normalized cursor instant as invalid input: %s", async timestamp => {
    const f = setup(); f.seed("audit-retained");
    const cursor = btoa(JSON.stringify([timestamp, "audit-retained"])).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const path = `/admin?view=audit&audit_cursor=${cursor}&audit_direction=older`;
    expect(() => parseRequestHistoryQuery(new URL(path, "https://admin.example.test"))).toThrow("invalid request history cursor");
    const response = await f.open(path);
    expect(response.status).toBe(400);
    const document = new JSDOM(await response.text()).window.document;
    expect(document.querySelector("[data-dashboard-unavailable]")).toBeNull();
    expect(document.querySelector("[data-request-record]")).toBeNull();
    expect(document.querySelector("h1")?.textContent).toBe("页面参数不正确");
    const recovery = [...document.querySelectorAll("a")].find(link => link.textContent === "打开默认页面");
    expect(recovery?.getAttribute("href")).toBe("/admin");
    expect((await f.open(recovery!.getAttribute("href")!)).status).toBe(200);
  });

  it("rechecks D1 role/status for HTML and JSON Accept deep links and rejects members", async () => {
    const f = setup(); f.seed("audit-private");
    for (const accept of ["text/html", "application/json"]) {
      const denied = await f.open("/admin?view=audit&record=audit-private", "member", undefined, accept);
      expect(denied.status).toBe(404);
      expect(await denied.text()).not.toMatch(/saved-account|audit-private|other@example.com|historical-key/);
    }
    const cookie = await createConsoleSession(f.env, { id: "admin", email: "admin@example.com", sessionEpoch: 0 }, new Date(at));
    f.db.sqlite.exec("UPDATE users SET role='user' WHERE id='admin'");
    expect((await f.open("/admin?view=audit&record=audit-private", "admin", cookie)).status).toBe(404);
    f.db.sqlite.exec("UPDATE users SET role='admin', status='disabled' WHERE id='admin'");
    expect((await f.open("/admin?view=audit&record=audit-private", "admin", cookie, "application/json")).status).toBe(403);
  });
});

it("shows service names across history, grouping and export without widening personal usage", async () => {
  const f = setup();
  f.db.sqlite.exec(`
    INSERT INTO users (id, account_kind, display_name, role, status, login_capable, created_at, updated_at)
      VALUES ('usr_service_record', 'service', 'Daily builds', 'user', 'active', 0, 't', 't');
    INSERT INTO codex_auths (id, kind, label, status, created_at, updated_at)
      VALUES ('test-a', 'shared', 'Primary', 'active', 't', 't'), ('test-b', 'shared', 'Reserve', 'active', 't', 't');
    INSERT INTO usage_daily (user_id, day, route_profile_id, response_model, requests, ok_requests, total_tokens, token_measurements, first_seen_at, last_seen_at)
      VALUES ('usr_service_record','2026-06-24','codex.responses','model-a',2,2,70,2,'t','t');
  `);
  for (const [connection, tokens] of [["test-a", 50], ["test-b", 20]] as const) {
    f.seed(connection, {user_id:"usr_service_record", key_id:null, codex_auth_id:connection, response_model:"model-a", total_tokens:tokens});
  }
  const report = "/admin?view=usage&range=7d&q=builds";
  const page = async (path:string) => {
    const response = await f.open(path);
    expect(response.status).toBe(200);
    return new JSDOM(await response.text()).window.document;
  };
  const history = await page("/admin?view=audit");
  expect(history.querySelector(".request-table tbody")?.textContent).toContain("Daily builds");
  const doc = await page(report);
  expect([...doc.querySelectorAll(".usage-group summary strong")].map(node=>node.textContent)).toEqual(["Codex · Primary","Codex · Reserve"]);
  expect([...doc.querySelectorAll(".usage-record-identity > .record-subline:first-of-type")].map(node=>node.textContent))
    .toEqual(["Codex · Daily builds","Codex · Daily builds"]);
  const controls = [...doc.querySelectorAll(".usage-record-inspect")].map(button=>button.getAttribute("aria-label"));
  expect(controls).toEqual([expect.stringContaining("Primary"),expect.stringContaining("Reserve")]);
  const exportHref=doc.querySelector<HTMLAnchorElement>("a[download]")!.getAttribute("href")!;
  const exported=await (await f.open(exportHref,"admin",undefined,"application/json")).json();
  expect(exported).toMatchObject({granularity:"user_plan_model_upstream", totals:{requests:2,total_tokens:70},
    rows:[{display_name:"Daily builds",upstream_label:"Primary",total_tokens:50},{display_name:"Daily builds",upstream_label:"Reserve",total_tokens:20}]});
  for (const [group,label] of [["user","Daily builds"],["model","Codex · model-a"]]) {
    const grouped = await page(report+"&group="+group);
    expect(grouped.querySelectorAll(".usage-group")).toHaveLength(1);
    expect(grouped.querySelector("summary strong")?.textContent).toBe(label);
    expect(grouped.querySelectorAll(".usage-record")).toHaveLength(2);
    expect(grouped.querySelector(".usage-period-links a")?.getAttribute("href")).toContain("group="+group);
    expect(grouped.querySelector("a[download]")?.getAttribute("href")).toBe(exportHref);
  }
  for (const suffix of ["&group=other", "&group=model&group=user"]) expect((await f.open(report+suffix)).status).toBe(400);
  expect((await f.open("/me/usage?breakdown=upstream", "member", undefined, "application/json")).status).toBe(400);
  expect((await f.open(exportHref, "member", undefined, "application/json")).status).toBe(403);
});
