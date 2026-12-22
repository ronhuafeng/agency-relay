import { readFileSync, readdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { cleanupRequestAudit, queryRequestAttemptState } from "../../src/usage/queries";
import { seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// The overview's figures over a finite UTC day range, stated directly over the retained
// request_audit rows: every row of the range counts, whatever its observer, status or
// upstream status, and a row retention deleted counts nowhere.
const RANGE = { from: "2026-06-18", to: "2026-06-24" };

interface AuditRow {
  id: string;
  plan_id: string;
  status: string;
  upstream_status: number | null;
  latency_ms: number | null;
  usage_observer: "responses" | "image" | "video" | "none";
  created_at: string;
}

function rowsOf(add: (row: Omit<AuditRow, "id">) => void) {
  const row = (plan_id: string, status: string, upstream_status: number | null, latency_ms: number | null, created_at: string,
    usage_observer: AuditRow["usage_observer"] = "responses") => add({ plan_id, status, upstream_status, latency_ms, usage_observer, created_at });
  // Bounds: the last instant before the range and the first instant after it count nowhere.
  row("codex.responses", "ok", 200, 1, "2026-06-17T23:59:59.999Z");
  row("codex.responses", "error", 503, 1, "2026-06-25T00:00:00.000Z");
  row("codex.responses", "ok", 200, 100, "2026-06-18T00:00:00.000Z");
  row("codex.responses", "ok", 200, 300, "2026-06-24T23:59:59.999Z");
  row("codex.responses", "error", 502, 500, "2026-06-23T10:00:00.000Z");
  // A failure with neither an upstream status nor a latency.
  row("codex.responses", "error", null, null, "2026-06-23T11:00:00.000Z");
  // Rows outside the Responses ledger (usage_daily never counts them) are retained requests.
  row("codex.models", "ok", 200, 20, "2026-06-22T00:00:00.000Z", "none");
  row("xai.images", "error", 429, 40, "2026-06-18T06:00:00.000Z", "image");
  // A status neither ok nor error is a request, not a success or a failure.
  row("grok.responses", "historical", 200, null, "2026-06-24T00:00:00.000Z");
  row("grok.responses", "ok", 201, 7, "2026-06-24T00:00:01.000Z");
  // A deterministic spread over routes, days, statuses and upstream statuses.
  let seed = 17;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let index = 0; index < 400; index++) {
    const error = next(4) === 0;
    row(["codex.responses", "grok.responses", "xai.videos"][next(3)]!, error ? "error" : "ok",
      error ? [429, 500, null][next(3)]! : 200, next(10) === 0 ? null : next(5000),
      new Date(Date.UTC(2026, 5, 15) + next(12 * 86_400) * 1000).toISOString(), error ? "video" : "responses");
  }
}

function database(options: { beforeAggregate?: boolean } = {}) {
  const explained: Array<{ sql: string; values: readonly unknown[] }> = [];
  const db = createTestD1({
    ...(options.beforeAggregate ? { migrations: "none" as const } : {}),
    onBind(sql, values) { explained.push({ sql, values }); }
  });
  onTestFinished(() => db.close());
  if (options.beforeAggregate) {
    for (const name of migrations().filter(name => name < "0010")) db.sqlite.exec(read(name));
  }
  seedUser(db, { id: "usr_observed" });
  const rows: AuditRow[] = [];
  rowsOf(row => {
    const stored = { id: `audit_${rows.length}`, ...row };
    rows.push(stored);
    db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, status, upstream_status, latency_ms, usage_observer, created_at)
      VALUES (?, ?, 'usr_observed', ?, ?, ?, ?, ?)`)
      .run(stored.id, stored.plan_id, stored.status, stored.upstream_status, stored.latency_ms, stored.usage_observer, stored.created_at);
  });
  return { db, env: { DB: db.binding } as Env, rows, explained };
}

function migrations(): string[] {
  return readdirSync(new URL("../../migrations", import.meta.url)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
}

function read(name: string): string {
  return readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");
}

const inRange = (row: AuditRow) => row.created_at.slice(0, 10) >= RANGE.from && row.created_at.slice(0, 10) <= RANGE.to;

function expectedRoutes(rows: readonly AuditRow[]) {
  const routes = new Map<string, AuditRow[]>();
  for (const row of rows.filter(inRange)) routes.set(row.plan_id, [...routes.get(row.plan_id) ?? [], row]);
  const latest = (rows: AuditRow[], status: string) => rows.filter(row => row.status === status)
    .map(row => row.created_at).sort().at(-1) ?? null;
  return [...routes.keys()].sort().map(plan_id => {
    const route = routes.get(plan_id)!;
    const latencies = route.flatMap(row => row.latency_ms === null ? [] : [row.latency_ms]);
    const statuses = [...new Set(route.flatMap(row => row.upstream_status === null ? [] : [String(row.upstream_status)]))].sort();
    return {
      plan_id,
      request_count: route.length,
      ok_count: route.filter(row => row.status === "ok").length,
      error_count: route.filter(row => row.status === "error").length,
      last_success_at: latest(route, "ok"),
      last_failure_at: latest(route, "error"),
      avg_latency_ms: latencies.length ? latencies.reduce((total, value) => total + value, 0) / latencies.length : null,
      upstream_statuses: statuses.length ? statuses : null
    };
  });
}

function expectedDays(rows: readonly AuditRow[]) {
  const days = new Map<string, { day: string; observed: number; failed: number }>();
  for (const row of rows.filter(inRange)) {
    const day = days.get(row.created_at.slice(0, 10)) ?? { day: row.created_at.slice(0, 10), observed: 0, failed: 0 };
    day.observed += 1;
    if (row.status === "error") day.failed += 1;
    days.set(day.day, day);
  }
  return [...days.values()].sort((left, right) => left.day.localeCompare(right.day));
}

/** The daily aggregate as stored: requests and failures per day. */
async function days(env: Env) {
  return (await env.DB.prepare(`SELECT day, SUM(requests) AS observed, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed
    FROM request_audit_daily WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day`).bind(RANGE.from, RANGE.to).all()).results;
}

async function routes(env: Env) {
  return (await queryRequestAttemptState(env, RANGE)).map(({ upstream_status_sample, avg_latency_ms, ...row }) => ({
    ...row,
    avg_latency_ms: avg_latency_ms === null ? null : expect.closeTo(avg_latency_ms, 9),
    upstream_statuses: upstream_status_sample === null ? null : upstream_status_sample.split(",").sort()
  }));
}

function expectedWithLatency(rows: readonly AuditRow[]) {
  return expectedRoutes(rows).map(route => ({
    ...route,
    avg_latency_ms: route.avg_latency_ms === null ? null : expect.closeTo(route.avg_latency_ms, 9)
  }));
}

it("counts every retained request of the range, whatever its observer, status or upstream status", async () => {
  const { env, rows } = database();
  const expected = expectedRoutes(rows);
  // The planted counterexamples are part of the oracle, not lost in it.
  expect(expected.map(route => route.plan_id)).toEqual(expect.arrayContaining(["codex.models", "xai.images", "xai.videos"]));
  const grok = expected.find(route => route.plan_id === "grok.responses")!;
  expect(grok.request_count).toBeGreaterThan(grok.ok_count + grok.error_count);
  expect(await routes(env)).toEqual(expectedWithLatency(rows));
  expect(await days(env)).toEqual(expectedDays(rows));
});

it("drops what retention deleted from every figure, including a route or upstream status left with no request", async () => {
  const { env, rows, db } = database();
  // A cutoff inside a day of the range: that day keeps only its later requests.
  const cutoff = "2026-06-23T10:30:00.000Z";
  await cleanupRequestAudit(env, cutoff);
  const retained = rows.filter(row => row.created_at >= cutoff);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM request_audit").get()).toEqual({ n: retained.length });
  const expected = expectedRoutes(retained);
  expect(expected.map(route => route.plan_id)).not.toContain("xai.images");
  expect(expected.find(route => route.plan_id === "codex.responses")!.upstream_statuses).not.toContain("502");
  expect(await routes(env)).toEqual(expectedWithLatency(retained));
  expect(await days(env)).toEqual(expectedDays(retained));
});

it("counts the audit retained before the aggregate existed exactly once", async () => {
  const { db, env, rows } = database({ beforeAggregate: true });
  for (const name of migrations().filter(name => name >= "0010")) db.sqlite.exec(read(name));
  expect(await routes(env)).toEqual(expectedWithLatency(rows));
  expect(await days(env)).toEqual(expectedDays(rows));
  // Requests after the migration are counted once more each, by the trigger alone.
  db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, status, upstream_status, latency_ms, created_at)
    VALUES ('after', 'codex.models', 'usr_observed', 'error', 500, 60, '2026-06-24T12:00:00.000Z')`).run();
  const after = [...rows, { id: "after", plan_id: "codex.models", status: "error", upstream_status: 500, latency_ms: 60, usage_observer: "none" as const, created_at: "2026-06-24T12:00:00.000Z" }];
  expect(await routes(env)).toEqual(expectedWithLatency(after));
});

