import { describe, expect, it } from "vitest";
import {
  ISSUABLE_SURFACE_GRANTS,
  REAL_TASK_EXECUTION_PLAN_IDS,
  executionPlanPresentation,
  listExecutionPlans,
  listHostnames,
  matchExecutionPlan,
  plansForHostname,
  publicExecutionPlanPath
} from "../../src/plans/execution-plans";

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
      expect(plan.mode).toBe(plan.upgrade === "websocket"
        ? "websocket_transparent"
        : "transparent");
    }
  });

  it("exposes only the endpoint-specific subscription-OAuth-proven xAI REST allowlist", () => {
    const plans = plansForHostname("xai.trustedtunnel.app") ?? [];
    expect(plans.map((plan) => [plan.id, plan.method, plan.auditPath])).toEqual([
      ["xai.models", "GET", "/v1/models"],
      ["xai.model", "GET", "/v1/models/{model_id}"],
      ["xai.language_models", "GET", "/v1/language-models"],
      ["xai.image_generation_models", "GET", "/v1/image-generation-models"],
      ["xai.video_generation_models", "GET", "/v1/video-generation-models"],
      ["xai.tts_voices", "GET", "/v1/tts/voices"],
      ["xai.language_model", "GET", "/v1/language-models/{model_id}"],
      ["xai.image_generation_model", "GET", "/v1/image-generation-models/{model_id}"],
      ["xai.video_generation_model", "GET", "/v1/video-generation-models/{model_id}"],
      ["xai.tts_voice", "GET", "/v1/tts/voices/{voice_id}"],
      ["xai.tokenize_text", "POST", "/v1/tokenize-text"],
      ["xai.chat_completions", "POST", "/v1/chat/completions"],
      ["xai.chat_deferred_completion", "GET", "/v1/chat/deferred-completion/{request_id}"],
      ["xai.tts", "POST", "/v1/tts"],
      ["xai.stt", "POST", "/v1/stt"],
      ["xai.responses", "POST", "/v1/responses"],
      ["xai.responses_compact", "POST", "/v1/responses/compact"],
      ["xai.response", "GET", "/v1/responses/{response_id}"],
      ["xai.response_delete", "DELETE", "/v1/responses/{response_id}"],
      ["xai.images_generations", "POST", "/v1/images/generations"],
      ["xai.images_edits", "POST", "/v1/images/edits"],
      ["xai.videos_generations", "POST", "/v1/videos/generations"],
      ["xai.videos_edits", "POST", "/v1/videos/edits"],
      ["xai.videos_extensions", "POST", "/v1/videos/extensions"],
      ["xai.video", "GET", "/v1/videos/{request_id}"],
      ["xai.files_upload", "POST", "/v1/files"],
      ["xai.files_list", "GET", "/v1/files"],
      ["xai.file", "GET", "/v1/files/{file_id}"],
      ["xai.file_content", "GET", "/v1/files/{file_id}/content"],
      ["xai.file_delete", "DELETE", "/v1/files/{file_id}"],
      ["xai.custom_voices", "GET", "/v1/custom-voices"],
      ["xai.batches", "GET", "/v1/batches"],
      ["xai.batches_create", "POST", "/v1/batches"],
      ["xai.batch", "GET", "/v1/batches/{batch_id}"],
      ["xai.batch_requests", "GET", "/v1/batches/{batch_id}/requests"],
      ["xai.batch_requests_add", "POST", "/v1/batches/{batch_id}/requests"],
      ["xai.batch_results", "GET", "/v1/batches/{batch_id}/results"],
      ["xai.batch_cancel", "POST", "/v1/batches/{batch_id}:cancel"],
      ["xai.file_public_url", "POST", "/v1/files/{file_id}/public-url"],
      ["xai.file_public_url_revoke", "POST", "/v1/files/{file_id}/public-url/revoke"],
      ["xai.documents_search", "POST", "/v1/documents/search"],
      ["xai.realtime_client_secrets", "POST", "/v1/realtime/client_secrets"],
      ["xai.responses_websocket", "GET", "/v1/responses"],
      ["xai.tts_websocket", "GET", "/v1/tts"],
      ["xai.stt_websocket", "GET", "/v1/stt"],
      ["xai.realtime_websocket", "GET", "/v1/realtime"]
    ]);
  });

  it("matches every declared xAI endpoint and rejects undeclared or nested-resource paths", () => {
    const plans = plansForHostname("xai.trustedtunnel.app") ?? [];
    for (const plan of plans) {
      const pathname = (plan.auditPath ?? "")
        .replace("{model_id}", "grok-fixture")
        .replace("{voice_id}", "voice-fixture")
        .replace("{request_id}", "request-fixture")
        .replace("{response_id}", "response-fixture")
        .replace("{file_id}", "opaque-provider-file-id")
        .replace("{batch_id}", "batch-fixture");
      expect(matchExecutionPlan(new Request(
        `https://xai.trustedtunnel.app${pathname}`,
        {
          method: plan.method,
          headers: plan.upgrade === "websocket" ? { Upgrade: "websocket" } : undefined
        }
      ), plans)).toMatchObject({ id: plan.id });
    }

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

  it("charges no credit for catalog and non-task plans", () => {
    const plans = listExecutionPlans();

    for (const plan of plans.filter(plan => plan.protocol === "openai/codex")) {
      const catalog = ["codex.models", "codex.voices"].includes(plan.id);
      expect(plan.creditCharge, plan.id).toBe(catalog ? 0 : 1);
      if (catalog) expect(plan.method).toBe("GET");
    }
    expect(plans.filter(plan => plan.protocol !== "openai/codex" && plan.creditCharge === 0).map(plan => plan.id)).toEqual([
      "grok.models",
      "grok.language_models",
      "grok.image_generation_models",
      "grok.video_generation_models",
      "grok.tts_voices",
      "grok.language_model",
      "grok.image_generation_model",
      "grok.video_generation_model",
      "grok.tts_voice",
      "xai.models",
      "xai.model",
      "xai.language_models",
      "xai.image_generation_models",
      "xai.video_generation_models",
      "xai.tts_voices",
      "xai.language_model",
      "xai.image_generation_model",
      "xai.video_generation_model",
      "xai.tts_voice",
      "xai.custom_voices"
    ]);
  });

  it("selects Provider client identity only for the four native HTTP plans", () => {
    expect(listExecutionPlans()
      .filter((plan) => plan.upstreamClientIdentity !== "none")
      .map((plan) => [plan.id, plan.upstreamClientIdentity])).toEqual([
      ["codex.models", "codex_cli"],
      ["codex.responses", "codex_cli"],
      ["grok.models", "grok_build"],
      ["grok.responses", "grok_build"]
    ]);
  });

  it("declares exact provider-usage observation instead of inferring it from protocol", () => {
    expect(listExecutionPlans()
      .filter((plan) => plan.usageObserver !== "none")
      .map((plan) => [plan.id, plan.usageObserver])).toEqual([
      ["codex.responses", "responses"],
      ["grok.responses", "responses"],
      ["grok.images_generations", "image"],
      ["grok.images_edits", "image"],
      ["grok.videos_generations", "video"],
      ["grok.videos_edits", "video"],
      ["grok.videos_extensions", "video"],
      ["grok.videos_poll", "video"],
      ["xai.responses", "responses"],
      ["xai.images_generations", "image"],
      ["xai.images_edits", "image"],
      ["xai.videos_generations", "video"],
      ["xai.videos_edits", "video"],
      ["xai.videos_extensions", "video"],
      ["xai.video", "video"]
    ]);
  });

  it("declares missing SSE Content-Type completion only on transparent Grok and xAI Responses", () => {
    expect(listExecutionPlans()
      .filter((plan) => plan.responseHeaderPolicy !== undefined)
      .map((plan) => [plan.id, plan.responseHeaderPolicy])).toEqual([
      ["grok.responses", "complete_missing_sse_content_type"],
      ["xai.responses", "complete_missing_sse_content_type"]
    ]);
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

  it("gives every Grok and xAI executable plan a canonical audit path", () => {
    const executablePlans = listExecutionPlans().filter((plan) =>
      plan.protocol !== "openai/codex"
    );

    for (const plan of executablePlans) {
      expect(plan.auditPath, plan.id).toBe(publicExecutionPlanPath(plan));
    }
  });

  it("keeps product verification bound to active task-producing plans", () => {
    expect(REAL_TASK_EXECUTION_PLAN_IDS.filter(id => !id.startsWith("codex."))).toEqual([
      "grok.chat_completions",
      "grok.tts",
      "grok.stt",
      "grok.responses",
      "grok.images_generations",
      "grok.images_edits",
      "grok.videos_generations",
      "grok.videos_edits",
      "grok.videos_extensions",
      "xai.tokenize_text",
      "xai.chat_completions",
      "xai.tts",
      "xai.stt",
      "xai.responses",
      "xai.images_generations",
      "xai.images_edits",
      "xai.videos_generations",
      "xai.videos_edits",
      "xai.videos_extensions",
      "xai.files_upload"
    ]);
    const plans = new Map(listExecutionPlans().map((plan) => [plan.id, plan]));
    expect(listExecutionPlans().filter((plan) => plan.realTask).map((plan) => plan.id))
      .toEqual(REAL_TASK_EXECUTION_PLAN_IDS);
    for (const id of REAL_TASK_EXECUTION_PLAN_IDS) {
      expect(plans.get(id)).toMatchObject({
        method: "POST"
      });
      expect(id).not.toContain("compact");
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
      auditPath: "/v1/images/generations"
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
      auditPath: pathname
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
      auditPath: "/v1/tokenize-text"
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
      auditPath: pathname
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
      auditPath: "/v1/images/edits"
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
      auditPath: "/v1/videos/generations"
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
      auditPath: pathname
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
      auditPath: "/v1/videos/{request_id}"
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
      auditPath: "/v1/files"
    });
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/files/${fileId}`
    ), plans)).toMatchObject({
      id: "grok.files_metadata",
      mode: "file_owner",
      auditPath: "/v1/files/{file_id}"
    });
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/files/${fileId}/content`
    ), plans)).toMatchObject({
      id: "grok.files_content",
      mode: "file_owner",
      auditPath: "/v1/files/{file_id}/content"
    });
    expect(matchExecutionPlan(new Request(
      `https://grok.trustedtunnel.app/v1/files/${fileId}`,
      { method: "DELETE" }
    ), plans)).toMatchObject({
      id: "grok.files_delete",
      mode: "file_owner",
      auditPath: "/v1/files/{file_id}"
    });
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/files"
    ), plans)).toBeNull();
    expect(matchExecutionPlan(new Request(
      "https://grok.trustedtunnel.app/v1/files/not-a-provider-id"
    ), plans)).toBeNull();
  });

  it("matches canonical ChatGPT backend paths and rejects invalid Upgrade methods", () => {
    const plans = plansForHostname("api.trustedtunnel.app") ?? [];
    expect(new Set(plans.map(plan => plan.id)).size).toBe(plans.length);
    for (const plan of plans) {
      const path = publicExecutionPlanPath(plan).replace(/\{[a-z_]+\}/g, "fixture_id");
      const target = "https://api.trustedtunnel.app" + path;
      const headers = plan.upgrade ? { Upgrade: "websocket" } : undefined;
      expect(matchExecutionPlan(new Request(target, { method: plan.method, headers }), plans)?.id).toBe(plan.id);
      expect(matchExecutionPlan(new Request(target, { method: plan.method === "PATCH" ? "PUT" : "PATCH", headers }), plans)).toBeNull();
      if (plan.upgrade) {
        expect(plan.realTask).toBe(false);
        expect(matchExecutionPlan(new Request(target), plans)).toBeNull();
      }
      expect(plan.credentialSlot).toBe("chatgpt");
    }
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/models"), plans))
      .toMatchObject({ id: "codex.models" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/transcribe", {
      method: "POST"
    }), plans)).toMatchObject({ id: "codex.audio_transcriptions", auditPath: "/backend-api/transcribe" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/realtime/calls?intent=quicksilver", {
      method: "POST"
    }), plans)).toMatchObject({ id: "codex.realtime_calls" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/live", {
      method: "POST"
    }), plans)).toMatchObject({ id: "codex.live" });
    expect(matchExecutionPlan(new Request("https://api.trustedtunnel.app/backend-api/codex/responses", {
      headers: { Upgrade: "websocket" }
    }), plans)).toMatchObject({ id: "codex.responses_websocket", mode: "websocket_transparent" });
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

  it("admits Responses WebSocket as a charged transport", () => {
    const plan = listExecutionPlans().find(
      (candidate) => candidate.id === "codex.responses_websocket"
    );
    expect(plan).toMatchObject({
      mode: "websocket_transparent",
      creditCharge: 1
    });
  });
});
