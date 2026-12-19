import { expect, it, onTestFinished } from "vitest";
import { createTestD1 } from "../support/sqlite-d1";
import { queryRouteRecentOutcomes } from "../../src/usage/queries";

function database() {
  const { sqlite, binding, close } = createTestD1();
  onTestFinished(close);
  sqlite.exec(`INSERT INTO users (id, role, status, login_capable, account_kind, display_name, created_at, updated_at)
    VALUES ('user-a', 'user', 'active', 0, 'service', 'Nightly build', 't', 't')`);
  const insert = sqlite.prepare(`INSERT INTO request_audit (id, user_id, route_profile_id, response_model, status, created_at)
    VALUES (?, 'user-a', ?, 'm', ?, ?)`);
  const audit = (id: string, route: string, status: string, at: string) => insert.run(id, route, status, at);
  return { sqlite, env: { DB: binding } as Env, audit };
}

it("returns each named route's latest success and failure, and nulls for routes without records", async () => {
  const { env, audit } = database();
  audit("1", "codex.responses", "ok", "2026-12-01T00:00:00.000Z");
  audit("2", "codex.responses", "ok", "2026-12-03T00:00:00.000Z");
  audit("3", "codex.responses", "error", "2026-12-02T00:00:00.000Z");
  audit("4", "codex.responses", "rejected", "2026-12-09T00:00:00.000Z");
  audit("5", "codex.models", "error", "2026-12-04T00:00:00.000Z");
  audit("6", "codex.models", "error", "2026-12-05T00:00:00.000Z");
  // A route that is no longer in the catalog is not reported.
  audit("7", "codex.retired", "ok", "2026-12-06T00:00:00.000Z");

  const rows = await queryRouteRecentOutcomes(env, ["codex.responses", "codex.models", "xai.production.tts"]);
  expect(rows).toEqual([
    { route_profile_id: "codex.responses", last_success_at: "2026-12-03T00:00:00.000Z", last_failure_at: "2026-12-02T00:00:00.000Z" },
    { route_profile_id: "codex.models", last_success_at: null, last_failure_at: "2026-12-05T00:00:00.000Z" },
    { route_profile_id: "xai.production.tts", last_success_at: null, last_failure_at: null }
  ]);
  expect(await queryRouteRecentOutcomes(env, [])).toEqual([]);
});

it("reads each route's outcomes by index seek rather than scanning the retained audit", async () => {
  const { sqlite } = database();
  let sql = "";
  const { binding, close } = createTestD1({ onPrepare: text => { sql = text; } });
  onTestFinished(close);
  await queryRouteRecentOutcomes({ DB: binding } as Env, ["codex.responses"]);
  const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all("[\"codex.responses\"]").map(row => String(row.detail));
  const audit = plan.filter(detail => detail.includes("request_audit"));
  expect(audit).toHaveLength(2);
  for (const detail of audit) {
    expect(detail).toMatch(/^SEARCH request_audit USING (COVERING )?INDEX idx_request_audit_profile_status_created \(route_profile_id=\? AND status=\?\)$/);
  }
});
