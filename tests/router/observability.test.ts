import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../../src/errors";
import type { ExecutionDependencies } from "../../src/types";
import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json";

const mocks = vi.hoisted(() => ({
  commitProviderAttemptAccounting: vi.fn(async () => undefined),
  claimCodexModelProbe: vi.fn(async (): Promise<{ probeId: string | null; retryAt: number | null }> => ({
    probeId: null, retryAt: null
  })),
  authenticateEndUser: vi.fn(async () => ({
    user: { id: "user_observation" },
    apiKey: { id: "key_observation" }
  })),
  getCodexAuth: vi.fn(async () => ({
    id: "shared_default",
    kind: "shared",
    status: "active"
  }))
}));

vi.mock("../../src/auth/bindings", () => ({
  getApiKeySurfaceCredential: vi.fn(async () => ({
    api_key_id: "key_observation",
    surface_grant: "surface:codex:production",
    codex_auth_id: "shared_default",
    subscription_account_id: null
  })),
  credentialAccountId: vi.fn(() => "shared_default")
}));

vi.mock("../../src/auth/authenticate", () => ({
  authenticateEndUser: mocks.authenticateEndUser
}));

vi.mock("../../src/usage/accounting", () => ({
  commitProviderAttemptAccounting: mocks.commitProviderAttemptAccounting
}));

vi.mock("../../src/codex/credential-store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/codex/credential-store")>(),
  getCodexAuth: mocks.getCodexAuth
}));

import { handleRequest } from "../../src/router";

