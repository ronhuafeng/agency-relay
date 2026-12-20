import { describe, expect, it, onTestFinished } from "vitest";
import { pruneCreditHistory } from "../../src/auth/credits";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCreditUsage, seedUser } from "../support/rows";

const NOW = new Date("2026-12-21T03:17:00.000Z");

describe("credit history retention", () => {
  it("deletes admission facts before the cutoff with their lookups, and only past-period counters", async () => {
    const db = createTestD1();
    onTestFinished(db.close);
    seedUser(db, { id: "member", email: "member@example.test" });
    const admit = db.sqlite.prepare(`INSERT INTO credit_admissions
      (attempt_id, user_id, key_id, surface_grant, period_start, plan_id, credit_charge, admitted_at)
      VALUES (?, 'member', 'key', 'surface:grok', ?, 'grok.responses', 1, ?)`);
    const lookup = db.sqlite.prepare("INSERT INTO credit_admission_lookups (attempt_id, lookup_hash, admitted_at) VALUES (?, 'hash', ?)");
    for (const [id, period, at] of [
      ["old", "2026-11-01", "2026-11-20T00:00:00.000Z"],
      ["at-cutoff", "2026-11-01", "2026-11-25T00:00:00.000Z"],
      ["current", "2026-12-01", "2026-12-01T00:00:00.000Z"]
    ] as const) {
      admit.run(id, period, at);
      lookup.run(id, at);
    }
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:grok", period_start: "2026-11-01", consumed_credits: 1, admitted_attempts: 1 });
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:grok", period_start: "2026-12-01", consumed_credits: 3, admitted_attempts: 3 });

    const env = { DB: db.binding } as Env;
    // A cutoff inside the current period would delete facts the period's balance needs.
    await expect(pruneCreditHistory(env, "2026-12-14T03:17:00.000Z", NOW)).rejects.toThrow(/inside the current period/);
    await expect(pruneCreditHistory(env, "2026-11-25T00:00:00.000Z", NOW)).resolves.toEqual({ admissions: 1, usage: 1 });

    expect(db.sqlite.prepare("SELECT attempt_id FROM credit_admissions ORDER BY attempt_id").all())
      .toEqual(["at-cutoff", "current"].map(attempt_id => ({ attempt_id })));
    expect(db.sqlite.prepare("SELECT attempt_id FROM credit_admission_lookups ORDER BY attempt_id").all())
      .toEqual(["at-cutoff", "current"].map(attempt_id => ({ attempt_id })));
    expect(db.sqlite.prepare("SELECT period_start, consumed_credits FROM user_surface_credit_usage").all())
      .toEqual([{ period_start: "2026-12-01", consumed_credits: 3 }]);

    // A second run with nothing old changes nothing.
    await expect(pruneCreditHistory(env, "2026-11-25T00:00:00.000Z", NOW)).resolves.toEqual({ admissions: 0, usage: 0 });
  });
});
