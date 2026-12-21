import { afterAll, describe, expect, it, vi } from "vitest";
import { fetchCodexAccountResource } from "../../src/codex/account";
import { codexCredentials } from "../../src/codex/execute";
import { egressFetch, egressProxyReadiness } from "../../src/egress/fetch";
import { forwardTransparentProxy } from "../../src/proxy/adapter";
import type { AppDependencies } from "../../src/types";
import type { FreshAccessToken } from "../../src/auth/token-records";
import { createTestD1 } from "../support/sqlite-d1";

// Independent oracle: the reserved host the VPC binding is addressed with and the proxy's
// control header names, written as literals rather than read from the shared protocol file.
const VPC_ORIGIN = "http://egress-proxy.internal";
const SECRET = "x-egress-secret";
const MANIFEST = "x-egress-manifest";
const ORIGIN = "x-egress-origin";
const TRACE = "x-egress-trace-id";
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

type EnvOverrides = Omit<Partial<Env>, "EGRESS_PROXY"> & { EGRESS_PROXY?: unknown };

/** Migrated and empty: no administrator override, so each origin takes its table default. */
const policy = createTestD1();
afterAll(() => policy.close());

function env(overrides: EnvOverrides = {}): Env {
  return {
    DB: policy.binding,
    EGRESS_PROXY_SECRET: "egress-secret",
    ...overrides
  } as Env;
}

function deps(fetchMock: AppDependencies["fetch"]): AppDependencies {
  return { fetch: fetchMock, now: () => new Date("2026-11-25T00:00:00.000Z") };
}

/** Dependencies as the router hands them to a forwarder: `direct` wrapped by the egress policy. */
function routed(vpcEnv: Env, direct: AppDependencies["fetch"]): AppDependencies {
  return deps(egressFetch(vpcEnv, direct));
}

function token(): FreshAccessToken {
  return { access_token: "codex_access", upstream_account_id: "acct_1" };
}

/** The one forwarder every Codex HTTP plan takes, with the connection's credential. */
function forwardCodex(
  request: Request,
  deps: AppDependencies,
  target: URL,
  body: ReadableStream<Uint8Array> | null = null
): Promise<Response> {
  return forwardTransparentProxy(request, deps, target, codexCredentials(token(), "none", null), body);
}

function bodyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("{\"input\":\"hi\"}"));
      controller.close();
    }
  });
}

