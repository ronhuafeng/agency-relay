import { expect, it } from "vitest";
import { admin, makeFixture } from "../router/fixture";
import { seedUser } from "../support/rows";

const API = "https://api.trustedtunnel.app/admin/request-state";

// The fixture clock is 2026-06-24T00:00Z: 7d covers 06-18..06-24, 30d covers 05-26..06-24.
function seeded() {
  const f = makeFixture();
  seedUser(f.db, {id: "usr_state"});
  const insert = f.db.sqlite.prepare("INSERT INTO request_audit (id, plan_id, user_id, status, created_at) VALUES (?, ?, 'usr_state', ?, ?)");
  insert.run("in_7d_ok", "codex.responses", "ok", "2026-06-24T01:00:00.000Z");
  insert.run("in_7d_error", "codex.responses", "error", "2026-06-18T00:00:00.000Z");
  insert.run("before_7d", "codex.responses", "ok", "2026-06-17T23:59:59.999Z");
  insert.run("in_30d", "grok.responses", "ok", "2026-05-26T00:00:00.000Z");
  insert.run("before_30d", "grok.responses", "error", "2026-05-25T23:59:59.999Z");
  return f;
}

type State = {range: {key: string; from: string; to: string}; routes: Array<{plan_id: string; request_count: number; ok_count: number; error_count: number}>};

it("reads the overview's default seven UTC days and names the range", async () => {
  const response = await admin(seeded(), API, {method: "GET"});
  expect(response.status).toBe(200);
  const body = await response.json() as State;
  expect(body.range).toEqual({key: "7d", from: "2026-06-18", to: "2026-06-24"});
  expect(body.routes.map(({plan_id, request_count, ok_count, error_count}) => ({plan_id, request_count, ok_count, error_count})))
    .toEqual([{plan_id: "codex.responses", request_count: 2, ok_count: 1, error_count: 1}]);
});

it("reads a chosen range of the same grammar", async () => {
  const body = await (await admin(seeded(), `${API}?range=30d`, {method: "GET"})).json() as State;
  expect(body.range).toEqual({key: "30d", from: "2026-05-26", to: "2026-06-24"});
  expect(Object.fromEntries(body.routes.map(row => [row.plan_id, row.request_count]))).toEqual({"codex.responses": 3, "grok.responses": 1});
});

it.each(["range=all", "range=90d", "scope=all", "from=2026-01-01&to=2026-06-24", "range=7d&limit=10", "range=7d&range=30d"])(
  "rejects %s before reading the audit", async query => {
    const f = seeded();
    const failure = f.db.failReads("request_audit");
    const response = await admin(f, `${API}?${query}`, {method: "GET"});
    expect(response.status).toBe(400);
    expect(failure.fired).toBe(0);
  });
