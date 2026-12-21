import egressProtocol from "../../deploy/egress-proxy/egress-protocol.json" with { type: "json" };
import { HttpError } from "../errors";
import { requestEgress } from "./settings";
import type { UpstreamEgress } from "../plans/upstreams";

/**
 * Egress sits below every forwarder, like a system proxy setting: callers fetch the real upstream
 * URL and this wrapper decides, from the destination origin alone, how the request leaves.
 *
 * - direct: the wrapped fetch.
 * - proxy: the same request sent to the egress proxy over the `EGRESS_PROXY` Workers VPC binding.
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
  TRANSPORT_TRACE_HEADER
];

/** The platform fixes the binding's destination; this reserved host only fills `Host`. */
const EGRESS_PROXY_VPC_ORIGIN = "http://egress-proxy.internal";

declare global {
  interface Env {
    /**
     * Workers VPC Service binding to the egress proxy. Production-only: the public template
     * declares none (local `wrangler dev` cannot emulate VPC Services), and release control
     * adds it from private settings.
     */
    EGRESS_PROXY?: Fetcher;
  }
}

/** A proxied origin without its binding or secret: this deployment's fault, never sent. */
export class EgressConfigurationError extends HttpError {
  declare readonly code: "missing_egress_proxy_binding" | "missing_egress_proxy_secret";
  constructor(code: EgressConfigurationError["code"], message: string) {
    super(500, message, "server_error", code);
  }
}

type EgressProxyEnv = { EGRESS_PROXY?: unknown; EGRESS_PROXY_SECRET?: string };

function egressProxy(env: EgressProxyEnv): { fetch: Fetcher["fetch"]; secret: string } {
  const binding = env.EGRESS_PROXY as { fetch?: unknown } | null | undefined;
  if (!binding || typeof binding.fetch !== "function") {
    throw new EgressConfigurationError("missing_egress_proxy_binding", "EGRESS_PROXY binding is required");
  }
  if (!env.EGRESS_PROXY_SECRET) {
    throw new EgressConfigurationError("missing_egress_proxy_secret", "EGRESS_PROXY_SECRET is required");
  }
  const proxy = binding as Pick<Fetcher, "fetch">;
  return { fetch: (input, init) => proxy.fetch(input, init), secret: env.EGRESS_PROXY_SECRET };
}

/** Whether a proxied request could leave: the binding and its secret are both configured. */
export function egressProxyReady(env: EgressProxyEnv): boolean {
  try { egressProxy(env); return true; } catch { return false; }
}

const underlying=new WeakMap<typeof fetch,typeof fetch>();
/**
 * `baseFetch` with the egress policy applied. A proxied origin with a missing binding or secret
 * rejects before anything is sent.
 */
export function egressFetch(env: EgressProxyEnv & { DB: D1Database }, wrapped: typeof fetch, options:{
  context?:{egress?:UpstreamEgress};
  /** This wrapper's requests to `origin` use `egress` whatever the stored policy says. */
  once?:{origin:string;egress:UpstreamEgress};
}={}): typeof fetch {
  const baseFetch=underlying.get(wrapped)??wrapped;
  const send:typeof fetch=async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input));
    const headers = new Headers(init?.headers ?? request?.headers);
    const trace = headers.get(TRANSPORT_TRACE_HEADER);
    const marked = EGRESS_CONTROL_HEADERS.some(name => headers.has(name));
    for (const name of EGRESS_CONTROL_HEADERS) headers.delete(name);

    const websocket=headers.get("upgrade")?.toLowerCase()==="websocket";
    const choice=await requestEgress(env.DB, url.origin, websocket, options.once);
    if(options.context) options.context.egress=choice;
    if (choice==="direct") {
      return marked ? baseFetch(input, { ...init, headers }) : baseFetch(input, init);
    }
    const proxy = egressProxy(env);
    const manifest = [...headers.keys()].map(name => name.toLowerCase()).sort();
    headers.set(egressProtocol.manifestHeader, JSON.stringify(manifest));
    headers.set(egressProtocol.secretHeader, proxy.secret);
    headers.set(egressProtocol.originHeader, url.origin);
    headers.set(TRANSPORT_TRACE_HEADER, trace ?? crypto.randomUUID());
    const forwarded: RequestInit = request
      ? { method: request.method, body: request.body, redirect: request.redirect, signal: request.signal, ...init }
      : { ...init };
    return proxy.fetch(`${EGRESS_PROXY_VPC_ORIGIN}${url.pathname}${url.search}`, { ...forwarded, headers });
  };
  underlying.set(send,baseFetch);
  return send;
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
