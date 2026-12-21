import { describe, expect, it, vi } from "vitest";
import { TRANSPORT_TRACE_HEADER } from "../../src/egress/fetch";
import { handleRequest } from "../../src/router";
import { createKey, createUser, importSharedCredential, makeFixture, type Fixture } from "../router/fixture";

describe("router transport observability", () => {
  it("emits one metadata-only observed outcome without duplicating accounting", async () => {
    const prompt = "private-prompt-value";
    const output = "private-output-value";
    const prohibitedValues = [
      "private-client-metadata",
      "private-bearer-token",
      "private-refresh-token",
      "private-id-token",
      "private-cookie",
      "private-forwarded-identity",
      "forged-client-transport-trace",
      "forged-backend-transport-trace"
    ];
    const chunks = [
      `event: response.created\ndata: {"type":"response.created"}\n\n`,
      `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"${output}"}\n\n`,
      `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_observation","model":"gpt-5.4","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}\n\n`
    ];
    let forwardedTraceId: unknown = null;
    let logSpy: ReturnType<typeof spyOnLog> | undefined;
    const { fixture, apiKey, userId, keyId } = await codexFixture(async () => {
      // The dispatch is recorded before its upstream request starts.
      forwardedTraceId = dispatchedTrace(logSpy!.mock.calls);
      expect(recordedEvents(logSpy!.mock.calls, "plan_upstream_dispatch")).toEqual([{
        event: "plan_upstream_dispatch",
        transport_trace_id: forwardedTraceId,
        plan_id: "codex.responses",
        ingress_at_ms: arrival
      }]);
      return new Response(new ReadableStream({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(new TextEncoder().encode(chunk));
          }
          controller.close();
        }
      }), {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream",
          [TRANSPORT_TRACE_HEADER]: prohibitedValues[7]
        }
      });
    });
    const arrival = fixture.deps.now().getTime();
    let now = arrival;
    fixture.deps.now = () => new Date(now);
    logSpy = spyOnLog();

    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Cookie: prohibitedValues[4],
          Forwarded: `for=${prohibitedValues[5]}`,
          "X-Test-Bearer": prohibitedValues[1],
          "X-Test-Refresh": prohibitedValues[2],
          "X-Test-Id-Token": prohibitedValues[3],
          "X-Client-Request-Id": "caller-controlled-request-id",
          [TRANSPORT_TRACE_HEADER]: prohibitedValues[6]
        },
        body: JSON.stringify({
          model: "gpt-5.4",
          input: prompt,
          stream: true,
          client_metadata: {
            "x-codex-turn-metadata": JSON.stringify({
              user_id: "attacker-user",
              key_id: "attacker-key",
              private: prohibitedValues[0]
            })
          }
        })
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(200);
      expect(response.headers.get(TRANSPORT_TRACE_HEADER)).toBeNull();
      now += 60_000;
      expect(fixture.db.audit).toHaveLength(0);
      await expect(response.text()).resolves.toBe(chunks.join(""));
      await fixture.ctx.flush();

      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0]).toMatchObject({
        user_id: userId,
        key_id: keyId,
        input_tokens: 2,
        output_tokens: 3,
        total_tokens: 5
      });
      expect([...fixture.db.usageDaily.values()]).toEqual([
        expect.objectContaining({ user_id: userId, response_model: "gpt-5.4", requests: 1, total_tokens: 5 })
      ]);
      expect(recordedEvents(logSpy.mock.calls, "plan_ingress")).toEqual([{
        event: "plan_ingress",
        transport_trace_id: forwardedTraceId,
        plan_id: "codex.responses",
        ingress_at_ms: arrival
      }]);
      const outcome = onlyAttemptOutcome(logSpy.mock.calls);
      expect(outcome).toMatchObject({
        event: "provider_attempt_outcome",
        schema_version: 2,
        ingress_at_ms: arrival,
        request_id: "caller-controlled-request-id",
        user_id: userId,
        key_id: keyId,
        plan_id: "codex.responses",
        credential_id: "shared_default",
        accounting_committed: true,
        upstream_status: 200,
        terminal_event: "response.completed",
        upstream_error: null,
        usage_captured: true,
        stream_chunks: 3,
        client_aborted: false,
        transport: "http_sse",
        observation_status: "ok",
        observation_error_code: null,
        observation_stage: "response_body"
      });
      expect(forwardedTraceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(forwardedTraceId).not.toBe(prohibitedValues[6]);
      expect(outcome.transport_trace_id).toBe(forwardedTraceId);
      // The metadata-only schema: identifiers, outcome, timing and observation, never content.
      expect(Object.keys(outcome).sort()).toEqual([
        "event", "schema_version", "transport_trace_id", "request_id", "plan_id", "user_id", "key_id",
        "credential_id", "egress", "status", "upstream_status", "error_code", "accounting_committed",
        "session_id", "thread_id", "ingress_at_ms", "latency_ms", "auth_ms", "credential_slot_ms",
        "credit_admission_ms", "request_to_admission_ms", "usage_captured", "upstream_headers_ms",
        "first_sse_chunk_ms", "first_sse_event_ms", "stream_duration_ms", "stream_bytes", "stream_chunks",
        "terminal_event", "client_aborted", "transport", "observation_status", "observation_error_code",
        "observation_stage", "content_encoding", "upstream_error", "requested_model"
      ].sort());
      const rendered = JSON.stringify(outcome);
      expect(rendered).not.toContain(prompt);
      expect(rendered).not.toContain(output);
      expect(rendered).not.toContain(apiKey);
      for (const prohibited of [
        ...prohibitedValues,
        fixture.env.ADMIN_SECRET,
        fixture.env.EGRESS_PROXY_SECRET,
        fixture.tokenAuthority.savedToken!.access_token
      ]) {
        expect(rendered).not.toContain(prohibited);
      }
    } finally {
      logSpy.mockRestore();
    }
  });

  it("includes the actual upstream status in the single error outcome", async () => {
    const { fixture, apiKey } = await codexFixture(async () => new Response(JSON.stringify({
      error: { message: "unavailable", type: "upstream_error", code: "unavailable" }
    }), { status: 503, headers: { "Content-Type": "application/json" } }));
    const logSpy = spyOnLog();
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.4", input: "hello", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      await response.text();
      await fixture.ctx.flush();

      expect(response.status).toBe(503);
      expect(fixture.db.audit).toEqual([expect.objectContaining({ status: "error", upstream_status: 503 })]);
      const outcome = onlyAttemptOutcome(logSpy.mock.calls);
      expect(outcome).toMatchObject({
        status: "error",
        upstream_status: 503,
        error_code: null,
        transport: "http_json",
        observation_status: "ok",
        observation_error_code: null,
        observation_stage: "response_body",
        terminal_event: "error",
        upstream_error: { code: "other", type: "upstream_error", retry_after_ms: null },
        usage_captured: false
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it.each([
    {
      name: "a nested error event",
      terminal: "error",
      event: { type: "error", error: { code: "server_is_overloaded", type: "service_unavailable_error", message: "private-upstream-message" } },
      expected: { code: "server_is_overloaded", type: "service_unavailable_error", retry_after_ms: null }
    },
    {
      name: "a failed response with server retry advice",
      terminal: "response.failed",
      event: {
        type: "response.failed",
        response: {
          error: {
            code: "policy_capacity_unavailable",
            type: "private-upstream-type",
            message: "private-upstream-message",
            headers: { "Retry-After": "329", "X-Diagnostic": "private-upstream-header" }
          }
        }
      },
      expected: { code: "policy_capacity_unavailable", type: "other", retry_after_ms: 329000 }
    },
    {
      name: "a flat rate limit event with an HTTP date",
      terminal: "error",
      event: {
        type: "error",
        code: "rate_limit_exceeded",
        message: "private-upstream-message",
        headers: { "retry-after": "Wed, 24 Jun 2026 00:05:00 GMT" }
      },
      expected: { code: "rate_limit_exceeded", type: null, retry_after_ms: 300000 }
    },
    {
      name: "an overload that uses the actual HTTP Retry-After header",
      terminal: "error",
      event: { type: "error", code: "server_is_overloaded" },
      httpRetryAfter: "321",
      expected: { code: "server_is_overloaded", type: null, retry_after_ms: 321000 }
    },
    {
      name: "a flat error event with unrecognized metadata",
      terminal: "error",
      event: { type: "error", code: "private-upstream-code", message: "private-upstream-message", headers: { "retry-after": "private-upstream-header" } },
      expected: { code: "other", type: null, retry_after_ms: null }
    }
  ])("records only safe upstream diagnostics for $name", async ({ terminal, event, expected, httpRetryAfter }) => {
    const body = `event: ${terminal}\ndata: ${JSON.stringify(event)}\n\n`;
    const requestBody = JSON.stringify({ model: "gpt-6.2-sol", input: "private-request-input", stream: true });
    const { fixture, apiKey } = await codexFixture(async (_input, init) => {
      await expect(new Response(init?.body).text()).resolves.toBe(requestBody);
      const headers = new Headers({ "Content-Type": "text/event-stream" });
      if (httpRetryAfter) headers.set("Retry-After", httpRetryAfter);
      return new Response(body, { headers });
    });
    const logSpy = spyOnLog();
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/backend-api/codex/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: requestBody
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toBe(body);
      await fixture.ctx.flush();

      const outcome = onlyAttemptOutcome(logSpy.mock.calls);
      const rendered = JSON.stringify(outcome);
      expect(outcome).toMatchObject({
        terminal_event: terminal,
        upstream_status: 200,
        requested_model: "gpt-6.2-sol",
        observation_status: "ok",
        observation_error_code: null
      });
      expect(outcome.upstream_error).toEqual(expected);
      expect(rendered).not.toContain("private-upstream-");
      expect(rendered).not.toContain("private-request-input");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("records Provider Attempt accounting failure once without changing the client response", async () => {
    const body = "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_accounting\",\"model\":\"gpt-5.4\",\"usage\":{\"input_tokens\":2,\"output_tokens\":3,\"total_tokens\":5}}}\n\n";
    const { fixture, apiKey } = await codexFixture(async () => new Response(body, {
      headers: { "Content-Type": "text/event-stream" }
    }));
    fixture.db.failWrites("INSERT", "request_audit");
    const logSpy = spyOnLog();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.4", input: "hello", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);

      await expect(response.text()).resolves.toBe(body);
      await fixture.ctx.flush();
      expect(fixture.db.audit).toHaveLength(0);
      expect(fixture.db.usageDaily.size).toBe(0);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const outcome = onlyAttemptOutcome(logSpy.mock.calls);
      expect(outcome).toMatchObject({
        accounting_committed: false,
        observation_status: "ok",
        usage_captured: true,
        terminal_event: "response.completed"
      });
      expect(JSON.stringify(outcome)).not.toContain("injected database failure");
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("injected database failure");
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("counts local denials in the same ingress cohort as completed and failed dispatches", async () => {
    const tracesAtUpstream: unknown[] = [];
    let logSpy: ReturnType<typeof spyOnLog> | undefined;
    const { fixture, apiKey } = await codexFixture(async () => {
      tracesAtUpstream.push(dispatchedTrace(logSpy!.mock.calls));
      if (tracesAtUpstream.length === 2) throw new Error("Synthetic upstream transport failure");
      return new Response('data: {"type":"response.completed","response":{"status":"completed"}}\n\n', {
        headers: { "Content-Type": "text/event-stream" }
      });
    });
    logSpy = spyOnLog();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const body = JSON.stringify({ model: "gpt-6.2-sol" });
    const send = (path: string, key = apiKey) => handleRequest(new Request(`https://api.trustedtunnel.app${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Content-Length": String(body.length),
        "X-Client-Request-Id": "one-client-id-reused-for-all-attempts"
      },
      body
    }), fixture.env, fixture.ctx, fixture.deps);

    try {
      const completed = await send("/v1/responses");
      expect(completed.status).toBe(200);
      await completed.text();

      const unauthorized = await send("/backend-api/codex/responses", "cfwd_unknown_synthetic_key");
      expect(unauthorized.status).toBe(401);

      const transportFailure = await send("/v1/responses");
      expect(transportFailure.status).toBe(502);

      const policyBlocked = await send("/v1/responses?api_key=synthetic-query-value");
      expect(policyBlocked.status).toBe(400);
      await expect(policyBlocked.json()).resolves.toMatchObject({ error: { code: "query_credential_not_allowed" } });
      await fixture.ctx.flush();

      const unrelated = await handleRequest(new Request("https://api.trustedtunnel.app/v1/models", {
        method: "GET", headers: { Authorization: `Bearer ${apiKey}`, Upgrade: "websocket" }
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(unrelated.status).toBe(405);
      expect((await send("/v1/responses/compact")).status).toBe(404);

      // Every plan has its own cohort; this one is the Responses plan's.
      const responses = (event: string) => recordedEvents(logSpy!.mock.calls, event)
        .filter((row) => row.plan_id === "codex.responses");
      const ingress = responses("plan_ingress");
      const dispatch = responses("plan_upstream_dispatch");
      const localRejections = responses("plan_local_rejection");
      const terminal = responses("provider_attempt_outcome");
      expect(ingress).toHaveLength(4);
      const arrivals = ingress.map((row) => row.transport_trace_id);
      expect(new Set(arrivals).size).toBe(4);
      expect(dispatch.map((row) => row.transport_trace_id)).toEqual(tracesAtUpstream);
      expect(tracesAtUpstream).toEqual([arrivals[0], arrivals[2]]);
      expect(localRejections).toEqual([{
        event: "plan_local_rejection",
        transport_trace_id: arrivals[1],
        plan_id: "codex.responses",
        ingress_at_ms: ingress[1]!.ingress_at_ms,
        http_status: 401
      }, {
        event: "plan_local_rejection",
        transport_trace_id: arrivals[3],
        plan_id: "codex.responses",
        ingress_at_ms: ingress[3]!.ingress_at_ms,
        http_status: 400
      }]);
      expect(terminal.map((row) => row.transport_trace_id)).toEqual(tracesAtUpstream);
      const confirmed = terminal.filter((row) => row.terminal_event === "response.completed");
      expect(confirmed.map((row) => row.transport_trace_id)).toEqual([arrivals[0]]);
      expect(confirmed.length / ingress.length).toBe(0.25);
      expect(fixture.db.audit).toHaveLength(2);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("names no plan for a request that matches none on its host", async () => {
    const upstream = vi.fn<typeof fetch>();
    const { fixture, apiKey } = await codexFixture(upstream);
    const logSpy = spyOnLog();
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/synthetic-unplanned", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` }
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(404);
      expect(recordedEvents(logSpy.mock.calls, "route_policy_rejection"))
        .toEqual([expect.objectContaining({ plan_id: null })]);
      expect(recordedEvents(logSpy.mock.calls, "plan_ingress")).toEqual([]);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it("authenticates Responses WebSocket upgrades for the Codex surface and preserves upstream rejection", async () => {
    const upstream = vi.fn(async () => new Response(null, { status: 403 }));
    const { fixture, apiKey } = await codexFixture(upstream);
    const upgrade = (key: string) => handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Upgrade: "websocket", Connection: "Upgrade" }
    }), fixture.env, fixture.ctx, fixture.deps);

    const user = await createUser(fixture, "grok-only@example.com");
    const grokOnly = await createKey(fixture, user.user.id, ["surface:grok"]);
    const denied = await upgrade(grokOnly.api_key);
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({ error: { code: "scope_denied" } });
    expect(upstream).not.toHaveBeenCalled();

    const response = await upgrade(apiKey);
    expect(response.status).toBe(403);
    expect(upstream).toHaveBeenCalledWith("https://chatgpt.com/backend-api/codex/responses", expect.objectContaining({ redirect: "manual" }));
  });

  it("does not disclose WebSocket transport support before authentication", async () => {
    const upstream = vi.fn<typeof fetch>();
    const { fixture } = await codexFixture(upstream);
    const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "GET",
      headers: { Authorization: "Bearer cfwd_unknown_synthetic_key", Upgrade: "websocket" }
    }), fixture.env, fixture.ctx, fixture.deps);

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_api_key" } });
    expect(upstream).not.toHaveBeenCalled();
  });
});

/** A Codex key on the shared credential, with every upstream request answered by `upstream`. */
async function codexFixture(upstream: typeof fetch): Promise<{ fixture: Fixture; apiKey: string; userId: string; keyId: string }> {
  const fixture = makeFixture();
  const user = await createUser(fixture, "observer@example.com");
  const key = await createKey(fixture, user.user.id, ["surface:codex"]);
  await importSharedCredential(fixture);
  fixture.deps.fetch = upstream;
  return { fixture, apiKey: key.api_key, userId: user.user.id, keyId: key.key.id };
}

function spyOnLog() {
  return vi.spyOn(console, "log").mockImplementation(() => undefined);
}

function recordedEvents(calls: readonly unknown[][], event: string): Record<string, unknown>[] {
  return calls.map(([value]) => JSON.parse(String(value)) as Record<string, unknown>)
    .filter((row) => row.event === event);
}

/** The trace of the most recent upstream dispatch, which is recorded before its request starts. */
function dispatchedTrace(calls: readonly unknown[][]): unknown {
  return recordedEvents(calls, "plan_upstream_dispatch").at(-1)?.transport_trace_id;
}

function onlyAttemptOutcome(calls: readonly unknown[][]): Record<string, unknown> {
  const rows = recordedEvents(calls, "provider_attempt_outcome");
  expect(rows).toHaveLength(1);
  return rows[0]!;
}
