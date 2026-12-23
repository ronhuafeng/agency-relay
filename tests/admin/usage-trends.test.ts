import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { parseUsageQuery, parseUsageTrendRange, MAX_USAGE_RANGE_DAYS } from "../../src/usage/usage-query";
import { queryUsageDaily, queryUsageSummary } from "../../src/usage/queries";
import { UsagePage } from "../../src/console/ui/pages/usage";
import { UsageTrends } from "../../src/console/ui/usage-trends";
import { handleRequest } from "../../src/router";
import { admin, consoleCookie, createUser, makeFixture, type UsageSeed } from "../router/fixture";
import type { MediaUsageSummaryRow } from "../../src/usage/types";
import { seedUser } from "../support/rows";
import { COST_LABELS } from "../../src/console/usage-cost";

const now = new Date("2026-06-24T12:00:00.000Z");
const url = (query: string) => new URL(`https://console.test/?${query}`);
function doc(html: string) { return new JSDOM(html).window.document; }
function textFor(node: Element, label: string): string | undefined {
  return [...node.querySelectorAll("dt")].find(node => node.textContent === label)?.nextElementSibling?.textContent ?? undefined;
}

describe("exact bounded usage dates", () => {
  it.each([
    "day=2026-02-29", "day=2026-04-31", "day=2026-13-01", "day=2026-2-01", "day=", "day=2026-06-24&scope=all",
    "day=2026-06-24&from=2026-06-01&to=2026-06-30", "scope=all&from=2026-06-01&to=2026-06-30",
    "from=2026-06-01", "to=2026-06-01", "from=2026-06-02&to=2026-06-01", "scope=team",
    "day=2026-06-24&day=2026-06-23", "from=2000-01-01&to=2026-06-24"
  ])("rejects %s even with a personal all-time default", (query) => {
    expect(() => parseUsageQuery(url(query), {defaultAll: true, defaultLimit: 100})).toThrow();
  });
  it("retains explicit all/day/range API contracts and the personal no-query default", () => {
    expect(parseUsageQuery(url("scope=all&limit=1000")).mode).toBe("all");
    expect(parseUsageQuery(url("day=2024-02-29&limit=1")).day).toBe("2024-02-29");
    const to = new Date(Date.parse("2000-01-01") + (MAX_USAGE_RANGE_DAYS - 1) * 86_400_000).toISOString().slice(0,10);
    expect(parseUsageQuery(url(`from=2000-01-01&to=${to}&limit=100`)).mode).toBe("range");
    expect(parseUsageQuery(url(""), {defaultAll: true, defaultLimit: 100})).toMatchObject({mode: "all", limit: 100});
    expect(() => parseUsageQuery(url("scope=all"))).toThrow();
  });
  it("uses inclusive UTC days across month, leap day and year boundaries", () => {
    expect(parseUsageTrendRange(url("range=1d"), new Date("2026-06-24T12:00:00Z"))).toMatchObject({key: "1d", from: "2026-06-24", to: "2026-06-24", days: ["2026-06-24"]});
    expect(parseUsageTrendRange(url("range=7d"), new Date("2024-03-01T00:00:00Z"))).toMatchObject({from: "2024-02-24", to: "2024-03-01", days: ["2024-02-24", "2024-02-25", "2024-02-26", "2024-02-27", "2024-02-28", "2024-02-29", "2024-03-01"]});
    expect(parseUsageTrendRange(url("range=30d"), new Date("2026-01-01T23:59:59Z"))).toMatchObject({from: "2025-12-03", to: "2026-01-01"});
    for (const query of ["range=all", "range=today", "range=90d", "range=7d&range=30d", "range=7d&day=2026-06-24", "scope=all"]) expect(() => parseUsageTrendRange(url(query), now)).toThrow();
  });
});

