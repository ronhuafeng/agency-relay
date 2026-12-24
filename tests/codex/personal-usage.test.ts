import { expect, it, onTestFinished } from "vitest";
import type { ConsolePrincipal } from "../../src/auth/principal";
import { readPersonalSubscriptions } from "../../src/codex/personal-subscriptions";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-12-20T08:00:00.000Z");
// The last 30 UTC days, today included, written out rather than derived.
const FIRST = "2026-11-21", BEFORE = "2026-11-20";
const RESPONSES = "codex.responses";

interface AuditRow { plan_id: string; user_id: string; key_id: string; credential_id: string | null; total_tokens: number | null; day: string; probe: boolean }

function fixture() {
  const statements: { sql: string; values: readonly unknown[] }[] = [];
  const db = createTestD1({ onBind(sql, values) { statements.push({ sql, values }); } });
  onTestFinished(() => db.close());
  for (const id of ["alice", "bob"]) seedUser(db, { id });
  for (const [id, owner] of [["pa1", "alice"], ["pa2", "alice"], ["pb1", "bob"]] as const) {
    seedCredential(db, { id, kind: "personal" });
    seedPersonalConnection(db, { credential_id: id, owner_user_id: owner });
  }
  seedCredential(db, { id: "shared" });
  // a1 is live on pa1; the others have ended or name another connection, and keep what they did.
  seedKey(db, { id: "a1", user_id: "alice", name: "key a1", bindings: { "surface:codex": "pa1" } });
  seedKey(db, { id: "a2", user_id: "alice", name: "key a2", bindings: { "surface:codex": "shared" } });
  seedKey(db, { id: "a3", user_id: "alice", name: "key a3", status: "revoked" });
  seedKey(db, { id: "b1", user_id: "bob", name: "key b1" });
  const rows: AuditRow[] = [];
  const add = (row: AuditRow) => {
    rows.push(row);
    db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, total_tokens, status, created_at, usage_observer, is_probe)
      VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?)`).run(`audit_${rows.length}`, row.plan_id, row.user_id, row.key_id, row.credential_id, row.total_tokens,
      `${row.day}T00:00:00.000Z`, row.plan_id.endsWith(".responses") ? "responses" : "none", Number(row.probe));
  };
  let seed = 23;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let index = 0; index < 600; index++) {
    const key = ["a1", "a2", "a3", "b1"][next(4)]!, owner = key === "b1" ? "bob" : "alice";
    add({ plan_id: [RESPONSES, RESPONSES, "codex.models"][next(3)]!, user_id: owner, key_id: key,
      credential_id: [...(owner === "alice" ? ["pa1", "pa2"] : ["pb1"]), "shared"][next(owner === "alice" ? 3 : 2)]!,
      total_tokens: next(4) === 0 ? null : next(1000), day: [BEFORE, FIRST, "2026-12-01", "2026-12-20"][next(4)]!, probe: false });
  }
  const principal = (id: string): ConsolePrincipal => ({ id, email: `${id}@seeded.invalid`, role: "user", status: "active", sessionEpoch: 0 });
  return { env: { DB: db.binding } as Env, db, rows, principal, statements };
}

/** The contract stated directly: every request of the period by connection and key, whatever its operation. */
function expectedRequests(rows: readonly AuditRow[], owner: string) {
  const counts: Record<string, Record<string, number>> = {};
  for (const row of rows) {
    if (row.user_id !== owner || row.day < FIRST || !row.credential_id?.startsWith("p")) continue;
    (counts[row.credential_id] ??= {})[row.key_id] = (counts[row.credential_id]![row.key_id] ?? 0) + 1;
  }
  return counts;
}

/** Responses tokens over all of the owner's own subscriptions, beside how many requests recorded them. */
function expectedTokens(rows: readonly AuditRow[], owner: string) {
  const own = rows.filter(row => row.user_id === owner && row.day >= FIRST && row.plan_id === RESPONSES && row.credential_id?.startsWith("p"));
  const measured = own.filter(row => row.total_tokens !== null);
  return { requests: own.length, measured: measured.length, total: measured.reduce((sum, row) => sum + row.total_tokens!, 0) };
}

it.each(["alice", "bob"])("counts %s's own requests per connection and key, and their recorded tokens, over 30 UTC days", async owner => {
  const f = fixture();
  const view = await readPersonalSubscriptions(f.env, f.principal(owner), NOW);
  expect(Object.fromEntries(view.connections.map(connection => [connection.id, Object.fromEntries(connection.keys.map(key => [key.id, key.requests]))])))
    .toEqual(expectedRequests(f.rows, owner));
  expect(view.tokens).toEqual(expectedTokens(f.rows, owner));
  if (owner === "alice") expect(view.connections[0]!.keys.map(key => [key.id, key.name, key.key_prefix !== null])).toEqual([["a1", "key a1", true], ["a2", "key a2", false], ["a3", "key a3", false]]);
});

it("keeps another member's key off the owner's connection", async () => {
  const f = fixture();
  f.db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, created_at, usage_observer, is_probe)
    VALUES ('foreign', ?, 'bob', 'b1', 'pa1', 'ok', ?, 'responses', 0)`).run(RESPONSES, `${FIRST}T00:00:00.000Z`);
  const view = await readPersonalSubscriptions(f.env, f.principal("alice"), NOW);
  expect(view.connections.flatMap(connection => connection.keys.map(key => key.id))).not.toContain("b1");
});

