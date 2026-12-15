import { describe, expect, it } from "vitest";
import { apiEquivalentValue, OPENAI_PRICE_VERSION } from "../../src/usage/api-value";
import { commitProviderAttemptAccounting } from "../../src/usage/accounting";
import { queryUsageDaily, queryUsageSummary } from "../../src/usage/queries";
import { makeFixture } from "../router/fixture";
import type { CapturedProviderUsage } from "../../src/usage/types";
import { formatUsdColumn, formatUsdTicks } from "../../src/console/format";

const usage: CapturedProviderUsage = {
  input_tokens: 100, cached_input_tokens: 20, output_tokens: 10,
  reasoning_tokens: 8, total_tokens: 110, provider_cost_usd_ticks: null
};
const value = (model: string, overrides: Partial<CapturedProviderUsage> = {}) =>
  apiEquivalentValue({ model, response_id: null, usage: { ...usage, ...overrides } });

describe("OpenAI Standard API-equivalent USD", () => {
  it("formats integer ticks without cent rounding and rejects unsafe amounts", () => {
    expect(formatUsdTicks(1)).toBe("$0.0000000001");
    expect(formatUsdTicks(Number.MAX_SAFE_INTEGER)).toBe("$900719.9254740991");
    expect(formatUsdTicks(Number.MAX_SAFE_INTEGER + 1)).toBe("超出精确范围");
    expect(formatUsdColumn(5_944_000)).toBe("$0.0006");
    expect(formatUsdColumn(500_000_000)).toBe("$0.0500");
    expect(formatUsdColumn(1)).toBe("<$0.0001");
  });
  it("charges disjoint input and full output, without adding reasoning again", () => {
    expect(value("gpt-5.5")).toEqual({ticks: 7100000, version: OPENAI_PRICE_VERSION});
    expect(value("gpt-5.3-codex")?.ticks).toBe(2835000);
  });
  it("requires explicit cache writes for charged models and replaces ordinary input", () => {
    expect(value("gpt-6.1-sol")).toBeNull();
    expect(value("gpt-6.2-sol")).toBeNull();
    expect(value("gpt-6.2-astra")).toBeNull();
    expect(value("gpt-6.1-sol", {cache_write_input_tokens: 30})?.ticks).toBe(2770000);
    expect(value("gpt-6.2-sol", {cache_write_input_tokens: 30})?.ticks).toBe(2770000);
    expect(value("gpt-6.2-astra", {cache_write_input_tokens: 30})?.ticks).toBe(11080000);
    expect(value("gpt-6.1-sol", {cache_write_input_tokens: 0})?.ticks).toBe(2620000);
    expect(value("gpt-6.2-sol", {cache_write_input_tokens: 0})?.ticks).toBe(2620000);
    expect(value("gpt-6.2-astra", {cache_write_input_tokens: 0})?.ticks).toBe(10480000);
  });
  it("uses the full-request long rate only above 272K input tokens", () => {
    expect(value("gpt-5.5", {input_tokens: 272000, cached_input_tokens: 0, output_tokens: 0})?.ticks).toBe(13600000000);
    expect(value("gpt-5.5", {input_tokens: 272001, cached_input_tokens: 0, output_tokens: 10})?.ticks).toBe(27204600000);
    expect(value("gpt-6.2-astra", {input_tokens: 272001, cached_input_tokens: 20, cache_write_input_tokens: 30, output_tokens: 10})?.ticks).toBe(43524320000);
  });
  it("values GPT-6.3 Astra and GPT-5.6 Sol at the current Standard rates", () => {
    // 50 ordinary + 20 read + 30 write + 10 output tokens.
    expect(value("gpt-6.3-astra", {cache_write_input_tokens: 30}))
      .toEqual({ticks: 11080000, version: OPENAI_PRICE_VERSION});
    expect(value("gpt-6.3-astra")).toBeNull();
    expect(value("gpt-6.3-astra", {input_tokens: 272001, cache_write_input_tokens: 30})?.ticks)
      .toBe(43524320000);
    expect(value("gpt-5.6-sol", {cache_write_input_tokens: 30})?.ticks).toBe(7475000);
    expect(value("gpt-5.6-sol", {input_tokens: 272001, cache_write_input_tokens: 30})?.ticks)
      .toBe(27203550000);
  });
  it("retains the documented rates for Terra and o3-pro", () => {
    // 50 ordinary + 20 read + 30 write + 10 output tokens.
    expect(value("gpt-6.1-terra", {cache_write_input_tokens: 30})?.ticks).toBe(1385000);
    expect(value("gpt-6.1-terra")).toBeNull();
    // Above 272K, every bucket uses the long-context rate, not just the excess.
    expect(value("gpt-6.1-terra", {input_tokens: 272001, cache_write_input_tokens: 30})?.ticks)
      .toBe(5440540000);
    expect(value("o3-pro", {cached_input_tokens: 0})?.ticks).toBe(28000000);
    expect(value("o3-pro")).toBeNull();
    expect(value("gpt-6.1-terra-guessed-alias", {cache_write_input_tokens: 0})).toBeNull();
  });
  it("keeps zero measured and missing, invalid, unknown or unsafe data unpriced", () => {
    expect(value("gpt-5.5", {input_tokens: 0, cached_input_tokens: 0, output_tokens: 0})?.ticks).toBe(0);
    for (const overrides of [{input_tokens: null}, {cached_input_tokens: null}, {output_tokens: null},
      {cached_input_tokens: 101}, {input_tokens: -1}, {output_tokens: 1.5}, {output_tokens: Number.MAX_SAFE_INTEGER}]) {
      expect(value("gpt-5.5", overrides)).toBeNull();
    }
    expect(value("gpt-6.1-sol", {cache_write_input_tokens: 81})).toBeNull();
    expect(value("gpt-6.2-sol", {cache_write_input_tokens: 81})).toBeNull();
    expect(value("gpt-6.2-astra", {cache_write_input_tokens: 81})).toBeNull();
    expect(value("gpt-5.5-pro", {cached_input_tokens: 1})).toBeNull();
    expect(value("unknown")).toBeNull();
    expect(value("constructor")).toBeNull();
    expect(value("gpt-5.5-guessed-alias")).toBeNull();
    expect(apiEquivalentValue(null)).toBeNull();
  });
  it("values Luna Reserve as GPT-5.6 Luna without relabeling or pricing non-Codex usage", async () => {
    const pricedUsage = {...usage, cache_write_input_tokens: 30};
    // 50 ordinary, 20 cache reads, 30 cache writes, and 10 output.
    expect(value("gpt-reserve", pricedUsage)?.ticks).toBe(299000);
    expect(value("gpt-reserve", {...pricedUsage, input_tokens: 272001})?.ticks).toBe(1088142000);
    expect(value("gpt-reserve")).toBeNull();
    expect(value("gpt-reserved", pricedUsage)).toBeNull();

    const fixture = makeFixture();
    fixture.db.seedUsage({user_id: "reserve-user", day: "2026-12-14", route_profile_id: "codex.responses", requests: 1});
    for (const plan of ["codex.responses", "grok.production.responses"]) {
      await commitProviderAttemptAccounting(fixture.env, {
        audit_id: plan, route_profile_id: plan, user_id: "reserve-user", status: "ok",
        usage_observer: "responses", usage_capture: {model: "gpt-reserve", response_id: null, usage: pricedUsage}
      }, new Date("2026-12-15T08:00:00Z"));
      const expectCodex = plan === "codex.responses";
      const row = await fixture.env.DB.prepare(
        "SELECT response_model, api_equivalent_usd_ticks, api_price_version FROM request_audit WHERE id=?"
      ).bind(plan).first();
      expect(row).toEqual({
        response_model: "gpt-reserve", api_equivalent_usd_ticks: expectCodex ? 299000 : null,
        api_price_version: expectCodex ? "openai-standard-30m-2026-12-15-r2" : null
      });
      const result = await queryUsageSummary(fixture.env, {
        mode: "day", day: "2026-12-15", route_profile_id: plan, response_model: "gpt-reserve", limit: 10
      });
      expect(result.totals).toMatchObject({
        requests: 1, api_equivalent_usd_ticks: expectCodex ? 299000 : 0,
        api_equivalent_measurements: expectCodex ? 1 : 0, cost_measurements: 0
      });
    }
  });
  it("commits exact per-attempt values and coverage atomically with audit and daily SQL", async () => {
    const fixture = makeFixture();
    fixture.db.seedUsage({ user_id: "priced-user", day: "2026-10-06", route_profile_id: "codex.responses", requests: 1 });
    const commit = (id: string, plan: string, model: string, overrides: Partial<CapturedProviderUsage> = {}) =>
      commitProviderAttemptAccounting(fixture.env, {
        audit_id: id, route_profile_id: plan, user_id: "priced-user", status: "ok", upstream_status: 200,
        usage_observer: "responses", usage_capture: {model, response_id: null, usage: {...usage, ...overrides}}
      }, new Date("2026-10-07T08:00:00Z"));
    await commit("priced-short", "codex.responses", "gpt-5.5");
    await commit("priced-long", "codex.responses", "gpt-5.5", {input_tokens: 272001, cached_input_tokens: 0, output_tokens: 10});
    await commit("unpriced", "codex.responses", "gpt-6.1-sol");
    await commit("priced-write", "codex.responses", "gpt-6.1-sol", {cache_write_input_tokens: 30});
    await commit("reported", "grok.production.responses", "gpt-5.5", {provider_cost_usd_ticks: 123});
    const query = {mode: "day", day: "2026-10-07", route_profile_id: "codex.responses", limit: 100} as const;
    const summary = await queryUsageSummary(fixture.env, query);
    expect(summary.totals).toMatchObject({requests: 4, token_measurements: 4, provider_cost_usd_ticks: 0,
      cost_measurements: 0, api_equivalent_usd_ticks: 27214470000, api_equivalent_measurements: 3});
    const daily = await queryUsageDaily(fixture.env, query);
    expect(daily.responses[0]).toMatchObject(summary.totals);
    const audit = await fixture.env.DB.prepare("SELECT cache_write_input_tokens, api_equivalent_usd_ticks, api_price_version FROM request_audit WHERE id=?").bind("priced-write").first();
    expect(audit).toEqual({cache_write_input_tokens: 30, api_equivalent_usd_ticks: 2770000, api_price_version: OPENAI_PRICE_VERSION});
    expect(await fixture.env.DB.prepare("SELECT api_equivalent_usd_ticks, api_price_version FROM request_audit WHERE id='unpriced'").first()).toEqual({api_equivalent_usd_ticks: null, api_price_version: null});
    const grok = await queryUsageSummary(fixture.env, {...query, route_profile_id: "grok.production.responses"});
    expect(grok.totals).toMatchObject({provider_cost_usd_ticks: 123, cost_measurements: 1, api_equivalent_usd_ticks: 0, api_equivalent_measurements: 0});
    const history = await queryUsageSummary(fixture.env, {...query, day: "2026-10-06"});
    expect(history.totals).toMatchObject({requests: 1, api_equivalent_usd_ticks: 0, api_equivalent_measurements: 0});
  });
});
