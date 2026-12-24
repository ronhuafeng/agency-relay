import { describe, expect, it } from "vitest";
import { readCodexUsage } from "../../src/codex/account";
import { personalAllowance } from "../../src/codex/personal-subscriptions";

const now = new Date("2026-06-24T12:00:00.000Z");
const seconds = Date.parse("2026-06-24T12:00:00.000Z") / 1000;
const token = { access_token: "synthetic" } as Parameters<typeof readCodexUsage>[1];
async function allowance(wire: object) {
  const usage = await readCodexUsage(async () => Response.json(wire), token, new AbortController().signal);
  if (usage.status !== "available") throw new Error("Usage was not read");
  return personalAllowance(usage.data, now);
}

describe("the allowance shown for a personal subscription", () => {
  it("states each reported window's remaining share and reset, whichever way the reset is reported", async () => {
    expect(await allowance({ plan_type: "pro", rate_limit: { allowed: true, limit_reached: false,
      primary_window: { used_percent: 12.5, limit_window_seconds: 18_000, reset_after_seconds: 900 },
      secondary_window: { used_percent: 40, limit_window_seconds: 604_800, reset_at: seconds + 3_600 } } })).toEqual({ plan: "pro", state: null, windows: [
      { name: null, seconds: 18_000, remainingPercent: 87.5, resetsInSeconds: 900, resetsAt: seconds + 900 },
      { name: null, seconds: 604_800, remainingPercent: 60, resetsInSeconds: 3_600, resetsAt: seconds + 3_600 }
    ] });
  });

  it("keeps the remaining share within the plan and a past reset at zero", async () => {
    expect((await allowance({ plan_type: "plus", rate_limit: { limit_reached: true, primary_window: { used_percent: 130, limit_window_seconds: 18_000, reset_at: seconds - 5 } } })))
      .toMatchObject({ state: "limit_reached", windows: [{ remainingPercent: 0, resetsInSeconds: 0 }] });
  });

  it("tells use that is not allowed from a limit that is used up", async () => {
    const state = async (rate_limit: object) => (await allowance({ plan_type: "team", rate_limit })).state;
    expect(await state({ allowed: false, limit_reached: false, primary_window: { used_percent: 14 } })).toBe("not_allowed");
    expect(await state({ allowed: false, limit_reached: true })).toBe("limit_reached");
    expect(await state({ allowed: true, limit_reached: false })).toBeNull();
  });

  it("names the limits ChatGPT keeps beside the plan's own", async () => {
    const limits = (await allowance({ plan_type: "pro", rate_limit: null, additional_rate_limits: [{ limit_name: "Code review", metered_feature: "codex_review",
      rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18_000 }, secondary_window: { used_percent: 95, limit_window_seconds: 604_800 } } }] })).windows;
    expect(limits.map(limit => [limit.name, limit.seconds, limit.remainingPercent, limit.resetsAt])).toEqual([["Code review", 18_000, 90, null], ["Code review", 604_800, 5, null]]);
  });

  it("invents no window that ChatGPT did not measure", async () => {
    expect(await allowance({ plan_type: "free", rate_limit: { allowed: true, primary_window: { limit_window_seconds: 18_000 }, secondary_window: null } }))
      .toEqual({ plan: "free", state: null, windows: [] });
  });
});
