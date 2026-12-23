import { expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { ConsoleRead } from "../../src/console/read-recovery";
import { handleRequest } from "../../src/router";
import { consoleCookie, createUser, makeFixture } from "../router/fixture";
import { seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// D1's queue rejection, as Cloudflare documents it, with text that must never reach a log.
const PLANTED = "cfwd_planted_0123456789abcdef";
const OVERLOAD = `D1_ERROR: D1 DB is overloaded. Too many requests queued. ${PLANTED}`;
const at = new Date("2026-10-06T12:00:00.000Z");

function capture() {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  onTestFinished(() => { error.mockRestore(); warn.mockRestore(); });
  return () => {
    const lines = [...warn.mock.calls, ...error.mock.calls].map(([line]) => String(line));
    expect(lines.join("\n")).not.toContain(PLANTED);
    return lines.map(line => JSON.parse(line) as Record<string, unknown>);
  };
}

async function adminDocument(accept: string, path = "/admin") {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const f = makeFixture({env: {DB: db.binding}});
  seedUser(db, {id: "admin", email: "admin-overload@example.com", role: "admin", at: at.toISOString()});
  const session = await createConsoleSession(f.env, {id: "admin", email: "admin-overload@example.com", sessionEpoch: 0}, at);
  const open = () => handleRequest(new Request("https://admin.example.test" + path, {
    headers: {Accept: accept, Cookie: "__Host-agency-console=" + session}
  }), f.env, f.ctx, {...f.deps, now: () => at});
  return {db, open};
}

it("retries an inbox read D1 rejected from its queue once and serves the document", async () => {
  const {db, open} = await adminDocument("text/html");
  const failure = db.failReads("control_changes", {message: OVERLOAD, times: 1});
  const logs = capture();
  const response = await open();
  expect(failure.fired).toBe(1);
  expect(response.status).toBe(200);
  expect(logs()).toEqual([expect.objectContaining({event: "console_read_retry", stage: "view", view: "inbox",
    error_category: "transient_storage", error_kind: "d1_overloaded"})]);
});

it("names the view, stage and class of a persistent overload on the failure the document references", async () => {
  const {db, open} = await adminDocument("text/html", "/admin?view=timeline");
  const failure = db.failReads("control_changes", {message: OVERLOAD});
  const logs = capture();
  const response = await open();
  expect(failure.fired).toBeGreaterThan(1);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(PLANTED);
  const reference = response.headers.get("x-request-id");
  expect(logs()).toEqual([
    expect.objectContaining({event: "console_read_retry", request_id: reference}),
    expect.objectContaining({event: "organization_read_failed", request_id: reference, view: "timeline", stage: "view",
      error_category: "transient_storage", error_kind: "d1_overloaded", retried: true})
  ]);
});

it("keeps a document requested without text/html inside the bounded read", async () => {
  // A crawler's fetch need not ask for HTML. It keeps the JSON internal error, but the
  // document's session read is retried and its failure names its stage and class.
  const {db, open} = await adminDocument("*/*");
  const failure = db.failReads("console_sessions", {message: OVERLOAD});
  const logs = capture();
  const response = await open();
  expect(failure.fired).toBeGreaterThanOrEqual(2);
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({error: {code: "internal_error"}});
  const reference = response.headers.get("x-relay-error-id");
  expect(reference).toMatch(/^[0-9a-f-]{36}$/);
  const events = logs();
  expect(events.map(event => event.event)).not.toContain("internal_error_redacted");
  expect(events).toEqual([
    expect.objectContaining({event: "console_read_retry", request_id: reference, stage: "initial_session"}),
    expect.objectContaining({event: "console_read_failed", request_id: reference, stage: "initial_session",
      error_category: "transient_storage", error_kind: "d1_overloaded", retried: true})
  ]);
});

it("logs a personal page's failed view with its page, stage and class", async () => {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const f = makeFixture({env: {DB: db.binding}});
  await createUser(f, "member-overload@example.com");
  const cookie = await consoleCookie(f, "member-overload@example.com");
  const failure = db.failReads("usage_daily", {message: OVERLOAD});
  const logs = capture();
  const response = await handleRequest(new Request("https://admin.example.test/admin?area=me&view=usage&range=7d", {
    headers: {Accept: "text/html", Cookie: `__Host-agency-console=${cookie}`}
  }), f.env, f.ctx, f.deps);
  expect(failure.fired).toBeGreaterThan(1);
  expect(response.status).toBe(503);
  const reference = response.headers.get("x-request-id");
  expect(await response.text()).toContain(reference);
  expect(logs()).toEqual([
    expect.objectContaining({event: "console_read_retry", request_id: reference, view: "me:usage", stage: "view"}),
    expect.objectContaining({event: "console_read_failed", request_id: reference, view: "me:usage", stage: "view",
      error_category: "transient_storage", error_kind: "d1_overloaded", retried: true})
  ]);
});

it("classifies an unexpected request failure without copying its message", async () => {
  const f = makeFixture();
  const failure = f.db.failReads("credentials", {message: OVERLOAD});
  const logs = capture();
  const response = await handleRequest(new Request("https://api.trustedtunnel.app/admin/credentials", {
    headers: {Authorization: "Bearer admin-secret"}
  }), f.env, f.ctx, f.deps);
  expect(failure.fired).toBeGreaterThan(0);
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain(PLANTED);
  expect(logs().filter(event => event.event === "internal_error_redacted")).toEqual([{event: "internal_error_redacted", category: "internal_error", stage: "request_dispatch",
    error_id: response.headers.get("x-relay-error-id"), error_kind: "d1_overloaded"}]);
});

it("names an optional read a personal page shows as unknown, once per document", async () => {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const f = makeFixture({env: {DB: db.binding}});
  await createUser(f, "member-degraded@example.com");
  const cookie = await consoleCookie(f, "member-degraded@example.com");
  // Only the keys page's task-evidence read reads request_audit; the page still renders.
  const failure = db.failReads("request_audit", {message: OVERLOAD});
  const logs = capture();
  const response = await handleRequest(new Request("https://admin.example.test/admin?area=me&view=keys", {
    headers: {Accept: "text/html", Cookie: `__Host-agency-console=${cookie}`}
  }), f.env, f.ctx, f.deps);
  expect(failure.fired).toBeGreaterThan(0);
  expect(response.status).toBe(200);
  expect(logs()).toEqual([{event: "console_read_degraded", request_id: expect.stringMatching(/^[0-9a-f-]{36}$/), view: "me:keys",
    read: "task_evidence", error_kind: "d1_overloaded"}]);
});

it("logs each degraded read name once per document without its message", () => {
  const logs = capture();
  const read = new ConsoleRead(undefined, "me:home");
  read.degraded("credential_metadata", new Error(OVERLOAD));
  read.degraded("credential_metadata", new Error(OVERLOAD));
  read.degraded("bindings", new TypeError(PLANTED));
  expect(logs()).toEqual([
    {event: "console_read_degraded", request_id: read.id, view: "me:home", read: "credential_metadata", error_kind: "d1_overloaded"},
    {event: "console_read_degraded", request_id: read.id, view: "me:home", read: "bindings", error_kind: "program_error"}
  ]);
  new ConsoleRead(undefined, "me:home").degraded("credential_metadata", new Error(OVERLOAD));
  expect(logs()).toHaveLength(3);
});
