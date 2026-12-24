import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedUser } from "../support/rows";

// The inbox's request totals over a range of whole UTC days: the default page and an explicit
// range read the same days, each total leads to exactly the records it counts, an unreadable
// aggregate never reads as zero, and a later read clock alone is not a change.

const NOW = new Date("2026-06-24T12:00:00.000Z");
const IDENTITY = { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null } as const;

function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = { DB: db.binding, EGRESS_PROXY: { fetch: async () => new Response(null) }, EGRESS_PROXY_SECRET: "s" } as unknown as Env;
  seedUser(db, { id: "admin", email: "admin@example.test", role: "admin" });
  seedUser(db, { id: "member", email: "member@example.test" });
  seedCredential(db, { id: "team" });
  seedKey(db, { id: "member-key", user_id: "member", bindings: { "surface:codex": "team" } });
  const request = db.sqlite.prepare("INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, created_at) VALUES (?, 'codex.responses', 'member', 'member-key', 'team', ?, ?)");
  // The seven UTC days ending today are 06-18..06-24; both edges are inside, their neighbours outside.
  for (const [id, status, at] of [
    ["before", "error", "2026-06-17T23:59:59.999Z"], ["first-day", "ok", "2026-06-18T00:00:00.000Z"],
    ["today", "ok", "2026-06-24T00:00:00.000Z"], ["final", "error", "2026-06-24T23:59:59.999Z"],
    ["next-day", "error", "2026-06-25T00:00:00.000Z"]
  ]) request.run(id, status, at);
  return { db, env };
}

async function read(env: Env, search: string, now = NOW) {
  const response = await consoleResponse({ env, url: new URL(`https://admin.example.test/admin${search}`), identity: IDENTITY, now,
    requestId: "req_inbox_requests", loadCodexAccount: async () => { throw new Error("The inbox never reads a Codex account"); } });
  return { status: response.status, document: new JSDOM(await response.text()).window.document };
}

async function open(env: Env, search: string, now = NOW) {
  const page = await read(env, search, now);
  expect(page.status).toBe(200);
  return page.document;
}

const requests = (document: Document) => document.querySelector("section#inbox-requests")!;
const totals = (document: Document) => [...requests(document).querySelectorAll("[data-metric]")].map(node => node.textContent);
const revision = (document: Document) => document.querySelector("main")?.getAttribute("data-console-revision");

describe("inbox request totals", () => {
  it("reads the same inclusive UTC seven days by default as an explicit 7d range", async () => {
    const { env } = setup();
    const implicit = await open(env, "");
    const explicit = await open(env, "?view=inbox&range=7d");
    // first-day, today and final are inside; final alone is a failure.
    expect(totals(implicit)).toEqual(["3", "1", "0"]);
    expect(totals(explicit)).toEqual(totals(implicit));
    expect(requests(implicit).querySelector('.segment a[aria-current="true"]')?.getAttribute("href")).toBe("/admin?view=inbox&range=7d#inbox-requests");
  });

  it("leads each total to exactly the records it counts", async () => {
    const { env } = setup();
    const links = [...requests(await open(env, "?view=inbox&range=7d")).querySelectorAll<HTMLAnchorElement>('a[href*="view=requests"]')];
    const listed = async (href: string) => [...(await open(env, href.slice("/admin".length))).querySelectorAll("[data-request-record]")]
      .map(row => row.getAttribute("data-request-record")).sort();
    const all = links.find(link => !link.href.includes("audit_result"))!.getAttribute("href")!;
    const failed = links.find(link => link.href.includes("audit_result=error"))!.getAttribute("href")!;
    expect(Object.fromEntries(new URL(failed, "https://console.invalid").searchParams)).toEqual({ view: "requests", audit_from: "2026-06-18", audit_to: "2026-06-24", audit_result: "error" });
    expect(await listed(all)).toEqual(["final", "first-day", "today"]);
    expect(await listed(failed)).toEqual(["final"]);
  });

  it("states the totals as unreadable, never zero, while the rest of the inbox stays readable", async () => {
    const { db, env } = setup();
    const failure = db.failReads("request_outcomes_hourly");
    const document = await open(env, "?view=inbox&range=7d");
    expect(failure.fired).toBeGreaterThan(0);
    expect(requests(document).querySelector("[role=alert][data-read-state=unavailable]")).not.toBeNull();
    expect(requests(document).querySelector("[data-metric]")).toBeNull();
    expect(document.querySelector('section[aria-label="待处理"]')).not.toBeNull();
  });

  it("keeps the pending items and totals when only the latest changes cannot be read", async () => {
    const { db, env } = setup();
    const failure = db.failReads(/FROM control_changes c WHERE/);
    const document = await open(env, "?view=inbox&range=7d");
    expect(failure.fired).toBeGreaterThan(0);
    const retry = document.querySelector('[role=alert][data-read-state=unavailable] a');
    expect(retry?.getAttribute("href")).toBe("/admin?view=inbox&range=7d");
    expect(totals(document)).toEqual(["3", "1", "0"]);
    expect(document.querySelector('section[aria-label="待处理"]')).not.toBeNull();
  });

  it("states the checks as unreadable, never all clear, while the totals and changes stay readable", async () => {
    const { db, env } = setup();
    const failure = db.failReads("probes");
    const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const document = await open(env, "?view=inbox&range=7d");
    expect(failure.fired).toBeGreaterThan(0);
    const pending = document.querySelector('section[aria-label="待处理"]')!;
    expect(pending.querySelector("[role=alert][data-read-state=unavailable] a")?.getAttribute("href")).toBe("/admin?view=inbox&range=7d");
    expect(pending.querySelector("[data-attention],[data-checked-scope]")).toBeNull();
    expect(document.querySelectorAll("[data-read-state=unavailable],[data-checked-scope]")).toHaveLength(1);
    // The heading neither counts nor clears what was not read.
    expect(document.querySelector("h1")?.textContent).toBe("待处理");
    expect(totals(document)).toEqual(["3", "1", "0"]);
    // The page answers 200, so this line is the only trace of the failure.
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([expect.objectContaining({ event: "console_read_degraded", view: "inbox", read: "attention" })]);
  });

  it("changes the quiet-read revision for a new request, not for a later read clock on the same UTC day", async () => {
    const { db, env } = setup();
    const first = revision(await open(env, "?view=inbox&range=7d"));
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(revision(await open(env, "?view=inbox&range=7d", new Date("2026-06-24T12:02:00.000Z")))).toBe(first);
    db.sqlite.prepare("INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, created_at) VALUES ('later', 'codex.responses', 'member', 'member-key', 'team', 'ok', '2026-06-24T12:03:00.000Z')").run();
    const changed = await open(env, "?view=inbox&range=7d", new Date("2026-06-24T12:04:00.000Z"));
    expect(revision(changed)).not.toBe(first);
    expect(totals(changed)).toEqual(["4", "1", "0"]);
  });

  it.each(["view=inbox&range=today", "view=inbox&range=all", "view=inbox&range=7d&range=30d", "view=inbox&range=7d&day=2026-06-24"])(
    "rejects %s before reading the totals", async query => {
      const { db, env } = setup();
      const failure = db.failReads("request_outcomes_hourly");
      const page = await read(env, `?${query}`);
      expect(page.status).toBe(400);
      expect(failure.fired).toBe(0);
      expect(page.document.querySelector("[data-error-code]")?.getAttribute("data-error-code")).toBe("invalid_query");
      expect(page.document.querySelector('a[href="/admin?view=inbox"]')).not.toBeNull();
    });
});
