import { describe, expect, it, vi } from "vitest";
import {
  fetchCodexAccountResource,
  forwardCodexChatGptBackend,
  forwardModels,
  forwardResponses
} from "../../src/codex/adapter";
import { egressProxyReadiness, egressProxyTransport, resolveUpstreamTransport } from "../../src/egress/transport";
import { forwardTransparentProxy } from "../../src/proxy/adapter";
import type { AppDependencies, RequestContext } from "../../src/types";
import type { FreshAccessToken } from "../../src/codex/types";

// Independent oracle: the reserved host the VPC binding is addressed with and the proxy's
// control header names, written as literals rather than read from the shared protocol file.
const VPC_ORIGIN = "http://codex-egress.internal";
const SECRET = "x-codex-egress-secret";
const MANIFEST = "x-mini-header-manifest";
const ORIGIN = "x-codex-egress-origin";
const ROUTE = "x-codex-egress-route";
const TRACE = "x-mini-transport-trace-id";
const CHATGPT = "https://chatgpt.com";

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function recordingBinding(response: () => Response = () => new Response("{}", { status: 200 })) {
  const calls: RecordedCall[] = [];
  const binding = {
    fetch: vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return response();
    })
  };
  return { binding, calls };
}

type EnvOverrides = Omit<Partial<Env>, "CODEX_EGRESS"> & { CODEX_EGRESS?: unknown };

function env(overrides: EnvOverrides = {}): Env {
  return {
    CODEX_EGRESS_SECRET: "egress-secret",
    ...overrides
  } as Env;
}

function deps(fetchMock: AppDependencies["fetch"]): AppDependencies {
  return { fetch: fetchMock, now: () => new Date("2026-11-25T00:00:00.000Z") };
}

function token(): FreshAccessToken {
  return { access_token: "codex_access", account_id: "acct_1" };
}

function requestContext(): RequestContext {
  return { requestId: "req_transport", startedAt: Date.now() };
}

function bodyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{\"input\":\"hi\"}"));
      controller.close();
    }
  });
}

