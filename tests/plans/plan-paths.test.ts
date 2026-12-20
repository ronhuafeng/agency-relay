import { expect, it } from "vitest";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../../src/plans/capabilities";
import { UPSTREAMS, upstreamEgress, type UpstreamId } from "../../src/plans/upstreams";
import { listExecutionPlans, matchExecutionPlan, plansForHostname, publicExecutionPlanPath } from "../../src/plans/execution-plans";
import { canonicalAliasPath, upstreamUrl } from "../../src/plans/plan-paths";
import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json";

const CODEX = "api.trustedtunnel.app";
const plans = listExecutionPlans();
const plan = (id: string) => plans.find(candidate => candidate.id === id)!;

it("chooses the egress from the upstream policy table and never sends a WebSocket through the proxy", () => {
  for (const [id, upstream] of Object.entries(UPSTREAMS)) {
    expect(upstreamEgress(id as UpstreamId)).toBe(upstream.egress);
    expect(upstreamEgress(id as UpstreamId, "websocket")).toBe("direct");
  }
  // The default policy: ChatGPT HTTP rejected requests originating from Cloudflare.
  expect(Object.values(UPSTREAMS).filter(upstream => upstream.egress === "proxy").map(upstream => upstream.id)).toEqual(["chatgpt"]);
  for (const candidate of plans) expect(Object.keys(UPSTREAMS)).toContain(candidate.upstream.id);
  expect(plan("codex.responses_websocket").upstream).toEqual({ id: "chatgpt", path: "/backend-api/codex/responses" });
});

it("lets the proxy forward to exactly the declared upstream origins, so a policy change needs no proxy release", () => {
  expect([...egressProtocol.origins].sort()).toEqual(Object.values(UPSTREAMS).map(upstream => upstream.origin as string).sort());
  for (const origin of egressProtocol.origins) expect(new URL(origin).protocol).toBe("https:");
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

it("gives every plan a route label the proxy accepts in place of its path", () => {
  // The proxy logs this label and never the request path, so it must carry no identifier.
  for (const candidate of plans) {
    expect(candidate.upstream.path, candidate.id).toMatch(/^\/[A-Za-z0-9_.~{}\/-]{0,300}$/);
  }
});

it("accepts composite Dot and message ids but never a composite room or file id", () => {
  expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/tbo/d~1"), plansForHostname("api.trustedtunnel.app") ?? [])?.id).toBe("codex.dot_detail");
  expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/messaging/rooms/r~1"), plansForHostname("api.trustedtunnel.app") ?? [])).toBeNull();
});
