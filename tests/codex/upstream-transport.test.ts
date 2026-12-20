import { describe, expect, it, vi } from "vitest";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { fetchCodexAccountResource } from "../../src/codex/account";
import { codexCredentials } from "../../src/codex/execute";
import { diagnoseMissingContentType } from "../../src/codex/response-prefix-diagnostic";
import { attemptedFailure, forwardTransparentProxy } from "../../src/proxy/adapter";
import { egressFetch } from "../../src/egress/fetch";
import { MAX_RESPONSE_OBSERVATION_LAG_BYTES, type TransportObservation } from "../../src/proxy/observation";
import type { UpstreamClientIdentity } from "../../src/plans/execution-plans";
import type { AppDependencies, RequestContext } from "../../src/types";
import type { CapturedResponseUsage } from "../../src/usage/types";
import type { FreshAccessToken } from "../../src/auth/token-records";
import egressProtocol from "../../deploy/egress-proxy/egress-protocol.json";
import { REASONING_SUMMARY_SSE } from "../fixtures/codex-protocol";
import { TEST_CODEX_USER_AGENT } from "../support/identity-version";

// The Models and Responses plans reach ChatGPT through the egress proxy and the one shared
// forwarder, configured as the Codex executor configures it: Models settles at its response
// headers, Responses when its observed body ends.
const MODELS = "/backend-api/codex/models";
const RESPONSES = "/backend-api/codex/responses";
const noDirectFetch: typeof fetch = async () => { throw new Error("ChatGPT HTTP must leave through the egress proxy"); };

/** What the forwarder reports once for an attempt: at headers, at body end, or as an attempted failure. */
interface Terminal {
  upstreamStatus: number | null;
  errorCode: string | null;
  usage: CapturedResponseUsage | null;
  observation?: TransportObservation;
}

interface CodexForwardOptions {
  upstreamClientIdentity?: UpstreamClientIdentity;
  fallbackIdentityVersion?: string | null;
  onTerminal?: (outcome: Terminal) => void;
  waitUntil?: (promise: Promise<void>) => void;
}

async function forwardCodex(
  request: Request,
  deps: AppDependencies,
  path: string,
  token: FreshAccessToken,
  body: ReadableStream<Uint8Array> | null,
  observed: boolean,
  options: CodexForwardOptions = {}
): Promise<Response> {
  const report = options.onTerminal ?? (() => undefined);
  const credentials = codexCredentials(token, options.upstreamClientIdentity ?? "none", options.fallbackIdentityVersion ?? null);
  try {
    return await forwardTransparentProxy(request, deps, new URL(path, "https://chatgpt.com"), credentials, body, {
      encodeBody: "manual",
      ...(observed ? {
        observeUsage: true,
        responseDiagnostic: diagnoseMissingContentType,
        waitUntil: options.waitUntil,
        onResponseBodyDone: ({ upstreamStatus, usage, observation }) =>
          report({ upstreamStatus, errorCode: null, usage, observation })
      } : {
        onResponseHeaders: (upstreamStatus, observation) =>
          report({ upstreamStatus, errorCode: null, usage: null, observation })
      })
    });
  } catch (error) {
    const failure = attemptedFailure(error);
    if (failure) {
      report({ upstreamStatus: failure.upstreamStatus, errorCode: failure.errorCode, usage: null, observation: failure.observation });
    }
    throw error;
  }
}

const forwardModels = async (request: Request, env: Env, token: FreshAccessToken, options?: CodexForwardOptions) =>
  forwardCodex(request, { ...deps(), fetch: egressFetch(env, noDirectFetch) }, MODELS, token, request.body, false, options);
const forwardResponses = async (
  request: Request, env: Env, deps: AppDependencies, _context: RequestContext,
  token: FreshAccessToken, body: ReadableStream<Uint8Array> | null, options?: CodexForwardOptions
) => forwardCodex(request, { ...deps, fetch: egressFetch(env, deps.fetch) }, RESPONSES, token, body, true, options);

const completedSse = "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\",\"object\":\"response\"}}\n\n";

function collectTerminal(
  captured?: CapturedResponseUsage[],
  observations?: Array<Record<string, unknown>>
): (outcome: Terminal) => void {
  return ({ usage, observation }) => {
    if (usage) {
      captured?.push(usage);
    }
    observations?.push(observation as unknown as Record<string, unknown>);
  };
}