describe("router transport observability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("emits one metadata-only observed outcome without duplicating accounting", async () => {
    const prompt = "private-prompt-value";
    const output = "private-output-value";
    const apiKey = "private-api-key";
    const prohibitedValues = [
      "private-client-metadata",
      "private-bearer-token",
      "private-refresh-token",
      "private-id-token",
      "private-cookie",
      "private-forwarded-identity",
      "private-admin-secret",
      "private-egress-secret",
      "forged-client-transport-trace",
      "forged-backend-transport-trace"
    ];
    const chunks = [
      `event: response.created\ndata: {"type":"response.created"}\n\n`,
      `event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"${output}"}\n\n`,
      `event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_observation","model":"gpt-5.4","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5}}}\n\n`
    ];
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    const arrival = Date.parse("2026-07-12T00:00:00.000Z");
    let now = arrival;
    let forwardedTraceId: string | null = null;
    const env = environment(async (_input, init) => {
      const forwardedHeaders = new Headers(init?.headers);
      forwardedTraceId = forwardedHeaders.get("x-mini-transport-trace-id");
      expect(recordedEvents(logSpy.mock.calls, "codex_responses_upstream_dispatch")).toEqual([{
        event: "codex_responses_upstream_dispatch",
        transport_trace_id: forwardedTraceId,
        ingress_at_ms: arrival
      }]);
      expect(forwardedHeaders.get("x-mini-header-manifest")).not.toContain("x-mini-transport-trace-id");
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
          "X-Mini-Transport-Trace-Id": prohibitedValues[9]
        }
      });
    }, prohibitedValues);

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
          "X-Mini-Transport-Trace-Id": prohibitedValues[8]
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
      }), env, { waitUntil: (promise) => waits.push(promise) }, { ...dependencies(env), now: () => new Date(now) });

      expect(response.status).toBe(200);
      expect(response.headers.get("X-Mini-Transport-Trace-Id")).toBeNull();
      now += 60_000;
      expect(mocks.commitProviderAttemptAccounting).not.toHaveBeenCalled();
      await expect(response.text()).resolves.toBe(chunks.join(""));
      await flushWaits(waits);

      expect(mocks.commitProviderAttemptAccounting).toHaveBeenCalledTimes(1);
      expect(recordedEvents(logSpy.mock.calls, "codex_responses_ingress")).toEqual([{
        event: "codex_responses_ingress",
        transport_trace_id: forwardedTraceId,
        ingress_at_ms: arrival
      }]);
      const outcome = onlyWorkerOutcome(logSpy.mock.calls);
      expect(outcome).toMatchObject({
        event: "worker_request_outcome",
        schema_version: 1,
        ingress_at_ms: arrival,
        request_id: "caller-controlled-request-id",
        user_id: "user_observation",
        key_id: "key_observation",
        route: "/backend-api/codex/responses",
        codex_auth_id: "shared_default",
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
      expect(forwardedTraceId).not.toBe(prohibitedValues[8]);
      expect(outcome.transport_trace_id).toBe(forwardedTraceId);
      expect(Object.keys(outcome).sort()).toEqual([
        ...egressProtocol.transportTrace.eventFields.workerOutcome, "ingress_at_ms", "upstream_error"
      ].sort());
      const rendered = JSON.stringify(outcome);
      expect(rendered).not.toContain(prompt);
      expect(rendered).not.toContain(output);
      expect(rendered).not.toContain(apiKey);
      for (const prohibited of prohibitedValues) {
        expect(rendered).not.toContain(prohibited);
      }
      expect(mocks.getCodexAuth).toHaveBeenCalledWith(env, "shared_default");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("includes the actual upstream status in the single error outcome", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    const env = environment(async () => new Response(JSON.stringify({
      error: { message: "unavailable", type: "upstream_error", code: "unavailable" }
    }), { status: 503, headers: { "Content-Type": "application/json" } }));
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { Authorization: "Bearer local-key", "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.4", input: "hello", stream: true })
      }), env, { waitUntil: (promise) => waits.push(promise) }, dependencies(env));
      await response.text();
      await flushWaits(waits);

      expect(response.status).toBe(503);
      expect(mocks.commitProviderAttemptAccounting).toHaveBeenCalledTimes(1);
      const outcome = onlyWorkerOutcome(logSpy.mock.calls);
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
        headers: { "retry-after": "Sun, 12 Jul 2026 00:05:00 GMT" }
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
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    const body = `event: ${terminal}\ndata: ${JSON.stringify(event)}\n\n`;
    const requestBody = JSON.stringify({ model: "gpt-6.2-sol", input: "private-request-input", stream: true });
    const env = environment(async (_input, init) => {
      await expect(new Response(init?.body).text()).resolves.toBe(requestBody);
      const headers = new Headers({ "Content-Type": "text/event-stream" });
      if (httpRetryAfter) headers.set("Retry-After", httpRetryAfter);
      return new Response(body, { headers });
    });
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/backend-api/codex/responses", {
        method: "POST",
        headers: { Authorization: "Bearer local-key", "Content-Type": "application/json", Accept: "text/event-stream" },
        body: requestBody
      }), env, { waitUntil: (promise) => waits.push(promise) }, dependencies(env));

      expect(response.status).toBe(200);
      await expect(response.text()).resolves.toBe(body);
      await flushWaits(waits);

      const outcome = onlyWorkerOutcome(logSpy.mock.calls);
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
    const privateError = "private-database-error-detail";
    mocks.commitProviderAttemptAccounting.mockRejectedValueOnce(new Error(privateError));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    const body = "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_accounting\",\"model\":\"gpt-5.4\",\"usage\":{\"input_tokens\":2,\"output_tokens\":3,\"total_tokens\":5}}}\n\n";
    const env = environment(async () => new Response(body, {
      headers: { "Content-Type": "text/event-stream" }
    }));
    try {
      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { Authorization: "Bearer local-key", "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-5.4", input: "hello", stream: true })
      }), env, { waitUntil: (promise) => waits.push(promise) }, dependencies(env));

      await expect(response.text()).resolves.toBe(body);
      await flushWaits(waits);
      expect(mocks.commitProviderAttemptAccounting).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const outcome = onlyWorkerOutcome(logSpy.mock.calls);
      expect(outcome).toMatchObject({
        observation_status: "error",
        observation_error_code: "request_accounting_failed",
        observation_stage: "request_accounting",
        usage_captured: true,
        terminal_event: "response.completed"
      });
      expect(JSON.stringify(outcome)).not.toContain(privateError);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(privateError);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("counts local denials in the same ingress cohort as completed and failed dispatches", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const waits: Promise<unknown>[] = [];
    const tracesAtEgress: string[] = [];
    const env = environment(async (_input, init) => {
      tracesAtEgress.push(new Headers(init?.headers).get("x-mini-transport-trace-id")!);
      if (tracesAtEgress.length === 2) throw new Error("Synthetic egress transport failure");
      return new Response('data: {"type":"response.completed","response":{"status":"completed"}}\n\n', {
        headers: { "Content-Type": "text/event-stream" }
      });
    });
    const deps = dependencies(env);
    const ctx = { waitUntil: (promise: Promise<unknown>) => waits.push(promise) };
    const body = JSON.stringify({ model: "gpt-6.2-sol" });
    const send = (path: string) => handleRequest(new Request(`https://api.trustedtunnel.app${path}`, {
      method: "POST",
      headers: {
        Authorization: "Bearer synthetic",
        "Content-Type": "application/json",
        "Content-Length": String(body.length),
        "X-Client-Request-Id": "one-client-id-reused-for-all-attempts"
      },
      body
    }), env, ctx, deps);

    try {
      const completed = await send("/v1/responses");
      expect(completed.status).toBe(200);
      await completed.text();

      mocks.authenticateEndUser.mockRejectedValueOnce(new HttpError(401, "Invalid API key", "authentication_error", "invalid_api_key"));
      const unauthorized = await send("/backend-api/codex/responses");
      expect(unauthorized.status).toBe(401);

      mocks.claimCodexModelProbe.mockResolvedValueOnce({ probeId: null, retryAt: deps.now().getTime() + 1000 });
      const cooling = await send("/backend-api/codex/responses");
      expect(cooling.status).toBe(503);
      await expect(cooling.json()).resolves.toMatchObject({ error: { code: "codex_model_cooling_down" } });

      const transportFailure = await send("/v1/responses");
      expect(transportFailure.status).toBe(502);

      const policyBlocked = await send("/v1/responses?api_key=synthetic-query-value");
      expect(policyBlocked.status).toBe(400);
      await expect(policyBlocked.json()).resolves.toMatchObject({ error: { code: "query_credential_not_allowed" } });
      await flushWaits(waits);

      const unrelated = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "GET", headers: { Authorization: "Bearer synthetic", Upgrade: "websocket" }
      }), env, ctx, deps);
      expect(unrelated.status).toBe(426);
      expect((await send("/v1/responses/compact")).status).toBe(404);

      const ingress = recordedEvents(logSpy.mock.calls, "codex_responses_ingress");
      const dispatch = recordedEvents(logSpy.mock.calls, "codex_responses_upstream_dispatch");
      const localRejections = recordedEvents(logSpy.mock.calls, "codex_responses_local_rejection");
      const terminal = recordedEvents(logSpy.mock.calls, "worker_request_outcome");
      expect(ingress).toHaveLength(5);
      const arrivals = ingress.map((row) => row.transport_trace_id);
      expect(new Set(arrivals).size).toBe(5);
      expect(dispatch.map((row) => row.transport_trace_id)).toEqual(tracesAtEgress);
      expect(tracesAtEgress).toEqual([arrivals[0], arrivals[3]]);
      expect(localRejections).toEqual([{
        event: "codex_responses_local_rejection",
        transport_trace_id: arrivals[1],
        ingress_at_ms: ingress[1]!.ingress_at_ms,
        http_status: 401
      }, {
        event: "codex_responses_local_rejection",
        transport_trace_id: arrivals[2],
        ingress_at_ms: ingress[2]!.ingress_at_ms,
        http_status: 503
      }, {
        event: "codex_responses_local_rejection",
        transport_trace_id: arrivals[4],
        ingress_at_ms: ingress[4]!.ingress_at_ms,
        http_status: 400
      }]);
      expect(terminal.map((row) => row.transport_trace_id)).toEqual(tracesAtEgress);
      const confirmed = terminal.filter((row) => row.terminal_event === "response.completed");
      expect(confirmed.map((row) => row.transport_trace_id)).toEqual([arrivals[0]]);
      expect(confirmed.length / ingress.length).toBe(0.2);
      expect(mocks.commitProviderAttemptAccounting).toHaveBeenCalledTimes(2);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("authenticates Responses WebSocket upgrades before returning typed 426 without upstream work", async () => {
    const fetchMock = vi.fn();
    const env = environment(fetchMock);
    const ctx = { waitUntil: vi.fn() };
    const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "GET",
      headers: { Authorization: "Bearer local-key", Upgrade: "websocket", Connection: "Upgrade" }
    }), env, ctx, dependencies(env));

    expect(response.status).toBe(426);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "responses_websocket_not_supported" }
    });
    expect(response.headers.get("Upgrade")).toBe("websocket");
    expect(mocks.authenticateEndUser).toHaveBeenCalledWith(expect.any(Request), env, ctx, {
      requiredSurfaceGrant: "surface:codex:production"
    }, expect.any(Date));
    expect(mocks.getCodexAuth).not.toHaveBeenCalled();
    expect(mocks.commitProviderAttemptAccounting).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not disclose WebSocket transport support before authentication", async () => {
    mocks.authenticateEndUser.mockRejectedValueOnce(new HttpError(401, "Invalid API key", "authentication_error", "invalid_api_key"));
    const fetchMock = vi.fn();
    const env = environment(fetchMock);
    const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "GET",
      headers: { Authorization: "Bearer invalid", Upgrade: "websocket" }
    }), env, { waitUntil: vi.fn() }, dependencies(env));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_api_key" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps an ordinary Responses GET as not found", async () => {
    const env = environment(vi.fn());
    const response = await handleRequest(
      new Request("https://api.trustedtunnel.app/v1/responses", { method: "GET" }),
      env,
      { waitUntil: vi.fn() },
      dependencies(env)
    );
    expect([404, 405]).toContain(response.status);
  });
});