describe("daily SQL and honest projections", () => {
  it("keeps historical HTTP successes unconfirmed and reports model and token coverage independently", async () => {
    const fixture = makeFixture();
    const {user} = await createUser(fixture, "metering@example.com");
    const common = {user_id: user.id, day: "2026-06-24", plan_id: "codex.responses"};
    fixture.db.seedUsage({...common, response_model: "N/A", requests: 6162, ok_requests: 6157, error_requests: 5, token_measurements: 0});
    fixture.db.seedUsage({...common, response_model: "gpt-6-luna", requests: 3, ok_requests: 3, token_measurements: 2, total_tokens: 72});
    const response = await handleRequest(new Request("https://admin.example.test/admin?area=me&view=usage&range=1d", {
      headers: {Cookie: `__Host-agency-console=${await consoleCookie(fixture, "metering@example.com")}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(200);
    const page = doc(await response.text());
    expect(page.querySelector<HTMLElement>(".measurement-gap")?.dataset).toMatchObject({unrecordedModels: "6162", unrecordedTokens: "6163"});
    expect(page.querySelector('.usage-totals [data-metric="failures"] dd')?.textContent).toBe("5");
    expect(page.querySelector(".day-summary")).not.toBeNull();
    expect(page.querySelector(".usage-bar-plot")).toBeNull();
    const filtered=await handleRequest(new Request("https://admin.example.test/admin?area=me&view=usage&range=1d&q=gpt-6-luna", {
      headers: {Cookie: `__Host-agency-console=${await consoleCookie(fixture, "metering@example.com")}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    const result=doc(await filtered.text());
    expect(result.querySelector<HTMLElement>(".measurement-gap")?.dataset).toMatchObject({baselineRequests: "6165", baselineUnrecordedModels: "6162"});
    expect(result.querySelector('.usage-totals [data-metric="requests"] dd')?.textContent).toBe("3");
    const missing = [...page.querySelectorAll(".usage-record")].find(row => row.querySelector(".usage-record-count strong")?.textContent === "6,162")!;
    expect(missing.querySelector("h2")?.textContent).not.toContain("N/A");
    expect(textFor(missing, "HTTP 成功")).toBe("6,157");
    // Without terminal measurements the completion count is unknown, never a fabricated number.
    expect(textFor(missing, "模型已完成")).not.toMatch(/\d/);
    expect(textFor(missing, "结束状态未记录")).toBe("6,162");
  });

  it("searches the complete authorized ledger and exports the same person/model subset", async () => {
    const fixture = makeFixture();
    const member = await createUser(fixture, "member@example.com");
    seedUser(fixture.db, {id: "admin-own", email: "boss@example.com", role: "admin"});
    for (let index = 0; index < 1001; index++) fixture.db.seedUsage({user_id: member.user.id, day: "2026-06-24", plan_id: "codex.responses", response_model: `match-${index}`, requests: 2, total_tokens: 0, token_measurements: 1});
    fixture.db.seedUsage({user_id: "other", day: "2026-06-24", plan_id: "codex.responses", response_model: "foreign-match", requests: 99});
    const query = {mode: "range", from: "2026-06-18", to: "2026-06-24", q: "MATCH-", user_id: member.user.id, limit: 1} as const;
    expect((await queryUsageSummary(fixture.env, query)).rows).toHaveLength(1);
    expect((await queryUsageDaily(fixture.env, query)).responses[0].requests).toBe(2002);
    expect((await queryUsageDaily(fixture.env, {...query, q: "match-%"})).responses).toHaveLength(0);
    const request = async (email: string, path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {headers: {Cookie: `__Host-agency-console=${await consoleCookie(fixture, email)}`}}), fixture.env, fixture.ctx, fixture.deps);
    const page = await request("boss@example.com", "/admin?view=usage&range=7d&q=MEMBER%40EXAMPLE.COM");
    expect(page.status).toBe(200);
    expect(textFor(doc(await page.text()).querySelector('[data-trend-plan]')!, "请求")).toBe("2,002");
    // The same search on the 用量明细 tab lists the ledger it counted.
    const details = await request("boss@example.com", "/admin?view=usage&range=7d&section=details&q=MEMBER%40EXAMPLE.COM");
    const document = doc(await details.text());
    expect(document.querySelectorAll('.usage-record')).toHaveLength(250);
    const scope = document.querySelector('#usage-export-scope')!.textContent;
    expect(scope).toContain("250");
    expect(scope).toContain("1,000");
    expect(scope).toContain("MEMBER@EXAMPLE.COM");
    expect(scope).toContain("2026-06-18 至 2026-06-24 UTC");
    expect(document.querySelector<HTMLElement>(".measurement-gap")?.dataset.unrecordedTokens).toBe("1001");
    expect(document.querySelector('[aria-label="按服务计量"]')).toBeNull();
    const totals = document.querySelector('[aria-label="范围合计"]')!;
    expect(totals.querySelector('[data-metric="requests"] dd')?.textContent).toBe("2,002");
    expect(totals.querySelector<HTMLElement>('[data-metric="tokens"]')?.dataset).toMatchObject({recorded: "1001", opportunities: "2002"});
    expect(document.querySelector<HTMLElement>(".usage-record-measurement")?.dataset).toMatchObject({recorded: "1", opportunities: "2"});
    expect(document.querySelector<HTMLElement>(".usage-record-cost")?.dataset.costBasis).toBe("api_equivalent");
    expect(document.querySelector('#usage-filter input[name="q"]')?.getAttribute('value')).toBe("MEMBER@EXAMPLE.COM");
    const exportUrl = document.querySelector('a[download]')!.getAttribute('href')!;
    const exported = await (await request("boss@example.com", exportUrl)).json() as {totals: {requests: number}; rows: unknown[]};
    expect(exported.totals.requests).toBe(2002);
    expect(exported.rows).toHaveLength(1000);
    const memberPage = doc(await (await request("member@example.com", "/admin?area=me&view=usage&range=7d&q=match-")).text());
    expect(memberPage.querySelectorAll(".usage-record")).toHaveLength(100);
    const memberExport = await (await request("member@example.com", memberPage.querySelector("a[download]")!.getAttribute("href")!)).json() as { usage: { totals: { requests: number }; rows: unknown[] } };
    expect(memberExport.usage.totals.requests).toBe(2002);
    expect(memberExport.usage.rows).toHaveLength(100);
    // Another owner's id is not a field of the personal page.
    expect((await request("member@example.com", "/admin?area=me&view=usage&range=7d&q=foreign-match&user_id=other")).status).toBe(400);
    const own = await request("member@example.com", "/admin?area=me&view=usage&range=7d&q=foreign-match");
    expect(own.status).toBe(200);
    expect(doc(await own.text()).querySelectorAll('[data-trend-plan]')).toHaveLength(0);
  });
  it("distinguishes coexisting exact plans and uses integral low-count axis ticks", async () => {
    const fixture = makeFixture();
    for (const plan of ["codex.responses", "codex.models", "codex.audio_transcriptions"]) fixture.db.seedUsage({user_id: "mine", day: "2026-06-24", plan_id: plan, requests: 1, total_tokens: 1, token_measurements: 1});
    const daily = await queryUsageDaily(fixture.env, {mode: "range", from: "2026-06-18", to: "2026-06-24", user_id: "mine", limit: 1});
    const document = doc(renderToStaticMarkup(createElement(UsageTrends, {model: {range: parseUsageTrendRange(url(""), now), daily, scopeLabel: "我的用量"}})));
    const series = [...document.querySelectorAll('[data-trend-plan]')];
    expect(new Set(series.map(node => node.querySelector('button')?.textContent)).size).toBe(3);
    expect(new Set(series.map(node => node.querySelector('[data-series-color]')?.getAttribute('data-series-color'))).size).toBe(3);
    expect(series.map(node => node.getAttribute("data-trend-plan")).sort()).toEqual(["codex.audio_transcriptions", "codex.models", "codex.responses"]);
    expect([...document.querySelectorAll('.usage-chart-y span')].map(node => node.textContent)).toEqual(["2", "1", "0"]);
    for (const bar of document.querySelectorAll('[data-chart-day="2026-06-24"] .usage-chart-bar')) {
      expect(bar.getAttribute('y')).toBe("75");
      expect(bar.getAttribute('height')).toBe("67");
    }
  });
  it("sums every matching ledger row beyond the display/export limit and keeps exact plans apart", async () => {
    const fixture = makeFixture();
    for (let i = 0; i < 251; i++) fixture.db.seedUsage({user_id: "mine", day: "2026-06-24", plan_id: "grok.responses", response_model: `model-${i}`, requests: 2, ok_requests: 1, error_requests: 1, total_tokens: 0, token_measurements: 1, cost_measurements: 1});
    fixture.db.seedUsage({user_id: "mine", day: "2026-06-23", plan_id: "grok.responses", response_model: "previous", requests: 1, ok_requests: 1, total_tokens: 100, token_measurements: 1, provider_cost_usd_ticks: 12, cost_measurements: 1});
    fixture.db.seedUsage({user_id: "mine", day: "2026-06-24", plan_id: "xai.responses", requests: 3, total_tokens: 50, token_measurements: 1});
    fixture.db.seedUsage({user_id: "foreign", day: "2026-06-24", plan_id: "grok.responses", requests: 999});
    fixture.db.seedUsage({user_id: "mine", day: "2026-05-24", plan_id: "grok.responses", requests: 999});
    const query = {mode: "range", from: "2026-06-18", to: "2026-06-24", user_id: "mine", limit: 100} as const;
    const summary = await queryUsageSummary(fixture.env, query);
    const daily = await queryUsageDaily(fixture.env, query);
    expect(summary.rows).toHaveLength(100);
    expect(summary.totals.requests).toBe(506);
    expect(daily.responses.reduce((sum, row) => sum + row.requests, 0)).toBe(summary.totals.requests);
    expect(daily.responses).toHaveLength(3);
    const document = doc(renderToStaticMarkup(createElement(UsageTrends, {model: {range: parseUsageTrendRange(url(""), now), daily, scopeLabel: "我的用量"}})));
    const grok = document.querySelector('[data-trend-plan="grok.responses"]')!;
    expect(textFor(grok, "请求")).toBe("503");
    expect(grok.querySelector<HTMLElement>('[data-metric="tokens"]')?.dataset).toMatchObject({recorded: "252", opportunities: "503"});
    expect(grok.querySelector('[data-metric="tokens"] dd')?.textContent).toMatch(/^100\D/);
    expect(textFor(grok, COST_LABELS.provider_reported)).toBeUndefined();
    expect(document.querySelectorAll("[data-chart-day]")).toHaveLength(7);
    expect(document.querySelectorAll('[data-trend-plan]')).toHaveLength(2);
    const filtered = await queryUsageDaily(fixture.env, {...query, plan_id: "grok.responses", response_model: "previous"});
    expect(filtered.responses).toHaveLength(1);
    expect(filtered.responses[0].requests).toBe(1);
    await expect(queryUsageDaily(fixture.env, {...query, from: "2026-01-01"})).rejects.toThrow();
  });
  it("applies inclusive UTC leap-day boundaries in real SQL", async () => {
    const fixture = makeFixture();
    for (const day of ["2024-02-28", "2024-02-29", "2024-03-01", "2024-03-02"]) fixture.db.seedUsage({user_id: "mine", day, plan_id: "codex.responses", requests: 1});
    const range = await queryUsageDaily(fixture.env, {mode: "range", from: "2024-02-29", to: "2024-03-01", user_id: "mine", limit: 1});
    expect(range.responses.map(row => row.day)).toEqual(["2024-02-29", "2024-03-01"]);
    const day = await queryUsageDaily(fixture.env, {mode: "day", day: "2024-02-29", user_id: "mine", limit: 1});
    expect(day.responses.map(row => row.day)).toEqual(["2024-02-29"]);
  });
  it("preserves media event days and per-capability measurement denominators", async () => {
    const fixture = makeFixture();
    const base: UsageSeed<MediaUsageSummaryRow> = {user_id: "mine", email: null, first_day: "2026-06-23", last_day: "2026-06-23", plan_id: "xai.videos_generations", capability: "video_generation", started_jobs: 0, completed_jobs: 0, failed_jobs: 0, expired_jobs: 0, outputs: 0, video_seconds: 0, output_measurements: 0, duration_measurements: 0, provider_cost_usd_ticks: 0, cost_measurements: 0, last_seen_at: "2026-06-23T12:00:00Z"};
    fixture.db.seedMediaUsageSummary([
      {...base, started_jobs: 4},
      {...base, first_day: "2026-06-24", last_day: "2026-06-24", completed_jobs: 2, failed_jobs: 1, expired_jobs: 1, outputs: 0, output_measurements: 1, video_seconds: 1.5, duration_measurements: 1, cost_measurements: 1},
      {...base, plan_id: "xai.images_generations", capability: "image_generation", started_jobs: 3, completed_jobs: 2, outputs: 1, output_measurements: 1},
      {...base, user_id: "foreign", started_jobs: 99}
    ]);
    const daily = await queryUsageDaily(fixture.env, {mode: "range", from: "2026-06-18", to: "2026-06-24", user_id: "mine", response_model: "no-model", limit: 1});
    expect(daily.media).toHaveLength(3);
    const document = doc(renderToStaticMarkup(createElement(UsageTrends, {model: {range: parseUsageTrendRange(url(""), now), daily, scopeLabel: "我的用量"}})));
    const video = document.querySelector('[data-trend-capability="video_generation"]')!;
    expect(textFor(video, "开始")).toBe("4");
    // A failed or expired task has nothing to measure: only the completed ones are missing measurements.
    expect(video.querySelector<HTMLElement>('[data-metric="outputs"]')?.dataset).toMatchObject({recorded: "1", opportunities: "2"});
    expect(video.querySelector<HTMLElement>('[data-metric="duration"]')?.dataset).toMatchObject({recorded: "1", opportunities: "2"});
    expect(video.querySelector('[data-metric="duration"] dd')?.textContent).toMatch(/^1\.5\D/);
    expect(textFor(video, COST_LABELS.provider_reported)).toBeUndefined();
    const image = document.querySelector('[data-trend-capability="image_generation"]')!;
    expect(image.querySelector<HTMLElement>('[data-metric="outputs"]')?.dataset).toMatchObject({recorded: "1", opportunities: "2"});
    expect(document.querySelector('[data-cost-basis="provider_reported"]')).toBeNull();
  });
});

describe("usage router scope and failure boundaries", () => {
  it("keeps member and admin personal trends own-only; validates before unavailable DB reads", async () => {
    const fixture = makeFixture();
    const member = await createUser(fixture, "member@example.com");
    seedUser(fixture.db, {id: "admin-own", email: "boss@example.com", role: "admin"});
    fixture.db.seedUsage({user_id: member.user.id, day: "2026-06-24", plan_id: "codex.responses", requests: 2});
    fixture.db.seedUsage({user_id: "admin-own", day: "2026-06-24", plan_id: "codex.responses", requests: 4});
    fixture.db.seedUsage({user_id: "hidden", day: "2026-06-24", plan_id: "codex.responses", requests: 900, response_model: "foreign-only-model"});
    const request = async (email: string, path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {headers: {Cookie: `__Host-agency-console=${await consoleCookie(fixture, email)}`}}), fixture.env, fixture.ctx, fixture.deps);
    for (const [email, requests] of [["member@example.com", "2"], ["boss@example.com", "4"]]) {
      const foreign = await request(email, "/admin?area=me&view=usage&range=7d&user_id=hidden");
      expect(foreign.status).toBe(400); expect(await foreign.text()).not.toContain("foreign-only-model");
      const response = await request(email, "/admin?area=me&view=usage&range=7d");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).not.toContain("foreign-only-model");
      const search = doc(html).querySelector('form[data-dashboard-search]')!;
      expect(search.getAttribute("action")).toBe("/admin#usage-filter");
      for (const [name, value] of [["area", "me"], ["view", "usage"], ["range", "7d"]]) {
        expect(search.querySelector(`input[name="${name}"]`)?.getAttribute("value")).toBe(value);
      }
      expect(textFor(doc(html).querySelector('[data-trend-plan]')!, "请求")).toBe(requests);
      for (const bad of ["day=2026-02-30", "day=2026-06-24&scope=all", "from=2026-06-01", "from=2026-06-25&to=2026-06-01", "from=2000-01-01&to=2026-06-24"]) expect((await request(email, `/me/usage?${bad}`)).status).toBe(400);
    }
    const organization = await request("boss@example.com", "/admin?view=usage&range=7d");
    expect(textFor(doc(await organization.text()).querySelector('[data-trend-plan]')!, "请求")).toBe("906");
    const filtered = await request("boss@example.com", `/admin?view=usage&range=7d&person=${member.user.id}&plan=codex.responses`);
    const filteredDoc = doc(await filtered.text());
    expect(textFor(filteredDoc.querySelector('[data-trend-plan]')!, "请求")).toBe("2");
    const filteredDetails = doc(await (await request("boss@example.com", `/admin?view=usage&range=7d&section=details&person=${member.user.id}&plan=codex.responses`)).text());
    const exportUrl = filteredDetails.querySelector('a[download]')!.getAttribute('href')!;
    const exported = await (await request("boss@example.com", exportUrl)).json() as {totals: {requests: number}};
    expect(exported.totals.requests).toBe(2);
    expect((await request("member@example.com", "/admin/usage?scope=all&limit=100")).status).toBe(403);
    expect(fixture.fetchCalls).toHaveLength(0);
  });
  it("returns zero counts only after successful reads and repairs bad date modes with 400, not 503", async () => {
    const fixture = makeFixture({usageSchema: "missing"});
    await createUser(fixture, "member@example.com");
    const cookie = await consoleCookie(fixture, "member@example.com");
    const request = (path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {headers: {Cookie: `__Host-agency-console=${cookie}`}}), fixture.env, fixture.ctx, fixture.deps);
    expect((await request('/me/usage?day=2026-02-30')).status).toBe(400);
    expect((await request('/admin?area=me&view=usage&range=all')).status).toBe(400);
    expect((await request('/me/usage?day=2026-06-24')).status).toBe(503);
    const failedPage = await request('/admin?area=me&view=usage&range=7d');
    expect(failedPage.status).toBe(503);
    expect(doc(await failedPage.text()).querySelector('[data-trend-empty]')).toBeNull();
    for (const invalid of ["day=2026-02-30", "scope=all&day=2026-06-24", "from=2026-06-01", "from=2026-06-25&to=2026-06-24", "from=2000-01-01&to=2026-06-24"]) {
      expect((await admin(fixture, `https://api.trustedtunnel.app/admin/usage?${invalid}&limit=100`, {method: "GET"})).status).toBe(400);
    }
    const empty = makeFixture();
    const daily = await queryUsageDaily(empty.env, {mode: "range", from: "2026-06-18", to: "2026-06-24", limit: 1});
    const html = renderToStaticMarkup(createElement(UsageTrends, {model: {range: parseUsageTrendRange(url(""), now), daily, scopeLabel: "我的用量"}}));
    expect(doc(html).querySelector('[data-trend-empty]')?.getAttribute("data-trend-empty")).toBe("none");
    expect(doc(html).querySelector('.usage-bar-plot')).toBeNull();
    expect(doc(html).querySelectorAll('[data-trend-plan]')).toHaveLength(0);
  });
});