describe("egress proxy transport", () => {
  it("keeps the upstream path and query and names origin, route and forwarded headers", async () => {
    const { binding, calls } = recordingBinding();
    const directFetch = vi.fn();
    const transport = resolveUpstreamTransport(
      env({ CODEX_EGRESS: binding }), directFetch, { upstream: { id: "chatgpt", path: "/backend-api/tbo/{dot}" } }
    );

    await transport.fetch(new URL("https://chatgpt.com/backend-api/tbo/d~1?x=a%2Fb"), {
      method: "PUT",
      headers: new Headers({ Authorization: "Bearer upstream", "X-Client": "c" }),
      redirect: "manual"
    }, "2f1c7c0e-58a1-4d5a-9d0c-0d6a3a6f5b11");

    expect(directFetch).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${VPC_ORIGIN}/backend-api/tbo/d~1?x=a%2Fb`);
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.redirect).toBe("manual");
    const headers = new Headers(calls[0]!.init.headers);
    expect(Object.fromEntries(headers)).toEqual({
      authorization: "Bearer upstream",
      "x-client": "c",
      [MANIFEST]: JSON.stringify(["authorization", "x-client"]),
      [SECRET]: "egress-secret",
      [ORIGIN]: CHATGPT,
      [ROUTE]: "/backend-api/tbo/{dot}",
      [TRACE]: "2f1c7c0e-58a1-4d5a-9d0c-0d6a3a6f5b11"
    });
  });

  it("never forwards or trusts a caller-supplied control header on either egress", async () => {
    const forged = () => new Headers({
      Accept: "application/json",
      [SECRET]: "forged", [MANIFEST]: "[\"cookie\"]", [ORIGIN]: "https://attacker.example",
      [ROUTE]: "/forged", [TRACE]: "forged"
    });
    const { binding, calls } = recordingBinding();
    await egressProxyTransport(env({ CODEX_EGRESS: binding }), "/backend-api/wham/usage")
      .fetch(new URL("/backend-api/wham/usage", CHATGPT), { method: "GET", headers: forged() });
    const proxied = new Headers(calls[0]!.init.headers);
    expect(proxied.get(MANIFEST)).toBe(JSON.stringify(["accept"]));
    expect(proxied.get(SECRET)).toBe("egress-secret");
    expect(proxied.get(ORIGIN)).toBe(CHATGPT);
    expect(proxied.get(ROUTE)).toBe("/backend-api/wham/usage");
    expect(proxied.get(TRACE)).toMatch(/^[0-9a-f-]{36}$/);

    const directFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("{}"));
    await resolveUpstreamTransport(env({ CODEX_EGRESS: binding }), directFetch, { upstream: { id: "openai", path: "/v1/models" } })
      .fetch(new URL("https://api.openai.com/v1/models?limit=1"), { method: "GET", headers: forged() });
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    expect(directFetch.mock.calls[0]![0]).toBe("https://api.openai.com/v1/models?limit=1");
    expect(Object.fromEntries(new Headers(directFetch.mock.calls[0]![1]!.headers))).toEqual({ accept: "application/json" });
  });

  it("sends a WebSocket directly whatever the upstream's policy", async () => {
    const { binding } = recordingBinding();
    const directFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 426 }));
    await resolveUpstreamTransport(
      env({ CODEX_EGRESS: binding }), directFetch,
      { upstream: { id: "chatgpt", path: "/backend-api/codex/responses" }, upgrade: "websocket" }
    ).fetch(new URL("https://chatgpt.com/backend-api/codex/responses"), { method: "GET", headers: new Headers({ Upgrade: "websocket" }) });
    expect(binding.fetch).not.toHaveBeenCalled();
    expect(directFetch.mock.calls[0]![0]).toBe("https://chatgpt.com/backend-api/codex/responses");
  });

  it("fails closed on a missing binding or secret before anything is sent", () => {
    const directFetch = vi.fn();
    for (const missing of [undefined, null, {}, { fetch: "not-a-function" }]) {
      expect(() => resolveUpstreamTransport(env({ CODEX_EGRESS: missing }), directFetch, { upstream: { id: "chatgpt", path: "/x" } }))
        .toThrow(expect.objectContaining({ status: 500, code: "missing_codex_egress_binding" }));
    }
    const { binding } = recordingBinding();
    expect(() => egressProxyTransport(env({ CODEX_EGRESS: binding, CODEX_EGRESS_SECRET: "" }), "/x"))
      .toThrow(expect.objectContaining({ status: 500, code: "missing_codex_egress_secret" }));
    // No fallback: a proxied route never leaves through a direct fetch.
    expect(directFetch).not.toHaveBeenCalled();
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ CODEX_EGRESS: { fetch: () => Promise.reject(new Error("unused")) } }, "configured"],
    [{ CODEX_EGRESS: undefined }, "missing"],
    [{ CODEX_EGRESS: { fetch: "not-a-function" } }, "missing"],
    [{ CODEX_EGRESS: { fetch: () => Promise.reject(new Error("unused")) }, CODEX_EGRESS_SECRET: "" }, "missing"]
  ])("reports readiness of %j as %s without performing a request", (overrides, expected) => {
    expect(egressProxyReadiness(env(overrides as EnvOverrides))).toBe(expected);
  });
});

describe("forwarders over the egress proxy", () => {
  it("sends models, account, responses and backend requests only through the binding", async () => {
    const { binding, calls } = recordingBinding();
    const globalFetch = vi.fn();
    const realGlobalFetch = vi.spyOn(globalThis, "fetch");
    const vpcEnv = env({ CODEX_EGRESS: binding });
    const proxy = (route: string) => egressProxyTransport(vpcEnv, route);
    const chatgpt = (path: string) => new URL(path, CHATGPT);

    await forwardModels(
      new Request("https://relay.test/v1/models?client_version=0.99.0&x=a%2Fb"),
      proxy("/backend-api/codex/models"), token(), chatgpt("/backend-api/codex/models?client_version=0.99.0&x=a%2Fb")
    );
    await fetchCodexAccountResource(vpcEnv, token(), "/backend-api/wham/usage");
    await forwardResponses(
      new Request("https://relay.test/v1/responses", { method: "POST" }),
      proxy("/backend-api/codex/responses"), deps(globalFetch), requestContext(), token(),
      chatgpt("/backend-api/codex/responses"), bodyStream()
    );
    await forwardCodexChatGptBackend(
      new Request("https://relay.test/backend-api/files/file_1/uploaded", { method: "POST" }),
      proxy("/backend-api/files/{file_id}/uploaded"), deps(globalFetch), requestContext(), token(),
      chatgpt("/backend-api/files/file_1/uploaded"), bodyStream()
    );

    expect(globalFetch).not.toHaveBeenCalled();
    expect(realGlobalFetch).not.toHaveBeenCalled();
    realGlobalFetch.mockRestore();
    expect(calls.map(({ url, init }) => [init.method, url, new Headers(init.headers).get(ROUTE)])).toEqual([
      ["GET", `${VPC_ORIGIN}/backend-api/codex/models?client_version=0.99.0&x=a%2Fb`, "/backend-api/codex/models"],
      ["GET", `${VPC_ORIGIN}/backend-api/wham/usage`, "/backend-api/wham/usage"],
      ["POST", `${VPC_ORIGIN}/backend-api/codex/responses`, "/backend-api/codex/responses"],
      ["POST", `${VPC_ORIGIN}/backend-api/files/file_1/uploaded`, "/backend-api/files/{file_id}/uploaded"]
    ]);
    for (const { init } of calls) {
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).get(ORIGIN)).toBe(CHATGPT);
    }
  });

  it("carries an opaque provider forward through the proxy when given that transport", async () => {
    const { binding, calls } = recordingBinding();
    const directFetch = vi.fn();
    const response = await forwardTransparentProxy(
      new Request("https://relay.test/v1/responses?stream=1", {
        method: "POST", body: "{}", headers: { Authorization: "Bearer caller-key", "X-Request-Tag": "t" }
      }),
      deps(directFetch),
      {
        baseUrl: "https://cli-chat-proxy.grok.com",
        transport: egressProxyTransport(env({ CODEX_EGRESS: binding }), "/v1/responses"),
        accessToken: "provider-secret",
        upstreamClientIdentity: "none",
        fallbackIdentityVersion: null
      },
      "{}"
    );

    expect(response.status).toBe(200);
    expect(directFetch).not.toHaveBeenCalled();
    expect(calls[0]!.url).toBe(`${VPC_ORIGIN}/v1/responses?stream=1`);
    const headers = new Headers(calls[0]!.init.headers);
    expect(headers.get(ORIGIN)).toBe("https://cli-chat-proxy.grok.com");
    expect(headers.get(ROUTE)).toBe("/v1/responses");
    expect(headers.get("authorization")).toBe("Bearer provider-secret");
    expect(JSON.parse(headers.get(MANIFEST)!)).toEqual(expect.arrayContaining(["authorization", "x-request-tag"]));
  });

  it("maps a VPC proxy failure to a sanitized transport error", async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((line: string) => { errors.push(line); });
    const binding = {
      fetch: vi.fn(async () => {
        throw new Error("ProxyError: connection_refused Bearer codex_access");
      })
    };
    try {
      await expect(forwardResponses(
        new Request("https://relay.test/v1/responses", { method: "POST" }),
        egressProxyTransport(env({ CODEX_EGRESS: binding }), "/backend-api/codex/responses"),
        deps(vi.fn()), requestContext(), token(), new URL("/backend-api/codex/responses", CHATGPT), bodyStream()
      )).rejects.toMatchObject({ status: 502, code: "codex_upstream_transport_error" });
    } finally {
      spy.mockRestore();
    }
    const logged = errors.join("\n");
    expect(logged).toContain("connection_refused");
    expect(logged).not.toContain("codex_access");
    expect(logged).not.toContain("egress-secret");
  });
});
