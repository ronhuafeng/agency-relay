import { describe, expect, it } from "vitest";
import {
  ISSUABLE_SURFACE_GRANTS,
  executionPlanPresentation,
  listExecutionPlans,
  listHostnames,
  matchExecutionPlan,
  plansForHostname,
  type ExecutionPlan,
  type UpstreamClientIdentity
} from "../../src/plans/execution-plans";

const PLANS = listExecutionPlans();
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const PARAMETER = /\{[a-z_]+\}/g;
/** Accepted by every identifier grammar; the Grok Files grammar requires the `file_` prefix. */
const VALID_SEGMENT = "file_fixture";
/** Rejected by every identifier grammar: an encoded slash, and one character over the length bound. */
const INVALID_SEGMENTS = ["x%2Fy", "a".repeat(201)];
/** A `…models` or `…voices` collection, or one entry of it. */
const CATALOG_PATH = /\/[a-z-]*(?:models|voices)(?:\/\{[a-z_]+\})?$/;
/** Each official client's own model catalog and Responses operation, on its own surface. */
const NATIVE_CLIENT_OPERATIONS: Record<Exclude<UpstreamClientIdentity, "none">, {
  hostname: string;
  paths: readonly string[];
}> = {
  codex_cli: { hostname: "api.trustedtunnel.app", paths: ["/backend-api/codex/models", "/backend-api/codex/responses"] },
  grok_build: { hostname: "grok.trustedtunnel.app", paths: ["/v1/models", "/v1/responses"] }
};

/** The plan this host selects for a request, as the router asks for it. */
function hostMatch(
  plan: ExecutionPlan,
  pathname: string,
  method: string = plan.method,
  websocket = plan.upgrade === "websocket"
): ExecutionPlan | null {
  return matchExecutionPlan(new Request(`https://${plan.hostname}${pathname}`, {
    method,
    headers: websocket ? { Upgrade: "websocket" } : undefined
  }), plansForHostname(plan.hostname) ?? []);
}

