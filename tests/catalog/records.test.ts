import { expect, it, onTestFinished } from "vitest";
import { connectionTestCurrent, readConnectionTest, readOperationRecords, readServiceDenials, readUpstreamSources } from "../../src/catalog/records";
import { connectionTestTargets } from "../../src/verification/catalog";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedUser } from "../support/rows";

const NOW = new Date("2026-12-21T11:08:00.000Z");

function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  for (const id of ["team", "other"]) seedCredential(db, { id });
  seedCredential(db, { id: "grok-team", capability_source: "grok" });
  for (const id of ["wang", "li"]) {
    seedUser(db, { id });
    seedKey(db, { id: `key-${id}`, user_id: id, bindings: { "surface:codex": "team" } });
  }
  // Every request is through its user's key.
  const request = db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, upstream_status, error_code, created_at, is_probe)
    VALUES (?1, ?2, ?3, 'key-' || ?3, ?4, ?5, ?6, ?7, ?8, ?9)`);
  return { db, env: { DB: db.binding }, request };
}

it("gives each operation's requests through one connection, with its latest success and failure in the window", async () => {
  const { env, request } = setup();
  request.run("r1", "codex.responses", "wang", "team", "ok", 200, null, "2026-12-21T10:58:00.000Z", 0);
  request.run("r2", "codex.responses", "li", "team", "ok", 200, null, "2026-12-21T09:00:00.000Z", 0);
  request.run("r3", "codex.responses", "wang", "team", "error", 502, null, "2026-12-19T14:02:00.000Z", 0);
  request.run("r4", "codex.responses", "wang", "team", "error", 500, "provider_upstream_transport_error", "2026-12-18T00:00:00.000Z", 0);
  // Outside a 30-day window, through another connection, and a probe: none counts.
  request.run("r5", "codex.responses", "wang", "team", "ok", 200, null, "2026-11-21T11:07:59.999Z", 0);
  request.run("r6", "codex.responses", "wang", "other", "ok", 200, null, "2026-12-21T11:00:00.000Z", 0);
  request.run("r7", "codex.models", "wang", "team", "ok", 200, null, "2026-12-21T11:00:00.000Z", 1);

  const records = await readOperationRecords(env, { credentialId: "team" }, NOW, 30);
  expect([...records]).toEqual([["codex.responses", {
    total: 4, failed: 2, lastOk: "2026-12-21T10:58:00.000Z",
    lastError: { at: "2026-12-19T14:02:00.000Z", upstreamStatus: 502, errorCode: null }
  }]]);
  // The window is the one asked for: two days leave out r4.
  expect((await readOperationRecords(env, { credentialId: "team" }, NOW, 2)).get("codex.responses")).toMatchObject({ total: 3, failed: 1 });
  const mine = await readOperationRecords(env, { userIds: ["li"] }, NOW, 30);
  expect([...mine]).toEqual([["codex.responses", { total: 1, failed: 0, lastOk: "2026-12-21T09:00:00.000Z", lastError: null }]]);
});

it("gives each service's latest denial and today's counts by reason, the latest first", async () => {
  const { db, env } = setup();
  const denial = db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
    VALUES (?, 'key-wang', 'wang', ?, 'team', ?, ?, ?, ?)`);
  denial.run("2026-12-20", "surface:codex", "surface_credit_exhausted", 9, "2026-12-20T08:00:00.000Z", "2026-12-20T09:00:00.000Z");
  denial.run("2026-12-21", "surface:codex", "surface_credit_exhausted", 41, "2026-12-21T08:12:00.000Z", "2026-12-21T11:02:00.000Z");
  // More refusals for another reason, but none as late: it is counted without standing as the latest.
  denial.run("2026-12-21", "surface:codex", "surface_disabled", 500, "2026-12-21T07:00:00.000Z", "2026-12-21T08:00:00.000Z");
  denial.run("2026-12-20", "surface:grok", "surface_disabled", 2, "2026-12-20T08:00:00.000Z", "2026-12-20T08:01:00.000Z");
  expect(await readServiceDenials(env, { userIds: ["wang"] }, NOW, 30)).toEqual([
    { surfaceGrant: "surface:codex", reason: "surface_credit_exhausted", at: "2026-12-21T11:02:00.000Z", today: [{ reason: "surface_credit_exhausted", count: 41 }, { reason: "surface_disabled", count: 500 }] },
    { surfaceGrant: "surface:grok", reason: "surface_disabled", at: "2026-12-20T08:01:00.000Z", today: [] }
  ]);
  expect(await readServiceDenials(env, { userIds: ["li"] }, NOW, 30)).toEqual([]);
});

