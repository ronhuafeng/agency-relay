import { expect, it, onTestFinished } from "vitest";
import { switchEgress } from "../../src/egress/settings";
import { createTestD1 } from "../support/sqlite-d1";

const actor = (userId: string) => ({ actorKind: "console", email: null, userId, role: "admin", requestId: null } as const);
const NOW = Date.parse("2026-07-01T00:00:00.000Z");

function database() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const rows = () => db.sqlite.prepare("SELECT upstream, selection, seq FROM egress_selections").all();
  const events = () => db.sqlite.prepare("SELECT action, actor_user_id FROM control_changes ORDER BY rowid").all();
  return { env: { DB: db.binding }, rows, events };
}

it("lets only one of two switches from the same version commit, with exactly one event", async () => {
  const db = database();
  const outcomes = await Promise.allSettled([
    switchEgress(db.env, actor("a"), "chatgpt", "direct", 0, NOW),
    switchEgress(db.env, actor("b"), "chatgpt", "proxy", 0, NOW),
  ]);
  expect(outcomes.map(outcome => outcome.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(outcomes.find(outcome => outcome.status === "rejected")).toMatchObject({ reason: { code: "policy_changed" } });
  expect(db.rows()).toHaveLength(1);
  expect(db.rows()[0]).toMatchObject({ upstream: "chatgpt", seq: 1 });
  expect(db.events()).toHaveLength(1);
});

it("refuses a thirteenth change by one administrator within a minute and records nothing for it", async () => {
  const db = database();
  for (let seq = 0; seq < 12; seq++) await switchEgress(db.env, actor("a"), "chatgpt", seq % 2 ? "proxy" : "direct", seq, NOW + seq);
  await expect(switchEgress(db.env, actor("a"), "chatgpt", "direct", 12, NOW + 12)).rejects.toMatchObject({ code: "policy_changed" });
  expect(db.events()).toHaveLength(12);
  // Another administrator, or the same one a minute later, is not limited by those changes.
  await switchEgress(db.env, actor("b"), "chatgpt", "direct", 12, NOW + 12);
  await switchEgress(db.env, actor("a"), "chatgpt", null, 13, NOW + 60_011);
  expect(db.rows()).toEqual([{ upstream: "chatgpt", selection: null, seq: 14 }]);
});
