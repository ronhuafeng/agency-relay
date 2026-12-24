import { describe, expect, it, onTestFinished } from "vitest";
import { readAttention } from "../../src/console/attention";
import { attentionCopy } from "../../src/console/attention-copy";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedCreditUsage, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";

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
      impact: { keys: 3, users: 2, denials: 20, services: ["codex"] }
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

  it("lists every service that has no connection yet, and a proxied origin while the proxy is not configured", async () => {
    const { env } = setup({});
    const { items, checked } = await readAttention(env, { role: "admin" }, NOW);
    expect(of(items)).toEqual([
      "service:codex:no_connection", "service:grok:no_connection", "service:xai:no_connection",
      "upstream:chatgpt:proxy_not_ready"
    ]);
    expect(checked).toMatchObject({ services: 3, upstreams: 6, credentials: 0, tools: 0 });
  });

  it("asks for a default only when a usable connection can be chosen, and otherwise says it on the blocked connection", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "codex-ok" });
    seedCredential(db, { id: "grok-broken", capability_source: "grok", status: "reauth_required" });
    const read = async () => {
      const { items } = await readAttention(env, { role: "admin" }, NOW);
      return { ids: of(items), without: items.find(item => item.id === "credential:grok-broken:reauth_required")?.impact.services };
    };
    // Choosing a Grok default is impossible, and reconnecting the one Grok connection is already an item.
    expect(await read()).toEqual({ ids: ["credential:grok-broken:reauth_required", "service:codex:no_usable_default"], without: ["grok", "xai"] });
    seedCredential(db, { id: "grok-ok", capability_source: "grok" });
    expect(await read()).toEqual({ without: undefined,
      ids: ["credential:grok-broken:reauth_required", "service:codex:no_usable_default", "service:grok:no_usable_default", "service:xai:no_usable_default"] });
  });

  it("asks to add a connection when a provider's only ones are retiring, because they cannot be restored", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "codex-ok" });
    seedCredential(db, { id: "leaving", capability_source: "grok", status: "retiring", admission_state: "paused" });
    const read = async () => (await readAttention(env, { role: "admin" }, NOW)).items;
    const items = await read();
    expect(of(items)).toEqual(["credential:leaving:retiring", "credential:leaving:paused",
      "service:codex:no_usable_default", "service:grok:no_connection", "service:xai:no_connection"]);
    expect(items.filter(item => item.object.type === "credential").map(item => item.impact.services)).toEqual([undefined, undefined]);
    expect(attentionCopy(items.at(-1)!, NOW).action?.href).toBe("/admin?view=credentials&task=add-credential");
    // Beside a connection that can be restored, only that one says what new keys cannot use.
    seedCredential(db, { id: "broken", capability_source: "grok", status: "reauth_required" });
    expect(Object.fromEntries((await read()).filter(item => item.object.type === "credential").map(item => [item.id, item.impact.services])))
      .toEqual({ "credential:leaving:retiring": undefined, "credential:leaving:paused": undefined, "credential:broken:reauth_required": ["grok", "xai"] });
  });

  it("asks to disconnect a retiring connection only when no unrevoked key and no default is left on it", async () => {
    const { db, env } = setup();
    seedUser(db, { id: "wang" });
    seedCredential(db, { id: "leaving" });
    setDefaultCredential(db, "surface:codex", "leaving", NOW.toISOString());
    seedKey(db, { id: "k_expired", user_id: "wang", expires_at: "2026-12-20T00:00:00.000Z", bindings: { "surface:codex": "leaving" } });
    seedKey(db, { id: "k_revoked", user_id: "wang", status: "revoked", bindings: { "surface:codex": "leaving" } });
    db.sqlite.exec("UPDATE credentials SET status = 'retiring' WHERE id = 'leaving'");
    const read = async () => {
      const item = (await readAttention(env, { role: "admin" }, NOW)).items.find(entry => entry.id === "credential:leaving:retiring")!;
      return [item.impact.keys, item.impact.defaults, attentionCopy(item, NOW).action?.label];
    };
    // Disconnecting waits for an expired key too: it can still be replaced on this connection.
    expect(await read()).toEqual([1, 1, "继续迁移"]);
    db.sqlite.exec("UPDATE api_keys SET revoked_at = '2026-12-21T00:00:00.000Z' WHERE id = 'k_expired'");
    expect(await read()).toEqual([0, 1, "继续迁移"]);
    db.sqlite.exec("DELETE FROM organization_surface_credential_defaults");
    expect(await read()).toEqual([0, 0, "断开"]);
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
    setAllowance(db, 0);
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
        reason: "surface_credit_exhausted", since: "2026-12-21T08:12:00.000Z", impact: { users: 2, keys: 2, denials: 41, services: ["codex"] } }
    ]);
  });

  it("names the one account a refusal concerns, and counts several without naming any", async () => {
    const { db, env, denial } = setup();
    for (const id of ["wang", "li"]) seedUser(db, { id, email: `${id}@example.test` });
    setAllowance(db, 0);
    denial("k1", "wang", "", "surface_credit_exhausted", 30, "2026-12-21T08:12:00.000Z", "2026-12-21T11:02:00.000Z");
    const refused = async () => {
      const item = (await readAttention(env, { role: "admin" }, NOW)).items.find(entry => entry.condition === "denied_today")!;
      return { object: item.object, ...attentionCopy(item, NOW) };
    };
    const one = await refused();
    expect(one.object).toEqual({ type: "users", ids: ["wang"], label: "wang@example.test" });
    expect(one.headline).toContain("wang@example.test");
    expect(one.action?.href).toBe("/admin?view=people&person=wang");
    denial("k2", "li", "", "surface_credit_exhausted", 11, "2026-12-21T09:00:00.000Z", "2026-12-21T10:00:00.000Z");
    const two = await refused();
    expect(two.object).toEqual({ type: "users", ids: ["li", "wang"] });
    expect(two.headline).not.toContain("@");
    expect(two.action?.href).toBe("/admin?view=people&kind=denied");
  });

  it("tells two connections with one name apart, and only those", async () => {
    const { db, env } = setup();
    for (const [id, label] of [["conn-aaaaaa", "同名连接"], ["conn-bbbbbb", "同名连接"], ["conn-cccccc", "另一条"]] as const) {
      seedCredential(db, { id, label, capability_source: "grok", admission_state: "paused" });
    }
    const sources = (await readAttention(env, { role: "admin" }, NOW)).items.filter(item => item.object.type === "credential").map(item => attentionCopy(item, NOW).source);
    expect(sources.map(source => /aaaaaa|bbbbbb|cccccc/.exec(source ?? "")?.[0]).sort()).toEqual(["aaaaaa", "bbbbbb", undefined]);
  });

  it("drops a refused account once what refused it no longer holds, for each account reason", async () => {
    const { db, env, denial } = setup();
    for (const id of ["spent", "closed", "gone"]) seedUser(db, { id });
    setAllowance(db, 50);
    seedCreditUsage(db, { user_id: "spent", surface_grant: "surface:codex", period_start: "2026-12-01", consumed_credits: 50 });
    setAllowance(db, "disabled", { user_id: "closed", surface_grant: "surface:codex" });
    db.sqlite.exec("UPDATE users SET status = 'disabled' WHERE id = 'gone'");
    for (const [id, reason] of [["spent", "surface_credit_exhausted"], ["closed", "surface_disabled"], ["gone", "user_inactive"]] as const) {
      denial(`k_${id}`, id, "", reason, 2, "2026-12-21T09:00:00.000Z", "2026-12-21T10:00:00.000Z");
    }
    const refused = async () => (await readAttention(env, { role: "admin" }, NOW)).items
      .flatMap(item => item.condition === "denied_today" && item.object.type === "users" ? item.object.ids : []).sort();
    expect(await refused()).toEqual(["closed", "gone", "spent"]);
    // No allowance or service would bring back a disabled account's requests.
    db.sqlite.exec("UPDATE users SET status = 'disabled' WHERE id IN ('spent', 'closed')");
    expect(await refused()).toEqual(["gone"]);
    db.sqlite.exec("UPDATE users SET status = 'active' WHERE id IN ('spent', 'closed')");
    setAllowance(db, 51, { user_id: "spent", surface_grant: "surface:codex" });
    expect(await refused()).toEqual(["closed", "gone"]);
    setAllowance(db, "unlimited", { user_id: "closed", surface_grant: "surface:codex" });
    expect(await refused()).toEqual(["gone"]);
    db.sqlite.exec("UPDATE users SET status = 'active' WHERE id = 'gone'");
    expect(await refused()).toEqual([]);
  });

  it("reports keys expiring within 14 days that were used in the last 7, and service accounts without an active manager", async () => {
    const { db, env } = setup();
    seedUser(db, { id: "wang", email: "wang@example.test" });
    seedUser(db, { id: "gone", status: "disabled" });
    for (const [id, owner] of [["svc_ok", "wang"], ["svc_gone", "gone"], ["svc_none", null]] as const) {
      seedUser(db, { id, account_kind: "service", display_name: id });
      db.sqlite.prepare("INSERT INTO service_account_owners (service_user_id, owner_user_id, revision, updated_at) VALUES (?, ?, 1, ?)").run(id, owner, NOW.toISOString());
    }
    seedKey(db, { id: "soon_used", user_id: "wang", name: "CI", expires_at: "2027-01-02T00:00:00.000Z", last_used_at: "2026-12-20T00:00:00.000Z" });
    seedKey(db, { id: "edge_used", user_id: "wang", expires_at: "2027-01-04T11:08:00.000Z", last_used_at: "2026-12-14T11:08:00.000Z" });
    seedKey(db, { id: "soon_idle", user_id: "wang", expires_at: "2027-01-02T00:00:00.000Z", last_used_at: "2026-12-14T11:07:59.999Z" });
    seedKey(db, { id: "later_used", user_id: "wang", expires_at: "2027-01-04T11:08:00.001Z", last_used_at: "2026-12-20T00:00:00.000Z" });
    // Stopped by its account, so its expiry is not what stops it.
    seedKey(db, { id: "gone_used", user_id: "gone", expires_at: "2026-12-30T00:00:00.000Z", last_used_at: "2026-12-20T00:00:00.000Z" });
    const { items, checked } = await readAttention(env, { role: "admin" }, NOW);
    expect(items.filter(item => item.id === "api_keys:expiring_in_use" || item.id === "users:no_manager")).toEqual([
      { id: "api_keys:expiring_in_use", object: { type: "api_keys", ids: ["soon_used", "edge_used"] }, condition: "expiring_in_use",
        since: null, impact: { keys: 2,
          earliest: { id: "soon_used", userId: "wang", owner: "wang@example.test", name: "CI", expiresAt: "2027-01-02T00:00:00.000Z" } } },
      { id: "users:no_manager", object: { type: "users", ids: ["svc_gone", "svc_none"] }, condition: "no_manager", since: null, impact: { users: 2 } }
    ]);
    expect(checked).toMatchObject({ keys: 5, serviceAccounts: 3 });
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

  it("counts the member's blocked keys beside those that still work, with the refusals of the blocked connection only", async () => {
    const { db, env, denial } = setup();
    seedUser(db, { id: "wang" });
    seedCredential(db, { id: "broken", status: "reauth_required", at: "2026-12-20T08:00:00.000Z" });
    seedCredential(db, { id: "healthy" });
    seedKey(db, { id: "k_ci", user_id: "wang", bindings: { "surface:codex": "broken" } });
    seedKey(db, { id: "k_desk", user_id: "wang", bindings: { "surface:codex": "healthy" } });
    denial("k_ci", "wang", "broken", "credential_paused", 2, "2026-12-20T09:00:00.000Z", "2026-12-20T09:30:00.000Z", "2026-12-20");
    denial("k_ci", "wang", "broken", "reauth_required", 3, "2026-12-21T09:00:00.000Z", "2026-12-21T09:30:00.000Z");
    denial("k_desk", "wang", "healthy", "surface_credit_exhausted", 40, "2026-12-21T10:00:00.000Z", "2026-12-21T10:30:00.000Z");
    const { items } = await readAttention(env, { role: "member", userIds: ["wang"] }, NOW);
    expect(items.find(item => item.object.type === "service")).toMatchObject({
      impact: { keys: 1, liveKeys: 2, denials: 5 }, refusal: { day: "2026-12-21", reason: "reauth_required" }
    });
    // Restoring the connection would not bring back the keys of a disabled account.
    db.sqlite.exec("UPDATE users SET status = 'disabled' WHERE id = 'wang'");
    const stopped = await readAttention(env, { role: "member", userIds: ["wang"] }, NOW);
    expect(stopped.items.filter(item => item.object.type === "service")).toEqual([]);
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

  it("asks a member to authorize an active personal connection again once their sign-in changed", async () => {
    const { db, env } = setup();
    seedUser(db, { id: "wang" });
    seedCredential(db, { id: "mine", kind: "personal" });
    seedPersonalConnection(db, { credential_id: "mine", owner_user_id: "wang" });
    const read = async () => (await readAttention(env, { role: "member", userIds: ["wang"] }, NOW)).items;
    expect(await read()).toEqual([]);
    db.sqlite.exec("UPDATE users SET console_session_epoch = console_session_epoch + 1 WHERE id = 'wang'");
    // Nothing records when it stopped: the connection's own row still carries its last authorization.
    expect(await read()).toMatchObject([{ id: "credential:mine:reauth_required", since: null }]);
    db.sqlite.exec("UPDATE credentials SET status = 'reauth_required' WHERE id = 'mine'");
    expect(await read()).toMatchObject([{ id: "credential:mine:reauth_required", since: null }]);
    // Disconnecting it is the member's own decision and leaves nothing to authorize.
    for (const status of ["reauth_required", "active"]) {
      db.sqlite.exec(`UPDATE credentials SET status = '${status}' WHERE id = 'mine'; UPDATE personal_codex_connections SET vault_id = NULL`);
      expect(await read()).toEqual([]);
    }
  });

  it("shows a member their own personal connection, keys and denials, and a shared connection only as the service it stopped", async () => {
    const { db, env, denial } = setup();
    for (const id of ["wang", "li"]) seedUser(db, { id });
    seedCredential(db, { id: "team", status: "reauth_required" });
    seedCredential(db, { id: "mine", kind: "personal", status: "reauth_required" });
    db.sqlite.exec("UPDATE credentials SET upstream_email = 'wang.plan@example.test' WHERE id = 'mine'");
    seedPersonalConnection(db, { credential_id: "mine", owner_user_id: "wang" });
    seedCredential(db, { id: "theirs", kind: "personal", status: "reauth_required" });
    seedPersonalConnection(db, { credential_id: "theirs", owner_user_id: "li" });
    seedKey(db, { id: "k_wang", user_id: "wang", bindings: { "surface:codex": "team" } });
    seedKey(db, { id: "k_li", user_id: "li", bindings: { "surface:codex": "team" } });
    setAllowance(db, 0);
    denial("k_wang", "wang", "team", "surface_credit_exhausted", 3, "2026-12-21T09:00:00.000Z", "2026-12-21T09:30:00.000Z");
    denial("k_li", "li", "team", "surface_credit_exhausted", 8, "2026-12-21T08:00:00.000Z", "2026-12-21T09:30:00.000Z");

    const { items } = await readAttention(env, { role: "member", userIds: ["wang"] }, NOW);
    expect(of(items)).toEqual(["credential:mine:reauth_required", "service:codex:unavailable", "users:surface_credit_exhausted:denied_today"]);
    expect(items[0]!.impact).toEqual({});
    // The account the owner signs in with is theirs to read; an administrator's item never carries it.
    expect(items[0]!.object).toMatchObject({ personal: true, name: "wang.plan@example.test" });
    const admin = (await readAttention(env, { role: "admin" }, NOW)).items;
    expect(admin.some(item => item.object.type === "credential")).toBe(true);
    expect(JSON.stringify(admin)).not.toContain("wang.plan@example.test");
    expect(items[2]).toMatchObject({ object: { ids: ["wang"] }, impact: { denials: 3 } });
    expect(JSON.stringify(items)).not.toMatch(/team|theirs|k_li|"li"/);
  });
});
