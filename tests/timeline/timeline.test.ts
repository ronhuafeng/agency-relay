import { describe, expect, it, onTestFinished } from "vitest";
import { readTimeline } from "../../src/timeline/timeline";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedUser } from "../support/rows";

// Expected entries are written out from the seeded rows, not computed by the module under test.

const WINDOW = { since: "2026-12-20T00:00:00.000Z", until: "2026-12-22T00:00:00.000Z" };

function ledger() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  seedUser(db, { id: "wang" });
  seedUser(db, { id: "li" });
  seedUser(db, { id: "svc", account_kind: "service", display_name: "Release" });
  seedUser(db, { id: "admin", role: "admin" });
  seedCredential(db, { id: "team" });
  seedCredential(db, { id: "other_team" });
  seedKey(db, { id: "k_wang", user_id: "wang", bindings: { "surface:codex": "team" } });
  seedKey(db, { id: "k_li", user_id: "li", bindings: { "surface:codex": "other_team" } });
  const change = db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, actor_user_id, actor_role, action, result, meta, subjects)
    VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, ?)`);
  change.run("chg_key", "2026-12-20T14:20:00.000Z", "console", "wang", "user", "key.replace.create", "{}", '[["api_key","k_wang"],["user","wang"]]');
  change.run("chg_reauth", "2026-12-21T10:00:00.000Z", "system", null, null, "credential.reauth_required", '{"capability_source":"chatgpt"}', '[["credential","team"]]');
  change.run("chg_li", "2026-12-21T09:15:00.000Z", "console", "admin", "admin", "credit_policy.set", null, '[["user","li"]]');
  change.run("chg_before", "2026-12-19T23:59:59.999Z", "console", "admin", "admin", "user.create", "{}", '[["user","wang"]]');
  const request = db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  request.run("r1", "codex.responses", "wang", "k_wang", "team", "ok", "2026-12-21T08:00:00.000Z");
  request.run("r2", "codex.responses", "wang", "k_wang", "team", "error", "2026-12-21T09:00:00.000Z");
  request.run("r3", "codex.models", "li", "k_li", "other_team", "ok", "2026-12-21T11:00:00.000Z");
  request.run("r4", "grok.responses", "wang", "k_wang", null, "ok", "2026-12-20T12:00:00.000Z");
  const denial = db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
    VALUES (?, ?, ?, 'surface:codex', ?, ?, ?, ?, ?)`);
  denial.run("2026-12-21", "k_wang", "wang", "team", "reauth_required", 20, "2026-12-21T10:00:01.000Z", "2026-12-21T11:04:00.000Z");
  denial.run("2026-12-21", "k_li", "li", "team", "reauth_required", 3, "2026-12-21T10:30:00.000Z", "2026-12-21T10:40:00.000Z");
  db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, status, outcome)
    VALUES ('p1', 'admin', 'L2', 'chatgpt', 'team', '1', 'r', 'proxy', '2026-12-21T10:02:00.000Z', '2026-12-21T10:02:01.000Z', 401, 'denied')`).run();
  return { env: { DB: db.binding }, db };
}

describe("timeline", () => {
  it("lists one connection's changes, probes, requests by day and denials by reason, newest first", async () => {
    const { env } = ledger();
    const timeline = await readTimeline(env, { role: "admin" }, { subject: ["credential", "team"], ...WINDOW });
    expect(timeline.entries.map(entry => [entry.kind, entry.at])).toEqual([
      ["denials", "2026-12-21T11:04:00.000Z"],
      ["probe", "2026-12-21T10:02:00.000Z"],
      ["change", "2026-12-21T10:00:00.000Z"],
      ["requests", "2026-12-21T09:00:00.000Z"]
    ]);
    expect(timeline.entries[0]).toMatchObject({ reason: "reauth_required", count: 23, users: 2, keys: 2, credentialId: "team",
      from: "2026-12-21T10:00:01.000Z", to: "2026-12-21T11:04:00.000Z" });
    expect(timeline.entries[3]).toMatchObject({ day: "2026-12-21", total: 2, failed: 1, bySurface: { codex: 2 } });
    expect(timeline.totals).toEqual({ change: 1, probe: 1, requests: 2, denials: 23 });
  });

  it("keeps the window's bounds and filters by kind", async () => {
    const { env, db } = ledger();
    const changes = await readTimeline(env, { role: "admin" }, { ...WINDOW, kinds: new Set(["change"]) });
    // chg_before is one millisecond before the window.
    expect(changes.entries.map(entry => entry.kind === "change" && entry.id)).toEqual(["chg_reauth", "chg_li", "chg_key"]);
    // A kind that was not read has no total; zero would say that nothing was recorded.
    expect(changes.totals).toEqual({ change: 3, probe: null, requests: null, denials: null });
    // Each recorded actor reads as its own kind; a change stored without details reads as none.
    expect(changes.entries.map(entry => entry.kind === "change" && [entry.actor, entry.meta])).toEqual([
      [{ kind: "system" }, { capability_source: "chatgpt" }],
      [{ kind: "console", userId: "admin", role: "admin" }, {}],
      [{ kind: "console", userId: "wang", role: "user" }, {}]
    ]);
    const limited = await readTimeline(env, { role: "admin" }, { ...WINDOW, kinds: new Set(["change"]), limit: 2 });
    expect(limited).toMatchObject({ more: { change: true, probe: false }, entries: [{ id: "chg_reauth" }, { id: "chg_li" }] });
    // A member's own changes are all listed here; the connection's second event is what the limit cuts.
    const mine = () => readTimeline(env, { role: "member", userIds: ["wang"] }, { ...WINDOW, since: "2026-12-21T00:00:00.000Z", kinds: new Set(["change"]), limit: 1 });
    expect((await mine()).more.change).toBe(false);
    db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, action, result, meta, subjects)
      VALUES ('chg_recovered', '2026-12-21T10:30:00.000Z', 'system', 'credential.refresh_recovered', 'ok', '{}', '[["credential","team"]]')`).run();
    expect(await mine()).toMatchObject({ more: { change: true, probe: false }, entries: [{ kind: "service_impact", id: "chg_recovered" }] });
  });

  it("lists the records one operation wrote in one instant with the last written first", async () => {
    const { env, db } = ledger();
    const change = db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, actor_user_id, actor_role, action, result, meta, subjects)
      VALUES (?, '2026-12-21T11:30:00.000Z', 'console', 'admin', 'admin', ?, 'ok', '{}', '[["tool","docs"]]')`);
    // The IDs are random in use, so they are seeded out of the order written.
    for (const [id, action] of [["c", "runtime.credential.staged"], ["a", "runtime.credential.committed"], ["b", "runtime.cleanup.completed"]] as const) change.run(id, action);
    const ids = async (query: Parameters<typeof readTimeline>[2]) => (await readTimeline(env, { role: "admin" }, query)).entries.map(entry => entry.kind === "change" && entry.id);
    expect(await ids({ ...WINDOW, subject: ["tool", "docs"] })).toEqual(["b", "a", "c"]);
    expect((await ids({ ...WINDOW, kinds: new Set(["change"]) })).slice(0, 3)).toEqual(["b", "a", "c"]);
  });

  it("adds the whole organization's requests per day and service", async () => {
    const { env } = ledger();
    const requests = await readTimeline(env, { role: "admin" }, { ...WINDOW, kinds: new Set(["requests"]) });
    expect(requests.entries).toEqual([
      expect.objectContaining({ day: "2026-12-21", total: 3, failed: 1, bySurface: { codex: 3 } }),
      expect.objectContaining({ day: "2026-12-20", total: 1, failed: 0, bySurface: { grok: 1 } })
    ]);
  });

  it("shows a member their own records, the service a shared connection affected, and nothing of another member", async () => {
    const { env } = ledger();
    const mine = await readTimeline(env, { role: "member", userIds: ["wang"] }, WINDOW);
    expect(mine.entries.map(entry => entry.kind)).toEqual(["denials", "service_impact", "requests", "change", "requests"]);
    // The connection's identity is not part of what a member reads.
    expect(mine.entries[0]).toMatchObject({ kind: "denials", count: 20, credentialId: "" });
    expect(mine.entries[1]).toEqual({ kind: "service_impact", id: "chg_reauth", at: "2026-12-21T10:00:00.000Z",
      action: "credential.reauth_required", surfaceGrants: ["surface:codex"] });
    expect(JSON.stringify(mine)).not.toMatch(/"li"|k_li|other_team/);
    expect(mine.entries.some(entry => entry.kind === "probe")).toBe(false);

    for (const subject of [["user", "li"], ["api_key", "k_li"], ["credential", "team"]] as const) {
      expect((await readTimeline(env, { role: "member", userIds: ["wang"] }, { subject, ...WINDOW })).entries).toEqual([]);
    }
    expect((await readTimeline(env, { role: "member", userIds: ["wang"] }, { subject: ["api_key", "k_wang"], ...WINDOW })).totals)
      .toEqual({ change: 2, probe: null, requests: 3, denials: 20 });
  });
});