describe("egress fetch", () => {
  it("sends a proxied origin to the binding with its path and query, naming origin and forwarded headers", async () => {
    const { binding, calls } = recordingBinding();
    const directFetch = vi.fn();

    await egressFetch(env({ EGRESS_PROXY: binding }), directFetch)(
      "https://chatgpt.com/backend-api/tbo/d~1?x=a%2Fb",
      {
        method: "PUT",
        headers: new Headers({ Authorization: "Bearer upstream", "X-Client": "c", [TRACE]: "2f1c7c0e-58a1-4d5a-9d0c-0d6a3a6f5b11" }),
        redirect: "manual"
      }
    );

    expect(directFetch).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${VPC_ORIGIN}/backend-api/tbo/d~1?x=a%2Fb`);
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.init.redirect).toBe("manual");
    expect(Object.fromEntries(new Headers(calls[0]!.init.headers))).toEqual({
      authorization: "Bearer upstream",
      "x-client": "c",
      [MANIFEST]: JSON.stringify(["authorization", "x-client"]),
      [SECRET]: "egress-secret",
      [ORIGIN]: CHATGPT,
      [TRACE]: "2f1c7c0e-58a1-4d5a-9d0c-0d6a3a6f5b11"
    });
  });

  it("owns the control headers: a caller value never reaches the proxy as authority or an upstream at all", async () => {
    const forged = () => new Headers({
      Accept: "application/json",
      [SECRET]: "forged", [MANIFEST]: "[\"cookie\"]", [ORIGIN]: "https://attacker.example"
    });
    const { binding, calls } = recordingBinding();
    const directFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("{}"));
    const upstreamFetch = egressFetch(env({ EGRESS_PROXY: binding }), directFetch);

    await upstreamFetch(`${CHATGPT}/backend-api/wham/usage`, { method: "GET", headers: forged() });
    const proxied = new Headers(calls[0]!.init.headers);
    expect(proxied.get(MANIFEST)).toBe(JSON.stringify(["accept"]));
    expect(proxied.get(SECRET)).toBe("egress-secret");
    expect(proxied.get(ORIGIN)).toBe(CHATGPT);
    expect(proxied.get(TRACE)).toMatch(/^[0-9a-f-]{36}$/);

    const directHeaders = forged();
    directHeaders.set(TRACE, "2f1c7c0e-58a1-4d5a-9d0c-0d6a3a6f5b11");
    await upstreamFetch("https://api.openai.com/v1/models?limit=1", { method: "GET", headers: directHeaders });
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    expect(directFetch.mock.calls[0]![0]).toBe("https://api.openai.com/v1/models?limit=1");
    expect(Object.fromEntries(new Headers(directFetch.mock.calls[0]![1]!.headers))).toEqual({ accept: "application/json" });
  });

  it("leaves a request to an origin outside the policy untouched", async () => {
    const { binding } = recordingBinding();
    const directFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response("{}"));
    const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" };

    await egressFetch(env({ EGRESS_PROXY: binding }), directFetch)("https://auth.example/oauth/token", init);

    expect(binding.fetch).not.toHaveBeenCalled();
    expect(directFetch).toHaveBeenCalledWith("https://auth.example/oauth/token", init);
    expect(directFetch.mock.calls[0]![1]).toBe(init);
  });

  it("sends a WebSocket directly whatever the origin's policy", async () => {
    const { binding } = recordingBinding();
    const directFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 426 }));

    await egressFetch(env({ EGRESS_PROXY: binding }), directFetch)(
      `${CHATGPT}/backend-api/codex/responses`, { method: "GET", headers: new Headers({ Upgrade: "websocket" }) }
    );

    expect(binding.fetch).not.toHaveBeenCalled();
    expect(directFetch.mock.calls[0]![0]).toBe(`${CHATGPT}/backend-api/codex/responses`);
  });

  it("fails closed on a missing binding or secret: nothing is sent and nothing falls back to a direct fetch", async () => {
    const directFetch = vi.fn();
    for (const missing of [undefined, null, {}, { fetch: "not-a-function" }]) {
      await expect(egressFetch(env({ EGRESS_PROXY: missing }), directFetch)(`${CHATGPT}/x`))
        .rejects.toMatchObject({ status: 500, code: "missing_egress_proxy_binding" });
    }
    const { binding } = recordingBinding();
    await expect(egressFetch(env({ EGRESS_PROXY: binding, EGRESS_PROXY_SECRET: "" }), directFetch)(`${CHATGPT}/x`))
      .rejects.toMatchObject({ status: 500, code: "missing_egress_proxy_secret" });
    expect(directFetch).not.toHaveBeenCalled();
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ EGRESS_PROXY: { fetch: () => Promise.reject(new Error("unused")) } }, "configured"],
    [{ EGRESS_PROXY: undefined }, "missing"],
    [{ EGRESS_PROXY: { fetch: "not-a-function" } }, "missing"],
    [{ EGRESS_PROXY: { fetch: () => Promise.reject(new Error("unused")) }, EGRESS_PROXY_SECRET: "" }, "missing"]
  ])("reports readiness of %j as %s without performing a request", (overrides, expected) => {
    expect(egressProxyReadiness(env(overrides as EnvOverrides))).toBe(expected);
  });
});

describe("forwarders beneath the egress policy", () => {
  it("sends models, account, responses and backend requests only through the binding", async () => {
    const { binding, calls } = recordingBinding();
    const directFetch = vi.fn();
    const realGlobalFetch = vi.spyOn(globalThis, "fetch");
    const vpcEnv = env({ EGRESS_PROXY: binding });
    const chatgpt = (path: string) => new URL(path, CHATGPT);

    await forwardCodex(
      new Request("https://relay.test/v1/models?client_version=0.99.0&x=a%2Fb"),
      routed(vpcEnv, directFetch),
      chatgpt("/backend-api/codex/models?client_version=0.99.0&x=a%2Fb")
    );
    await fetchCodexAccountResource(egressFetch(vpcEnv, directFetch), token(), "/backend-api/wham/usage");
    await forwardCodex(
      new Request("https://relay.test/v1/responses", { method: "POST" }),
      routed(vpcEnv, directFetch),
      chatgpt("/backend-api/codex/responses"), bodyStream()
    );
    await forwardCodex(
      new Request("https://relay.test/backend-api/files/file_1/uploaded", { method: "POST" }),
      routed(vpcEnv, directFetch),
      chatgpt("/backend-api/files/file_1/uploaded"), bodyStream()
    );

    expect(directFetch).not.toHaveBeenCalled();
    expect(realGlobalFetch).not.toHaveBeenCalled();
    realGlobalFetch.mockRestore();
    expect(calls.map(({ url, init }) => [init.method, url])).toEqual([
      ["GET", `${VPC_ORIGIN}/backend-api/codex/models?client_version=0.99.0&x=a%2Fb`],
      ["GET", `${VPC_ORIGIN}/backend-api/wham/usage`],
      ["POST", `${VPC_ORIGIN}/backend-api/codex/responses`],
      ["POST", `${VPC_ORIGIN}/backend-api/files/file_1/uploaded`]
    ]);
    for (const { init } of calls) {
      expect(init.redirect).toBe("manual");
      expect(new Headers(init.headers).get(ORIGIN)).toBe(CHATGPT);
    }
  });

  it("applies to a forwarder that knows nothing about egress", async () => {
    const { binding, calls } = recordingBinding();
    const directFetch = vi.fn();
    const response = await forwardTransparentProxy(
      new Request("https://relay.test/v1/responses?stream=1", {
        method: "POST", body: "{}", headers: { Authorization: "Bearer caller-key", "X-Request-Tag": "t" }
      }),
      routed(env({ EGRESS_PROXY: binding }), directFetch),
      new URL("/v1/responses", CHATGPT),
      {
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
    expect(headers.get(ORIGIN)).toBe(CHATGPT);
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
      await expect(forwardCodex(
        new Request("https://relay.test/v1/responses", { method: "POST" }),
        routed(env({ EGRESS_PROXY: binding }), vi.fn()),
        new URL("/backend-api/codex/responses", CHATGPT), bodyStream()
      )).rejects.toMatchObject({ status: 502, code: "provider_upstream_transport_error" });
    } finally {
      spy.mockRestore();
    }
    const logged = errors.join("\n");
    expect(logged).toContain("connection_refused");
    expect(logged).not.toContain("codex_access");
    expect(logged).not.toContain("egress-secret");
  });

  it("reports a missing egress binding as this deployment's error, not an upstream failure", async () => {
    await expect(forwardCodex(
      new Request("https://relay.test/v1/responses", { method: "POST" }),
      routed(env({ EGRESS_PROXY: undefined }), vi.fn()),
      new URL("/backend-api/codex/responses", CHATGPT), bodyStream()
    )).rejects.toMatchObject({ status: 500, code: "missing_egress_proxy_binding" });
  });
});
