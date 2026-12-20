import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json" with { type: "json" };
import { HttpError } from "../errors";
import { upstreamEgress, type UpstreamTarget } from "../plans/upstreams";

/**
 * How a request leaves the Worker. The upstream table's egress policy says which egress an upstream
 * uses; this module is the only place that knows what each one does. Callers pass the plan and
 * never choose or fall back between egresses.
 *
 * - direct: a fetch from the Worker to the upstream URL.
 * - proxy: the same request sent to the egress proxy over the `CODEX_EGRESS` Workers VPC binding.
 *   The request line keeps the upstream path and query; control headers name the upstream origin,
 *   the route label the proxy logs in place of the path, and the header names it may forward.
 */
export interface UpstreamTransport {
  /** Sends one request to `url`. `transportTraceId` correlates Worker and proxy diagnostics. */
  fetch(url: URL, init: UpstreamRequestInit, transportTraceId?: string): Promise<Response>;
}

export type UpstreamRequestInit = Omit<RequestInit, "headers"> & { headers: Headers };

/** Names the egress protocol owns on the Worker-to-proxy hop. Never caller or upstream data. */
export const EGRESS_CONTROL_HEADERS: readonly string[] = [
  egressProtocol.secretHeader,
  egressProtocol.manifestHeader,
  egressProtocol.originHeader,
  egressProtocol.routeHeader,
  egressProtocol.transportTrace.header
];

/** The platform fixes the binding's destination; this reserved host only fills `Host`. */
const EGRESS_PROXY_VPC_ORIGIN = "http://codex-egress.internal";

declare global {
  interface Env {
    /**
     * Workers VPC Service binding to the egress proxy. Production-only: the public template
     * declares none (local `wrangler dev` cannot emulate VPC Services), and release control
     * adds it from private settings.
     */
    CODEX_EGRESS?: Fetcher;
  }
}

type EgressProxyEnv = { CODEX_EGRESS?: unknown; CODEX_EGRESS_SECRET?: string };

function withoutControlHeaders(source: Headers): Headers {
  const headers = new Headers(source);
  for (const name of EGRESS_CONTROL_HEADERS) headers.delete(name);
  return headers;
}

/**
 * The proxy egress for one route. Fails closed on a missing binding or secret before the caller
 * sends anything. `route` is the upstream path template, such as `/backend-api/tbo/{dot}`.
 */
export function egressProxyTransport(env: EgressProxyEnv, route: string): UpstreamTransport {
  const binding = env.CODEX_EGRESS as { fetch?: unknown } | null | undefined;
  if (!binding || typeof binding.fetch !== "function") {
    throw new HttpError(500, "CODEX_EGRESS binding is required", "server_error", "missing_codex_egress_binding");
  }
  const secret = env.CODEX_EGRESS_SECRET;
  if (!secret) {
    throw new HttpError(500, "CODEX_EGRESS_SECRET is required", "server_error", "missing_codex_egress_secret");
  }
  const proxy = binding as Pick<Fetcher, "fetch">;
  return {
    fetch(url, init, transportTraceId = crypto.randomUUID()) {
      const headers = withoutControlHeaders(init.headers);
      const manifest = [...headers.keys()].map(name => name.toLowerCase()).sort();
      headers.set(egressProtocol.manifestHeader, JSON.stringify(manifest));
      headers.set(egressProtocol.secretHeader, secret);
      headers.set(egressProtocol.originHeader, url.origin);
      headers.set(egressProtocol.routeHeader, route);
      headers.set(egressProtocol.transportTrace.header, transportTraceId);
      return proxy.fetch(`${EGRESS_PROXY_VPC_ORIGIN}${url.pathname}${url.search}`, { ...init, headers });
    }
  };
}

/** The transport the egress policy selects for a plan's upstream. */
export function resolveUpstreamTransport(
  env: EgressProxyEnv,
  directFetch: typeof fetch,
  plan: { readonly upstream: UpstreamTarget; readonly upgrade?: "websocket" }
): UpstreamTransport {
  if (upstreamEgress(plan.upstream.id, plan.upgrade) === "proxy") return egressProxyTransport(env, plan.upstream.path);
  return {
    fetch: (url, init) => directFetch(url.toString(), { ...init, headers: withoutControlHeaders(init.headers) })
  };
}

/** Metadata-only readiness. Never performs a request and never exposes binding identity. */
export function egressProxyReadiness(env: EgressProxyEnv): "configured" | "missing" {
  try {
    egressProxyTransport(env, "/");
  } catch {
    return "missing";
  }
  return "configured";
}
