import { expect, it } from "vitest";
import { listExecutionPlans, matchExecutionPlan, plansForHostname } from "../../src/plans/execution-plans";
import { canonicalAliasPath, upstreamUrl } from "../../src/plans/plan-paths";

const CODEX = "api.trustedtunnel.app";
const plans = listExecutionPlans();
const plan = (id: string) => plans.find(candidate => candidate.id === id)!;

it("fills upstream path templates from the canonical path and keeps the query", () => {
  expect(upstreamUrl(plan("codex.live_sideband"), new URL(`https://${CODEX}/backend-api/codex/live/rtc_1?x=1`)).href)
    .toBe("https://api.openai.com/v1/live/rtc_1?x=1");
  expect(upstreamUrl(plan("codex.room_file"), new URL(`https://${CODEX}/backend-api/messaging/rooms/r1/files/f1`)).href)
    .toBe("https://chatgpt.com/backend-api/messaging/rooms/r1/files/f1");
  expect(upstreamUrl(plan("grok.language_model"), new URL("https://grok.trustedtunnel.app/v1/language-models/grok-4.1")).href)
    .toBe("https://api.x.ai/v1/language-models/grok-4.1");
  expect(() => upstreamUrl(plan("codex.live_sideband"), new URL(`https://${CODEX}/backend-api/codex/live`))).toThrow();
});

/*
 * Outbound oracle for every Grok and xAI plan, written from the provider contracts rather than read
 * from the catalog: the Grok CLI proxy serves only the Grok CLI's models and responses, every other
 * plan on either host goes to the xAI API, and each forwards its public path and query unchanged.
 * The Codex plans have their own end-to-end oracle in tests/codex/upstream-dispatch.test.ts.
 */
const GROK_CLI_ORIGIN = "https://cli-chat-proxy.grok.com";
const XAI_API_ORIGIN = "https://api.x.ai";
const GROK_CLI_PLANS = new Set(["grok.models", "grok.responses"]);

it("sends every Grok and xAI plan's public path and query to its provider origin", () => {
  const forwarded = plans.filter(candidate => candidate.executor !== "codex");
  expect(forwarded.length).toBeGreaterThan(40);
  const origins = new Set<string>();
  for (const candidate of forwarded) {
    const concrete = candidate.path.replace(/\{[a-z_]+\}/g, "fixture_1");
    const origin = GROK_CLI_PLANS.has(candidate.id) ? GROK_CLI_ORIGIN : XAI_API_ORIGIN;
    origins.add(origin);
    expect(upstreamUrl(candidate, new URL(`https://${candidate.hostname}${concrete}?probe=1`)).href, candidate.id)
      .toBe(`${origin}${concrete}?probe=1`);
  }
  expect([...origins].sort()).toEqual([GROK_CLI_ORIGIN, XAI_API_ORIGIN].sort());
  for (const id of GROK_CLI_PLANS) expect(forwarded.some(candidate => candidate.id === id), id).toBe(true);
});

it("rewrites only exact declared aliases onto a route that serves them", () => {
  expect(canonicalAliasPath(CODEX, "/v1/live")).toBe("/backend-api/codex/live");
  expect(canonicalAliasPath(CODEX, "/v1/live/rtc_1")).toBe("/backend-api/codex/live/rtc_1");
  expect(canonicalAliasPath(CODEX, "/v1/files/file_1/uploaded")).toBe("/backend-api/files/file_1/uploaded");
  expect(canonicalAliasPath(CODEX, "/v1/audio/transcriptions")).toBe("/backend-api/transcribe");
  for (const path of ["/v1/live/a.b", "/v1/live/a/b", `/v1/live/${"a".repeat(201)}`, "/v1/live/", "/v1/audio/translations", "/v1/videos"]) {
    expect(canonicalAliasPath(CODEX, path), path).toBeNull();
  }
  expect(canonicalAliasPath("grok.trustedtunnel.app", "/v1/live")).toBeNull();
});

it("never lets an alias shadow another route's canonical path on its host", () => {
  for (const candidate of plans) {
    const hostPlans = plansForHostname(candidate.hostname) ?? [];
    for (const alias of candidate.aliases ?? []) {
      const concrete = alias.replace(/\{[a-z_]+\}/g, "fixture_id");
      for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
        for (const headers of [undefined, { Upgrade: "websocket" }]) {
          const shadowed = matchExecutionPlan(new Request(`https://${candidate.hostname}${concrete}`, { method, headers }), hostPlans);
          expect(shadowed, `${alias} ${method}`).toBeNull();
        }
      }
      expect(canonicalAliasPath(candidate.hostname, concrete)?.replace(/fixture_id/g, "{x}"))
        .toBe(candidate.path.replace(/\{[a-z_]+\}/g, "{x}"));
    }
  }
});

it("accepts composite Dot and message ids but never a composite room or file id", () => {
  expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/tbo/d~1"), plansForHostname("api.trustedtunnel.app") ?? [])?.id).toBe("codex.dot_detail");
  expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/messaging/rooms/r~1"), plansForHostname("api.trustedtunnel.app") ?? [])).toBeNull();
});
