import { JSDOM } from "jsdom";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { createTestD1, type TestD1 } from "../support/sqlite-d1";
import { makeFixture } from "../router/fixture";

const at = new Date("2026-10-06T12:00:00.000Z");
const path = "/admin?view=audit&audit_from=2026-10-01&audit_to=2026-10-06";
const transient = () => new Error("D1_ERROR: Network connection lost, diagnostic-private");
type Stage = "session" | "report" | "recheck";

// Fail real reads at the storage boundary. A verified report can preserve
// navigation. An unverified identity must never receive that private document.
async function open(fault: (stage: Stage, db: TestD1) => void) {
  let reportStarted = false;
  const db = createTestD1({onPrepare(sql) {
    if (/FROM request_audit\b/i.test(sql)) {
      reportStarted = true;
      fault("report", db);
    }
    if (/FROM console_sessions AS s\b/i.test(sql)) fault(reportStarted ? "recheck" : "session", db);
  }});
  onTestFinished(() => db.close());
  const f = makeFixture({env: {DB: db.binding}});
  db.sqlite.prepare(`INSERT INTO users (id, email, canonical_email, login_capable, account_kind, role, status, created_at, updated_at)
    VALUES ('admin', 'private@example.com', 'private@example.com', 1, 'human', 'admin', 'active', ?, ?)`).run(at.toISOString(), at.toISOString());
  const session = await createConsoleSession(f.env, {id: "admin", email: "private@example.com", sessionEpoch: 0}, at);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => { error.mockRestore(); warn.mockRestore(); });
  const response = await handleRequest(new Request("https://admin.example.test" + path, {
    headers: {Accept: "text/html", Cookie: "__Host-agency-console=" + session, "X-Client-Request-Id": "caller-private"}
  }), f.env, f.ctx, {...f.deps, now: () => at});
  const logs = [...warn.mock.calls, ...error.mock.calls].map(([message]) => JSON.parse(message));
  expect(JSON.stringify(logs)).not.toMatch(/diagnostic-private|caller-private|private@example|audit_from/);
  const raw = await response.text();
  expect(raw).not.toContain("diagnostic-private");
  return {response, logs, raw};
}

it.each(["session", "report", "recheck"] as const)("recovers the document after one transient %s failure", async stage => {
  let failed = false;
  const {response, raw, logs} = await open(current => {
    if (stage === current && !failed) { failed = true; throw transient(); }
  });
  expect(response.status).toBe(200);
  expect(new JSDOM(raw).window.document.querySelector("#request-history")).not.toBeNull();
  expect(logs).toEqual([expect.objectContaining({event: "console_read_retry", view: "audit", error_category: "transient_storage"})]);
});

it("shares one retry budget across report and final session reads and discards unverified content", async () => {
  let failed = false;
  const {response, raw, logs} = await open(stage => {
    if (stage === "report" && !failed) { failed = true; throw transient(); }
    if (stage === "recheck") throw transient();
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("X-Console-Authority")).toBe("unverified");
  const id = response.headers.get("x-request-id");
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(raw).toContain(id);
  expect(raw).not.toMatch(/caller-private|private@example|data-console-actor-id|data-dashboard-unavailable/);
  expect(new JSDOM(raw).window.document.querySelector("main a")?.getAttribute("href")).toBe(path);
  expect(logs).toEqual([
    expect.objectContaining({event: "console_read_retry", stage: "view", request_id: id}),
    expect.objectContaining({event: "console_read_failed", stage: "final_authority", request_id: id, retried: true})
  ]);
});

it("returns the live denial when authority is lost during a transient final read", async () => {
  let disabled = false;
  const {response, raw} = await open((stage, db) => {
    if (stage !== "recheck" || disabled) return;
    disabled = true;
    db.sqlite.exec("UPDATE users SET status='disabled' WHERE id='admin'");
    throw transient();
  });
  expect(response.status).toBe(403);
  expect(JSON.parse(raw)).toMatchObject({error: {code: "console_identity_changed"}});
});

it("preserves the authorized task and exact filters without retrying a permanent schema failure", async () => {
  const {response, raw, logs} = await open(stage => {
    if (stage === "report") throw new Error("no such table: diagnostic-private");
  });
  expect(response.status).toBe(503);
  expect(response.headers.has("X-Console-Authority")).toBe(false);
  const doc = new JSDOM(raw).window.document;
  expect(doc.querySelector("[data-console-actor-id]")?.getAttribute("data-console-actor-id")).toBe("admin");
  const recovery = doc.querySelector("[data-dashboard-unavailable]");
  expect(recovery?.querySelector("a")?.getAttribute("href")).toBe(path);
  const reference = response.headers.get("x-request-id");
  expect(recovery?.textContent).toContain(reference);
  expect(logs).toEqual([expect.objectContaining({event: "admin_dashboard_read_failed", stage: "view", view: "audit",
    error_category: "schema_unavailable", request_id: reference, retried: false})]);
});
