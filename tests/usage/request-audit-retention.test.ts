import { describe, expect, it, vi } from "vitest";
import { IDENTITY_VERSION_CRON } from "../../src/plans/identity-version";
import { handleScheduled } from "../../src/router";
import { requestAuditRetentionDays } from "../../src/usage/queries";
import { scheduledCrons } from "../support/scheduled-crons";
import { makeFixture } from "../router/fixture";

describe("request_audit retention", () => {
  it("deletes expired request_audit and video_jobs rows on the retention cron without deleting usage_daily", async () => {
    const fixture = makeFixture({ env: { REQUEST_AUDIT_RETENTION_DAYS: "10" } });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      fixture.db.seedAudits(
        { id: "old", user_id: "usr_old", status: "ok", created_at: "2026-06-01T00:00:00.000Z" },
        { id: "fresh", user_id: "usr_new", status: "ok", created_at: "2026-06-20T00:00:00.000Z" }
      );
      fixture.db.seedUsage({
        user_id: "usr_old",
        day: "2026-06-01",
        plan_id: "codex.responses",
        response_model: "N/A",
        requests: 3
      });
      fixture.db.seedVideoJobs(
        { request_id_hash: "old", updated_at: "2026-06-01T00:00:00.000Z" },
        { request_id_hash: "fresh", updated_at: "2026-06-20T00:00:00.000Z" }
      );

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
      expect(fixture.db.usageDaily.get("usr_old:2026-06-01:codex.responses:N/A")).toMatchObject({ requests: 3 });
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"retention_days\":10"));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"cutoff\":\"2026-06-14T00:00:00.000Z\""));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("\"video_jobs\":{\"deleted\":1}"));
    } finally {
      logSpy.mockRestore();
    }
  });

  it.each([undefined, "0", "30days", "3651"])(
    "rejects invalid request audit retention config %j",
    (retentionDays) => {
      let rejected: unknown;
      try { requestAuditRetentionDays(retentionDays as string); } catch (error) { rejected = error; }
      expect(rejected).toMatchObject({ status: 500, code: "invalid_request_audit_retention_days" });
    }
  );
});
