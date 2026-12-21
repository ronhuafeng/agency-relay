import { describe, expect, it, onTestFinished, vi } from "vitest";
import { pruneCreditAdmissions, pruneCreditUsage } from "../../src/auth/credits";
import { handleScheduled } from "../../src/router";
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
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:grok", period_start: "2026-11-01", consumed_credits: 1 });
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:grok", period_start: "2026-12-01", consumed_credits: 3 });

    const env = { DB: db.binding } as Env;
    // A cutoff inside the current period would delete facts the period's balance needs.
    await expect(pruneCreditAdmissions(env, "2026-12-14T03:17:00.000Z", NOW)).rejects.toThrow(/inside the current period/);
    await expect(pruneCreditAdmissions(env, "2026-11-25T00:00:00.000Z", NOW)).resolves.toBe(1);
    await expect(pruneCreditUsage(env, NOW)).resolves.toBe(1);

    expect(db.sqlite.prepare("SELECT attempt_id FROM credit_admissions ORDER BY attempt_id").all())
      .toEqual(["at-cutoff", "current"].map(attempt_id => ({ attempt_id })));
    expect(db.sqlite.prepare("SELECT attempt_id FROM credit_admission_lookups ORDER BY attempt_id").all())
      .toEqual(["at-cutoff", "current"].map(attempt_id => ({ attempt_id })));
    expect(db.sqlite.prepare("SELECT period_start, consumed_credits FROM user_surface_credit_usage").all())
      .toEqual([{ period_start: "2026-12-01", consumed_credits: 3 }]);

    // A second run with nothing old changes nothing.
    await expect(pruneCreditAdmissions(env, "2026-11-25T00:00:00.000Z", NOW)).resolves.toBe(0);
    await expect(pruneCreditUsage(env, NOW)).resolves.toBe(0);
  });

  it("runs every daily cleanup step and reports a failed step without stopping the others", async () => {
    const db = createTestD1();
    onTestFinished(db.close);
    seedUser(db, { id: "member", email: "member@example.test" });
    db.sqlite.prepare(`INSERT INTO credit_admissions
      (attempt_id, user_id, key_id, surface_grant, period_start, plan_id, credit_charge, admitted_at)
      VALUES ('old', 'member', 'key', 'surface:grok', '2026-10-01', 'grok.responses', 1, '2026-10-20T00:00:00.000Z')`).run();
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:grok", period_start: "2026-10-01", consumed_credits: 1 });
    db.sqlite.exec("DROP TABLE video_jobs");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => { error.mockRestore(); log.mockRestore(); });

    const pending: Promise<unknown>[] = [];
    handleScheduled({ cron: "17 3 * * *", scheduledTime: NOW.getTime(), noRetry() {} } as unknown as ScheduledController,
      { DB: db.binding, REQUEST_AUDIT_RETENTION_DAYS: "30" } as Env,
      { waitUntil(promise) { pending.push(promise); } },
      { fetch: async () => new Response(null, { status: 500 }), now: () => NOW });
    await Promise.all(pending);

    expect(log).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
    const record = JSON.parse(String(error.mock.calls[0]![0])) as { trigger: string; steps: Record<string, { deleted?: number; error?: string }> };
    expect(record.trigger).toBe("scheduled_retention_cleanup_failed");
    expect(record.steps.video_jobs?.error).toMatch(/video_jobs/);
    expect(record.steps.credit_admissions).toEqual({ deleted: 1 });
    expect(record.steps.credit_usage).toEqual({ deleted: 1 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_admissions").get()).toEqual({ n: 0 });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM user_surface_credit_usage").get()).toEqual({ n: 0 });
  });

  it("keeps denial counts and probes for the request window and every change forever", async () => {
    const db = createTestD1();
    onTestFinished(db.close);
    // The window is 30 days before 2026-12-21T03:17Z: 2026-11-21T03:17Z. A row exactly at the cutoff is kept.
    const denial = db.sqlite.prepare(`INSERT INTO admission_denials
      (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at) VALUES (?, ?, 'member', 'surface:codex', '', 'scope_denied', 1, ?, ?)`);
    denial.run("2026-11-21", "old", "2026-11-21T03:16:59.999Z", "2026-11-21T03:16:59.999Z");
    denial.run("2026-11-21", "edge", "2026-11-21T03:17:00.000Z", "2026-11-21T03:17:00.000Z");
    const probe = db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, colo, started)
      VALUES (?, 'admin', 'L1', 'chatgpt', 'none', '0', 'r1', 'direct', 'SJC', ?)`);
    probe.run("old", "2026-10-01T00:00:00.000Z");
    probe.run("recent", "2026-12-20T00:00:00.000Z");
    db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, action, result, subjects)
      VALUES ('chg_old', '2020-01-01T00:00:00.000Z', 'system', 'credential.reauth_required', 'ok', '[["credential","c"]]')`).run();

    const pending: Promise<unknown>[] = [];
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    handleScheduled({ cron: "17 3 * * *", scheduledTime: NOW.getTime(), noRetry() {} } as unknown as ScheduledController,
      { DB: db.binding, REQUEST_AUDIT_RETENTION_DAYS: "30" } as Env,
      { waitUntil(promise) { pending.push(promise); } },
      { fetch: async () => new Response(null, { status: 500 }), now: () => NOW });
    await Promise.all(pending);

    expect(db.sqlite.prepare("SELECT key_id FROM admission_denials").all()).toEqual([{ key_id: "edge" }]);
    expect(db.sqlite.prepare("SELECT id FROM probes").all()).toEqual([{ id: "recent" }]);
    expect(db.sqlite.prepare("SELECT id FROM control_changes").all()).toEqual([{ id: "chg_old" }]);
  });
});
