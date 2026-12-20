import { describe, expect, it } from "vitest";
import { handleRequest } from "../../src/router";
import type { MediaUsageSummaryRow, MediaUsageSummaryTotals, UsageSummaryRow, UsageSummaryTotals } from "../../src/usage/types";
import { admin, makeFixture, type Fixture } from "../router/fixture";

describe("admin usage API", () => {
  it("rejects non-admin usage queries", async () => {
    const fixture = makeFixture();

    const response = await handleRequest(new Request("https://admin.example.test/admin/usage?scope=all&limit=100"), fixture.env, fixture.ctx, fixture.deps);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "admin_auth_required" }
    });
  });

  it("requires bearer authorization for admin requests", async () => {
    const fixture = makeFixture();
    const response = await handleRequest(new Request("https://api.trustedtunnel.app/admin/usage?scope=all&limit=100", {
      headers: {
        Authorization: "Basic admin-secret",
        "X-Authorization": "admin-secret"
      }
    }), fixture.env, fixture.ctx, fixture.deps);

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "admin_auth_required" }
    });
  });

  it("returns admin usage summary rows from D1", async () => {
    const fixture = makeFixture();
    setUsageSummary(fixture, {
      requests: 11,
      ok_requests: 10,
      error_requests: 1,
      input_tokens: 124,
      cached_input_tokens: 62,
      output_tokens: 81,
      reasoning_tokens: 20,
      total_tokens: 205,
      token_measurements: 11,
      provider_cost_usd_ticks: 0,
      cost_measurements: 0,
      api_equivalent_usd_ticks: 0,
      api_equivalent_measurements: 0
    }, [
      usageRow({
        first_day: "2026-06-24",
        last_day: "2026-06-24",
        user_id: "usr_bob",
        email: "bob-usage@example.com",
        model: "gpt-5.5",
        requests: 5,
        ok_requests: 5,
        input_tokens: 40,
        cached_input_tokens: 8,
        output_tokens: 50,
        reasoning_tokens: 9,
        total_tokens: 90,
        token_measurements: 5,
        last_seen_at: "2026-06-24T02:30:00.000Z"
      }),
      usageRow({
        first_day: "2026-06-24",
        last_day: "2026-06-24",
        user_id: "usr_alice",
        email: "alice-usage@example.com",
        model: "gpt-5.5",
        requests: 3,
        ok_requests: 3,
        input_tokens: 70,
        cached_input_tokens: 50,
        output_tokens: 5,
        reasoning_tokens: 4,
        total_tokens: 75,
        token_measurements: 3,
        last_seen_at: "2026-06-24T02:00:00.000Z"
      }),
      usageRow({
        first_day: "2026-06-23",
        last_day: "2026-06-24",
        user_id: "usr_alice",
        email: "alice-usage@example.com",
        model: "gpt-5.4",
        requests: 3,
        ok_requests: 2,
        error_requests: 1,
        input_tokens: 14,
        cached_input_tokens: 4,
        output_tokens: 26,
        reasoning_tokens: 7,
        total_tokens: 40,
        token_measurements: 3,
        last_seen_at: "2026-06-24T01:00:00.000Z"
      })
    ]);
    setMediaUsageSummary(fixture, {
      started_jobs: 1,
      completed_jobs: 1,
      failed_jobs: 0,
      expired_jobs: 0,
      outputs: 1,
      video_seconds: 0,
      output_measurements: 1,
      duration_measurements: 0,
      provider_cost_usd_ticks: 500000000,
      cost_measurements: 1
    }, [{
      first_day: "2026-06-24",
      last_day: "2026-06-24",
      user_id: "usr_bob",
      email: "bob-usage@example.com",
      plan_id: "xai.images_generations",
      capability: "image_generation",
      started_jobs: 1,
      completed_jobs: 1,
      failed_jobs: 0,
      expired_jobs: 0,
      outputs: 1,
      video_seconds: 0,
      output_measurements: 1,
      duration_measurements: 0,
      provider_cost_usd_ticks: 500000000,
      cost_measurements: 1,
      last_seen_at: "2026-06-24T03:00:00.000Z"
    }]);

    const response = await admin(fixture, "https://admin.example.test/admin/usage?scope=all&limit=10", { method: "GET" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      kind: "usage_summary",
      source: ["usage_daily", "media_usage_daily"],
      timezone: "UTC",
      granularity: "user_plan_model",
      filters: {
        scope: "all",
        day: null,
        from: null,
        to: null,
        user_id: null,
        plan_id: null,
        response_model: null,
        q: null,
        limit: 10
      },
      totals: {
        requests: 11,
        terminal_measurements: 0,
        confirmed_completions: 0,
        model_measurements: 11,
        ok_requests: 10,
        error_requests: 1,
        input_tokens: 124,
        cached_input_tokens: 62,
        output_tokens: 81,
        reasoning_tokens: 20,
        total_tokens: 205,
        token_measurements: 11,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        api_equivalent_usd_ticks: 0,
        api_equivalent_measurements: 0
      },
      rows: [
        {
          first_day: "2026-06-24",
          last_day: "2026-06-24",
          user_id: "usr_bob",
          email: "bob-usage@example.com",
          plan_id: "codex.responses",
          response_model: "gpt-5.5",
          requests: 5,
          terminal_measurements: 0,
          confirmed_completions: 0,
          model_measurements: 5,
          ok_requests: 5,
          error_requests: 0,
          input_tokens: 40,
          cached_input_tokens: 8,
          output_tokens: 50,
          reasoning_tokens: 9,
          total_tokens: 90,
          token_measurements: 5,
          provider_cost_usd_ticks: 0,
          cost_measurements: 0,
          api_equivalent_usd_ticks: 0,
          api_equivalent_measurements: 0,
          last_seen_at: "2026-06-24T02:30:00.000Z"
        },
        {
          first_day: "2026-06-24",
          last_day: "2026-06-24",
          user_id: "usr_alice",
          email: "alice-usage@example.com",
          plan_id: "codex.responses",
          response_model: "gpt-5.5",
          requests: 3,
          terminal_measurements: 0,
          confirmed_completions: 0,
          model_measurements: 3,
          ok_requests: 3,
          error_requests: 0,
          input_tokens: 70,
          cached_input_tokens: 50,
          output_tokens: 5,
          reasoning_tokens: 4,
          total_tokens: 75,
          token_measurements: 3,
          provider_cost_usd_ticks: 0,
          cost_measurements: 0,
          api_equivalent_usd_ticks: 0,
          api_equivalent_measurements: 0,
          last_seen_at: "2026-06-24T02:00:00.000Z"
        },
        {
          first_day: "2026-06-23",
          last_day: "2026-06-24",
          user_id: "usr_alice",
          email: "alice-usage@example.com",
          plan_id: "codex.responses",
          response_model: "gpt-5.4",
          requests: 3,
          terminal_measurements: 0,
          confirmed_completions: 0,
          model_measurements: 3,
          ok_requests: 2,
          error_requests: 1,
          input_tokens: 14,
          cached_input_tokens: 4,
          output_tokens: 26,
          reasoning_tokens: 7,
          total_tokens: 40,
          token_measurements: 3,
          provider_cost_usd_ticks: 0,
          cost_measurements: 0,
          api_equivalent_usd_ticks: 0,
          api_equivalent_measurements: 0,
          last_seen_at: "2026-06-24T01:00:00.000Z"
        }
      ],
      media_totals: {
        started_jobs: 1,
        completed_jobs: 1,
        failed_jobs: 0,
        expired_jobs: 0,
        outputs: 1,
        video_seconds: 0,
        output_measurements: 1,
        duration_measurements: 0,
        provider_cost_usd_ticks: 500000000,
        cost_measurements: 1
      },
      media_rows: [{
        first_day: "2026-06-24",
        last_day: "2026-06-24",
        user_id: "usr_bob",
        email: "bob-usage@example.com",
        plan_id: "xai.images_generations",
        capability: "image_generation",
        started_jobs: 1,
        completed_jobs: 1,
        failed_jobs: 0,
        expired_jobs: 0,
        outputs: 1,
        video_seconds: 0,
        output_measurements: 1,
        duration_measurements: 0,
        provider_cost_usd_ticks: 500000000,
        cost_measurements: 1,
        last_seen_at: "2026-06-24T03:00:00.000Z"
      }]
    });
  });

  it("filters admin usage by day, user, and response model", async () => {
    const fixture = makeFixture();
    const userId = "usr_filter";
    setUsageSummary(fixture, {
      requests: 2,
      ok_requests: 2,
      error_requests: 0,
      input_tokens: 20,
      cached_input_tokens: 4,
      output_tokens: 10,
      reasoning_tokens: 2,
      total_tokens: 30,
      token_measurements: 2,
      provider_cost_usd_ticks: 0,
      cost_measurements: 0,
      api_equivalent_usd_ticks: 0,
      api_equivalent_measurements: 0
    }, [
      usageRow({
        first_day: "2026-06-24",
        last_day: "2026-06-24",
        user_id: userId,
        email: "filter-usage@example.com",
        model: "gpt-5.5",
        response_model: "gpt-5.5-2026-07-01",
        requests: 2,
        ok_requests: 2,
        input_tokens: 20,
        cached_input_tokens: 4,
        output_tokens: 10,
        reasoning_tokens: 2,
        total_tokens: 30,
        last_seen_at: "2026-06-24T01:00:00.000Z"
      })
    ]);

    const response = await admin(fixture, `https://admin.example.test/admin/usage?day=2026-06-24&user_id=${userId}&plan_id=codex.responses&response_model=gpt-5.5-2026-07-01&limit=100`, { method: "GET" });

    expect(response.status).toBe(200);
    const body = await response.json() as {
      filters: Record<string, unknown>;
      totals: Record<string, unknown>;
      rows: Array<Record<string, unknown>>;
    };
    expect(body.filters).toEqual({
      scope: null,
      day: "2026-06-24",
      from: null,
      to: null,
      user_id: userId,
      plan_id: "codex.responses",
      response_model: "gpt-5.5-2026-07-01",
      q: null,
      limit: 100
    });
    expect(body.totals).toMatchObject({ requests: 2, total_tokens: 30 });
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      first_day: "2026-06-24",
      last_day: "2026-06-24",
      user_id: userId,
      response_model: "gpt-5.5-2026-07-01",
      requests: 2,
      total_tokens: 30
    });
    expect(fixture.db.preparedSql.join("\n")).toContain("ud.day = ?");
    expect(fixture.db.preparedSql.join("\n")).toContain("ud.user_id = ?");
    expect(fixture.db.preparedSql.join("\n")).toContain("ud.plan_id = ?");
    expect(fixture.db.preparedSql.join("\n")).toContain("mu.plan_id = ?");
    expect(fixture.db.preparedSql.join("\n")).toContain("ud.response_model = ?");
    expect(fixture.db.preparedBindings).toEqual(expect.arrayContaining([
      ["2026-06-24", userId, "codex.responses", "gpt-5.5-2026-07-01"],
      ["2026-06-24", userId, "codex.responses", "gpt-5.5-2026-07-01", 100],
      ["2026-06-24", userId, "codex.responses"],
      ["2026-06-24", userId, "codex.responses", 100]
    ]));
  });

  it("returns zero totals for empty admin usage ranges", async () => {
    const fixture = makeFixture();

    const response = await admin(fixture, "https://admin.example.test/admin/usage?from=2026-06-01&to=2026-06-02&limit=100", { method: "GET" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      totals: {
        requests: 0,
        ok_requests: 0,
        error_requests: 0,
        input_tokens: 0,
        cached_input_tokens: 0,
        output_tokens: 0,
        reasoning_tokens: 0,
        total_tokens: 0
      },
      rows: []
    });
  });

  it.each([
    ["https://admin.example.test/admin/usage?scope=all", "invalid_limit"],
    ["https://admin.example.test/admin/usage?scope=all&limit=0", "invalid_limit"],
    ["https://admin.example.test/admin/usage?scope=all&limit=1001", "invalid_limit"],
    ["https://admin.example.test/admin/usage?scope=all&limit=1x", "invalid_limit"],
    ["https://admin.example.test/admin/usage?user_id=alice&limit=100", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?scope=all&day=2026-06-24&limit=100", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?from=2026-06-24&limit=100", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?from=2026-06-25&to=2026-06-24&limit=100", "invalid_usage_range"],
    ["https://admin.example.test/admin/usage?day=2026-99-99&limit=100", "invalid_day"],
    ["https://admin.example.test/admin/usage?scope=latest&limit=100", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?scope=all&day=&limit=100", "invalid_day"],
    ["https://admin.example.test/admin/usage?scope=all&limit=100&limit=1001", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?scope=all&model=gpt-5.4&limit=100", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?scope=all&requested_model=gpt-5.4&limit=100", "invalid_usage_filters"],
    ["https://admin.example.test/admin/usage?scope=all&timezone=Asia%2FShanghai&limit=100", "invalid_usage_filters"]
  ])("rejects invalid admin usage query %s", async (url, code) => {
    const fixture = makeFixture();

    const response = await admin(fixture, url, { method: "GET" });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code }
    });
  });

  it("reports usage schema failures as unavailable", async () => {
    const fixture = makeFixture({ usageSchema: "missing" });

    const response = await admin(fixture, "https://admin.example.test/admin/usage?scope=all&limit=100", { method: "GET" });

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "usage_schema_unavailable" }
    });
  });
});

function setUsageSummary(fixture: Fixture, totals: UsageSummaryTotals, rows: UsageSummaryRow[]): void {
  fixture.db.seedUsageSummary(totals, rows);
}

function setMediaUsageSummary(fixture: Fixture, totals: MediaUsageSummaryTotals, rows: MediaUsageSummaryRow[]): void {
  fixture.db.seedMediaUsageSummary(totals, rows);
}

function usageRow(row: Partial<UsageSummaryRow> & Pick<UsageSummaryRow, "first_day" | "last_day" | "user_id" | "email" | "last_seen_at"> & { model: string }): UsageSummaryRow {
  const { model, ...rest } = row;
  return {
    ...zeroUsageTotals(),
    plan_id: row.plan_id ?? "codex.responses",
    response_model: row.response_model ?? model,
    ...rest
  };
}

function zeroUsageTotals(): UsageSummaryTotals {
  return {
    requests: 0,
    ok_requests: 0,
    error_requests: 0,
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    token_measurements: 0,
    provider_cost_usd_ticks: 0,
    cost_measurements: 0,
    api_equivalent_usd_ticks: 0,
    api_equivalent_measurements: 0
  };
}