it('keeps video seconds and independent coverage in one record detail',()=>{
 const media:MediaUsageSummaryRow={user_id:'mine',email:'mine@example.com',account_kind:'human',display_name:null,first_day:'2026-06-24',last_day:'2026-06-24',plan_id:'xai.videos_generations',capability:'video_generation',started_jobs:4,completed_jobs:3,failed_jobs:1,expired_jobs:0,outputs:3,video_seconds:1.5,output_measurements:3,duration_measurements:1,provider_cost_usd_ticks:0,cost_measurements:0,last_seen_at:'2026-06-24T12:00:00Z'};
 const document=doc(renderToStaticMarkup(createElement(UsagePage,{model:{rows:[],mediaRows:[media],rowsTruncated:false,mediaRowsTruncated:false,range:{emptyLabel:'empty',rawUsageUrl:'/admin/usage'}}})));
 const detail=document.querySelector('.usage-record [popover]')!;
 const duration=detail.querySelector<HTMLElement>('[data-metric="duration"]')!;
 expect(duration.querySelector('dd')?.textContent).toMatch(/^1\.5\D/);
 expect(duration.dataset).toMatchObject({recorded:'1',opportunities:'3'});
 expect(document.querySelector<HTMLElement>('.usage-record-measurement')?.dataset).toMatchObject({recorded:'3',opportunities:'3'});
 expect(detail.querySelector<HTMLElement>('[data-cost-basis="provider_reported"]')?.dataset.recorded).toBe('0');
 expect(document.querySelector('[data-usage-partial]')).not.toBeNull();
});
