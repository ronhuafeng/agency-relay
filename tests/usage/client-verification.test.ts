import { expect, it, onTestFinished } from "vitest";
import { queryClientVerification } from "../../src/usage/queries";
import { seedKey, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// Task routes and one non-task route of the current catalog, named here rather than read
// from it, so the expected rows do not repeat the implementation's own selection.
const TASK_PLANS = ["codex.responses", "grok.responses"] as const;
const NON_TASK_PLAN = "codex.models";
const STATUSES = ["ok", "error", "started"] as const;

interface AuditRow { id: string; plan_id: string; user_id: string; key_id: string | null; status: string; created_at: string }

function fixture() {
  let explained: { sql: string; values: readonly unknown[] } | null = null;
  const db = createTestD1({ onBind(sql, values) { if (/\bjson_each\b/.test(sql)) explained = { sql, values }; } });
  onTestFinished(() => db.close());
  for (const id of ["alice", "bob"]) seedUser(db, { id });
  for (const id of ["a1", "a2", "a3", "a4"]) seedKey(db, { id, user_id: "alice", status: id === "a3" ? "revoked" : "active" });
  seedKey(db, { id: "b1", user_id: "bob" });
  const rows: AuditRow[] = [];
  const add = (row: Omit<AuditRow, "id">) => {
    const stored = { id: `audit_${rows.length}`, ...row };
    rows.push(stored);
    db.sqlite.prepare("INSERT INTO request_audit (id, plan_id, user_id, key_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(stored.id, stored.plan_id, stored.user_id, stored.key_id, stored.status, stored.created_at);
  };
  // Counterexamples the result must exclude or keep.
  add({ plan_id: NON_TASK_PLAN, user_id: "alice", key_id: "a1", status: "ok", created_at: "2026-12-20T09:00:00.000Z" });
  add({ plan_id: "codex.responses", user_id: "alice", key_id: null, status: "ok", created_at: "2026-12-20T09:00:00.000Z" });
  add({ plan_id: "codex.responses", user_id: "alice", key_id: "b1", status: "ok", created_at: "2026-12-20T09:00:00.000Z" });
  add({ plan_id: "grok.responses", user_id: "bob", key_id: "a2", status: "ok", created_at: "2026-12-20T09:00:00.000Z" });
  add({ plan_id: "grok.responses", user_id: "alice", key_id: "a2", status: "started", created_at: "2026-12-19T09:00:00.000Z" });
  // A deterministic spread over keys, routes and statuses.
  let seed = 11;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let index = 0; index < 600; index++) {
    add({ plan_id: [...TASK_PLANS, NON_TASK_PLAN][next(3)]!, user_id: next(20) === 0 ? "bob" : "alice", key_id: ["a1", "a2", "a3", "b1"][next(4)]!,
      status: STATUSES[next(3)]!, created_at: new Date(Date.UTC(2026, 10, 21) + next(30 * 86_400) * 1000).toISOString() });
  }
  return { env: { DB: db.binding } as Env, db, rows, explained: () => explained };
}

/** The contract stated directly: per owned key and task route with any retained request
 * of the owner, the latest success and the latest failure. */
function expected(rows: readonly AuditRow[], owner: string, owned: ReadonlySet<string>) {
  const groups = new Map<string, { user_id: string; key_id: string; plan_id: string; last_success_at: string | null; last_failure_at: string | null }>();
  for (const row of rows) {
    if (row.user_id !== owner || row.key_id === null || !owned.has(row.key_id) || !(TASK_PLANS as readonly string[]).includes(row.plan_id)) continue;
    const id = `${row.key_id}|${row.plan_id}`;
    const group = groups.get(id) ?? { user_id: owner, key_id: row.key_id, plan_id: row.plan_id, last_success_at: null, last_failure_at: null };
    if (row.status === "ok" && (group.last_success_at === null || row.created_at > group.last_success_at)) group.last_success_at = row.created_at;
    if (row.status === "error" && (group.last_failure_at === null || row.created_at > group.last_failure_at)) group.last_failure_at = row.created_at;
    groups.set(id, group);
  }
  return [...groups.values()];
}

const byKeyAndPlan = <T extends { key_id: string; plan_id: string }>(rows: readonly T[]) =>
  [...rows].sort((left, right) => `${left.key_id}|${left.plan_id}`.localeCompare(`${right.key_id}|${right.plan_id}`));

it("reports each owned key's latest task success and failure from the owner's own requests", async () => {
  const f = fixture();
  const alice = await queryClientVerification(f.env, "alice");
  expect(byKeyAndPlan(alice)).toEqual(byKeyAndPlan(expected(f.rows, "alice", new Set(["a1", "a2", "a3", "a4"]))));
  // A request of another owner on alice's key, alice's request on bob's key and an unkeyed request stay out.
  expect(alice.some(row => row.key_id === "b1")).toBe(false);
  // A pair with only other statuses is reported without times; a key without requests is absent.
  expect(alice.some(row => row.key_id === "a4")).toBe(false);
  expect(byKeyAndPlan(await queryClientVerification(f.env, "bob"))).toEqual(byKeyAndPlan(expected(f.rows, "bob", new Set(["b1"]))));
  expect(await queryClientVerification(f.env, "nobody")).toEqual([]);
});

it("seeks each key and route through an index instead of walking the owner's requests", async () => {
  const f = fixture();
  await queryClientVerification(f.env, "alice");
  const statement = f.explained();
  expect(statement).not.toBeNull();
  const plan = (f.db.sqlite.prepare(`EXPLAIN QUERY PLAN ${statement!.sql}`).all(...statement!.values as never[]) as { detail: string }[]).map(row => row.detail);
  const auditAccess = plan.filter(detail => /\b(?:request_audit|r)\b/.test(detail) && /^(?:SEARCH|SCAN) /.test(detail));
  expect(auditAccess.length).toBeGreaterThan(0);
  for (const detail of auditAccess) expect(detail).toMatch(/^SEARCH (?:request_audit|r) USING (?:COVERING )?INDEX \w+ \(key_id=\? AND plan_id=\?/);
  expect(plan.join("\n")).not.toMatch(/TEMP B-TREE FOR GROUP BY/);
});
