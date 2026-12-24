import type { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { readOperationRecords, readUpstreamSources } from "../../src/catalog/records";
import { loadInbox } from "../../src/console/inbox-data";
import { ConsoleRead } from "../../src/console/read-recovery";
import { readRequestSummary } from "../../src/console/request-summary";
import { requestPeriod } from "../../src/console/request-period";
import { parseRequestHistoryQuery } from "../../src/console/request-history-query";
import { readTimeline } from "../../src/timeline/timeline";
import { queryRequestAttemptState } from "../../src/usage/queries";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedUser } from "../support/rows";

const NOW = new Date("2026-12-21T11:08:00.000Z");
const COLUMNS = "hour, plan_id, status, upstream_status, error_code, credential_id, user_id, key_id, requests, first_at, last_at, latency_ms_total, latency_measurements";

function database() {
  const bound: Array<{ sql: string; values: readonly unknown[] }> = [];
  const db = createTestD1({ onBind(sql, values) { bound.push({ sql, values }); } });
  onTestFinished(() => db.close());
  for (const id of ["wang", "li"]) seedUser(db, { id });
  seedCredential(db, { id: "team" });
  seedKey(db, { id: "k1", user_id: "wang", bindings: { "surface:codex": "team" } });
  seedKey(db, { id: "k2", user_id: "li", bindings: { "surface:codex": "team" } });
  const insert = db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, upstream_status, error_code, created_at, is_probe, latency_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = () => db.sqlite.prepare(`SELECT ${COLUMNS} FROM request_outcomes_hourly ORDER BY hour, plan_id, status, user_id`).all();
  const env = { DB: db.binding, EGRESS_PROXY: { fetch: async () => new Response(null) }, EGRESS_PROXY_SECRET: "s" } as unknown as Env;
  return { db, env, insert, rows, bound };
}

it("counts each real request once in its hour and object group with its latency, never a probe, and a retention delete takes it back", () => {
  const { db, insert, rows } = database();
  insert.run("a", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:05:00.000Z", 0, 120);
  insert.run("b", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:01:00.000Z", 0, 30);
  insert.run("c", "codex.responses", "wang", "k1", "team", "error", 502, null, "2026-12-21T10:30:00.000Z", 0, null);
  insert.run("d", "codex.responses", "li", "k2", "team", "ok", 200, null, "2026-12-21T11:00:00.000Z", 0, 7);
  // A probe of an existing group and a probe alone in its group: neither is a request.
  insert.run("probe", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:40:00.000Z", 1, 5000);
  insert.run("probe-only", "codex.models", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:41:00.000Z", 1, 40);
  expect(rows()).toEqual([
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "error", upstream_status: 502, error_code: null, credential_id: "team", user_id: "wang", key_id: "k1", requests: 1, first_at: "2026-12-21T10:30:00.000Z", last_at: "2026-12-21T10:30:00.000Z", latency_ms_total: 0, latency_measurements: 0 },
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "wang", key_id: "k1", requests: 2, first_at: "2026-12-21T10:01:00.000Z", last_at: "2026-12-21T10:05:00.000Z", latency_ms_total: 150, latency_measurements: 2 },
    { hour: "2026-12-21T11", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "li", key_id: "k2", requests: 1, first_at: "2026-12-21T11:00:00.000Z", last_at: "2026-12-21T11:00:00.000Z", latency_ms_total: 7, latency_measurements: 1 }
  ]);
  db.sqlite.prepare("DELETE FROM request_audit WHERE id IN ('b', 'c', 'probe', 'probe-only')").run();
  expect(rows()).toEqual([
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "wang", key_id: "k1", requests: 1, first_at: "2026-12-21T10:01:00.000Z", last_at: "2026-12-21T10:05:00.000Z", latency_ms_total: 120, latency_measurements: 1 },
    { hour: "2026-12-21T11", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "li", key_id: "k2", requests: 1, first_at: "2026-12-21T11:00:00.000Z", last_at: "2026-12-21T11:00:00.000Z", latency_ms_total: 7, latency_measurements: 1 }
  ]);
});

it("serves every console read of request totals by seeking the hourly outcomes, never the request ledger", async () => {
  const { db, env, insert, bound } = database();
  insert.run("a", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:05:00.000Z", 0, null);
  bound.length = 0;
  await readOperationRecords(env, { organization: true }, NOW, 30);
  await readOperationRecords(env, { credentialId: "team" }, NOW, 30);
  await readOperationRecords(env, { userIds: ["wang"] }, NOW, 30);
  await readUpstreamSources(env, NOW);
  for (const subject of [["credential", "team"], ["api_key", "k1"], ["user", "wang"], undefined] as const) {
    await readTimeline(env, { role: "admin" }, { ...(subject ? { subject: [...subject] } : {}), since: "2026-12-14T11:08:00.000Z", until: NOW.toISOString(), limit: 50 } as never);
  }
  await queryRequestAttemptState(env, { from: "2026-12-15", to: "2026-12-21" });
  for (const search of ["", "&audit_from=2026-12-15&audit_to=2026-12-21&audit_plan=codex.responses"]) {
    const query = parseRequestHistoryQuery(new URL(`https://console.invalid/admin?view=requests${search}`));
    await readRequestSummary(env, query, requestPeriod(query, NOW)!);
  }
  await loadInbox(env, { trend: { key: "7d", from: "2026-12-15", to: "2026-12-21" } } as never, NOW, new ConsoleRead(undefined, "inbox"));
  const outcomes = bound.filter(({ sql }) => /\brequest_outcomes_hourly\b/.test(sql));
  expect(outcomes.length).toBeGreaterThanOrEqual(13);
  for (const { sql, values } of outcomes) {
    const details = plan(db.sqlite, sql, values);
    expect(details.filter(detail => /\brequest_audit\b/.test(detail)), sql).toEqual([]);
    expect(details.filter(detail => /^SCAN request_outcomes_hourly\b/.test(detail)), sql).toEqual([]);
  }
  expect(bound.filter(({ sql }) => /\bFROM request_audit\b/.test(sql)).map(({ sql }) => sql)).toEqual([]);
});

function plan(sqlite: DatabaseSync, sql: string, values: readonly unknown[]): string[] {
  return sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values as string[]).map(row => String(row.detail));
}
