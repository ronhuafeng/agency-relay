import { describe, expect, it, vi } from "vitest";
import { executionPlanById, type ExecutionPlan } from "../../src/plans/execution-plans";
import { forwardPlan, type PlanForwardExtras } from "../../src/proxy/plan-forward";
import { ProxyUpstreamError } from "../../src/proxy/adapter";
import type { AdmittedProviderAttempt, ProviderAttemptOutcome } from "../../src/proxy/provider-attempt";

// The outcome rule is the contract of docs/develop/responses.md: a plan settles at its declared
// terminal point, and the same transport event records the same status and code on every provider.
const SSE = "event: response.created\ndata: {\"type\":\"response.created\"}\n\n";

function plan(id: string): ExecutionPlan {
  const found = executionPlanById(id);
  if (!found) throw new Error(`fixture plan ${id} is not in the catalog`);
  return found;
}

function forward(planId: string, upstream: () => Response | Promise<Response>, extras?: PlanForwardExtras) {
  const outcomes: ProviderAttemptOutcome[] = [];
  const waits: Promise<unknown>[] = [];
  const attempt: AdmittedProviderAttempt = {
    credential: { accessToken: "relay-owned", credentialId: "credential_fixture" },
    clientIdentity: { kind: "none", fallbackVersion: null },
    complete: async (outcome) => { outcomes.push(outcome); }
  };
  const fetchMock = vi.fn(async () => upstream());
  const selected = plan(planId);
  const request = new Request("https://relay.test/fixture", {
    method: selected.upgrade ? "GET" : "POST",
    ...(selected.upgrade ? {} : { body: "{}" })
  });
  const pending = forwardPlan(
    request,
    { waitUntil: (promise) => { waits.push(promise); } },
    { fetch: fetchMock, now: () => new Date("2026-12-01T00:00:00.000Z") },
    { requestId: "request_fixture", startedAt: Date.parse("2026-12-01T00:00:00.000Z") },
    selected,
    new URL("https://upstream.test/fixture"),
    { accessToken: "relay-owned", clientIdentity: { kind: "none", fallbackVersion: null } },
    selected.upgrade ? undefined : "{}",
    attempt,
    extras
  );
  return { pending, outcomes, settled: async () => { await Promise.all(waits); return outcomes; }, fetchMock };
}

function endlessSse(): Response {
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new TextEncoder().encode(SSE)); }
  }, { highWaterMark: 0 }), { headers: { "Content-Type": "text/event-stream" } });
}

describe("plan forward settlement", () => {
  it.each(["codex.responses", "grok.responses", "xai.responses"])("records a body relayed to its end as ok on %s", async (id) => {
    const run = forward(id, () => new Response(SSE, { headers: { "Content-Type": "text/event-stream" } }));
    await expect((await run.pending).text()).resolves.toBe(SSE);
    expect(await run.settled()).toEqual([expect.objectContaining({ requestStatus: "ok", upstreamStatus: 200, errorCode: null })]);
  });

  it.each(["codex.responses", "grok.responses", "xai.responses"])("records a client cancel mid-body as aborted on %s", async (id) => {
    const run = forward(id, endlessSse);
    const reader = (await run.pending).body!.getReader();
    await reader.read();
    await reader.cancel("client left");
    expect(await run.settled()).toEqual([expect.objectContaining({
      requestStatus: "error", upstreamStatus: 200, errorCode: "client_request_aborted"
    })]);
  });

  it("records a failed upstream read as a read failure, not a cancel", async () => {
    const run = forward("codex.responses", () => new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error("upstream body failed")); }
    }), { headers: { "Content-Type": "text/event-stream" } }));
    await expect((await run.pending).text()).rejects.toThrow();
    expect(await run.settled()).toEqual([expect.objectContaining({
      requestStatus: "error", upstreamStatus: 200, errorCode: "provider_response_read_failed"
    })]);
  });

  it("settles a headers plan at acceptance without reading the body", async () => {
    const run = forward("xai.models", endlessSse);
    const response = await run.pending;
    expect(await run.settled()).toEqual([expect.objectContaining({ requestStatus: "ok", upstreamStatus: 200, errorCode: null })]);
    await response.body!.cancel();
    expect(run.outcomes).toHaveLength(1);
  });

  it.each(["codex.models", "xai.models", "grok.models"])("records a provider rejection on %s by its status, with no code", async (id) => {
    const run = forward(id, () => Response.json({ error: "unavailable" }, { status: 503 }));
    await (await run.pending).text();
    expect(await run.settled()).toEqual([expect.objectContaining({ requestStatus: "error", upstreamStatus: 503, errorCode: null })]);
  });

  it.each(["codex.responses_websocket", "xai.responses_websocket"])("records a rejected WebSocket handshake on %s like any rejection", async (id) => {
    const run = forward(id, () => new Response("denied", { status: 403 }));
    expect((await run.pending).status).toBe(403);
    expect(await run.settled()).toEqual([expect.objectContaining({ requestStatus: "error", upstreamStatus: 403, errorCode: null })]);
  });

  it("records the forwarder's code for a failure after the upstream fetch started", async () => {
    const run = forward("grok.responses", () => new Response(null, { status: 302, headers: { Location: "https://elsewhere.test/" } }));
    await expect(run.pending).rejects.toMatchObject({ status: 502, code: "upstream_redirect_rejected" });
    expect(run.outcomes).toEqual([expect.objectContaining({
      requestStatus: "error", upstreamStatus: 302, errorCode: "upstream_redirect_rejected"
    })]);
  });

  it("runs the plan observer before settling and records the code its close rejection names", async () => {
    const settledBeforeObserver: number[] = [];
    const recorded: { outcomes?: ProviderAttemptOutcome[] } = {};
    // A code no forwarder writes for a body: the recorded code can only come from the observer.
    const run = forward("grok.images_generations", () => Response.json({ data: [] }), {
      observer: {
        onChunk: () => undefined,
        beforeClose: async () => { throw new ProxyUpstreamError(502, "binding failed", "video_job_binding_failed", 200); },
        onDone: async () => { settledBeforeObserver.push(recorded.outcomes?.length ?? -1); }
      }
    });
    recorded.outcomes = run.outcomes;
    await expect((await run.pending).text()).rejects.toThrow("binding failed");
    const outcomes = await run.settled();
    expect(settledBeforeObserver).toEqual([0]);
    expect(outcomes).toEqual([expect.objectContaining({
      requestStatus: "error", upstreamStatus: 200, errorCode: "video_job_binding_failed"
    })]);
  });

  it("records an observer's uncoded close failure as a failed body, never as success", async () => {
    const run = forward("grok.images_generations", () => Response.json({ data: [] }), {
      observer: { onChunk: () => undefined, beforeClose: async () => { throw new Error("unexpected"); }, onDone: async () => undefined }
    });
    await expect((await run.pending).text()).rejects.toThrow("unexpected");
    expect(await run.settled()).toEqual([expect.objectContaining({
      requestStatus: "error", upstreamStatus: 200, errorCode: "provider_response_read_failed"
    })]);
  });

  it("adds executor facts to the recorded observation without changing the outcome", async () => {
    const run = forward("codex.responses", () => new Response(SSE, { headers: { "Content-Type": "text/event-stream" } }), {
      annotate: (observation) => ({ ...observation, requested_model: "model-fixture" })
    });
    await (await run.pending).text();
    expect(await run.settled()).toEqual([expect.objectContaining({
      requestStatus: "ok", observation: expect.objectContaining({ requested_model: "model-fixture" })
    })]);
  });
});
