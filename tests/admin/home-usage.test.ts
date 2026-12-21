import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { adminDashboardResponse } from "../../src/console/dashboard";
import type { MediaUsageSummaryRow } from "../../src/usage/types";
import { makeFixture } from "../router/fixture";
import { seedUser } from "../support/rows";
import { COST_LABELS } from "../../src/console/usage-cost";

const now = new Date("2026-06-24T12:00:00.000Z");

async function open(fixture: ReturnType<typeof makeFixture>, query: string, at = now) {
  const response = await adminDashboardResponse({
    env: fixture.env,
    url: new URL(`https://admin.example.test/admin?${query}`),
    identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
    now: at,
    requestId: "home-usage",
    loadCodexAccount: async () => { throw new Error("Home does not request provider observations"); }
  });
  return {response, document: new JSDOM(await response.text()).window.document};
}

function homeUsage(document: Document) {
  const row = document.querySelector("[data-home-usage]");
  return {state: row?.getAttribute("data-home-usage"), text: row?.querySelector("span")?.textContent, report: row?.querySelector('a[href*="view=usage"]')?.getAttribute("href")};
}

function reportTotal(document: Document, label: string): string | undefined {
  return [...document.querySelectorAll(".usage-totals dt")].find(node => node.textContent === label)?.nextElementSibling?.textContent ?? undefined;
}