it("gives a connection's latest test, which stops speaking for it once the generation, egress or revision moves", async () => {
  const { db, env } = setup();
  const policy = new Map();
  // The revision is opaque: the test records whatever the ChatGPT connection test reads through now.
  const [target] = connectionTestTargets(policy, "chatgpt");
  const probe = db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, status, outcome)
    VALUES (?, 'admin', 'L2', 'chatgpt', ?, '3', ?, ?, ?, ?, ?, ?)`);
  probe.run("p1", "team", target!.revision, target!.egress, "2026-12-21T10:00:00.000Z", "2026-12-21T10:00:01.000Z", 401, "denied");
  probe.run("p2", "team", target!.revision, target!.egress, "2026-12-21T11:08:00.000Z", "2026-12-21T11:08:01.000Z", 200, "success");
  probe.run("p3", "other", target!.revision, target!.egress, "2026-12-21T11:09:00.000Z", null, null, "running");
  const test = await readConnectionTest(env, "team");
  expect(test).toEqual({ at: "2026-12-21T11:08:00.000Z", finished: "2026-12-21T11:08:01.000Z", outcome: "success", status: 200, egress: target!.egress, generation: "3", revision: target!.revision });
  const chatgpt = { source: "chatgpt", generation: "3" } as const;
  expect(connectionTestCurrent(test!, chatgpt, policy)).toBe(true);
  expect(connectionTestCurrent(test!, { ...chatgpt, generation: "4" }, policy)).toBe(false);
  // A Grok connection's tests read other plans.
  expect(connectionTestCurrent(test!, { source: "grok", generation: "3" }, policy)).toBe(false);
  expect(connectionTestCurrent({ ...test!, egress: target!.egress === "proxy" ? "direct" : "proxy" }, chatgpt, policy)).toBe(false);
  expect(connectionTestCurrent({ ...test!, revision: "r10" }, chatgpt, policy)).toBe(false);
  // A later egress switch of the origin moves the revision a current test must match.
  expect(connectionTestCurrent(test!, chatgpt, new Map([["https://chatgpt.com", { selection: target!.egress, seq: 4, changed: 0 }]]))).toBe(false);
  expect(await readConnectionTest(env, "unknown")).toBeNull();
});

it("gives each upstream origin its egress, the administrator's selection, the latest test per egress and a day's requests", async () => {
  const { db, env, request } = setup();
  db.sqlite.prepare("INSERT INTO egress_selections (upstream, selection, seq, updated_at) VALUES ('xai', 'proxy', 2, '2026-12-19T15:00:00.000Z')").run();
  db.sqlite.prepare("INSERT INTO egress_selections (upstream, selection, seq, updated_at) VALUES ('openai', NULL, 3, '2026-12-19T16:00:00.000Z')").run();
  db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, actor_user_id, action, result, subjects)
    VALUES ('chg_x', '2026-12-19T15:00:00.000Z', 'console', 'li', 'egress.set', 'ok', '[["upstream","xai"]]')`).run();
  const probe = db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, status, outcome)
    VALUES (?, 'li', 'L1', 'xai', '', '', '1', ?, ?, ?, ?, ?)`);
  probe.run("p1", "proxy", "2026-12-19T15:41:00.000Z", "2026-12-19T15:41:01.000Z", 200, "reached");
  probe.run("p2", "direct", "2026-12-19T15:40:00.000Z", "2026-12-19T15:40:01.000Z", 403, "edge");
  probe.run("p3", "direct", "2026-12-18T15:40:00.000Z", "2026-12-18T15:40:01.000Z", 200, "reached");
  request.run("r1", "xai.responses", "wang", "grok-team", "ok", 200, null, "2026-12-21T10:00:00.000Z", 0);
  // The day is counted in whole hours: the first whole hour after 11:08 yesterday counts, the
  // partial hour before it and a probe do not.
  request.run("r2", "xai.responses", "wang", "grok-team", "error", 500, null, "2026-12-20T12:00:00.000Z", 0);
  request.run("r3", "xai.responses", "wang", "grok-team", "ok", 200, null, "2026-12-20T11:59:59.999Z", 0);
  request.run("r4", "xai.responses", "wang", "grok-team", "ok", 200, null, "2026-12-21T11:00:00.000Z", 1);

  const sources = await readUpstreamSources(env, NOW);
  expect(sources.map(source => source.id)).toEqual(["chatgpt", "openai", "chatgpt_api", "codex_cloud", "grok_cli", "xai"]);
  const xai = sources.find(source => source.id === "xai")!;
  expect(xai).toMatchObject({
    origin: "https://api.x.ai", egress: "proxy", proxyReady: false,
    selection: { egress: "proxy", at: "2026-12-19T15:00:00.000Z", actorUserId: "li" },
    tests: { proxy: { at: "2026-12-19T15:41:00.000Z", outcome: "reached", status: 200 }, direct: { at: "2026-12-19T15:40:00.000Z", outcome: "edge", status: 403 } },
    requests: { total: 2, failed: 1 }
  });
  expect(xai.operations).toBeGreaterThan(0);
  // A restored default is no selection.
  expect(sources.find(source => source.id === "openai")).toMatchObject({ egress: "direct", selection: null, tests: {}, requests: { total: 0, failed: 0 } });
});
