import { describe, expect, it, onTestFinished } from "vitest";
import { JSDOM } from "jsdom";
import { readRequestHistory } from "../../src/console/request-history";
import { parseRequestHistoryQuery } from "../../src/console/request-history-query";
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

/** The organization request list at one filtered address. */
function history(f: ReturnType<typeof setup>, query: string) {
  const url = f.url(query);
  return readRequestHistory(f.env, parseRequestHistoryQuery(url), url.pathname + url.search);
}

describe("request list key and connection filters", () => {
  it("narrows the retained list to one key or one connection and rejects malformed identifiers", async () => {
    const f = setup();
    f.request({ key_id: "member-laptop", credential_id: "team-a" });
    f.request({ key_id: "member-ci", credential_id: "team-b" });
    f.request({ key_id: "other-key", user_id: "other", credential_id: "team-a" });
    const byKey = await history(f, "&audit_key=member-ci");
    expect(byKey.rows.map(row => row.keyId)).toEqual(["member-ci"]);
    const byConnection = await history(f, "&audit_credential=team-a");
    expect(byConnection.rows.map(row => row.keyId).sort()).toEqual(["member-laptop", "other-key"]);
    const both = await history(f, "&audit_credential=team-a&audit_key=member-ci");
    expect(both.rows).toEqual([]);
    expect(byKey.nextUrl ?? byKey.listUrl).toContain("audit_key=member-ci");
    for (const bad of ["audit_key=bad%20key", "audit_credential=a%27--"]) expect(() => parseRequestHistoryQuery(f.url(`&${bad}`))).toThrow();
  });

  it("keeps the result filter while one connection is selected", async () => {
    const f = setup();
    f.request({ id: "a-ok", credential_id: "team-a" });
    f.request({ id: "a-error", credential_id: "team-a", status: "error" });
    f.request({ id: "b-error", credential_id: "team-b", status: "error" });
    expect((await history(f, "&audit_credential=team-a&audit_result=error")).rows.map(row => row.id)).toEqual(["a-error"]);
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
    const person = await f.open("/admin?view=people&person=Build%20Admin%2001&section=identity");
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
    const week = await readRequestSummary(f.env, parseRequestHistoryQuery(f.url("&audit_from=2026-06-18&audit_to=2026-06-24")), now);
    expect(week.results).toEqual({ all: 4, ok: 2, error: 2, unknown: 0 });
    expect(week.trend?.find(day => day.day === "2026-06-24")).toEqual({ day: "2026-06-24", observed: 3, failed: 1 });
    expect(week.failing).toEqual([{ plan: "codex.responses", failed: 2, total: 3 }]);
    const codex = await readRequestSummary(f.env, parseRequestHistoryQuery(f.url("&audit_plan=xai.responses&audit_from=2026-06-24&audit_to=2026-06-24")), now);
    expect(codex.results).toEqual({ all: 1, ok: 1, error: 0, unknown: 0 });
    const byKey = await readRequestSummary(f.env, parseRequestHistoryQuery(f.url("&audit_key=member-ci")), now);
    expect(byKey.results).toBeNull();
    expect(byKey.partial).toBe(true);
    expect(byKey.period).toMatchObject({ source: "recent", capped: false });
    expect(byKey.period.days).toHaveLength(7);
  });

  it("summarizes refusals of the same period under the list's key, connection and service as lower bounds", async () => {
    const f = setup();
    f.denial({ day: "2026-06-24", key: "member-laptop", user: "member", reason: "reauth_required", denials: 5 });
    f.denial({ day: "2026-06-23", key: "member-laptop", user: "member", reason: "reauth_required", denials: 3 });
    f.denial({ day: "2026-06-24", key: "member-ci", user: "member", credential: "team-b", reason: "surface_credit_exhausted", denials: 4 });
    f.denial({ day: "2026-06-24", key: "other-key", user: "other", grant: "surface:grok", reason: "surface_credit_exhausted", denials: 9 });
    f.denial({ day: "2026-05-01", key: "member-laptop", user: "member", reason: "reauth_required", denials: 50 });
    const read = (query: string) => readRequestSummary(f.env, parseRequestHistoryQuery(f.url(query)), now);
    const all = await read("");
    expect(all.denials?.total).toBe(21);
    expect(all.denials?.reasons.map(row => [row.reason, row.count, row.keys])).toEqual([["surface_credit_exhausted", 13, 2], ["reauth_required", 8, 1]]);
    expect((await read("&audit_key=member-laptop")).denials?.reasons.map(row => [row.reason, row.count])).toEqual([["reauth_required", 8]]);
    expect((await read("&audit_credential=team-b")).denials?.total).toBe(4);
    expect((await read("&audit_user=member@example.com")).denials?.total).toBe(12);
    expect((await read("&audit_plan=codex.responses")).denials?.total).toBe(12);
    const exact = await read("&audit_request=req-1");
    // The trend cannot follow an ID either, and says so.
    expect(exact.partial).toBe(true);
    expect(exact.denialsApplicable).toBe(false);
    expect(exact.denials).toEqual({ total: 0, reasons: [] });
  });

  it("renders refusals as at-least counts with reason words and keeps the list free of refused requests", async () => {
    const f = setup();
    f.request({ status: "ok" });
    f.denial({ day: "2026-06-24", key: "member-laptop", user: "member", reason: "reauth_required", denials: 5 });
    const { doc, response } = await f.open("/admin?view=requests&audit_key=member-laptop");
    expect(response.status).toBe(200);
    const summary = doc.querySelector('[data-denial-summary="denied"]');
    expect(summary?.querySelector("[data-denials]")?.textContent).toBe("至少 5 次");
    expect(summary?.querySelector('[data-denial-reason="reauth_required"]')?.textContent).toContain("连接需要重新连接");
    expect(summary?.querySelector('a[href*="view=timeline"]')?.getAttribute("href")).toContain("subject=api_key%3Amember-laptop");
    expect(doc.querySelectorAll("[data-request-record]")).toHaveLength(1);
    expect(doc.querySelector('[data-result-filter="all"] b')).toBeNull();
    const none = await f.open("/admin?view=requests&audit_key=member-ci");
    expect(none.doc.querySelector('[data-denial-summary="none"] [data-denials]')?.textContent).toBe("0 次");
  });
});
