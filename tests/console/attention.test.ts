import { describe, expect, it, onTestFinished } from "vitest";
import { readAttention } from "../../src/console/attention";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";

// Each condition is seeded on its own and the expected item written out; when the state that
// makes it true is repaired, the item is gone on the next read.

const NOW = new Date("2026-12-21T11:08:00.000Z");
const PROXY = { EGRESS_PROXY: { fetch: async () => new Response(null) }, EGRESS_PROXY_SECRET: "s" };

function setup(extra: Record<string, unknown> = PROXY) {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = { DB: db.binding, ...extra } as unknown as Env;
  const change = (id: string, at: string, actorKind: string, action: string, subjects: string) =>
    db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, action, result, subjects) VALUES (?, ?, ?, ?, 'ok', ?)`)
      .run(id, at, actorKind, action, subjects);
  const denial = (keyId: string, userId: string, credentialId: string, reason: string, denials: number, first: string, last: string, day = "2026-12-21") =>
    db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
      VALUES (?, ?, ?, 'surface:codex', ?, ?, ?, ?, ?)`).run(day, keyId, userId, credentialId, reason, denials, first, last);
  return { db, env, change, denial };
}

const of = (items: { id: string }[]) => items.map(item => item.id);

describe("attention", () => {
  it("reports a connection needing reauthorization from its system event, with the keys, accounts and denials since", async () => {
    const { db, env, change, denial } = setup();
    for (const id of ["wang", "li", "zhao"]) seedUser(db, { id });
    seedCredential(db, { id: "team", status: "reauth_required", label: "Team" });
    seedKey(db, { id: "k1", user_id: "wang", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k2", user_id: "wang", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k3", user_id: "li", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k4", user_id: "zhao", status: "revoked", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k5", user_id: "zhao", expires_at: "2026-12-21T11:07:59.999Z", bindings: { "surface:codex": "team" } });
    change("chg_old", "2026-12-01T00:00:00.000Z", "system", "credential.reauth_required", '[["credential","team"]]');
    change("chg_now", "2026-12-21T10:00:00.000Z", "system", "credential.reauth_required", '[["credential","team"]]');
    denial("k1", "wang", "team", "reauth_required", 20, "2026-12-21T10:00:01.000Z", "2026-12-21T11:04:00.000Z");
    // Before the condition began: not part of its impact.
    denial("k3", "li", "team", "reauth_required", 5, "2026-12-21T09:00:00.000Z", "2026-12-21T09:59:59.999Z");

    const { items } = await readAttention(env, { role: "admin" }, NOW);
    expect(items.find(item => item.object.type === "credential")).toEqual({
      id: "credential:team:reauth_required",
      object: { type: "credential", id: "team", label: "Team", personal: false, source: "chatgpt" },
      condition: "reauth_required", since: "2026-12-21T10:00:00.000Z",
      cause: { changeId: "chg_now", action: "credential.reauth_required", actorKind: "system" },
      impact: { keys: 3, users: 2, denials: 20 }
    });

    db.sqlite.exec("UPDATE credentials SET status = 'active' WHERE id = 'team'");
    expect(of((await readAttention(env, { role: "admin" }, NOW)).items)).not.toContain("credential:team:reauth_required");
  });

  it("reports a refresh that keeps failing until a recovery is recorded, and a paused connection", async () => {
    const { db, env, change } = setup();
    seedCredential(db, { id: "grok", capability_source: "grok", admission_state: "paused" });
    change("chg_fail", "2026-12-21T08:00:00.000Z", "system", "credential.refresh_failed", '[["credential","grok"]]');
    expect(of((await readAttention(env, { role: "admin" }, NOW)).items).filter(id => id.startsWith("credential:")))
      .toEqual(["credential:grok:refresh_failing", "credential:grok:paused"]);
    change("chg_ok", "2026-12-21T09:00:00.000Z", "system", "credential.refresh_recovered", '[["credential","grok"]]');
    expect(of((await readAttention(env, { role: "admin" }, NOW)).items).filter(id => id.startsWith("credential:")))
      .toEqual(["credential:grok:paused"]);
  });

  it("reports a connection whose access expired, and not one that is still valid", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "lapsed", expires_at: "2026-12-21T09:00:00.000Z" });
    seedCredential(db, { id: "valid", capability_source: "grok", expires_at: "2026-12-22T09:00:00.000Z" });
    const items = (await readAttention(env, { role: "admin" }, NOW)).items.filter(item => item.id.startsWith("credential:"));
    expect(of(items)).toEqual(["credential:lapsed:expired"]);
    expect(items[0]).toMatchObject({ condition: "expired", since: "2026-12-21T09:00:00.000Z" });
  });

  it("lists every service without a usable default, and a proxied origin while the proxy is not configured", async () => {
    const { env } = setup({});
    const { items, checked } = await readAttention(env, { role: "admin" }, NOW);
    expect(of(items)).toEqual([
      "service:codex:no_usable_default", "service:grok:no_usable_default", "service:xai:no_usable_default",
      "upstream:chatgpt:proxy_not_ready"
    ]);
    expect(checked).toMatchObject({ services: 3, upstreams: 6, credentials: 0, tools: 0 });
  });

  it("reports an origin whose latest test through the egress in force failed, and not an older failure", async () => {
    const { db, env } = setup();
    const probe = db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, outcome)
      VALUES (?, 'admin', 'L1', ?, '', '', '1', ?, ?, ?, ?)`);
    probe.run("p1", "xai", "direct", "2026-12-21T09:00:00.000Z", "2026-12-21T09:00:01.000Z", "timeout");
    probe.run("p2", "openai", "direct", "2026-12-21T08:00:00.000Z", "2026-12-21T08:00:01.000Z", "timeout");
    probe.run("p3", "openai", "direct", "2026-12-21T09:00:00.000Z", "2026-12-21T09:00:01.000Z", "reached");
    // Through an egress not in force for this origin.
    probe.run("p4", "grok_cli", "proxy", "2026-12-21T09:00:00.000Z", "2026-12-21T09:00:01.000Z", "timeout");
    const upstreams = (await readAttention(env, { role: "admin" }, NOW)).items.filter(item => item.object.type === "upstream");
    expect(upstreams).toEqual([{ id: "upstream:xai:probe_failed", object: { type: "upstream", id: "xai" }, condition: "probe_failed",
      reason: "timeout", since: "2026-12-21T09:00:00.000Z", impact: {} }]);
  });

  it("groups today's denials by reason into accounts or keys, ignoring other reasons and other days", async () => {
    const { db, env, denial } = setup();
    for (const id of ["wang", "li"]) seedUser(db, { id });
    denial("k1", "wang", "", "surface_credit_exhausted", 30, "2026-12-21T08:12:00.000Z", "2026-12-21T11:02:00.000Z");
    denial("k2", "li", "", "surface_credit_exhausted", 11, "2026-12-21T09:00:00.000Z", "2026-12-21T10:00:00.000Z");
    denial("k3", "li", "", "api_key_expired", 2, "2026-12-21T07:00:00.000Z", "2026-12-21T07:01:00.000Z");
    denial("k1", "wang", "", "surface_credit_exhausted", 9, "2026-12-20T08:00:00.000Z", "2026-12-20T09:00:00.000Z", "2026-12-20");
    denial("k1", "wang", "", "scope_denied", 4, "2026-12-21T08:00:00.000Z", "2026-12-21T09:00:00.000Z");
    const denied = (await readAttention(env, { role: "admin" }, NOW)).items.filter(item => item.condition === "denied_today");
    expect(denied).toEqual([
      { id: "api_keys:api_key_expired:denied_today", object: { type: "api_keys", ids: ["k3"] }, condition: "denied_today",
        reason: "api_key_expired", since: "2026-12-21T07:00:00.000Z", impact: { users: 1, keys: 1, denials: 2 } },
      { id: "users:surface_credit_exhausted:denied_today", object: { type: "users", ids: ["li", "wang"] }, condition: "denied_today",
        reason: "surface_credit_exhausted", since: "2026-12-21T08:12:00.000Z", impact: { users: 2, keys: 2, denials: 41 } }
    ]);
  });

  it("reports keys expiring within 14 days that were used in the last 7, and service accounts without an active manager", async () => {
    const { db, env } = setup();
    seedUser(db, { id: "wang" });
    seedUser(db, { id: "gone", status: "disabled" });
    for (const [id, owner] of [["svc_ok", "wang"], ["svc_gone", "gone"], ["svc_none", null]] as const) {
      seedUser(db, { id, account_kind: "service", display_name: id });
      db.sqlite.prepare("INSERT INTO service_account_owners (service_user_id, owner_user_id, revision, updated_at) VALUES (?, ?, 1, ?)").run(id, owner, NOW.toISOString());
    }
    seedKey(db, { id: "soon_used", user_id: "wang", expires_at: "2027-01-02T00:00:00.000Z", last_used_at: "2026-12-20T00:00:00.000Z" });
    seedKey(db, { id: "edge_used", user_id: "wang", expires_at: "2027-01-04T11:08:00.000Z", last_used_at: "2026-12-14T11:08:00.000Z" });
    seedKey(db, { id: "soon_idle", user_id: "wang", expires_at: "2027-01-02T00:00:00.000Z", last_used_at: "2026-12-14T11:07:59.999Z" });
    seedKey(db, { id: "later_used", user_id: "wang", expires_at: "2027-01-04T11:08:00.001Z", last_used_at: "2026-12-20T00:00:00.000Z" });
    const { items, checked } = await readAttention(env, { role: "admin" }, NOW);
    expect(items.filter(item => item.id === "api_keys:expiring_in_use" || item.id === "users:no_manager")).toEqual([
      { id: "api_keys:expiring_in_use", object: { type: "api_keys", ids: ["soon_used", "edge_used"] }, condition: "expiring_in_use",
        since: null, impact: { keys: 2, earliest: "2027-01-02T00:00:00.000Z" } },
      { id: "users:no_manager", object: { type: "users", ids: ["svc_gone", "svc_none"] }, condition: "no_manager", since: null, impact: { users: 2 } }
    ]);
    expect(checked).toMatchObject({ keys: 4, serviceAccounts: 3 });
  });

  it("tells a member a service stopped while their live key's shared connection cannot serve, a pending one included", async () => {
    const { db, env } = setup();
    seedUser(db, { id: "wang" });
    seedCredential(db, { id: "team", status: "pending_credential" });
    seedCredential(db, { id: "grok-team", capability_source: "grok", status: "reauth_required" });
    seedCredential(db, { id: "grok-ok", capability_source: "grok" });
    seedKey(db, { id: "k_live", user_id: "wang", bindings: { "surface:codex": "team", "surface:grok": "grok-ok" } });
    // An expired key reaches nothing, so its connection stopping is no service that stopped for them.
    seedKey(db, { id: "k_expired", user_id: "wang", expires_at: "2026-12-21T11:07:59.999Z", bindings: { "surface:grok": "grok-team" } });
    const { items } = await readAttention(env, { role: "member", userIds: ["wang"] }, NOW);
    expect(of(items).filter(id => id.startsWith("service:"))).toEqual(["service:codex:unavailable"]);
  });

  it("names a pause as the cause only while nothing else keeps the member's service from working", async () => {
    const { db, env } = setup();
    seedUser(db, { id: "wang" });
    seedCredential(db, { id: "team" });
    seedCredential(db, { id: "broken" });
    const cause = async () => (await readAttention(env, { role: "member", userIds: ["wang"] }, NOW)).items
      .filter(item => item.object.type === "service").map(item => item.reason);
    seedKey(db, { id: "k_paused", user_id: "wang", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k_broken", user_id: "wang", bindings: { "surface:codex": "broken" } });
    db.sqlite.prepare("UPDATE credentials SET admission_state = 'paused' WHERE id = 'team'").run();
    expect(await cause()).toEqual(["paused"]);
    db.sqlite.prepare("UPDATE credentials SET status = 'reauth_required' WHERE id = 'broken'").run();
    expect(await cause()).toEqual([undefined]);
  });

  it("shows a member their own personal connection, keys and denials, and a shared connection only as the service it stopped", async () => {
    const { db, env, denial } = setup();
    for (const id of ["wang", "li"]) seedUser(db, { id });
    seedCredential(db, { id: "team", status: "reauth_required" });
    seedCredential(db, { id: "mine", kind: "personal", status: "reauth_required" });
    seedPersonalConnection(db, { credential_id: "mine", owner_user_id: "wang" });
    seedCredential(db, { id: "theirs", kind: "personal", status: "reauth_required" });
    seedPersonalConnection(db, { credential_id: "theirs", owner_user_id: "li" });
    seedKey(db, { id: "k_wang", user_id: "wang", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k_li", user_id: "li", bindings: { "surface:codex": "team" } });
    denial("k_wang", "wang", "team", "surface_credit_exhausted", 3, "2026-12-21T09:00:00.000Z", "2026-12-21T09:30:00.000Z");
    denial("k_li", "li", "team", "surface_credit_exhausted", 8, "2026-12-21T08:00:00.000Z", "2026-12-21T09:30:00.000Z");

    const { items } = await readAttention(env, { role: "member", userIds: ["wang"] }, NOW);
    expect(of(items)).toEqual(["credential:mine:reauth_required", "service:codex:unavailable", "users:surface_credit_exhausted:denied_today"]);
    expect(items[0]!.impact).toEqual({});
    expect(items[2]).toMatchObject({ object: { ids: ["wang"] }, impact: { denials: 3 } });
    expect(JSON.stringify(items)).not.toMatch(/team|theirs|k_li|"li"/);
  });
});