it("says from which day requests are counted when the ledger is younger than the period", async () => {
  const f = fixture();
  expect((await readPersonalSubscriptions(f.env, f.principal("alice"), NOW)).countedFrom).toBeNull();
  // As a database whose requests before 2 December were never counted.
  f.db.sqlite.exec("DELETE FROM request_outcomes_hourly WHERE hour < '2026-12-02'");
  f.db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, created_at, usage_observer, is_probe)
    VALUES ('first', ?, 'bob', 'b1', 'pb1', 'ok', '2026-12-02T09:30:00.000Z', 'responses', 0)`).run(RESPONSES);
  expect((await readPersonalSubscriptions(f.env, f.principal("alice"), NOW)).countedFrom).toBe("2026-12-02");
});

it("lists a live key that sent nothing with zero requests", async () => {
  const f = fixture();
  seedKey(f.db, { id: "quiet", user_id: "bob", name: "quiet", bindings: { "surface:codex": "pb1" } });
  const view = await readPersonalSubscriptions(f.env, f.principal("bob"), NOW);
  expect(view.connections[0]!.keys.find(key => key.id === "quiet")?.requests).toBe(0);
});

it("never reads the request records themselves", async () => {
  const f = fixture();
  await readPersonalSubscriptions(f.env, f.principal("alice"), NOW);
  const plans = f.statements.filter(({ sql }) => /^\s*SELECT/.test(sql)).flatMap(({ sql, values }) =>
    (f.db.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values as never[]) as { detail: string }[]).map(row => row.detail));
  expect(f.statements.map(({ sql }) => sql).join("\n")).not.toMatch(/\brequest_audit\b/);
  // The hourly ledger is sought by connection and hour, never walked.
  expect(plans).toContainEqual(expect.stringMatching(/^SEARCH o USING INDEX \w+ \(credential_id=\? AND hour>\? AND hour<\?\)/));
});

it("keeps connections and their keys when the ledgers cannot be read", async () => {
  const f = fixture();
  f.db.failReads("request_outcomes_hourly");
  const failures: unknown[] = [];
  const view = await readPersonalSubscriptions(f.env, f.principal("alice"), NOW, error => failures.push(error));
  expect(failures).toHaveLength(1);
  expect(view.tokens).toBeNull();
  expect(view.connections.map(connection => [connection.id, connection.keys.map(key => [key.id, key.requests])])).toEqual([["pa1", [["a1", null]]], ["pa2", []]]);
});

it("names why a connection needs its owner again", async () => {
  const f = fixture();
  f.db.sqlite.exec("UPDATE credentials SET status='reauth_required' WHERE id='pa1'");
  const read = async (epoch: number) => (await readPersonalSubscriptions(f.env, { ...f.principal("alice"), sessionEpoch: epoch }, NOW)).connections.map(connection => [connection.id, connection.status, connection.cause]);
  expect(await read(0)).toEqual([["pa1", "reauth_required", "authorization"], ["pa2", "active", null]]);
  // A changed Relay login needs the member whatever the stored grant says; a disconnected one is the member's own choice.
  f.db.sqlite.exec("UPDATE users SET console_session_epoch=1 WHERE id='alice'; UPDATE personal_codex_connections SET vault_id=NULL WHERE credential_id='pa2'");
  expect(await read(1)).toEqual([["pa1", "reauth_required", "relay_login"], ["pa2", "disconnected", null]]);
});