describe("Execution Plans", () => {
  it("declares an explicit xAI API surface over the existing Grok OAuth slot", () => {
    const plans = plansForHostname("xai.trustedtunnel.app");

    expect(plans).not.toBeNull();
    expect(ISSUABLE_SURFACE_GRANTS.has("surface:xai")).toBe(true);
    expect(plans).not.toHaveLength(0);
    for (const plan of plans ?? []) {
      expect(plan).toMatchObject({
        hostname: "xai.trustedtunnel.app",
        surfaceGrant: "surface:xai",
        credentialSlot: "grok",
        protocol: "xai/api",
        upstream: { id: "xai" }
      });
      expect(plan.mode).toBe("transparent");
    }
  });

  it("reaches every plan by its own request and never by another method, transport or path shape", () => {
    for (const plan of PLANS) {
      const concrete = plan.path.replace(PARAMETER, VALID_SEGMENT);
      const websocket = plan.upgrade === "websocket";
      expect(hostMatch(plan, concrete)?.id, plan.id).toBe(plan.id);
      for (const method of METHODS) {
        for (const upgrade of [false, true]) {
          if (method === plan.method && upgrade === websocket) continue;
          const hit = hostMatch(plan, concrete, method, upgrade);
          expect(hit?.id, `${plan.id} as ${method}${upgrade ? " WebSocket" : ""}`).not.toBe(plan.id);
          if (hit) expect([hit.method, hit.upgrade === "websocket"], hit.id).toEqual([method, upgrade]);
        }
      }
      expect(hostMatch(plan, `${concrete}/`), `${plan.id} trailing slash`).toBeNull();
      for (const segment of INVALID_SEGMENTS) {
        expect(hostMatch(plan, `${concrete}/${segment}`), `${plan.id} extra segment`).toBeNull();
        if (plan.path.includes("{")) {
          expect(hostMatch(plan, plan.path.replace(PARAMETER, segment)), `${plan.id} invalid identifier`).toBeNull();
        }
      }
    }
  });

  it("rejects undeclared or nested-resource xAI paths", () => {
    const plans = plansForHostname("xai.trustedtunnel.app") ?? [];
    for (const [method, pathname] of [
      ["GET", "/v1/api-key"],
      ["POST", "/v1/custom-voices"],
      ["PUT", "/v1/files/file_fixture"],
      ["GET", "/v1/files/file_fixture/public-url"],
      ["GET", "/v1/models/a%2Fb"]
    ] as const) {
      expect(matchExecutionPlan(new Request(
        `https://xai.trustedtunnel.app${pathname}`,
        { method }
      ), plans)).toBeNull();
    }
  });

  it("charges no credit exactly for shared model and voice catalog reads", () => {
    for (const plan of PLANS) {
      const catalogRead = plan.method === "GET"
        && plan.upgrade === undefined
        && plan.personalOnly !== true
        && CATALOG_PATH.test(plan.path);
      expect(plan.creditCharge, plan.id).toBe(catalogRead ? 0 : 1);
    }
  });

  it("projects an official client identity only onto that client's own model and Responses HTTP operations", () => {
    for (const plan of PLANS) {
      const native = Object.entries(NATIVE_CLIENT_OPERATIONS).find(([, operations]) =>
        operations.hostname === plan.hostname
        && operations.paths.includes(plan.path)
        && plan.upgrade === undefined
      );
      expect(plan.upstreamClientIdentity, plan.id).toBe(native?.[0] ?? "none");
    }
  });

  it("observes provider usage exactly on the operations whose responses report it", () => {
    for (const plan of PLANS) {
      const http = plan.upgrade === undefined;
      const responses = http && plan.method === "POST" && plan.path.split("/").at(-1) === "responses";
      // Media usage is reported by the xAI API, which only the Grok credential slot reaches.
      const xaiMedia = http && plan.credentialSlot === "grok";
      const image = xaiMedia && plan.method === "POST" && plan.path.startsWith("/v1/images/");
      const video = xaiMedia && plan.path.startsWith("/v1/videos/");
      expect(plan.usageObserver, plan.id).toBe(responses ? "responses" : image ? "image" : video ? "video" : "none");
      if (plan.usageObserver !== "none" && plan.method === "POST") expect(plan.realTask, plan.id).toBe(true);
    }
  });

  it("projects Dashboard labels and provisional billing from exact plan semantics", () => {
    expect(executionPlanPresentation("codex.responses")).toEqual({
      clientLabel: "Codex",
      usageLabel: "Codex",
      usageObserver: "responses",
      costBasis: "openai_standard"
    });
    expect(executionPlanPresentation("grok.responses")).toEqual({
      clientLabel: "Grok",
      usageLabel: "Grok 响应",
      usageObserver: "responses",
      costBasis: "provider_reported"
    });
    expect(executionPlanPresentation("grok.images_generations").usageLabel).toBe("Grok 图像");
    expect(executionPlanPresentation("xai.video").usageLabel).toBe("xAI 视频");
    expect(executionPlanPresentation("xai.unknown")).toEqual({
      clientLabel: "Client",
      usageLabel: "xai.unknown",
      usageObserver: "none",
      costBasis: "none"
    });
  });

  it("uses one shared authority for every operation on a provider surface", () => {
    const shared = {
      "api.trustedtunnel.app": {
        surfaceGrant: "surface:codex",
        protocol: "openai/codex",
        credentialSlot: "chatgpt"
      },
      "grok.trustedtunnel.app": {
        surfaceGrant: "surface:grok",
        protocol: "xai/grok",
        credentialSlot: "grok"
      },
      "xai.trustedtunnel.app": {
        surfaceGrant: "surface:xai",
        protocol: "xai/api",
        credentialSlot: "grok"
      }
    } as const;
    const seenGrants = new Set<string>();
    for (const [hostname, authority] of Object.entries(shared)) {
      const plans = plansForHostname(hostname) ?? [];
      expect(plans.length).toBeGreaterThan(0);
      seenGrants.add(authority.surfaceGrant);
      for (const plan of plans) {
        expect(plan).toMatchObject({ hostname, ...authority });
      }
    }
    expect(new Set(listExecutionPlans().map(plan => plan.surfaceGrant))).toEqual(seenGrants);
  });

  it("keeps Codex, Grok, and explicitly granted xAI hostnames only", () => {
    expect(listHostnames().sort()).toEqual([
      "api.trustedtunnel.app",
      "grok.trustedtunnel.app",
      "xai.trustedtunnel.app"
    ].sort());
    expect(ISSUABLE_SURFACE_GRANTS.has("surface:codex:production")).toBe(false);
    expect([...ISSUABLE_SURFACE_GRANTS].sort()).toEqual([
      "surface:codex",
      "surface:grok",
      "surface:xai"
    ].sort());
  });

  it("maps every issuable surface grant to at least one plan", () => {
    const planGrants = new Set(listExecutionPlans().map((p) => p.surfaceGrant as string));
    for (const grant of ISSUABLE_SURFACE_GRANTS) {
      expect(planGrants.has(grant)).toBe(true);
    }
  });

  it("counts only a charged HTTP POST other than compaction as real task evidence", () => {
    const realTasks = PLANS.filter(plan => plan.realTask);
    expect(realTasks.length).toBeGreaterThan(0);
    for (const plan of realTasks) {
      expect({
        method: plan.method,
        upgrade: plan.upgrade,
        creditCharge: plan.creditCharge,
        compaction: plan.path.endsWith("/compact")
      }, plan.id).toEqual({ method: "POST", upgrade: undefined, creditCharge: 1, compaction: false });
    }
  });

  it("uses documented protocol labels only", () => {
    const allowed = new Set(["openai/codex", "xai/grok", "xai/api"]);
    for (const plan of listExecutionPlans()) {
      expect(allowed.has(plan.protocol)).toBe(true);
    }
  });

  it("resolves Grok without reading a transparent body", () => {
    const opaqueBody = new ReadableStream({
      pull() {
        throw new Error("plan lookup must not read the request body");
      }
    });
    const grok = matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/responses",
      {
        method: "POST",
        body: opaqueBody,
        duplex: "half"
      } as RequestInit
    ), plansForHostname("grok.trustedtunnel.app") ?? []);
    expect(grok).toMatchObject({
      id: "grok.responses",
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      mode: "transparent"
    });
  });

  it("routes Grok image generation to the xAI API with the existing Grok grant", () => {
    const image = matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/images/generations",
      {
        method: "POST",
        body: new Uint8Array([0, 255, 1, 2])
      }
    ), plansForHostname("grok.trustedtunnel.app") ?? []);
    expect(image).toMatchObject({
      id: "grok.images_generations",
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      mode: "transparent",
      upstream: { id: "xai" },
      path: "/v1/images/generations"
    });
  });

  it.each([
    ["/v1/language-models", "grok.language_models"],
    ["/v1/image-generation-models", "grok.image_generation_models"],
    ["/v1/video-generation-models", "grok.video_generation_models"],
    ["/v1/tts/voices", "grok.tts_voices"]
  ] as const)("routes the direct-authority-proven xAI catalog %s transparently", (pathname, id) => {
    const plan = matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app${pathname}?limit=1`
    ), plansForHostname("grok.trustedtunnel.app") ?? []);

    expect(plan).toMatchObject({
      id,
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      method: "GET",
      mode: "transparent",
      upstream: { id: "xai" },
      path: pathname
    });
  });

  it.each([
    ["/v1/language-models/grok-4.5", "grok.language_model"],
    ["/v1/image-generation-models/grok-imagine-image", "grok.image_generation_model"],
    ["/v1/video-generation-models/grok-imagine-video-1.5", "grok.video_generation_model"],
    ["/v1/tts/voices/eve", "grok.tts_voice"]
  ] as const)("routes the direct-authority-proven xAI detail %s transparently", (pathname, id) => {
    const plans = plansForHostname("grok.trustedtunnel.app") ?? [];
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app${pathname}`
    ), plans)).toMatchObject({
      id,
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      method: "GET",
      mode: "transparent",
      upstream: { id: "xai" }
    });
  });

  it("rejects nested or oversized xAI catalog identifiers", () => {
    const plans = plansForHostname("grok.trustedtunnel.app") ?? [];
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/models/grok-4.5"
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/language-models/model/extra"
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/language-models/model%2Fextra"
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/tts/voices/${"a".repeat(201)}`
    ), plans)).toBeNull();
  });

  it("routes xAI tokenization as an opaque transparent POST", () => {
    const plan = matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/tokenize-text",
      { method: "POST", body: new Uint8Array([0, 255, 1]) }
    ), plansForHostname("grok.trustedtunnel.app") ?? []);
    expect(plan).toMatchObject({
      id: "grok.tokenize_text",
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      method: "POST",
      mode: "transparent",
      upstream: { id: "xai" },
      path: "/v1/tokenize-text"
    });
  });

  it.each([
    ["/v1/chat/completions", "grok.chat_completions"],
    ["/v1/tts", "grok.tts"],
    ["/v1/stt", "grok.stt"]
  ] as const)("routes the direct-authority-proven xAI task %s transparently", (pathname, id) => {
    const plan = matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app${pathname}`,
      { method: "POST", body: new Uint8Array([0, 255, 1]) }
    ), plansForHostname("grok.trustedtunnel.app") ?? []);

    expect(plan).toMatchObject({
      id,
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      method: "POST",
      mode: "transparent",
      upstream: { id: "xai" },
      path: pathname
    });
  });

  it("keeps xAI task endpoints exact", () => {
    const plans = plansForHostname("grok.trustedtunnel.app") ?? [];
    for (const pathname of [
      "/v1/chat/completions/extra",
      "/v1/tts/extra",
      "/v1/stt/extra"
    ]) {
      expect(matchExecutionPlan(new Request(
        `https://grok.trustedtunnel.app${pathname}`,
        { method: "POST" }
      ), plans)).toBeNull();
    }
  });

  it("routes Grok image editing to the xAI API with the existing Grok grant", () => {
    const image = matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/images/edits",
      {
        method: "POST",
        body: new Uint8Array([0, 255, 1, 2])
      }
    ), plansForHostname("grok.trustedtunnel.app") ?? []);
    expect(image).toMatchObject({
      id: "grok.images_edits",
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      mode: "transparent",
      upstream: { id: "xai" },
      path: "/v1/images/edits"
    });
  });

  it("routes Grok and direct REST video start through the existing Grok grant", () => {
    const start = matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/videos/generations",
      {
        method: "POST",
        body: new Uint8Array([0, 255, 1, 2])
      }
    ), plansForHostname("grok.trustedtunnel.app") ?? []);
    expect(start).toMatchObject({
      id: "grok.videos_generations",
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      mode: "video_start",
      mediaCapability: "video_generation",
      upstream: { id: "xai" },
      path: "/v1/videos/generations"
    });
  });

  it.each([
    ["/v1/videos/edits", "grok.videos_edits", "video_edit"],
    ["/v1/videos/extensions", "grok.videos_extensions", "video_extension"]
  ] as const)("routes %s through owner-bound video start", (pathname, id, mediaCapability) => {
    const start = matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app${pathname}`,
      {
        method: "POST",
        body: new Uint8Array([0, 255, 1, 2])
      }
    ), plansForHostname("grok.trustedtunnel.app") ?? []);
    expect(start).toMatchObject({
      id,
      credentialSlot: "grok",
      surfaceGrant: "surface:grok",
      mode: "video_start",
      mediaCapability,
      upstream: { id: "xai" },
      path: pathname
    });
  });

  it("matches only a constrained Grok video polling identifier", () => {
    const plans = plansForHostname("grok.trustedtunnel.app") ?? [];
    const poll = matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/videos/d97415a1-5796-b7ec-379f-4e6819e08fdf"
    ), plans);
    expect(poll).toMatchObject({
      id: "grok.videos_poll",
      method: "GET",
      mode: "video_poll",
      upstream: { id: "xai" },
      path: "/v1/videos/{request_id}"
    });
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/videos/not%2Fa%2Fsingle%2Fsegment"
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/videos/${"a".repeat(201)}`
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/videos/job-id/extra"
    ), plans)).toBeNull();
  });

  it("exposes only exact owner-bound Files API operations", () => {
    const plans = plansForHostname("grok.trustedtunnel.app") ?? [];
    const fileId = "file_7de029f4-eb66-42ee-87f8-b2a9d9e7466a";
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/files",
      { method: "POST", body: new Uint8Array([1, 2, 3]) }
    ), plans)).toMatchObject({
      id: "grok.files_upload",
      mode: "file_upload",
      path: "/v1/files"
    });
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/files/${fileId}`
    ), plans)).toMatchObject({
      id: "grok.files_metadata",
      mode: "file_owner",
      path: "/v1/files/{file_id}"
    });
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/files/${fileId}/content`
    ), plans)).toMatchObject({
      id: "grok.files_content",
      mode: "file_owner",
      path: "/v1/files/{file_id}/content"
    });
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/files/${fileId}`,
      { method: "DELETE" }
    ), plans)).toMatchObject({
      id: "grok.files_delete",
      mode: "file_owner",
      path: "/v1/files/{file_id}"
    });
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/files"
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/files/not-a-provider-id"
    ), plans)).toBeNull();
  });

  it("matches canonical ChatGPT backend paths and rejects public API paths and invalid Upgrade methods", () => {
    const plans = plansForHostname("api.trustedtunnel.app") ?? [];
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/models"), plans))
      .toMatchObject({ id: "codex.models" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/transcribe", {
      method: "POST"
    }), plans)).toMatchObject({ id: "codex.audio_transcriptions", path: "/backend-api/transcribe" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/realtime/calls?intent=quicksilver", {
      method: "POST"
    }), plans)).toMatchObject({ id: "codex.realtime_calls" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/live", {
      method: "POST"
    }), plans)).toMatchObject({ id: "codex.live" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/responses", {
      headers: { Upgrade: "websocket" }
    }), plans)).toMatchObject({ id: "codex.responses_websocket", upgrade: "websocket" });
    for (const url of [
      "https://api.trustedtunnel.app/v1/models",
      "https://api.trustedtunnel.app/v1/audio/speech",
      "https://api.trustedtunnel.app/v1/audio/transcriptions",
      "https://api.trustedtunnel.app/v1/realtime",
      "https://api.trustedtunnel.app/v1/realtime/calls",
      "https://api.trustedtunnel.app/v1/live",
      "https://api.trustedtunnel.app/v1/live/rtc_test",
      "https://api.trustedtunnel.app/backend-api/codex/audio/speech",
      "https://api.trustedtunnel.app/backend-api/codex/audio/transcriptions",
      "https://api.trustedtunnel.app/backend-api/codex/realtime",
      "https://api.trustedtunnel.app/backend-api/codex/live/rtc_test"
    ]) {
      expect(matchExecutionPlan(new Request(url, {
        method: "POST",
        headers: { Upgrade: "websocket" }
      }), plans), url).toBeNull();
    }
  });

});