describe("Codex upstream transport", () => {
  it("projects one Codex fallback identity before signing the egress header manifest", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        "http://egress-proxy.internal/backend-api/codex/models?future=a%20b&client_version=1.2.3"
      );
      const headers = new Headers(init?.headers);
      expect(headers.get("Originator")).toBe("codex_exec");
      expect(headers.get("User-Agent")).toBe(TEST_CODEX_USER_AGENT);
      expect(JSON.parse(headers.get(egressProtocol.manifestHeader) ?? "[]")).toEqual([
        "authorization",
        "chatgpt-account-id",
        "originator",
        "user-agent"
      ]);
      return new Response("{}", { headers: { "Content-Type": "application/json" } });
    });

    await forwardModels(new Request(
      "https://api.trustedtunnel.app/backend-api/codex/models?client_version=broken&future=a%20b",
      { headers: { Originator: "codex_cli_rs", "User-Agent": "third-party/9.0.0" } }
    ), env({}, fetchMock), token(), {
      upstreamClientIdentity: "codex_cli",
      fallbackIdentityVersion: "1.2.3"
    });
  });

  it("transparently proxies models with owned auth and header isolation", async () => {
    const expected = new TextEncoder().encode('{"models":[{"slug":"future-model"}]}');
    const outcomes: Terminal[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("http://egress-proxy.internal/backend-api/codex/models?client_version=0.144.0%2Bdev&channel=future");
      expect(init?.method).toBe("GET");
      expect(init?.body ?? null).toBeNull();
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer codex_access");
      expect(headers.get("Chatgpt-Account-Id")).toBe("acct_1");
      expect(headers.get("X-Egress-Secret")).toBe("egress-secret");
      expect(headers.get(egressProtocol.transportTrace.header)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(headers.get(egressProtocol.transportTrace.header)).not.toBe("forged-transport-trace");
      expect(headers.get(egressProtocol.manifestHeader)).toBe(JSON.stringify([
        "authorization",
        "chatgpt-account-id",
        "originator",
        "x-future-codex-header"
      ]));
      expect(headers.get("Originator")).toBe("codex-cli");
      expect(headers.get("X-Future-Codex-Header")).toBe("preserve-me");
      expect(headers.get("Cookie")).toBeNull();
      expect(headers.get("CF-Connecting-IP")).toBeNull();
      expect(headers.get("X-Hop")).toBeNull();
      return new Response(stream(expected), {
        status: 203,
        statusText: "Non-Authoritative Information",
        headers: {
          "Content-Type": "application/json",
          ETag: '"upstream-etag"',
          "X-Future-Codex-Response": "preserve-me",
          "Set-Cookie": "backend-secret=value",
          Authorization: "Bearer backend-secret",
          "Chatgpt-Account-Id": "acct-internal",
          "X-Egress-Trace-Id": "forged-backend-transport-trace",
          Server: "internal-backend",
          "CF-Ray": "internal-ray"
        }
      });
    });
    const response = await forwardModels(new Request(
      "https://example.test/v1/models?client_version=0.144.0%2Bdev&channel=future",
      {
        headers: {
          Authorization: "Bearer end-user-key",
          Cookie: "local-cookie=value",
          Originator: "codex-cli",
          "X-Future-Codex-Header": "preserve-me",
          "CF-Connecting-IP": "127.0.0.1",
          Connection: "keep-alive, X-Hop",
          "X-Hop": "hop-local-value",
          "X-Egress-Secret": "forged-secret",
          "X-Egress-Manifest": "[\"forged\"]",
          "X-Egress-Trace-Id": "forged-transport-trace"
        }
      }
    ), env({
      EGRESS_PROXY_SECRET: "egress-secret"
    }, fetchMock), token(), {
      onTerminal: (outcome) => outcomes.push(outcome)
    });

    expect(response.status).toBe(203);
    expect(response.statusText).toBe("Non-Authoritative Information");
    expect(response.headers.get("ETag")).toBe('"upstream-etag"');
    expect(response.headers.get("X-Future-Codex-Response")).toBe("preserve-me");
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("Authorization")).toBeNull();
    expect(response.headers.get("Chatgpt-Account-Id")).toBeNull();
    expect(response.headers.get(egressProtocol.transportTrace.header)).toBeNull();
    expect(response.headers.get("Server")).toBe("internal-backend");
    expect(response.headers.get("CF-Ray")).toBe("internal-ray");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([expect.objectContaining({
      upstreamStatus: 203,
      errorCode: null,
      usage: null
    })]);
  });

  it("rejects a models redirect without following or exposing its Location", async () => {
    let bodyCanceled = false;
    const outcomes: Terminal[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(new ReadableStream({
        cancel() {
          bodyCanceled = true;
        }
      }), {
        status: 302,
        headers: { Location: "https://attacker.example/credential-capture" }
      });
    });

    await expect(forwardModels(
      new Request("https://example.test/v1/models"),
      env({}, fetchMock),
      token(),
      { onTerminal: (outcome) => outcomes.push(outcome) }
    )).rejects.toMatchObject({
      status: 502,
      type: "api_error",
      code: "upstream_redirect_rejected"
    });
    expect(bodyCanceled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([expect.objectContaining({
      upstreamStatus: 302,
      errorCode: "upstream_redirect_rejected"
    })]);
  });

  it("reports one models transport failure after the provider attempt starts", async () => {
    const outcomes: Terminal[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(forwardModels(
        new Request("https://example.test/v1/models"),
        env({}, vi.fn(async () => { throw new Error("network failed"); })),
        token(),
        { onTerminal: (outcome) => outcomes.push(outcome) }
      )).rejects.toMatchObject({ type: "api_error", code: "provider_upstream_transport_error" });
      expect(outcomes).toEqual([expect.objectContaining({
        upstreamStatus: null,
        errorCode: "provider_upstream_transport_error"
      })]);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("rejects a responses redirect without following or exposing its Location", async () => {
      let bodyCanceled = false;
      const observations: Record<string, unknown>[] = [];
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe("manual");
        return new Response(new ReadableStream({
          cancel() {
            bodyCanceled = true;
          }
        }), {
          status: 307,
          headers: { Location: "https://attacker.example/credential-capture" }
        });
      });

      await expect(forwardResponses(
        new Request("https://example.test/v1/responses", { method: "POST" }),
        env({}, fetchMock),
        deps(),
        requestContext(),
        token(),
        stream(new Uint8Array()),
        {
          onTerminal: collectTerminal(undefined, observations)
        }
      )).rejects.toMatchObject({
        status: 502,
        code: "upstream_redirect_rejected"
      });
      expect(bodyCanceled).toBe(true);
      expect(observations).toEqual([expect.objectContaining({
        upstream_status: 307,
        observation_status: "skipped",
        observation_error_code: "response_observation_skipped",
        observation_stage: "upstream_fetch"
      })]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an account resource redirect before exposing it to the dashboard", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return Response.redirect("https://attacker.example/account", 301);
    });

    await expect(fetchCodexAccountResource(
      egressFetch(env({}, fetchMock), noDirectFetch),
      token(),
      "/backend-api/wham/profiles/me"
    )).rejects.toMatchObject({
      status: 502,
      code: "upstream_redirect_rejected"
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("forwards opaque Responses bytes and only caller-provided identity", async () => {
    const expected = new TextEncoder().encode('{ "stream": false, "future": true }');
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Uint8Array(await new Response(init?.body).arrayBuffer())).toEqual(expected);
      const headers = new Headers(init?.headers);
      expect(headers.get("session-id")).toBe("caller-session");
      expect(headers.get("thread-id")).toBeNull();
      expect(headers.get("x-codex-installation-id")).toBeNull();
      expect(headers.get("x-codex-window-id")).toBeNull();
      expect(headers.get("Originator")).toBeNull();
      expect(headers.get("User-Agent")).toBeNull();
      expect(headers.get("Authorization")).toBe("Bearer codex_access");
      expect(headers.get("Chatgpt-Account-Id")).toBe("acct_1");
      expect(headers.get(egressProtocol.transportTrace.header)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(headers.get(egressProtocol.manifestHeader)).toBe(JSON.stringify([
        "authorization",
        "chatgpt-account-id",
        "session-id"
      ]));
      return sseResponse(completedSse);
    });

    const response = await forwardResponses(new Request("https://example.test/v1/responses", {
      method: "POST",
      headers: { "session-id": "caller-session" }
    }), env({}, fetchMock), deps(), requestContext(), token(), stream(expected));

    await expect(response.text()).resolves.toBe(completedSse);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("drops a caller account header when the shared credential has no upstream account id", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("Chatgpt-Account-Id")).toBeNull();
      expect(headers.get(egressProtocol.manifestHeader)).toBe(JSON.stringify(["authorization"]));
      return new Response("ok");
    });
    const freshToken = { ...token(), upstream_account_id: undefined };

    await forwardModels(
      new Request("https://example.test/v1/models", {
        headers: { "Chatgpt-Account-Id": "forged-client-account" }
      }),
      env({}, fetchMock),
      freshToken
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "regular SSE",
      status: 200,
      statusText: "OK",
      contentType: "text/event-stream; charset=utf-8",
      contentEncoding: "identity",
      observedEncoding: "identity",
      transport: "http_sse",
      observationStatus: "error",
      observationCode: "response_observation_premature_eof",
      observationStage: "response_body",
      body: new TextEncoder().encode("event: future.event\ndata: not-json\n\n")
    },
    {
      name: "regular unary JSON",
      status: 201,
      statusText: "Created",
      contentType: "application/problem+json",
      contentEncoding: "br",
      observedEncoding: "br",
      transport: "http_json",
      observationStatus: "error",
      observationCode: "response_observation_decompression_failed",
      observationStage: "response_decompression",
      body: new TextEncoder().encode('{ "future": true }')
    },
    {
      name: "regular unknown non-2xx",
      status: 418,
      statusText: "Future Error",
      contentType: "application/x-future",
      contentEncoding: "gzip",
      observedEncoding: "gzip",
      transport: "http_other",
      observationStatus: "skipped",
      observationCode: "response_observation_skipped",
      observationStage: "response_body",
      body: new Uint8Array([0x00, 0xff, 0x17, 0x80])
    }
  ])("preserves $name status headers and bytes independently of observation", async (scenario) => {
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const captured: CapturedResponseUsage[] = [];
    const upstreamHeaders = new Headers({
      "Content-Type": scenario.contentType,
      "Content-Encoding": scenario.contentEncoding,
      "X-Future-Response": "preserve-me",
      Server: "backend-server",
      "CF-Ray": "backend-ray",
      "X-Powered-By": "backend-runtime",
      Authorization: "Bearer backend-secret",
      "Chatgpt-Account-Id": "backend-account",
      "Set-Cookie": "backend-cookie=value",
      [egressProtocol.secretHeader]: "backend-egress-secret",
      [egressProtocol.manifestHeader]: "[\"forged\"]",
      Connection: "X-Hop",
      "X-Hop": "hop-local"
    });
    const fetchMock = vi.fn(async () => new Response(stream(scenario.body), {
      status: scenario.status,
      statusText: scenario.statusText,
      headers: upstreamHeaders
    }));
    const options = {
      onTerminal: collectTerminal(captured, observations),
      waitUntil: (promise: Promise<void>) => waits.push(promise)
    };

    const response = await forwardResponses(request(), env({}, fetchMock), deps(), requestContext(), token(), stream(new Uint8Array()), options);

    expect(response.status).toBe(scenario.status);
    expect(response.statusText).toBe(scenario.statusText);
    expect(response.headers.get("Content-Type")).toBe(scenario.contentType);
    expect(response.headers.get("Content-Encoding")).toBe(scenario.contentEncoding);
    expect(response.headers.get("X-Future-Response")).toBe("preserve-me");
    expect(response.headers.get("Server")).toBe("backend-server");
    expect(response.headers.get("CF-Ray")).toBe("backend-ray");
    expect(response.headers.get("X-Powered-By")).toBe("backend-runtime");
    expect(response.headers.get("Authorization")).toBeNull();
    expect(response.headers.get("Chatgpt-Account-Id")).toBeNull();
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get(egressProtocol.secretHeader)).toBeNull();
    expect(response.headers.get(egressProtocol.manifestHeader)).toBeNull();
    expect(response.headers.get("Connection")).toBeNull();
    expect(response.headers.get("X-Hop")).toBeNull();
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(scenario.body);
    await Promise.all(waits);
    expect(captured).toEqual([]);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: scenario.observationStatus,
      observation_error_code: scenario.observationCode,
      observation_stage: scenario.observationStage,
      content_encoding: scenario.observedEncoding,
      usage_captured: false,
      transport: scenario.transport,
      upstream_status: scenario.status
    })]);
    if (scenario.observedEncoding === "unsupported") {
      expect(JSON.stringify(observations)).not.toContain(scenario.contentEncoding);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("observes one completed usage while preserving the pinned Codex SSE bytes", async () => {
    const captured: CapturedResponseUsage[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(), env({}, vi.fn(async () => sseResponse(REASONING_SUMMARY_SSE))), deps(), requestContext(), token(),
      stream(new TextEncoder().encode('{"model":"gpt-5.4"}')),
      {
        onTerminal: collectTerminal(captured, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    await expect(response.text()).resolves.toBe(REASONING_SUMMARY_SSE);
    await Promise.all(waits);
    expect(captured).toEqual([{
      model: "gpt-5.4",
      usage: {
        input_tokens: 10,
        cached_input_tokens: 4,
        output_tokens: 7,
        reasoning_tokens: 3,
        total_tokens: 17,
        provider_cost_usd_ticks: null
      }
    }]);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      observation_status: "ok",
      observation_error_code: null,
      observation_stage: "response_body",
      terminal_event: "response.completed",
      usage_captured: true,
      upstream_status: 200,
      transport: "http_sse"
    });
  });

  it("preserves provider cost from a terminal SSE event without changing its bytes", async () => {
    const body = "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_metered\",\"object\":\"response\",\"status\":\"completed\",\"model\":\"grok-4.5\",\"usage\":{\"input_tokens\":2,\"output_tokens\":3,\"total_tokens\":5,\"cost_in_usd_ticks\":5944000}}}\n\n";
    const captured: CapturedResponseUsage[] = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(), env({}, vi.fn(async () => sseResponse(body))), deps(), requestContext(), token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(captured),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    await expect(response.text()).resolves.toBe(body);
    await Promise.all(waits);
    expect(captured[0]?.usage).toMatchObject({
      total_tokens: 5,
      provider_cost_usd_ticks: 5944000
    });
  });

  it("does not parse named non-terminal SSE payloads before the terminal event", async () => {
    const body = [
      "event: response.created\ndata: not-json\n\n",
      "event: response.output_text.delta\ndata: also-not-json\n\n",
      completedSse
    ].join("");
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => sseResponse(body))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(undefined, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    await expect(response.text()).resolves.toBe(body);
    await Promise.all(waits);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "ok",
      observation_error_code: null,
      terminal_event: "response.completed"
    })]);
  });

  it("uses the Codex SSE Accept signal for observation when Backend omits Content-Type", async () => {
    const captured: CapturedResponseUsage[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const incoming = new Request("https://example.test/v1/responses", {
      method: "POST",
      headers: { Accept: "text/event-stream" }
    });
    const response = await forwardResponses(
      incoming,
      env({}, vi.fn(async () => new Response(stream(new TextEncoder().encode(REASONING_SUMMARY_SSE))))),
      deps(),
      requestContext(),
      token(),
      stream(new TextEncoder().encode('{"model":"gpt-5.4","stream":true}')),
      {
        onTerminal: collectTerminal(captured, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    await expect(response.text()).resolves.toBe(REASONING_SUMMARY_SSE);
    await Promise.all(waits);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ model: "gpt-5.4" });
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "ok",
      terminal_event: "response.completed",
      usage_captured: true,
      transport: "http_sse"
    })]);
  });

  it.each([
    { accept: null, encoding: null, transport: "http_sse", body: REASONING_SUMMARY_SSE },
    { accept: "application/json", encoding: null, transport: "http_sse", body: ": " + "x".repeat(4200) + "\n\n" + REASONING_SUMMARY_SSE },
    { accept: "*/*", encoding: "gzip", transport: "http_sse", body: REASONING_SUMMARY_SSE },
    { accept: null, encoding: null, transport: "http_json", body: '  {"id":"resp_usage","object":"response","status":"completed","model":"gpt-5.4","usage":{"total_tokens":201}}' }
  ])("meters headerless $transport with Accept $accept and encoding $encoding without changing the wire", async ({ accept, encoding, transport, body }) => {
    const captured: CapturedResponseUsage[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const incoming = request();
    if (accept) incoming.headers.set("accept", accept);
    const bytes = encoding ? new Uint8Array(gzipSync(body)) : new TextEncoder().encode(body);
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 2));
        controller.enqueue(bytes.subarray(2));
        controller.close();
      }
    });
    const response = await forwardResponses(incoming,
      env({}, async () => new Response(upstream, { headers: encoding ? { "content-encoding": encoding } : {} })),
      deps(), requestContext(), token(), null, {
        onTerminal: collectTerminal(captured, observations),
        waitUntil: (promise) => waits.push(promise)
      });
    expect(response.headers.get("content-type")).toBeNull();
    expect(response.headers.get("content-encoding")).toBe(encoding);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    await Promise.all(waits);
    expect(captured).toMatchObject([{ model: "gpt-5.4", usage: { total_tokens: transport === "http_sse" ? 17 : 201 } }]);
    expect(observations).toMatchObject([{ observation_status: "ok", usage_captured: true, transport,
      stream_bytes: bytes.byteLength, terminal_event: "response.completed" }]);
  });

  it.each([
    {
      format: "sse",
      chunks: ["da", 'ta: {"type":"error","code":"rate_limit_exceeded","message":"synthetic-private-body"}\n\n'],
      hint: "rate_limit"
    },
    {
      format: "json",
      chunks: ['{"error":{"code":"usage_limit_', 'reached","message":"synthetic-private-body"}}'],
      hint: "usage_limit"
    },
    {
      format: "html",
      chunks: ["<!doc", "type html><h1>Too many requests</h1><p>synthetic-private-body</p>"],
      hint: "rate_limit"
    }
  ])("diagnoses a split $format prefix without logging or changing the payload", async ({ format, chunks, hint }) => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const encoder = new TextEncoder();
    let nextChunk = 0;
    const upstream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = chunks[nextChunk++];
        if (chunk === undefined) controller.close();
        else controller.enqueue(encoder.encode(chunk));
      }
    }, { highWaterMark: 0 });
    const incoming = new Request("https://example.test/v1/responses", {
      method: "POST",
      headers: { Accept: 'text/event-stream, application/json;profile="synthetic-private-parameter", text/x-synthetic-private-type' }
    });
    try {
      const response = await forwardResponses(incoming, env({}, async () => new Response(upstream)),
        deps(), requestContext(), token(), null);
      expect(response.status).toBe(200);
      expect(response.headers.has("content-type")).toBe(false);
      expect(nextChunk).toBe(0);
      expect(logSpy.mock.calls).toHaveLength(0);

      await expect(response.text()).resolves.toBe(chunks.join(""));
      expect(prefixEvents(logSpy.mock.calls)).toEqual([{
        event: "codex_responses_missing_content_type",
        transport_trace_id: expect.any(String),
        request_accept: ["text/event-stream", "application/json", "other"],
        accept_exact_sse: false,
        sample: "completed",
        format,
        limit_hint: hint
      }]);
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain("synthetic-private");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("caps diagnosis at the prefix even when a whole large chunk is available", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const fullBody = `<!doctype html><p>${"x".repeat(4096)}</p> Too many requests`;
    const upstream = () => new Response(stream(new TextEncoder().encode(fullBody)));
    try {
      const response = await forwardResponses(request(), env({}, async () => upstream()),
        deps(), requestContext(), token(), null);
      await expect(response.text()).resolves.toBe(fullBody);
      expect(prefixEvents(logSpy.mock.calls)).toEqual([expect.objectContaining({
        request_accept: null, sample: "prefix_limit", format: "html", limit_hint: "not_seen"
      })]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("stops a partial sample when the downstream cancels", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const cancel = vi.fn();
    const prefix = new TextEncoder().encode("<html>");
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(prefix); },
      cancel
    }, { highWaterMark: 0 });
    try {
      const response = await forwardResponses(request(), env({}, async () => new Response(upstream)),
        deps(), requestContext(), token(), null);
      const reader = response.body!.getReader();
      expect(await reader.read()).toEqual({ value: prefix, done: false });
      await reader.cancel("downstream stopped");
      expect(cancel).toHaveBeenCalledOnce();
      expect(cancel).toHaveBeenCalledWith("downstream stopped");
      expect(prefixEvents(logSpy.mock.calls)).toEqual([expect.objectContaining({
        sample: "cancelled", format: "html", limit_hint: "not_seen"
      })]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it.each([
    { status: 200, headers: new Headers({ "Content-Type": "text/plain" }), diagnostic: null },
    { status: 503, headers: new Headers(), diagnostic: null },
    { status: 200, headers: new Headers({ "Content-Encoding": "gzip" }),
      diagnostic: { sample: "encoded", format: "unknown", limit_hint: "unknown" } }
  ])("keeps the prefix diagnostic on its exact status and header boundary", async ({ status, headers, diagnostic }) => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const bytes = gzipSync("Too many requests");
    try {
      const response = await forwardResponses(request(), env({}, async () =>
        new Response(stream(bytes), { status, headers })), deps(), requestContext(), token(), null);
      expect(response.status).toBe(status);
      await expect(response.arrayBuffer()).resolves.toEqual(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      );
      expect(prefixEvents(logSpy.mock.calls)).toEqual(diagnostic ? [expect.objectContaining(diagnostic)] : []);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("does not synthesize an SSE Content-Type for a rejected Responses request", async () => {
    const incoming = new Request("https://example.test/v1/responses", {
      method: "POST",
      headers: { Accept: "text/event-stream" }
    });
    const response = await forwardResponses(
      incoming,
      env({}, vi.fn(async () => new Response(
        stream(new TextEncoder().encode("rejected")),
        { status: 422 }
      ))),
      deps(),
      requestContext(),
      token(),
      stream(new TextEncoder().encode('{"model":"gpt-5.4","stream":true}'))
    );

    expect(response.status).toBe(422);
    expect(response.headers.get("Content-Type")).toBeNull();
    await expect(response.text()).resolves.toBe("rejected");
  });

  it("observes unary response model and usage without changing its bytes", async () => {
    const body = '{ "id": "resp_unary", "object": "response", "status": "completed", "model": "gpt-5.5", "usage": { "input_tokens": 4, "output_tokens": 6, "total_tokens": 10 } }';
    const captured: CapturedResponseUsage[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(body, { headers: { "Content-Type": "application/json" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(captured, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    await expect(response.text()).resolves.toBe(body);
    await Promise.all(waits);
    expect(captured).toEqual([{
      model: "gpt-5.5",
      usage: {
        input_tokens: 4,
        cached_input_tokens: null,
        output_tokens: 6,
        reasoning_tokens: null,
        total_tokens: 10,
        provider_cost_usd_ticks: null
      }
    }]);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "ok",
      observation_error_code: null,
      terminal_event: "response.completed",
      usage_captured: true,
      transport: "http_json"
    })]);
  });

  it.each([
    { status: "failed", terminalEvent: "response.failed" },
    { status: "incomplete", terminalEvent: "response.incomplete" }
  ])("observes unary $status as $terminalEvent without changing its bytes", async ({ status, terminalEvent }) => {
    const body = JSON.stringify({ id: `resp_${status}`, object: "response", status, model: "gpt-5.5" });
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(body, { headers: { "Content-Type": "application/json" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(undefined, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    await expect(response.text()).resolves.toBe(body);
    await Promise.all(waits);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "ok",
      observation_error_code: null,
      terminal_event: terminalEvent,
      transport: "http_json"
    })]);
  });

  it.each([
    {
      encoding: "gzip" as const,
      contentType: "text/event-stream",
      compressed: new Uint8Array(gzipSync(REASONING_SUMMARY_SSE)),
      expectedModel: "gpt-5.4",
      expectedTotal: 17,
      expectedTerminal: "response.completed",
      expectedCost: null
    },
    {
      encoding: "deflate" as const,
      contentType: "application/json",
      compressed: new Uint8Array(deflateSync('{"id":"resp_deflate","object":"response","model":"gpt-5.5","usage":{"input_tokens":2,"output_tokens":3,"total_tokens":5,"cost_in_usd_ticks":11344000}}')),
      expectedModel: "gpt-5.5",
      expectedTotal: 5,
      expectedTerminal: "response.completed",
      expectedCost: 11344000
    },
    {
      encoding: "br" as const,
      contentType: "application/json",
      compressed: new Uint8Array(brotliCompressSync('{"id":"resp_br","object":"response","status":"completed","model":"gpt-5.6","usage":{"input_tokens":7,"output_tokens":8,"total_tokens":15}}')),
      expectedModel: "gpt-5.6",
      expectedTotal: 15,
      expectedTerminal: "response.completed",
      expectedCost: null
    }
  ])("observes $encoding response data without changing encoded client bytes", async (scenario) => {
    const captured: CapturedResponseUsage[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(stream(scenario.compressed), {
        headers: {
          "Content-Type": scenario.contentType,
          "Content-Encoding": scenario.encoding
        }
      }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(captured, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    expect(response.headers.get("Content-Encoding")).toBe(scenario.encoding);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(scenario.compressed);
    await Promise.all(waits);
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ model: scenario.expectedModel });
    expect(captured[0].usage?.total_tokens).toBe(scenario.expectedTotal);
    expect(captured[0].usage?.provider_cost_usd_ticks).toBe(scenario.expectedCost);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "ok",
      observation_error_code: null,
      terminal_event: scenario.expectedTerminal,
      content_encoding: scenario.encoding,
      usage_captured: true
    })]);
  });

  it.each([
    {
      name: "unsupported encoding",
      contentType: "application/json",
      contentEncoding: "future-secret-codec",
      body: new TextEncoder().encode('{"object":"response"}'),
      expectedEncoding: "unsupported",
      expectedCode: "response_observation_unsupported_encoding",
      expectedStage: "response_decompression"
    },
    {
      name: "damaged gzip",
      contentType: "text/event-stream",
      contentEncoding: "gzip",
      body: new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff]),
      expectedEncoding: "gzip",
      expectedCode: "response_observation_decompression_failed",
      expectedStage: "response_decompression"
    },
    {
      name: "malformed SSE event",
      contentType: "text/event-stream",
      contentEncoding: null,
      body: new TextEncoder().encode("event: response.completed\ndata: not-json\n\n"),
      expectedEncoding: null,
      expectedCode: "response_observation_parse_failed",
      expectedStage: "response_parse"
    },
    {
      name: "premature SSE EOF",
      contentType: "text/event-stream",
      contentEncoding: null,
      body: new TextEncoder().encode('event: response.created\ndata: {"type":"response.created"}\n\n'),
      expectedEncoding: null,
      expectedCode: "response_observation_premature_eof",
      expectedStage: "response_body"
    }
  ])("keeps client bytes intact when observation hits $name", async (scenario) => {
    const waits: Promise<unknown>[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const headers = new Headers({ "Content-Type": scenario.contentType });
    if (scenario.contentEncoding) {
      headers.set("Content-Encoding", scenario.contentEncoding);
    }
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(stream(scenario.body), { headers }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(undefined, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    expect(new Uint8Array(await response.arrayBuffer())).toEqual(scenario.body);
    await Promise.all(waits);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "error",
      observation_error_code: scenario.expectedCode,
      observation_stage: scenario.expectedStage,
      content_encoding: scenario.expectedEncoding,
      usage_captured: false
    })]);
    expect(JSON.stringify(observations)).not.toContain("future-secret-codec");
  });

  it("reports an empty JSON response as premature observation EOF without changing it", async () => {
    const observations: Array<Record<string, unknown>> = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(null, {
        status: 204,
        headers: { "Content-Type": "application/json" }
      }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      { onTerminal: collectTerminal(undefined, observations) }
    );

    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "error",
      observation_error_code: "response_observation_premature_eof",
      observation_stage: "response_body",
      transport: "http_json",
      usage_captured: false
    })]);
  });

  it("stops a lagging unary observer without truncating the client response", async () => {
    const body = new Uint8Array(MAX_RESPONSE_OBSERVATION_LAG_BYTES + 1).fill(0x20);
    const waits: Promise<unknown>[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(stream(body), { headers: { "Content-Type": "application/json" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(undefined, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    expect((await response.arrayBuffer()).byteLength).toBe(body.byteLength);
    await Promise.all(waits);
    expect(observations).toEqual([expect.objectContaining({
      observation_status: "error",
      observation_error_code: "response_observation_limit",
      observation_stage: "response_body",
      usage_captured: false
    })]);
  });

  it("forwards one upstream attempt for HTTP and transport errors", async () => {
    const unavailable = vi.fn(async () => Response.json({
      error: { message: "unavailable", type: "upstream_error", code: "unavailable" }
    }, { status: 503 }));
    const unavailableResponse = await forwardResponses(
      request(), env({}, unavailable), deps(), requestContext(), token(), stream(new Uint8Array())
    );
    expect(unavailableResponse.status).toBe(503);
    await expect(unavailableResponse.json()).resolves.toEqual({
      error: { message: "unavailable", type: "upstream_error", code: "unavailable" }
    });
    expect(unavailable).toHaveBeenCalledTimes(1);

    const transport = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      const error = new Error("fixture-private-transport", { cause: new Error("fixture-private-cause") });
      error.name = "fixture-private-name";
      throw error;
    });
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(forwardResponses(
        request(), env({}, transport), deps(), requestContext(), token(), stream(new Uint8Array())
      )).rejects.toMatchObject({
        status: 502,
        type: "api_error",
        code: "provider_upstream_transport_error"
      });
      const sentTrace = new Headers(transport.mock.calls[0]![1]?.headers).get(egressProtocol.transportTrace.header);
      expect(sentTrace).toMatch(/^[0-9a-f-]{36}$/);
      expect(errorSpy.mock.calls.map(([line]) => JSON.parse(line))).toEqual([{
        event: "provider_upstream_transport_error", stage: "upstream_fetch", transport_trace_id: sentTrace, vpc_error: null
      }]);
    } finally {
      errorSpy.mockRestore();
    }
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("propagates client abort directly to the upstream fetch", async () => {
    const controller = new AbortController();
    let upstreamSignal: AbortSignal | null | undefined;
    let markFetchStarted: (() => void) | undefined;
    const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve; });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      upstreamSignal = init?.signal;
      markFetchStarted?.();
      upstreamSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    const pending = forwardResponses(new Request("https://example.test/v1/responses", {
      method: "POST",
      signal: controller.signal
    }), env({}, fetchMock), deps(), requestContext(), token(), stream(new Uint8Array()));

    await fetchStarted;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ status: 499, code: "client_request_aborted" });
    expect(upstreamSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels an established upstream SSE body when downstream cancels", async () => {
    const upstreamCancel = vi.fn();
    const observations: Array<Record<string, unknown>> = [];
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("event: response.created\ndata: {}\n\n"));
        },
        cancel(reason) {
          upstreamCancel(reason);
        }
      }), { headers: { "Content-Type": "text/event-stream" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(undefined, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel("downstream cancelled");
    await Promise.all(waits);
    expect(upstreamCancel).toHaveBeenCalledTimes(1);
    expect(observations).toEqual([expect.objectContaining({
      client_aborted: true,
      observation_status: "error",
      observation_error_code: "client_request_aborted",
      observation_stage: "response_body"
    })]);
  });

  it("does not let response observation drain upstream ahead of the client", async () => {
    let pulls = 0;
    const waits: Promise<unknown>[] = [];
    const chunks = [
      "event: response.created\ndata: {\"type\":\"response.created\"}\n\n",
      "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"x\"}\n\n",
      "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_paced\"}}\n\n"
    ];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (pulls < chunks.length) {
            controller.enqueue(new TextEncoder().encode(chunks[pulls]));
            pulls += 1;
          } else {
            controller.close();
          }
        }
      }), { headers: { "Content-Type": "text/event-stream" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      { waitUntil: (promise) => waits.push(promise) }
    );

    await Promise.resolve();
    await Promise.resolve();
    expect(pulls).toBeLessThan(chunks.length);
    await expect(response.text()).resolves.toBe(chunks.join(""));
    await Promise.all(waits);
    expect(pulls).toBe(chunks.length);
  });

  it("starts the observation waitUntil grace period only after the client stream ends", async () => {
    const waits: Promise<unknown>[] = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => sseResponse(completedSse))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      { waitUntil: (promise) => waits.push(promise) }
    );

    expect(waits).toHaveLength(0);
    await expect(response.text()).resolves.toBe(completedSse);
    expect(waits).toHaveLength(1);
    await Promise.all(waits);
  });

  it("keeps a completed client stream intact when waitUntil registration fails", async () => {
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => sseResponse(completedSse))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      { waitUntil: () => { throw new Error("registration failed"); } }
    );

    await expect(response.text()).resolves.toBe(completedSse);
  });

  it("still cancels upstream when waitUntil registration fails during client cancellation", async () => {
    const upstreamCancel = vi.fn();
    const registerWaitUntil = vi.fn(() => { throw new Error("registration failed"); });
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("data: partial\n\n"));
        },
        cancel: upstreamCancel
      }), { headers: { "Content-Type": "text/event-stream" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      { waitUntil: registerWaitUntil }
    );

    const reader = response.body!.getReader();
    await reader.read();
    expect(registerWaitUntil).not.toHaveBeenCalled();
    await expect(reader.cancel("client closed")).resolves.toBeUndefined();
    expect(registerWaitUntil).toHaveBeenCalledTimes(1);
    expect(upstreamCancel).toHaveBeenCalledTimes(1);
  });

  it("records an upstream body read failure without misclassifying client cancellation", async () => {
    const waits: Promise<unknown>[] = [];
    const observations: Array<Record<string, unknown>> = [];
    const response = await forwardResponses(
      request(),
      env({}, vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error("upstream body failed"));
        }
      }), { headers: { "Content-Type": "text/event-stream" } }))),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array()),
      {
        onTerminal: collectTerminal(undefined, observations),
        waitUntil: (promise) => waits.push(promise)
      }
    );

    await expect(response.text()).rejects.toThrow();
    expect(waits).toHaveLength(1);
    await Promise.all(waits);
    expect(observations).toEqual([expect.objectContaining({
      client_aborted: false,
      observation_status: "error",
      observation_error_code: "response_observation_read_failed",
      observation_stage: "response_body"
    })]);
  });

  it("preserves caller end-to-end headers without synthesizing User-Agent", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("X-Codex-Turn-State")).toBe("turn-state-in");
      expect(headers.get("OpenAI-Beta")).toBe("responses_websockets=2026-02-06");
      expect(headers.get("X-OpenAI-Subagent")).toBe("compact");
      expect(headers.get("User-Agent")).toBeNull();
      return new Response(completedSse, {
        headers: { "Content-Type": "text/event-stream", "X-Codex-Turn-State": "turn-state-out" }
      });
    });
    const response = await forwardResponses(new Request("https://example.test/v1/responses", {
      method: "POST",
      headers: {
        "X-Codex-Turn-State": "turn-state-in",
        "OpenAI-Beta": "responses_websockets=2026-02-06",
        "X-OpenAI-Subagent": "compact"
      }
    }), env({}, fetchMock), deps(), requestContext(), token(), stream(new Uint8Array()));
    expect(response.headers.get("X-Codex-Turn-State")).toBe("turn-state-out");
    await response.text();
  });

  it("routes once through configured egress", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("http://egress-proxy.internal/backend-api/codex/responses?future=%2f");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer codex_access");
      expect(headers.get("X-Egress-Secret")).toBe("egress-secret");
      return sseResponse(completedSse);
    });
    const response = await forwardResponses(
      new Request("https://example.test/v1/responses?future=%2f", { method: "POST" }),
      env({ EGRESS_PROXY_SECRET: "egress-secret" }, fetchMock),
      deps(),
      requestContext(),
      token(),
      stream(new Uint8Array())
    );
    await response.text();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

});