it("refuses a change to a counted column and keeps other columns writable", () => {
  const { db } = database();
  const update = (assignment: string) => () => db.sqlite.prepare(`UPDATE request_audit SET ${assignment} WHERE id = 'audit_2'`).run();
  for (const assignment of ["status = 'error'", "plan_id = 'grok.responses'", "created_at = '2026-06-19T00:00:00.000Z'", "upstream_status = NULL", "latency_ms = 101"]) {
    expect(update(assignment), assignment).toThrow(/request_audit_counted_columns_immutable/);
  }
  for (const assignment of ["error_code = 'synthetic_code'", "credential_id = 'other'", "user_id = 'usr_other'", "key_id = 'key_other'", "is_probe = 1"]) {
    expect(update(assignment), assignment).toThrow(/request_outcomes_columns_immutable/);
  }
  expect(update("status = status, error_code = error_code, terminal_event = 'completed'")).not.toThrow();
  expect(db.sqlite.prepare("SELECT status, terminal_event FROM request_audit WHERE id = 'audit_2'").get())
    .toEqual({ status: "ok", terminal_event: "completed" });
});

it("seeks the latest outcomes of each route, never every retained request", async () => {
  const { env, db, explained } = database();
  explained.length = 0;
  await queryRequestAttemptState(env, RANGE);
  expect(explained).toHaveLength(1);
  const details = plan(db.sqlite, explained[0]!.sql, explained[0]!.values);
  const audit = details.filter(detail => /\brequest_audit\b/.test(detail));
  // Two seeks per route for the latest success and failure; the counts come from the aggregate.
  expect(audit).toHaveLength(2);
  for (const detail of audit) {
    expect(detail).toMatch(/^SEARCH request_audit USING (COVERING )?INDEX idx_request_audit_plan_status_created \(plan_id=\? AND status=\? AND created_at>\? AND created_at<\?\)$/);
  }
  const aggregate = details.filter(detail => /\brequest_audit_daily\b/.test(detail));
  expect(aggregate).toHaveLength(1);
  expect(aggregate[0]).toMatch(/^SEARCH request_audit_daily USING INDEX request_audit_daily_group \(day>\? AND day<\?\)$/);
});

function plan(sqlite: DatabaseSync, sql: string, values: readonly unknown[]): string[] {
  return sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...values as string[]).map(row => String(row.detail));
}
