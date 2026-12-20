import { expect, it } from "vitest";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../../src/plans/capabilities";
import { UPSTREAMS } from "../../src/plans/upstreams";
import { PATH_SEGMENT_PATTERNS, listExecutionPlans, matchExecutionPlan, plansForHostname, publicExecutionPlanPath } from "../../src/plans/execution-plans";
import { canonicalAliasPath, upstreamUrl } from "../../src/plans/plan-paths";
import { CODEX_ACCOUNT_READ_PATHS } from "../../src/codex/adapter";
import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json";

const CODEX = "api.trustedtunnel.app";
const plans = listExecutionPlans();
const plan = (id: string) => plans.find(candidate => candidate.id === id)!;

it("reaches the Codex egress shim only for ChatGPT HTTP", () => {
  for (const candidate of plans) {
    expect(Object.keys(UPSTREAMS)).toContain(candidate.upstream.id);
    if (candidate.upstream.egress === "codex_shim") {
      expect(candidate.upstream.id, candidate.id).toBe("chatgpt");
      expect(candidate.upgrade, candidate.id).toBeUndefined();
    }
  }
  // The one ChatGPT WebSocket leaves the Worker directly.
  expect(plan("codex.responses_websocket").upstream).toEqual({ id: "chatgpt", egress: "direct", path: "/backend-api/codex/responses" });
});

it("fills upstream path templates from the canonical path and keeps the query", () => {
  expect(upstreamUrl(plan("codex.live_sideband"), new URL(`https://${CODEX}/backend-api/codex/live/rtc_1?x=1`)).href)
    .toBe("https://api.openai.com/v1/live/rtc_1?x=1");
  expect(upstreamUrl(plan("codex.room_file"), new URL(`https://${CODEX}/backend-api/messaging/rooms/r1/files/f1`)).href)
    .toBe("https://chatgpt.com/backend-api/messaging/rooms/r1/files/f1");
  expect(upstreamUrl(plan("grok.production.language_model"), new URL("https://grok.trustedtunnel.app/v1/language-models/grok-4.1")).href)
    .toBe("https://api.x.ai/v1/language-models/grok-4.1");
  expect(() => upstreamUrl(plan("codex.live_sideband"), new URL(`https://${CODEX}/backend-api/codex/live`))).toThrow();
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
        .toBe(publicExecutionPlanPath(candidate).replace(/\{[a-z_]+\}/g, "{x}"));
    }
  }
});

it("states evidence for every Codex route", () => {
  const evidence = capabilityEvidenceByPlan(projectSurfaceCapabilityView(plans));
  const missing = plans.filter(candidate => candidate.protocol === "openai/codex" && !evidence.has(candidate.id)).map(candidate => candidate.id);
  expect(missing).toEqual([]);
  expect(evidence.get("codex.hangup")).toBe("exploratory");
  expect(evidence.get("codex.set_voice")).toBe("unverified");
  expect(evidence.get("codex.audio_transcriptions")).toBe("tested");
});

it("allowlists in the shared egress protocol exactly the shim plans and account reads", () => {
  const declared = new Set([
    ...plans.filter(candidate => candidate.upstream.egress === "codex_shim").map(candidate => `${candidate.method} ${candidate.upstream.path}`),
    ...CODEX_ACCOUNT_READ_PATHS.map(path => `GET ${path}`)
  ]);
  // The shim admits chatgptRoutes plus each personal backend operation below /backend-api.
  const admitted = [
    ...egressProtocol.chatgptRoutes.map(route => `${route.method} ${route.path}`),
    ...Object.values(egressProtocol.personalBackend).map(operation => operation.replace(" ", " /backend-api"))
  ];
  expect(new Set(admitted).size).toBe(admitted.length);
  expect([...new Set(admitted)].sort()).toEqual([...declared].sort());
  for (const route of egressProtocol.chatgptRoutes) expect(route.path.startsWith("/backend-api/"), route.path).toBe(true);
});

it("shares the path segment grammar with the egress shim", () => {
  expect(egressProtocol.segmentPatterns).toEqual(PATH_SEGMENT_PATTERNS);
  // Composite Dot and message ids, but never a composite room or file id.
  expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/tbo/d~1"), plansForHostname("api.trustedtunnel.app") ?? [])?.id).toBe("codex.dot_detail");
  expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/messaging/rooms/r~1"), plansForHostname("api.trustedtunnel.app") ?? [])).toBeNull();
});