function prefixEvents(calls: unknown[][]): unknown[] {
  return calls.map(([line]) => JSON.parse(String(line)))
    .filter((entry) => entry.event === "codex_responses_missing_content_type");
}

function request(): Request {
  return new Request("https://example.test/v1/responses", { method: "POST" });
}

function stream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (bytes.byteLength > 0) {
        controller.enqueue(bytes);
      }
      controller.close();
    }
  });
}

function requestContext(): RequestContext {
  return { requestId: "req_test", startedAt: Date.now() };
}

function token(): FreshAccessToken {
  return {
    access_token: "codex_access",
    upstream_account_id: "acct_1"
  };
}

// Codex egress leaves only through the EGRESS_PROXY VPC binding, the external seam these
// tests replace. Global fetch must never carry Codex egress.
function deps(): AppDependencies {
  return { fetch: unexpectedGlobalFetch, now: () => new Date("2026-07-12T00:00:00.000Z") };
}

function unexpectedGlobalFetch(): Promise<Response> {
  throw new Error("Codex egress must not use global fetch");
}

function env(overrides: Partial<Env> = {}, proxyFetch?: AppDependencies["fetch"]): Env {
  return {
    EGRESS_PROXY: proxyFetch ? ({ fetch: proxyFetch } as unknown as Fetcher) : undefined,
    EGRESS_PROXY_SECRET: "egress-secret",
    TOKEN_ENCRYPTION_KEY_V1: "secret",
    API_KEY_HASH_PEPPER: "pepper",
    ADMIN_SECRET: "admin",
    ADMIN_DASHBOARD_HOST: "admin.example.test",
    CONSOLE_EMAIL_DOMAIN: "example.com",
    FEISHU_APP_ID: "cli_test",
    FEISHU_APP_SECRET: "test-secret",
    REQUEST_AUDIT_RETENTION_DAYS: "30",
    DB: undefined as unknown as Env["DB"],
    TOKEN_AUTHORITY: undefined as unknown as Env["TOKEN_AUTHORITY"],
    ...overrides
  } as Env;
}

function sseResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}
