import { describe, expect, it, onTestFinished } from "vitest";
import { JSDOM } from "jsdom";
import { readRequestHistory } from "../../src/console/request-history";
import { parseRequestHistoryQuery } from "../../src/console/request-history-query";
import { requestPeriod } from "../../src/console/request-period";
import { readRequestSummary } from "../../src/console/request-summary";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { seedCredential, seedKey, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { makeFixture } from "../router/fixture";

const now = new Date("2026-06-24T12:00:00.000Z");
const at = now.toISOString();

function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const fixture = makeFixture({ env: { DB: db.binding } });
  for (const id of ["admin", "member", "other"]) seedUser(db, { id, email: `${id}@example.com`, role: id === "admin" ? "admin" : "user", at });
  seedKey(db, { id: "member-laptop", user_id: "member", key_prefix: "prefix_a", key_hash: "hash-a", name: "Laptop", at });
  seedKey(db, { id: "member-ci", user_id: "member", key_prefix: "prefix_b", key_hash: "hash-b", name: "CI", at });
  seedKey(db, { id: "other-key", user_id: "other", key_prefix: "prefix_c", key_hash: "hash-c", name: "Desk", at });
  seedCredential(db, { id: "team-a", label: "Team A", at });
  seedCredential(db, { id: "team-b", label: "Team B", at });
  let n = 0;
  const request = (changes: Record<string, string | number | null>) => {
    const row = { id: `r-${++n}`, request_id: `req-${n}`, plan_id: "codex.responses", user_id: "member", key_id: "member-laptop", credential_id: "team-a", status: "ok", upstream_status: 200, created_at: at, ...changes };
    const fields = Object.keys(row);
    db.sqlite.prepare(`INSERT INTO request_audit (${fields.join(",")}) VALUES (${fields.map(() => "?").join(",")})`).run(...Object.values(row));
  };
  const denial = (row: { day: string; key: string; user: string; grant?: string; credential?: string; reason: string; denials: number }) =>
    db.sqlite.prepare("INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(row.day, row.key, row.user, row.grant ?? "surface:codex", row.credential ?? "team-a", row.reason, row.denials, `${row.day}T01:00:00.000Z`, `${row.day}T02:00:00.000Z`);
  const url = (query = "") => new URL(`https://admin.example.test/admin?view=requests${query}`);
  const open = async (path: string) => {
    const session = await createConsoleSession(fixture.env, { id: "admin", email: "admin@example.com", sessionEpoch: 0 }, now);
    const response = await handleRequest(new Request(`https://admin.example.test${path}`, { headers: { Cookie: `__Host-agency-console=${session}`, Accept: "text/html" } }), fixture.env, fixture.ctx, { ...fixture.deps, now: () => now });
    return { response, doc: new JSDOM(await response.text()).window.document };
  };
  return { ...fixture, db, request, denial, url, open };
}

/** The records of the organization request list at one filtered address. */
async function records(f: ReturnType<typeof setup>, query: string) {
  const url = f.url(query);
  const model = await readRequestHistory(f.env, parseRequestHistoryQuery(url), url.pathname + url.search, now);
  if (model.state !== "list") throw new Error(`expected a list, not ${model.state}`);
  return model.records!.rows;
}

/** What the page shows beside its list at one filtered address. */
function summary(f: ReturnType<typeof setup>, search: string) {
  const query = parseRequestHistoryQuery(f.url(search));
  return readRequestSummary(f.env, query, requestPeriod(query, now)!);
}

describe("request list key and connection filters", () => {
  it("narrows the retained list to one key or one connection and rejects malformed identifiers", async () => {
    const f = setup();
    f.request({ key_id: "member-laptop", credential_id: "team-a" });
    f.request({ key_id: "member-ci", credential_id: "team-b" });
    f.request({ key_id: "other-key", user_id: "other", credential_id: "team-a" });
    const byKey = await records(f, "&audit_key=member-ci");
    expect(byKey.map(row => row.keyId)).toEqual(["member-ci"]);
    const byConnection = await records(f, "&audit_credential=team-a");
    expect(byConnection.map(row => row.keyId).sort()).toEqual(["member-laptop", "other-key"]);
    expect(await records(f, "&audit_credential=team-a&audit_key=member-ci")).toEqual([]);
    for (const bad of ["audit_key=bad%20key", "audit_credential=a%27--"]) expect(() => parseRequestHistoryQuery(f.url(`&${bad}`))).toThrow();
  });

  it("keeps the result filter while one connection is selected", async () => {
    const f = setup();
    f.request({ id: "a-ok", credential_id: "team-a" });
    f.request({ id: "a-error", credential_id: "team-a", status: "error" });
    f.request({ id: "b-error", credential_id: "team-b", status: "error" });
    expect((await records(f, "&audit_credential=team-a&audit_result=error")).map(row => row.id)).toEqual(["a-error"]);
  });

  it("finds an account by its email in any case and says when there is no such account", async () => {
    const f = setup();
    f.request({ id: "mine" });
    f.request({ id: "theirs", user_id: "other", key_id: "other-key" });
    const read = async (query: string) => {
      const { doc } = await f.open(`/admin?view=requests${query}`);
      return { rows: [...doc.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record")), empty: doc.querySelector("[data-request-empty]")?.getAttribute("data-request-empty") ?? null,
        keys: [...doc.querySelectorAll('select[name="audit_key"] option')].map(option => option.getAttribute("value")).filter(Boolean).sort() };
    };
    expect(await read("&audit_user=Member@Example.com")).toEqual({ rows: ["mine"], empty: null, keys: ["member-ci", "member-laptop"] });
    expect(await read("&audit_user=nobody@example.com")).toEqual({ rows: [], empty: "account", keys: [] });
    // A key of another account never makes that account's keys the choices.
    const mixed = await read("&audit_user=member&audit_key=other-key");
    expect(mixed.rows).toEqual([]);
    expect(mixed.keys).toEqual(expect.arrayContaining(["member-ci", "member-laptop"]));
    expect((await read("&audit_cursor=gone&audit_direction=older")).empty).toBe("position");
  });

  it("finds an account whose ID contains spaces, from its own page and from the filter form", async () => {
    const f = setup();
    seedUser(f.db, { id: "Build Admin 01", email: "build@example.com", at: "2026-06-01T00:00:00.000Z" });
    seedKey(f.db, { id: "build-key", user_id: "Build Admin 01", at: "2026-06-01T00:00:00.000Z" });
    f.request({ id: "spaced", user_id: "Build Admin 01", key_id: "build-key" });
    f.request({ id: "mine" });
    const person = await f.open("/admin?view=people&person=Build%20Admin%2001");
    const link = person.doc.querySelector('a[href*="audit_user="]')!.getAttribute("href")!;
    const { doc, response } = await f.open(link);
    expect(response.status).toBe(200);
    expect([...doc.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"))).toEqual(["spaced"]);
    // The form the page returns can be sent again unchanged.
    const field = doc.querySelector<HTMLInputElement>('input[name="audit_user"]')!;
    expect(field.value).toBe("Build Admin 01");
    expect(field.checkValidity()).toBe(true);
    expect(() => parseRequestHistoryQuery(f.url("&audit_user=a%00b"))).toThrow();
  });

  it("offers the filtered account's own keys, never another account's", async () => {
    const f = setup();
    const { doc, response } = await f.open("/admin?view=requests&audit_user=member@example.com");
    expect(response.status).toBe(200);
    const keys = [...doc.querySelectorAll('select[name="audit_key"] option')].map(option => option.getAttribute("value"));
    expect(keys).toContain("member-ci");
    expect(keys).toContain("member-laptop");
    expect(keys).not.toContain("other-key");
    const connections = [...doc.querySelectorAll('select[name="audit_credential"] option')].map(option => option.getAttribute("value"));
    expect(connections).toEqual(expect.arrayContaining(["team-a", "team-b"]));
  });
});

describe("request summary beside the list", () => {
  it("counts results by date and operation from the daily aggregate and withholds counts it cannot narrow", async () => {
    const f = setup();
    f.request({ status: "ok" });
    f.request({ status: "error", upstream_status: 502 });
    f.request({ status: "error", upstream_status: 502, created_at: "2026-06-20T08:00:00.000Z" });
    f.request({ status: "ok", plan_id: "xai.responses" });
    f.request({ status: "ok", created_at: "2026-06-01T08:00:00.000Z" });
    const week = await summary(f, "&audit_from=2026-06-18&audit_to=2026-06-24");
    expect(week.partial).toBe(false);
    // A day without a request is a day of the trend, not a gap in it.
    expect(week.trend).toEqual([
      { day: "2026-06-18", observed: 0, failed: 0 }, { day: "2026-06-19", observed: 0, failed: 0 }, { day: "2026-06-20", observed: 1, failed: 1 },
      { day: "2026-06-21", observed: 0, failed: 0 }, { day: "2026-06-22", observed: 0, failed: 0 }, { day: "2026-06-23", observed: 0, failed: 0 },
      { day: "2026-06-24", observed: 3, failed: 1 }
    ]);
    expect(week.failing).toEqual([{ plan: "codex.responses", failed: 2, total: 3 }]);
    const operation = await summary(f, "&audit_plan=xai.responses&audit_from=2026-06-24&audit_to=2026-06-24");
    expect(operation.trend).toEqual([{ day: "2026-06-24", observed: 1, failed: 0 }]);
    expect(operation.failing).toEqual([]);
    const byKey = await summary(f, "&audit_key=member-ci");
    expect(byKey.partial).toBe(true);
    expect(byKey.failing).toEqual([]);
    // The results carry a count only where the trend describes the same requests.
    const counts = async (query: string) => {
      const { doc } = await f.open(`/admin?view=requests${query}`);
      return ["all", "ok", "error", "denied"].map(id => doc.querySelector(`nav[aria-label="结果"] [data-choice="${id}"] span`)?.textContent ?? null);
    };
    expect(await counts("")).toEqual(["4", "2", "2", "0"]);
    expect(await counts("&audit_plan=xai.responses")).toEqual(["1", "1", "0", "0"]);
    expect(await counts("&audit_key=member-ci")).toEqual([null, null, null, "0"]);
  });

  it("names the service of an operation only when another service's failing operation has the same name", async () => {
    const f = setup();
    f.request({ status: "error" });
    f.request({ status: "error", plan_id: "codex.models" });
    f.request({ status: "error", plan_id: "grok.responses" });
    const { doc } = await f.open("/admin?view=requests");
    const name = (plan: string) => doc.querySelector(`[data-failing-plan="${plan}"] a>span`)!.textContent!;
    expect(name("codex.responses")).toContain("Codex");
    expect(name("grok.responses")).toContain("Grok");
    expect(name("codex.models")).not.toContain("Codex");
  });

  it("says which part cannot be read and keeps the others and the list", async () => {
    const f = setup();
    f.request({ status: "error" });
    f.denial({ day: "2026-06-24", key: "member-laptop", user: "member", reason: "reauth_required", denials: 5 });
    const page = async (query = "") => (await f.open(`/admin?view=requests${query}`)).doc;
    const count = (doc: Document, id: string) => doc.querySelector(`nav[aria-label="结果"] [data-choice="${id}"] span`)?.textContent ?? null;
    f.db.failReads(/SELECT substr\(hour/, { times: 1 });
    const trend = await page();
    expect(trend.querySelector("[data-trend-scope] [data-read-state=unavailable] a")?.getAttribute("href")).toContain("view=requests");
    // An unread total is absent, never zero.
    expect(["all", "ok", "error", "denied"].map(id => count(trend, id))).toEqual([null, null, null, "至少 5"]);
    expect(trend.querySelector("[data-failing-plan]")).not.toBeNull();
    expect(trend.querySelectorAll("[data-request-record]")).toHaveLength(1);
    f.db.failReads(/HAVING failed/, { times: 1 });
    const failing = await page();
    expect(failing.querySelectorAll("[data-read-state=unavailable]")).toHaveLength(1);
    expect(failing.querySelector("[data-failing-plan]")).toBeNull();
    expect(count(failing, "error")).toBe("1");
    f.db.failReads("admission_denials", { times: 1 });
    const refusals = await page("&audit_result=denied");
    expect(refusals.querySelector('[data-denial-summary="unavailable"] [data-read-state="unavailable"]')).not.toBeNull();
    expect(count(refusals, "denied")).toBeNull();
  });

  it("shows no one else's requests for an account that does not exist", async () => {
    const f = setup();
    f.request({});
    const { doc } = await f.open("/admin?view=requests&audit_user=nobody");
    expect(doc.querySelector('[data-request-empty="account"]')).not.toBeNull();
    expect(doc.querySelector("[data-trend-scope]")).toBeNull();
  });

  it("offers to clear the filters only while the address narrows the list", async () => {
    const f = setup();
    const clear = async (query: string) => (await f.open(`/admin?view=requests${query}`)).doc.querySelectorAll('form[aria-label="筛选请求记录"] a').length;
    expect([await clear(""), await clear("&audit_plan=codex.responses")]).toEqual([0, 1]);
  });

  it("covers the chosen dates, the last 7 days without any, and never more than retention holds", () => {
    const period = (from: string, to: string, request = "") => requestPeriod({ from, to, request }, now);
    expect(period("", "")).toEqual({ from: "2026-06-18", to: "2026-06-24" });
    expect(period("2026-06-01", "")).toEqual({ from: "2026-06-01", to: "2026-06-24" });
    expect(period("", "2026-06-10")).toEqual({ from: "2026-06-04", to: "2026-06-10" });
    expect(period("2026-06-20", "2026-07-20")).toEqual({ from: "2026-06-20", to: "2026-06-24" });
    // The day before the last 30 still holds records until the retention cut passes them.
    expect(period("2026-01-01", "2026-06-24")).toEqual({ from: "2026-05-25", to: "2026-06-24" });
    expect(period("", "", "a-request")).toBeNull();
    expect(period("2026-06-20", "", "a-request")).toEqual({ from: "2026-06-20", to: "2026-06-24" });
  });

  it("summarizes refusals of the same period under the list's key, connection and service as lower bounds", async () => {
    const f = setup();
    f.denial({ day: "2026-06-24", key: "member-laptop", user: "member", reason: "reauth_required", denials: 5 });
    f.denial({ day: "2026-06-23", key: "member-laptop", user: "member", reason: "reauth_required", denials: 3 });
    f.denial({ day: "2026-06-24", key: "member-ci", user: "member", credential: "team-b", reason: "surface_credit_exhausted", denials: 4 });
    f.denial({ day: "2026-06-24", key: "other-key", user: "other", grant: "surface:grok", reason: "surface_credit_exhausted", denials: 9 });
    f.denial({ day: "2026-05-01", key: "member-laptop", user: "member", reason: "reauth_required", denials: 50 });
    const read = (query: string) => summary(f, query);
    const all = await read("");
    expect(all.denials?.total).toBe(21);
    expect(all.denials?.reasons.map(row => [row.reason, row.count, row.keys])).toEqual([["surface_credit_exhausted", 13, 2], ["reauth_required", 8, 1]]);
    expect((await read("&audit_key=member-laptop")).denials?.reasons.map(row => [row.reason, row.count])).toEqual([["reauth_required", 8]]);
    expect((await read("&audit_credential=team-b")).denials?.total).toBe(4);
    expect((await read("&audit_user=member@example.com")).denials?.total).toBe(12);
    expect((await read("&audit_plan=codex.responses")).denials?.total).toBe(12);
  });

  it("renders refusals as at-least counts with reason words and keeps the list free of refused requests", async () => {
    const f = setup();
    f.request({ status: "ok" });
    f.denial({ day: "2026-06-24", key: "member-laptop", user: "member", reason: "reauth_required", denials: 5 });
    const { doc: list } = await f.open("/admin?view=requests&audit_key=member-laptop");
    expect(list.querySelectorAll("[data-request-record]")).toHaveLength(1);
    expect(list.querySelector("[data-denial-summary]")).toBeNull();
    const choice = list.querySelector('[data-choice="denied"]')!;
    expect(choice.querySelector("span")?.textContent).toBe("至少 5");
    const { doc, response } = await f.open(choice.getAttribute("href")!);
    expect(response.status).toBe(200);
    expect(doc.querySelectorAll("[data-request-record]")).toHaveLength(0);
    const refusals = doc.querySelector('[data-denial-summary="denied"]')!;
    expect(refusals.getAttribute("data-denials")).toBe("5");
    const reason = refusals.querySelector('[data-denial-reason="reauth_required"]')!;
    expect(reason.textContent).toContain("连接需要重新连接");
    expect(reason.querySelector('[data-label="次数"]')?.textContent).toBe("至少 5");
    const timeline = new URL(refusals.querySelector('a[href*="view=timeline"]')!.getAttribute("href")!, "https://admin.example.test").searchParams;
    expect(Object.fromEntries(timeline)).toMatchObject({ subject: "api_key:member-laptop", kind_filter: "denials", window: "7d" });
    const none = await f.open("/admin?view=requests&audit_key=member-ci&audit_result=denied");
    expect(none.doc.querySelector('[data-denial-summary="none"] [data-request-empty="denied"]')).not.toBeNull();
    // An identifier names an admitted request, so a lookup offers no refusals.
    const lookup = await f.open("/admin?view=requests&audit_request=req-1");
    expect(lookup.doc.querySelectorAll("[data-request-record]")).toHaveLength(1);
    expect(lookup.doc.querySelector('[data-choice="ok"]')).not.toBeNull();
    expect(lookup.doc.querySelector('[data-choice="denied"]')).toBeNull();
  });
});
