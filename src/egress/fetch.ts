import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json" with { type: "json" };
import { HttpError } from "../errors";
import { originEgress } from "../plans/upstreams";

/**
 * Egress sits below every forwarder, like a system proxy setting: callers fetch the real upstream
 * URL and this wrapper decides, from the destination origin alone, how the request leaves.
 *
 * - direct: the wrapped fetch.
 * - proxy: the same request sent to the egress proxy over the `CODEX_EGRESS` Workers VPC binding.
 *   The request line keeps the upstream path and query. Control headers carry the upstream origin,
 *   the shared secret, the names of the headers the proxy may forward and the transport trace.
 *
 * Nothing falls back from one egress to the other.
 */

/** A forwarder may set this to correlate its own diagnostics with the proxy's. */
export const TRANSPORT_TRACE_HEADER: string = egressProtocol.transportTrace.header;

/** Names the egress protocol owns on the Worker-to-proxy hop. Never caller or upstream data. */
export const EGRESS_CONTROL_HEADERS: readonly string[] = [
  egressProtocol.secretHeader,
  egressProtocol.manifestHeader,
  egressProtocol.originHeader,
  egressProtocol.routeHeader,
  TRANSPORT_TRACE_HEADER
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

function egressProxy(env: EgressProxyEnv): { fetch: Fetcher["fetch"]; secret: string } {
  const binding = env.CODEX_EGRESS as { fetch?: unknown } | null | undefined;
  if (!binding || typeof binding.fetch !== "function") {
    throw new HttpError(500, "CODEX_EGRESS binding is required", "server_error", "missing_codex_egress_binding");
  }
  if (!env.CODEX_EGRESS_SECRET) {
    throw new HttpError(500, "CODEX_EGRESS_SECRET is required", "server_error", "missing_codex_egress_secret");
  }
  const proxy = binding as Pick<Fetcher, "fetch">;
  return { fetch: (input, init) => proxy.fetch(input, init), secret: env.CODEX_EGRESS_SECRET };
}

/**
 * `baseFetch` with the egress policy applied. `route` is an optional label, such as the plan's
 * path template `/backend-api/tbo/{dot}`, that the proxy logs because it never logs a path.
 * A proxied origin with a missing binding or secret rejects before anything is sent.
 */
export function egressFetch(env: EgressProxyEnv, baseFetch: typeof fetch, route?: string): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    const headers = new Headers(init?.headers ?? request?.headers);
    const trace = headers.get(TRANSPORT_TRACE_HEADER);
    const marked = EGRESS_CONTROL_HEADERS.some(name => headers.has(name));
    for (const name of EGRESS_CONTROL_HEADERS) headers.delete(name);

    if (originEgress(url.origin, headers.get("upgrade")?.toLowerCase() === "websocket") === "direct") {
      return marked ? baseFetch(input, { ...init, headers }) : baseFetch(input, init);
    }
    const proxy = egressProxy(env);
    const manifest = [...headers.keys()].map(name => name.toLowerCase()).sort();
    headers.set(egressProtocol.manifestHeader, JSON.stringify(manifest));
    headers.set(egressProtocol.secretHeader, proxy.secret);
    headers.set(egressProtocol.originHeader, url.origin);
    if (route !== undefined) headers.set(egressProtocol.routeHeader, route);
    headers.set(TRANSPORT_TRACE_HEADER, trace ?? crypto.randomUUID());
    const forwarded: RequestInit = request
      ? { method: request.method, body: request.body, redirect: request.redirect, signal: request.signal, ...init }
      : { ...init };
    return proxy.fetch(`${EGRESS_PROXY_VPC_ORIGIN}${url.pathname}${url.search}`, { ...forwarded, headers });
  };
}

/** Metadata-only readiness. Never performs a request and never exposes binding identity. */
export function egressProxyReadiness(env: EgressProxyEnv): "configured" | "missing" {
  try {
    egressProxy(env);
  } catch {
    return "missing";
  }
  return "configured";
}
