import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { parseUsageQuery, parseUsageTrendRange, MAX_USAGE_RANGE_DAYS } from "../../src/usage/usage-query";
import { queryUsageDaily, queryUsageSummary } from "../../src/usage/queries";
import { UsagePage, type UsagePageModel } from "../../src/console/ui/pages/usage";
import { handleRequest } from "../../src/router";
import { admin, consoleCookie, createUser, makeFixture, type UsageSeed } from "../router/fixture";
import type { MediaUsageSummaryRow, UsageSummaryRow } from "../../src/usage/types";
import { seedUser } from "../support/rows";

const now = new Date("2026-06-24T12:00:00.000Z");
const url = (query: string) => new URL(`https://console.test/?${query}`);
function doc(html: string) { return new JSDOM(html).window.document; }
/** The organization report over the default seven days, on either tab. */
function report(model: Partial<UsagePageModel>): Document {
  const trend = parseUsageTrendRange(url(""), now);
  return doc(renderToStaticMarkup(createElement(UsagePage, {model: {
    canonicalUrl: "/admin?view=usage", range: {trend, rawUsageUrl: "/admin/usage"},
    section: "services", daily: {responses: [], media: []}, rows: [], mediaRows: [], truncated: false, search: "", filters: {person: null, plan: null, model: null}, personMissing: false, ...model
  }})));
}
/** A range total or a list entry, by its recorded facts instead of its sentence. */
const total = (page: Element | Document, metric: string) => page.querySelector<HTMLElement>(`[aria-label="范围合计"] [data-metric="${metric}"]`);
const totalText = (page: Element | Document, metric: string) => total(page, metric)?.querySelector("strong")?.textContent;
const series = (page: Element | Document, id: string) => page.querySelector<HTMLElement>(`[data-usage-series="${id}"]`);
const measure = (row: Element | Document, name: string) => row.querySelector<HTMLElement>(`[data-measure="${name}"]`);
const detail = (row: Element | Document, metric: string) => row.querySelector<HTMLElement>(`[data-usage-detail] [data-metric="${metric}"]`);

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
    expect(total(page, "tokens")?.dataset).toMatchObject({unrecordedModels: "6162", recorded: "2", opportunities: "6165"});
    expect(total(page, "requests")?.dataset.failures).toBe("5");
    // One day is its totals: a chart of one bar compares nothing.
    expect(page.querySelector("[data-usage-plot]")).toBeNull();
    const filtered=await handleRequest(new Request("https://admin.example.test/admin?area=me&view=usage&range=1d&q=gpt-6-luna", {
      headers: {Cookie: `__Host-agency-console=${await consoleCookie(fixture, "metering@example.com")}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    const result=doc(await filtered.text());
    expect(result.querySelector<HTMLElement>("[data-usage-baseline]")?.dataset).toMatchObject({baselineRequests: "6165", baselineUnrecordedModels: "6162"});
    expect(totalText(result, "requests")).toBe("3");
    const missing = [...page.querySelectorAll("[data-usage-record]")].find(row => measure(row, "requests")?.textContent?.startsWith("6,162"))!;
    expect(missing.textContent).not.toContain("N/A");
    expect(detail(missing, "requests")?.textContent).toMatch(/6,157 次 HTTP/);
    // Without terminal measurements the completion count is unknown, never a fabricated number.
    expect(detail(missing, "completions")?.dataset).toMatchObject({recorded: "0", opportunities: "6162"});
    expect(detail(missing, "completions")?.querySelector("dd")?.textContent?.match(/\d[\d,]*/g)).toEqual(["6,162"]);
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
    expect(series(doc(await page.text()), "codex")?.dataset.count).toBe("2002");
    // The same search on the 用量明细 tab lists the ledger it counted.
    const details = await request("boss@example.com", "/admin?view=usage&range=7d&section=details&q=MEMBER%40EXAMPLE.COM");
    const document = doc(await details.text());
    expect(document.querySelectorAll('[data-usage-record]')).toHaveLength(250);
    const scope = document.querySelector('#usage-export-scope')!.textContent;
    expect(scope).toContain("250");
    expect(scope).toContain("1,000");
    expect(scope).toContain("MEMBER@EXAMPLE.COM");
    expect(scope).toContain("2026-06-18 至 2026-06-24 UTC");
    // The rows not listed are named above the table; the totals still count them.
    expect(document.querySelector("[data-usage-truncated]")).not.toBeNull();
    expect(document.querySelector("[data-usage-series]")).toBeNull();
    expect(totalText(document, "requests")).toBe("2,002");
    expect(total(document, "tokens")?.dataset).toMatchObject({recorded: "1001", opportunities: "2002"});
    const record = document.querySelector("[data-usage-record]")!;
    expect(measure(record, "tokens")?.dataset).toMatchObject({recorded: "1", opportunities: "2"});
    expect(measure(record, "cost")?.dataset.costBasis).toBe("api_equivalent");
    expect(document.querySelector('form[data-dashboard-search] input[name="q"]')?.getAttribute('value')).toBe("MEMBER@EXAMPLE.COM");
    const exportUrl = document.querySelector('a[download]')!.getAttribute('href')!;
    const exported = await (await request("boss@example.com", exportUrl)).json() as {totals: {requests: number}; rows: unknown[]};
    expect(exported.totals.requests).toBe(2002);
    expect(exported.rows).toHaveLength(1000);
    const memberPage = doc(await (await request("member@example.com", "/admin?area=me&view=usage&range=7d&q=match-")).text());
    expect(memberPage.querySelectorAll("[data-usage-record]")).toHaveLength(100);
    const memberExport = await (await request("member@example.com", memberPage.querySelector("a[download]")!.getAttribute("href")!)).json() as { usage: { totals: { requests: number }; rows: unknown[] } };
    expect(memberExport.usage.totals.requests).toBe(2002);
    expect(memberExport.usage.rows).toHaveLength(100);
    // Another owner's id is not a field of the personal page.
    expect((await request("member@example.com", "/admin?area=me&view=usage&range=7d&q=foreign-match&user_id=other")).status).toBe(400);
    const own = await request("member@example.com", "/admin?area=me&view=usage&range=7d&q=foreign-match");
    expect(own.status).toBe(200);
    expect(doc(await own.text()).querySelectorAll('[data-usage-series],[data-usage-record]')).toHaveLength(0);
  });
  it("counts a service's plans in one series and tells their rows apart, on an integral low-count axis", async () => {
    const fixture = makeFixture();
    for (const plan of ["xai.responses", "xai.responses_compact"]) fixture.db.seedUsage({user_id: "mine", day: "2026-06-24", plan_id: plan, response_model: "same-model", requests: 1, total_tokens: 1, token_measurements: 1});
    const query = {mode: "range", from: "2026-06-18", to: "2026-06-24", user_id: "mine", limit: 100} as const;
    const daily = await queryUsageDaily(fixture.env, query);
    const chart = report({daily});
    expect([...chart.querySelectorAll<HTMLElement>("[data-usage-series]")].map(node => [node.dataset.usageSeries, node.dataset.count])).toEqual([["xai", "2"]]);
    expect([...chart.querySelectorAll('.usage-chart-y span')].map(node => node.textContent)).toEqual(["2", "1", "0"]);
    const bar = chart.querySelector('[data-chart-day="2026-06-24"] [data-chart-series="xai"]')!;
    expect([bar.getAttribute("y"), bar.getAttribute("height")]).toEqual(["0", "200"]);
    const rows = [...report({daily, section: "details", rows: (await queryUsageSummary(fixture.env, query)).rows}).querySelectorAll("[data-usage-record]")];
    expect(rows.map(row => row.getAttribute("data-usage-plan")).sort()).toEqual(["xai.responses", "xai.responses_compact"]);
    expect(new Set(rows.map(row => row.querySelector("th")?.firstElementChild?.nextElementSibling?.textContent)).size).toBe(2);
  });
  it("sums every matching ledger row beyond the display/export limit and keeps services apart", async () => {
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
    const document = report({daily});
    const grok = series(document, "grok")!;
    expect(grok.dataset).toMatchObject({count: "503", recorded: "252", opportunities: "503"});
    expect(grok.textContent).toMatch(/(^|\D)100 /);
    // An amount belongs to a record and its basis, never to a day or a service's total.
    expect(document.querySelector("main,body")?.textContent).not.toContain("$");
    expect(document.querySelectorAll("[data-chart-day]")).toHaveLength(7);
    expect(document.querySelectorAll('[data-usage-series]')).toHaveLength(2);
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
    const document = report({daily});
    // Without a model response there is nothing to say about requests or tokens.
    expect(total(document, "requests")).toBeNull();
    expect(totalText(document, "tasks")).toBe("7");
    const video = series(document, "video_generation")!;
    // A failed or expired task has nothing to measure: only the completed ones are missing measurements.
    expect(video.dataset).toMatchObject({count: "4", recorded: "1", opportunities: "2"});
    expect(video.textContent).toMatch(/\D1\.5\D/);
    expect(series(document, "image_generation")?.dataset).toMatchObject({count: "3", recorded: "1", opportunities: "2"});
    // Four tasks started on the 23rd; two of them ended on the 24th, which starts nothing new.
    const bars = (day: string) => [...document.querySelectorAll(`[data-chart-day="${day}"] [data-chart-series]`)].map(bar => bar.getAttribute("data-chart-series"));
    expect(bars("2026-06-23")).toEqual(["image_generation", "video_generation"]);
    expect(bars("2026-06-24")).toEqual([]);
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
      expect(series(doc(html), "codex")?.dataset.count).toBe(requests);
      for (const bad of ["day=2026-02-30", "day=2026-06-24&scope=all", "from=2026-06-01", "from=2026-06-25&to=2026-06-01", "from=2000-01-01&to=2026-06-24"]) expect((await request(email, `/me/usage?${bad}`)).status).toBe(400);
    }
    const organization = await request("boss@example.com", "/admin?view=usage&range=7d");
    expect(series(doc(await organization.text()), "codex")?.dataset.count).toBe("906");
    const filtered = await request("boss@example.com", `/admin?view=usage&range=7d&person=${member.user.id}&plan=codex.responses`);
    const filteredDoc = doc(await filtered.text());
    expect(series(filteredDoc, "codex")?.dataset.count).toBe("2");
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
    const page = report({daily});
    expect(page.querySelector('[data-trend-empty]')?.getAttribute("data-trend-empty")).toBe("none");
    expect(page.querySelector('[data-usage-plot],[data-usage-series],[aria-label="范围合计"]')).toBeNull();
    // Nothing to group, search or export either.
    expect(report({daily, section: "details"}).querySelector('a[download],input[type=search],table')).toBeNull();
  });
});

it('keeps video seconds and independent coverage in one record detail',()=>{
 const media:MediaUsageSummaryRow={user_id:'mine',email:'mine@example.com',account_kind:'human',display_name:null,first_day:'2026-06-24',last_day:'2026-06-24',plan_id:'xai.videos_generations',capability:'video_generation',started_jobs:4,completed_jobs:3,failed_jobs:1,expired_jobs:0,outputs:3,video_seconds:1.5,output_measurements:3,duration_measurements:1,provider_cost_usd_ticks:0,cost_measurements:0,last_seen_at:'2026-06-24T12:00:00Z'};
 const document=report({section:'details',mediaRows:[media],truncated:true});
 const record=document.querySelector('[data-usage-record]')!;
 expect(detail(record,'duration')?.querySelector('dd')?.textContent).toMatch(/^1\.5\D/);
 expect(detail(record,'duration')?.dataset).toMatchObject({recorded:'1',opportunities:'3'});
 expect(detail(record,'outputs')?.dataset).toMatchObject({recorded:'3',opportunities:'3'});
 expect(detail(record,'cost')?.dataset).toMatchObject({recorded:'0',opportunities:'3'});
 expect(measure(record,'cost')?.dataset.costBasis).toBe('provider_reported');
 // No amount was recorded: that is not an amount of zero.
 expect(measure(record,'cost')?.textContent).not.toMatch(/\d/);
 expect(document.querySelector('[data-usage-truncated]')).not.toBeNull();
});
it('counts a task that began before the range by its end, beside its amount',()=>{
 const media:MediaUsageSummaryRow={user_id:'mine',email:'mine@example.test',account_kind:'human',display_name:null,first_day:'2026-06-24',last_day:'2026-06-24',plan_id:'xai.videos_generations',capability:'video_generation',started_jobs:0,completed_jobs:1,failed_jobs:0,expired_jobs:0,outputs:1,video_seconds:8,output_measurements:1,duration_measurements:1,provider_cost_usd_ticks:8_000_000_000,cost_measurements:1,last_seen_at:'2026-06-24T12:00:00Z'};
 const tasks=measure(report({section:'details',mediaRows:[media]}).querySelector('[data-usage-record]')!,'tasks');
 expect(tasks?.textContent?.match(/\d+/g)).toEqual(['0','1']);
});
it('never adds the two kinds of amount in a subtotal and says how many requests have none',()=>{
 const row=(over:Partial<UsageSummaryRow>):UsageSummaryRow=>({user_id:'mine',email:'mine@example.test',account_kind:'human',display_name:null,credential_id:'c',credential_label:'Shared',plan_id:'codex.responses',response_model:'a',first_day:'2026-06-24',last_day:'2026-06-24',requests:2,ok_requests:2,error_requests:0,input_tokens:0,cached_input_tokens:0,output_tokens:0,reasoning_tokens:0,total_tokens:0,token_measurements:0,terminal_measurements:0,confirmed_completions:0,provider_cost_usd_ticks:0,cost_measurements:0,api_equivalent_usd_ticks:0,api_equivalent_measurements:0,last_seen_at:'2026-06-24T12:00:00Z',...over});
 const codex=row({api_equivalent_usd_ticks:20_000_000_000,api_equivalent_measurements:1});
 const grok=row({plan_id:'grok.responses',response_model:'b',provider_cost_usd_ticks:30_000_000_000,cost_measurements:2});
 const subtotal=(rows:UsageSummaryRow[])=>measure(report({section:'details',rows}).querySelector('[data-usage-subtotal]')!,'cost')!;
 expect(subtotal([codex,grok]).dataset.costBasis).toBe('api_equivalent provider_reported');
 expect(subtotal([codex,grok]).textContent?.match(/\$[\d.]+/g)).toEqual(['$2.0000','$3.0000']);
 expect(subtotal([codex,{...codex,response_model:'c'}]).textContent?.match(/\$[\d.]+|\d+(?= 次)/g)).toEqual(['$4.0000','2']);
});
