import { expect, it, onTestFinished } from "vitest";
import { readRequestSummary } from "../../src/console/request-summary";
import { requestPeriod } from "../../src/console/request-period";
import { parseRequestHistoryQuery } from "../../src/console/request-history-query";
import { cleanupRequestAudit, queryRequestAttemptState } from "../../src/usage/queries";
import { seedCredential, seedKey, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// The overview's figures over a finite UTC day range, stated directly over the retained
// request_audit rows: every real request of the range counts, whatever its observer, outcome or
// upstream status; a connection-test probe counts nowhere, and a row retention deleted counts nowhere.
const RANGE = { from: "2026-06-18", to: "2026-06-24" };

interface AuditRow {
  id: string;
  plan_id: string;
  status: "ok" | "error";
  upstream_status: number | null;
  latency_ms: number | null;
  usage_observer: "responses" | "image" | "video" | "none";
  created_at: string;
  is_probe: 0 | 1;
}

function rowsOf(add: (row: Omit<AuditRow, "id">) => void) {
  const row = (plan_id: string, status: AuditRow["status"], upstream_status: number | null, latency_ms: number | null, created_at: string,
    usage_observer: AuditRow["usage_observer"] = "responses", is_probe: AuditRow["is_probe"] = 0) =>
    add({ plan_id, status, upstream_status, latency_ms, usage_observer, created_at, is_probe });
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
  row("xai.images_generations", "error", 429, 40, "2026-06-18T06:00:00.000Z", "image");
  row("grok.responses", "ok", 201, 7, "2026-06-24T00:00:01.000Z");
  // Connection-test probes inside the range: a route only a probe reached, and one that also has real requests.
  row("xai.models", "ok", 200, 900, "2026-06-20T00:00:00.000Z", "none", 1);
  row("codex.responses", "error", 418, 9000, "2026-06-24T23:00:00.000Z", "none", 1);
  // A deterministic spread over routes, days, statuses and upstream statuses.
  let seed = 17;
  const next = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
  for (let index = 0; index < 400; index++) {
    const error = next(4) === 0;
    row(["codex.responses", "grok.responses", "xai.videos_generations"][next(3)]!, error ? "error" : "ok",
      error ? [429, 500, null][next(3)]! : 200, next(10) === 0 ? null : next(5000),
      new Date(Date.UTC(2026, 5, 15) + next(12 * 86_400) * 1000).toISOString(), error ? "video" : "responses");
  }
}

function database() {
  const explained: Array<{ sql: string; values: readonly unknown[] }> = [];
  const db = createTestD1({ onBind(sql, values) { explained.push({ sql, values }); } });
  onTestFinished(() => db.close());
  seedUser(db, { id: "usr_observed" });
  seedCredential(db, { id: "shared" });
  seedKey(db, { id: "key_observed", user_id: "usr_observed", bindings: { "surface:codex": "shared" } });
  const rows: AuditRow[] = [];
  rowsOf(row => {
    const stored = { id: `audit_${rows.length}`, ...row };
    rows.push(stored);
    db.sqlite.prepare(`INSERT INTO request_audit (id, plan_id, user_id, key_id, credential_id, status, upstream_status, latency_ms, usage_observer, created_at, is_probe)
      VALUES (?, ?, 'usr_observed', 'key_observed', 'shared', ?, ?, ?, ?, ?, ?)`)
      .run(stored.id, stored.plan_id, stored.status, stored.upstream_status, stored.latency_ms, stored.usage_observer, stored.created_at, stored.is_probe);
  });
  return { db, env: { DB: db.binding } as Env, rows, explained };
}

const inRange = (row: AuditRow) => !row.is_probe && row.created_at.slice(0, 10) >= RANGE.from && row.created_at.slice(0, 10) <= RANGE.to;

function expectedRoutes(rows: readonly AuditRow[]) {
  const routes = new Map<string, AuditRow[]>();
  for (const row of rows.filter(inRange)) routes.set(row.plan_id, [...routes.get(row.plan_id) ?? [], row]);
  const latest = (rows: AuditRow[], status: AuditRow["status"]) => rows.filter(row => row.status === status)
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

/** The request records page's trend over the range. */
async function days(env: Env) {
  const query = parseRequestHistoryQuery(new URL(`https://console.invalid/admin?view=requests&audit_from=${RANGE.from}&audit_to=${RANGE.to}`));
  const trend = (await readRequestSummary(env, query, requestPeriod(query, new Date("2026-06-25T12:00:00.000Z"))!)).trend!;
  // The trend has one entry per day of the range; a day without a request counts none.
  expect(trend.map(day => day.day)).toEqual([...new Set(trend.map(day => day.day))].sort());
  expect([trend[0]!.day, trend.at(-1)!.day]).toEqual([RANGE.from, RANGE.to]);
  return trend.filter(day => day.observed > 0);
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

it("counts every real request of the range, whatever its observer, outcome or upstream status, and never a probe", async () => {
  const { env, rows } = database();
  const expected = expectedRoutes(rows);
  // The planted counterexamples are part of the oracle, not lost in it.
  expect(expected.map(route => route.plan_id)).toEqual(expect.arrayContaining(["codex.models", "xai.images_generations", "xai.videos_generations"]));
  expect(expected.map(route => route.plan_id)).not.toContain("xai.models");
  expect(expected.find(route => route.plan_id === "codex.responses")!.upstream_statuses).not.toContain("418");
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
  expect(expected.map(route => route.plan_id)).not.toContain("xai.images_generations");
  expect(expected.find(route => route.plan_id === "codex.responses")!.upstream_statuses).not.toContain("502");
  expect(await routes(env)).toEqual(expectedWithLatency(retained));
  expect(await days(env)).toEqual(expectedDays(retained));
});

it("refuses a change to any counted column and keeps other columns writable", () => {
  const { db } = database();
  const update = (assignment: string) => () => db.sqlite.prepare(`UPDATE request_audit SET ${assignment} WHERE id = 'audit_2'`).run();
  for (const assignment of ["status = 'error'", "plan_id = 'grok.responses'", "created_at = '2026-06-19T00:00:00.000Z'", "upstream_status = NULL",
    "latency_ms = 101", "error_code = 'synthetic_code'", "credential_id = 'other'", "user_id = 'usr_other'", "key_id = 'key_other'", "is_probe = 1"]) {
    expect(update(assignment), assignment).toThrow(/request_audit_counted_columns_immutable/);
  }
  expect(update("status = status, error_code = error_code, terminal_event = 'completed'")).not.toThrow();
  expect(db.sqlite.prepare("SELECT status, terminal_event FROM request_audit WHERE id = 'audit_2'").get())
    .toEqual({ status: "ok", terminal_event: "completed" });
});