function recordedEvents(calls: readonly unknown[][], event: string): Record<string, unknown>[] {
  return calls.map(([value]) => JSON.parse(String(value)) as Record<string, unknown>)
    .filter((row) => row.event === event);
}

function onlyWorkerOutcome(calls: readonly unknown[][]): Record<string, unknown> {
  const rows = recordedEvents(calls, "worker_request_outcome");
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function flushWaits(waits: Promise<unknown>[]): Promise<void> {
  let completed = 0;
  while (completed < waits.length) {
    const pending = waits.slice(completed);
    completed = waits.length;
    await Promise.all(pending);
  }
}

function environment(fetchImpl: typeof fetch, prohibitedValues: string[] = []): Env {
  return {
    DB: {
      prepare: (sql: string) => ({
        sql,
        bind() { return this; },
        async first() {
          if (sql.includes("upstream_identity_version")) return { version: "1.2.3" };
          if (sql.includes("monthly_allowance")) return { monthly_allowance: 1000000 };
          return null;
        }
      }),
      async batch(statements: Array<{ sql?: string }>) {
        if (statements.some((statement) => statement.sql?.includes("user_surface_credit_usage"))) {
          return statements.map(() => ({ success: true, results: [], meta: { changes: 1 } }));
        }
        return [
          { success: true, results: [], meta: { changes: 0 } },
          { success: true, results: [], meta: { changes: 0 } }
        ];
      }
    } as unknown as D1Database,
    TOKEN_AUTHORITY: {
      idFromName: () => ({}) as DurableObjectId,
      get: () => ({
        claimCodexModelProbe: mocks.claimCodexModelProbe,
        recordCodexModelOverload: async () => undefined,
        getFreshAccessToken: async () => ({
          ok: true as const,
          value: {
            access_token: prohibitedValues[1] ?? "upstream-secret",
            account_id: "account"
          }
        })
      })
    } as unknown as Env["TOKEN_AUTHORITY"],
    TOKEN_ENCRYPTION_KEY_V1: "encryption-secret",
    API_KEY_HASH_PEPPER: "pepper-secret",
    ADMIN_SECRET: prohibitedValues[6] ?? "admin-secret",
    CODEX_EGRESS_SECRET: prohibitedValues[7] ?? "egress-secret",
    CODEX_OAUTH_TOKEN_URL: "https://auth.example.test",
    CODEX_CLIENT_ID: "client",
    REQUEST_AUDIT_RETENTION_DAYS: "30",
    // Codex egress leaves only through the VPC binding; the same upstream double stands in.
    CODEX_EGRESS: { fetch: fetchImpl },
    _fetch: fetchImpl
  } as unknown as Env & { _fetch: typeof fetch };
}

function dependencies(env: Env): ExecutionDependencies {
  return {
    fetch: (env as Env & { _fetch: typeof fetch })._fetch,
    now: () => new Date("2026-07-12T00:00:00.000Z")
  };
}
