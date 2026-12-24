import { describe, expect, it, vi } from "vitest";
import { IDENTITY_VERSION_CRON } from "../../src/proxy/identity-version";
import { handleScheduled } from "../../src/router";
import { scheduledCrons } from "../support/scheduled-crons";
import { makeFixture } from "../router/fixture";

describe("request_audit retention", () => {
  it("deletes request_audit and video_jobs rows older than 30 days on the retention cron without deleting usage_daily", async () => {
    // The fixture clock reads 2026-06-24T00:00Z: thirty days earlier is 2026-05-25T00:00Z.
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      fixture.db.seedAudits(
        { id: "old", user_id: "usr_old", status: "ok", created_at: "2026-05-24T23:59:59.999Z" },
        { id: "fresh", user_id: "usr_new", status: "ok", created_at: "2026-05-25T00:00:00.000Z" }
      );
      fixture.db.seedUsage({
        user_id: "usr_old",
        day: "2026-05-01",
        plan_id: "codex.responses",
        response_model: "N/A",
        requests: 3
      });
      fixture.db.seedVideoJobs(
        { request_id_hash: "old", updated_at: "2026-05-24T23:59:59.999Z" },
        { request_id_hash: "fresh", updated_at: "2026-05-25T00:00:00.000Z" }
      );

      // D1 reports `meta.changes` including rows written by triggers; node:sqlite does not.
      // Report the audit delete the D1 way, so a count read from `meta.changes` would include
      // the request_outcomes_hourly rows its trigger changes.
      const sqlite = fixture.db.sqlite;
      const totalChanges = () => Number((sqlite.prepare("SELECT total_changes() AS n").get() as { n: number }).n);
      const db = fixture.env.DB as unknown as { prepare(sql: string): Record<string, unknown> };
      const prepare = db.prepare.bind(db);
      db.prepare = (sql: string) => {
        const statement = prepare(sql);
        if (!/^DELETE FROM request_audit\b/.test(sql)) return statement;
        for (const method of ["run", "batchResult"] as const) {
          const original = statement[method] as (() => Promise<{ meta: Record<string, number> }>) | undefined;
          if (!original) continue;
          statement[method] = async () => {
            const before = totalChanges();
            const result = await original.call(statement);
            return { ...result, meta: { ...result.meta, changes: totalChanges() - before } };
          };
        }
        return statement;
      };

      const retentionCron = scheduledCrons().find((cron) => cron !== IDENTITY_VERSION_CRON);
      expect(retentionCron).toBeTruthy();
      handleScheduled({
        cron: retentionCron ?? "",
        scheduledTime: Date.parse("2026-06-24T03:17:00.000Z"),
        noRetry: vi.fn()
      } as unknown as ScheduledController, fixture.env, fixture.ctx, fixture.deps);
      await fixture.ctx.flush();

      expect(fixture.db.audit.map((row) => row.id)).toEqual(["fresh"]);
      expect(fixture.db.videoJobs.map((row) => row.request_id_hash)).toEqual(["fresh"]);
      expect(fixture.db.usageDaily.get("usr_old:2026-05-01:codex.responses:N/A")).toMatchObject({ requests: 3 });
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"retention_days\":30"));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"cutoff\":\"2026-05-25T00:00:00.000Z\""));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"video_jobs\":{\"deleted\":1}"));
      // One audit row was deleted; its trigger also changed one request_outcomes_hourly row.
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"request_audit\":{\"deleted\":1}"));
    } finally {
      logSpy.mockRestore();
    }
  });
});
