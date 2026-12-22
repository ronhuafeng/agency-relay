import { readdirSync, readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { readOperationRecords, readUpstreamSources } from "../../src/catalog/records";
import { readTimeline } from "../../src/timeline/timeline";
import { createTestD1 } from "../support/sqlite-d1";
import { seedUser } from "../support/rows";

const NOW = new Date("2026-12-21T11:08:00.000Z");
const COLUMNS = "hour, plan_id, status, upstream_status, error_code, credential_id, user_id, key_id, requests, first_at, last_at";

function database(options: { before0012?: boolean } = {}) {
  const bound: Array<{ sql: string; values: readonly unknown[] }> = [];
  const db = createTestD1({ ...(options.before0012 ? { migrations: "none" as const } : {}), onBind(sql, values) { bound.push({ sql, values }); } });
  onTestFinished(() => db.close());
  if (options.before0012) for (const name of migrations().filter(name => name < "0012")) db.sqlite.exec(read(name));
  for (const id of ["wang", "li"]) seedUser(db, { id });
  const insert = db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, upstream_status, error_code, created_at, is_probe)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = () => db.sqlite.prepare(`SELECT ${COLUMNS} FROM request_outcomes_hourly ORDER BY hour, plan_id, status, user_id`).all();
  return { db, env: { DB: db.binding } as Env, insert, rows, bound };
}

it("counts each real request once in its hour and object group, and a retention delete takes it back", () => {
  const { db, insert, rows } = database();
  insert.run("a", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:05:00.000Z", 0);
  insert.run("b", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:01:00.000Z", 0);
  insert.run("c", "codex.responses", "wang", "k1", "team", "error", 502, "upstream_error", "2026-12-21T10:30:00.000Z", 0);
  insert.run("d", "codex.responses", "li", null, null, "ok", 200, null, "2026-12-21T11:00:00.000Z", 0);
  insert.run("probe", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:40:00.000Z", 1);
  expect(rows()).toEqual([
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "error", upstream_status: 502, error_code: "upstream_error", credential_id: "team", user_id: "wang", key_id: "k1", requests: 1, first_at: "2026-12-21T10:30:00.000Z", last_at: "2026-12-21T10:30:00.000Z" },
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "wang", key_id: "k1", requests: 2, first_at: "2026-12-21T10:01:00.000Z", last_at: "2026-12-21T10:05:00.000Z" },
    { hour: "2026-12-21T11", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: null, user_id: "li", key_id: null, requests: 1, first_at: "2026-12-21T11:00:00.000Z", last_at: "2026-12-21T11:00:00.000Z" }
  ]);
  db.sqlite.prepare("DELETE FROM request_audit WHERE id IN ('b', 'c', 'probe')").run();
  expect(rows()).toEqual([
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "wang", key_id: "k1", requests: 1, first_at: "2026-12-21T10:01:00.000Z", last_at: "2026-12-21T10:05:00.000Z" },
    { hour: "2026-12-21T11", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: null, user_id: "li", key_id: null, requests: 1, first_at: "2026-12-21T11:00:00.000Z", last_at: "2026-12-21T11:00:00.000Z" }
  ]);
});

it("starts counting at the migration, and deleting an older row of the same hour leaves the count alone", () => {
  const { db, insert, rows } = database({ before0012: true });
  insert.run("before", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:01:00.000Z", 0);
  db.sqlite.exec(read("0012_request_outcomes_hourly.sql"));
  expect(rows()).toEqual([]);
  insert.run("after", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:20:00.000Z", 0);
  db.sqlite.prepare("DELETE FROM request_audit WHERE id = 'before'").run();
  expect(rows()).toEqual([
    { hour: "2026-12-21T10", plan_id: "codex.responses", status: "ok", upstream_status: 200, error_code: null, credential_id: "team", user_id: "wang", key_id: "k1", requests: 1, first_at: "2026-12-21T10:20:00.000Z", last_at: "2026-12-21T10:20:00.000Z" }
  ]);
});

it("serves operation records, source traffic and an object's timeline by seeking the hourly outcomes, never the request ledger", async () => {
  const { db, env, insert, bound } = database();
  insert.run("a", "codex.responses", "wang", "k1", "team", "ok", 200, null, "2026-12-21T10:05:00.000Z", 0);
  bound.length = 0;
  await readOperationRecords(env, { organization: true }, NOW);
  await readOperationRecords(env, { credentialId: "team" }, NOW);
  await readOperationRecords(env, { userIds: ["wang"] }, NOW);
  await readUpstreamSources(env, NOW);
  for (const subject of [["credential", "team"], ["api_key", "k1"], ["user", "wang"]] as const) {
    await readTimeline(env, { role: "admin" }, { subject: [...subject], since: "2026-12-14T11:08:00.000Z", until: NOW.toISOString(), limit: 50 } as never);
  }
  const outcomes = bound.filter(({ sql }) => /\brequest_outcomes_hourly\b/.test(sql));
  expect(outcomes.length).toBeGreaterThanOrEqual(7);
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

function migrations(): string[] {
  return readdirSync(new URL("../../migrations/", import.meta.url)).filter(name => name.endsWith(".sql")).sort();
}

function read(name: string): string {
  return readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");
}