describe("organization Home usage link", () => {
  it("defaults to the same inclusive UTC seven-day usage as an explicit range", async () => {
    const fixture = makeFixture();
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-24", plan_id: "codex.responses", response_model: "current", requests: 1, total_tokens: 7, token_measurements: 1});
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-01", plan_id: "codex.responses", response_model: "outside-seven-days", requests: 9, total_tokens: 900, token_measurements: 9});
    const implicit = await open(fixture, "");
    const explicit = await open(fixture, "view=overview&range=7d");
    expect(implicit.response.status).toBe(200);
    expect(homeUsage(implicit.document)).toEqual(homeUsage(explicit.document));
    expect(homeUsage(implicit.document)).toEqual({state: "available", text: "所选时段 · 已记录令牌 7", report: "/admin?view=usage&range=7d"});
    expect(implicit.document.querySelector("#usage-trends")).toBeNull();
  });

  it.each(["7d", "30d"])("states the report's complete %s recorded-token and media totals", async range => {
    const fixture = makeFixture();
    for (let index = 0; index < 251; index++) {
      fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-24", plan_id: "grok.responses", response_model: `model-${index}`, requests: 2, ok_requests: 1, error_requests: 1, token_measurements: 1, cost_measurements: 1});
    }
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-23", plan_id: "grok.responses", response_model: "previous", requests: 1, ok_requests: 1, total_tokens: 100, token_measurements: 1, provider_cost_usd_ticks: 12, cost_measurements: 1});
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-01", plan_id: "grok.responses", response_model: "older", requests: 8, ok_requests: 8, total_tokens: 1000, token_measurements: 8});
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-05-01", plan_id: "grok.responses", response_model: "outside", requests: 999, total_tokens: 99999, token_measurements: 999});
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-24", plan_id: "xai.responses", requests: 3});
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-24", plan_id: "codex.responses", requests: 2, ok_requests: 2, total_tokens: 50, token_measurements: 2, provider_cost_usd_ticks: 123, cost_measurements: 2});
    const media: MediaUsageSummaryRow = {user_id: "usage-owner", email: null, first_day: "2026-06-24", last_day: "2026-06-24", plan_id: "xai.videos_generations", capability: "video_generation", started_jobs: 3, completed_jobs: 1, failed_jobs: 1, expired_jobs: 1, outputs: 0, video_seconds: 1.5, output_measurements: 1, duration_measurements: 1, provider_cost_usd_ticks: 0, cost_measurements: 1, last_seen_at: "2026-06-24T12:00:00.000Z"};
    fixture.db.seedMediaUsageSummary([media, {...media, plan_id: "xai.images_generations", capability: "image_generation", started_jobs: 2, completed_jobs: 0, failed_jobs: 0, expired_jobs: 0, video_seconds: 0, output_measurements: 0, duration_measurements: 0, cost_measurements: 0}]);

    const home = await open(fixture, `view=overview&range=${range}`);
    const report = await open(fixture, `view=usage&range=${range}`);
    expect(home.response.status).toBe(200);
    expect(report.response.status).toBe(200);
    const tokens = range === "7d" ? "150" : "1,150";
    expect(reportTotal(report.document, "已记录令牌")).toBe(tokens);
    const completed = reportTotal(report.document, "媒体完成");
    expect(homeUsage(home.document)).toEqual({state: "available", text: `所选时段 · 已记录令牌 ${tokens}${completed === undefined ? "" : ` · 媒体完成 ${completed}`}`, report: `/admin?view=usage&range=${range}`});
    expect(home.document.body.textContent).not.toContain(COST_LABELS.provider_reported);
    const rangeLinks = [...home.document.querySelectorAll('[data-panel=daily-requests] nav a[data-dashboard-link]')];
    expect(rangeLinks.map(link => new URL(link.getAttribute("href")!, "https://console.invalid").searchParams.get("view"))).toEqual(["overview", "overview", "overview"]);
    expect(rangeLinks.find(link => link.getAttribute("aria-current") === "true")?.textContent).toBe(range === "7d" ? "7 天" : "30 天");
    expect(fixture.fetchCalls).toHaveLength(0);
  });

  it("states no usage, not zero tokens, when the range has no observed ledger rows", async () => {
    const fixture = makeFixture();
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-05-01", plan_id: "grok.responses", requests: 999, total_tokens: 5, token_measurements: 1});
    const {response, document} = await open(fixture, "view=overview&range=7d");
    expect(response.status).toBe(200);
    expect(homeUsage(document)).toEqual({state: "available", text: "所选时段没有用量记录", report: "/admin?view=usage&range=7d"});
    expect(document.querySelectorAll('[data-panel=daily-requests] nav[aria-label="UTC 时间范围"] a')).toHaveLength(3);
  });

  it("marks usage unknown when its ledger read fails and keeps request failures visible", async () => {
    const fixture = makeFixture({usageSchema: "missing"});
    seedUser(fixture.db, {id: "known-member", email: "known@example.com", role: "user"});
    fixture.db.seedAudits({id: "observed-failure", user_id: "known-member", plan_id: "codex.responses", status: "error", created_at: now.toISOString()});
    const {response, document} = await open(fixture, "view=overview&range=30d");
    expect(response.status).toBe(200);
    const unavailable = document.querySelector('[data-home-usage="unavailable"]')!;
    expect(unavailable.getAttribute("role")).toBe("alert");
    expect(unavailable.textContent).not.toMatch(/令牌|\d/);
    expect([...unavailable.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["/admin?view=overview&range=30d", "/admin?view=usage&range=30d"]);
    const failure = document.querySelector('[data-attention="client-failure"] a')!;
    const failureUrl = new URL(failure.getAttribute("href")!, "https://console.invalid");
    expect(failureUrl.searchParams.get("audit_plan")).toBe("codex.responses");
    expect(failureUrl.searchParams.get("audit_result")).toBe("error");
    expect(failureUrl.searchParams.get("audit_from")).toBe("2026-05-26");
    expect(failureUrl.searchParams.get("audit_to")).toBe("2026-06-24");
  });

  it("changes the quiet-read revision for ledger facts, not a later read clock on the same UTC day", async () => {
    const fixture = makeFixture();
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-24", plan_id: "codex.responses", response_model: "first", requests: 1, total_tokens: 10, token_measurements: 1});
    const first = await open(fixture, "view=overview&range=7d");
    const later = await open(fixture, "view=overview&range=7d", new Date("2026-06-24T12:02:00.000Z"));
    const revision = (document: Document) => document.querySelector("main")?.getAttribute("data-console-revision");
    expect(revision(first.document)).toMatch(/^[a-f0-9]{64}$/);
    expect(revision(later.document)).toBe(revision(first.document));
    fixture.db.seedUsage({user_id: "usage-owner", day: "2026-06-24", plan_id: "codex.responses", response_model: "second", requests: 1, total_tokens: 5, token_measurements: 1});
    const changed = await open(fixture, "view=overview&range=7d", new Date("2026-06-24T12:04:00.000Z"));
    expect(revision(changed.document)).not.toBe(revision(first.document));
    expect(homeUsage(changed.document).text).toBe("所选时段 · 已记录令牌 15");
  });

  it.each(["range=today", "range=all", "range=7d&range=30d", "range=7d&day=2026-06-24"])("rejects %s before trying an unavailable usage read", async query => {
    const fixture = makeFixture({usageSchema: "missing"});
    const {response, document} = await open(fixture, `view=overview&${query}`);
    expect(response.status).toBe(400);
    expect(document.querySelector('[data-home-usage="unavailable"]')).toBeNull();
    expect(document.querySelector('[data-dashboard-unavailable]')).toBeNull();
    expect(document.querySelector('[data-error-code]')?.getAttribute("data-error-code")).toBe("invalid_query");
    expect(document.querySelector('a[href="/admin"]')?.textContent).toBe("打开默认页面");
  });
});
