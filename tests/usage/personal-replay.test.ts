import { expect, it, onTestFinished } from "vitest";
import { CODEX_OAUTH } from "../../src/auth/oauth";
import { readPersonalSubscriptions } from "../../src/codex/personal-subscriptions";
import { commitProviderAttemptAccounting } from "../../src/usage/accounting";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-10-25T08:00:00.000Z");

/*
 * #139: "a successful stream or replay does not double count". A replay is the same Provider Attempt's
 * terminal accounting arriving again (a retried commit or a repeated completion). The attempt id is the
 * audit row's identity, so the replay is refused, and every reading of the member's usage counts the
 * attempt once.
 */
it("counts a replayed commit of one personal attempt once, in the audit, the daily ledger and the member's view", async () => {
  const db = createTestD1();
  onTestFinished(() => db.close());
  seedUser(db, { id: "member", email: "member@example.test" });
  seedCredential(db, { id: "plan", kind: "personal" });
  seedPersonalConnection(db, { credential_id: "plan", owner_user_id: "member", client_id: CODEX_OAUTH.clientId });
  seedKey(db, { id: "key", user_id: "member", name: "laptop", bindings: { "surface:codex": "plan" } });
  const env = { DB: db.binding } as unknown as Env;
  const commit = () => commitProviderAttemptAccounting(env, {
    audit_id: "attempt-1", request_id: "request-1", plan_id: "codex.responses", user_id: "member", key_id: "key",
    credential_id: "plan", status: "ok", upstream_status: 200, latency_ms: 900, terminal_event: "response.completed",
    usage_observer: "responses",
    usage_capture: { model: "fixture", usage: { input_tokens: 3, cached_input_tokens: 0, output_tokens: 1, reasoning_tokens: 0, total_tokens: 4, provider_cost_usd_ticks: null } }
  }, NOW);

  await commit();
  await expect(commit()).rejects.toThrow();

  expect(db.sqlite.prepare("SELECT id, total_tokens FROM request_audit").all()).toEqual([{ id: "attempt-1", total_tokens: 4 }]);
  expect(db.sqlite.prepare("SELECT requests, total_tokens FROM usage_daily WHERE user_id = 'member'").all())
    .toEqual([{ requests: 1, total_tokens: 4 }]);
  const view = await readPersonalSubscriptions(env, { id: "member", email: "member@example.test", role: "user", status: "active", sessionEpoch: 0 }, NOW);
  expect(view.connections).toHaveLength(1);
  expect(view.connections[0]!.usage).toEqual([{ keyId: "key", keyName: "laptop", requests: 1, measured: 1, totalTokens: 4 }]);
});
