import egressProtocol from "../../deploy/egress-proxy/egress-protocol.json" with { type: "json" };
import { EGRESS_CONTROL_HEADERS } from "../../src/egress/fetch";

/** An upstream double: receives each request exactly as the real upstream would. */
export type UpstreamDouble = (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>;

/**
 * A stand-in egress proxy for tests that own a forwarder or route, not egress. The returned env
 * fragment makes every origin work whichever egress the policy selects: a direct request already
 * reaches `upstream`, and the `EGRESS_PROXY` binding re-issues each proxied request to `upstream`
 * as the real upstream request (origin header + proxied path and query, control headers removed,
 * method, body, redirect and signal kept). A test therefore sees `https://chatgpt.com/...` and
 * never the Worker-to-proxy hop. `upstream` is resolved per call, so a test may replace it.
 *
 * This is a fake that follows the protocol, not its oracle: tests/egress/fetch.test.ts owns the
 * wire (header names, manifest, secret, VPC origin, fail-closed binding).
 */
export function egressProxyTo(upstream: UpstreamDouble): Pick<Env, "EGRESS_PROXY" | "EGRESS_PROXY_SECRET"> {
  const proxy = {
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const proxied = new URL(input instanceof Request ? input.url : String(input));
      const headers = new Headers(init?.headers);
      const origin = headers.get(egressProtocol.controlHeaders.origin);
      if (!origin) throw new Error("The egress proxy stand-in received a request without an upstream origin");
      for (const name of EGRESS_CONTROL_HEADERS) headers.delete(name);
      return upstream(`${origin}${proxied.pathname}${proxied.search}`, { ...init, headers });
    }
  };
  return { EGRESS_PROXY: proxy as unknown as Fetcher, EGRESS_PROXY_SECRET: "egress-secret" };
}
