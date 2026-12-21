import { expect, it, onTestFinished } from "vitest";
import type { ConsolePrincipal } from "../../src/auth/principal";
import { CODEX_OAUTH } from "../../src/auth/oauth";
import { readPersonalSubscriptions } from "../../src/codex/personal-subscriptions";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// The usage table counts Responses requests; other routes are named here rather than read from
// the catalog, so the expected rows do not repeat the implementation's own selection.
const RESPONSES = "codex.responses";
const OTHER_PLANS = ["codex.models", "grok.responses"] as const;

interface AuditRow { id: string; plan_id: string; user_id: string; key_id: string | null; credential_id: string | null; total_tokens: number | null }

function fixture() {
  let explained: { sql: string; values: readonly unknown[] } | null = null;
  const db = createTestD1({ onBind(sql, values) { if (/\bcount\(\*\)/.test(sql) && /\brequest_audit\b/.test(sql)) explained = { sql, values }; } });
  onTestFinished(() => db.close());
  for (const id of ["alice", "bob"]) seedUser(db, { id });
  for (const [id, owner] of [["pa1", "alice"], ["pa2", "alice"], ["pb1", "bob"]] as const) {
    seedCredential(db, { id, kind: "personal" });
    seedPersonalConnection(db, { credential_id: id, owner_user_id: owner, client_id: CODEX_OAUTH.clientId });
  }
  seedCredential(db, { id: "shared" });
  for (const id of ["a1", "a2", "a3"]) seedKey(db, { id, user_id: "alice", name: `key ${id}`, status: id === "a3" ? "revoked" : "active" });
  seedKey(db, { id: "b1", user_id: "bob", name: "key b1" });
  const rows: AuditRow[] = [];
  const add = (row: Omit<AuditRow, "id">) => {
    const stored = { id: `audit_${rows.length}`, ...row };
    rows.push(stored);
    db.sqlite.prepare("INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, total_tokens, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'ok', ?)")
      .run(stored.id, stored.plan_id, stored.user_id, stored.key_id, stored.credential_id, stored.total_tokens, `2026-12-${String(10 + rows.length % 10).padStart(2, "0")}T00:00:00.000Z`);
  };
  // Counterexamples: another owner's request on alice's connection, a shared connection, other
  // routes, an unkeyed request (kept, without a key) and a revoked key (kept, with its name).
  add({ plan_id: RESPONSES, user_id: "bob", key_id: "b1", credential_id: "pa1", total_tokens: 7 });
  add({ plan_id: RESPONSES, user_id: "alice", key_id: "a1", credential_id: "shared", total_tokens: 7 });
  add({ plan_id: "codex.models", user_id: "alice", key_id: "a1", credential_id: "pa1", total_tokens: 7 });
  add({ plan_id: RESPONSES, user_id: "alice", key_id: null, credential_id: "pa2", total_tokens: 5 });
  add({ plan_id: RESPONSES, user_id: "alice", key_id: null, credential_id: "pa2", total_tokens: null });
  add({ plan_id: RESPONSES, user_id: "alice", key_id: "a3", credential_id: "pa1", total_tokens: null });
  // A deterministic spread. A request is recorded under its own key's owner, so the owner of a
  // spread row follows its key.
  let seed = 23;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  const owners: Record<string, string> = { a1: "alice", a2: "alice", a3: "alice", b1: "bob" };
  for (let index = 0; index < 600; index++) {
    const key = ["a1", "a2", "a3", "b1"][next(4)]!;
    add({ plan_id: next(3) === 0 ? OTHER_PLANS[next(2)]! : RESPONSES, user_id: owners[key]!, key_id: key,
      credential_id: ["pa1", "pa2", "pb1", "shared", null][next(5)]!, total_tokens: next(4) === 0 ? null : next(1000) });
  }
  const principal = (id: string): ConsolePrincipal => ({ id, email: `${id}@seeded.invalid`, role: "user", status: "active", sessionEpoch: 0 });
  return { env: { DB: db.binding } as Env, db, rows, principal, explained: () => explained };
}

/** The contract stated directly: per owned connection and key (or no key), the owner's own
 * Responses requests, how many carried a token count, and their tokens. */
function expected(rows: readonly AuditRow[], owner: string, connections: readonly string[], names: Record<string, string>) {
  const groups = new Map<string, { connection: string; keyId: string | null; keyName: string | null; requests: number; measured: number; totalTokens: number | null }>();
  for (const row of rows) {
    if (row.user_id !== owner || row.plan_id !== RESPONSES || !row.credential_id || !connections.includes(row.credential_id)) continue;
    const id = `${row.credential_id}|${row.key_id}`;
    const group = groups.get(id) ?? { connection: row.credential_id, keyId: row.key_id, keyName: row.key_id ? names[row.key_id] ?? null : null, requests: 0, measured: 0, totalTokens: null };
    group.requests++;
    if (row.total_tokens !== null) { group.measured++; group.totalTokens = (group.totalTokens ?? 0) + row.total_tokens; }
    groups.set(id, group);
  }
  return Object.fromEntries(connections.map(connection => [connection, [...groups.values()].filter(group => group.connection === connection)
    .map(({ connection: _, ...usage }) => usage).sort((left, right) => `${left.keyId}`.localeCompare(`${right.keyId}`))]));
}

const usageOf = (view: Awaited<ReturnType<typeof readPersonalSubscriptions>>) => Object.fromEntries(view.connections.map(connection =>
  [connection.id, [...connection.usage].sort((left, right) => `${left.keyId}`.localeCompare(`${right.keyId}`))]));

it("counts each owned connection's Responses requests per key from the owner's own requests", async () => {
  const f = fixture();
  const names = { a1: "key a1", a2: "key a2", a3: "key a3", b1: "key b1" };
  expect(usageOf(await readPersonalSubscriptions(f.env, f.principal("alice")))).toEqual(expected(f.rows, "alice", ["pa1", "pa2"], names));
  expect(usageOf(await readPersonalSubscriptions(f.env, f.principal("bob")))).toEqual(expected(f.rows, "bob", ["pb1"], names));
  const unkeyed = (await readPersonalSubscriptions(f.env, f.principal("alice"))).connections.find(connection => connection.id === "pa2")!.usage
    .filter(row => row.keyId === null);
  expect(unkeyed).toEqual([{ keyId: null, keyName: null, requests: 2, measured: 1, totalTokens: 5 }]);
});

it("seeks the owner's keys and the unkeyed range instead of walking every Responses request", async () => {
  const f = fixture();
  await readPersonalSubscriptions(f.env, f.principal("alice"));
  const statement = f.explained();
  expect(statement).not.toBeNull();
  const plan = (f.db.sqlite.prepare(`EXPLAIN QUERY PLAN ${statement!.sql}`).all(...statement!.values as never[]) as { detail: string }[]).map(row => row.detail);
  const auditAccess = plan.filter(detail => /^(?:SEARCH|SCAN) (?:request_audit|r)\b/.test(detail));
  expect(auditAccess).toHaveLength(2);
  for (const detail of auditAccess) expect(detail).toMatch(/^SEARCH r USING (?:COVERING )?INDEX \w+ \(key_id=\? AND plan_id=\?\)/);
  expect(plan).toContainEqual(expect.stringMatching(/^SEARCH k USING (?:COVERING )?INDEX \w+ \(user_id=\?/));
});
