# Responses and adapter development

Use this page for Responses adapters, model discovery, egress and transport probes. [Release operations](../operate/release.md) own Worker releases. Organization console work is governed by [organization-access.md](../product/organization-access.md); it must preserve the proxy boundaries below.

## Ownership

Agency Relay owns authentication, exact grants/plans, current surface admission, stored credential bindings/slots, secret/header isolation, declared compatibility metadata, metadata accounting, redirect containment and cancellation propagation. Providers own payload validity, model semantics, accepted error bodies and their protocol behavior. External clients own their sessions, tools, compaction and UI.

Browser email principals and client API keys are separate. Do not make a proxy client perform Feishu login, infer grants from an admin role, choose today's default credential at request time, or skip disabled-surface checks because a plan has zero charge.

Bodies and WebSocket frames remain opaque outside exact owned contracts. No general parse, repair, conversion, fallback provider or payload-based route inference belongs in this work.

## Plan-declared metering

Each exact Execution Plan selects `responses`, `image`, `video` or `none`. Neither hostname nor the console's reporting needs can infer an observer.

The client-facing path preserves status, provider headers, encoding and bytes. For an exact HTTP 200 Responses request already classified as SSE by the caller's exact `Accept: text/event-stream`, Agency Relay may complete a missing Content-Type with `text/event-stream` for every plan that observes Responses. It never overwrites a provider header or applies this to an error response. One rule in `src/proxy/adapter.ts` owns this for every forwarder.

A bounded observer may consume only proven terminal metadata. It follows the client stream, stops on cancellation and must not keep draining upstream only for accounting. A failure cannot replace an otherwise successful client result. Do not make canonical control-plane mutation audit a new blocking dependency of provider-response observation.

When a Responses HTTP 200 (Codex, Grok or xAI) omits Content-Type or sends an
empty value, and the exact SSE Accept rule does not apply, the metering observer classifies up to 4 KiB of the
decoded stream. It feeds recognized SSE or JSON to the existing terminal
parser, including the sampled bytes exactly once. Unknown data stays unmetered.
This decision never sets response headers, changes routing, or reads ahead of
the client. The separate wire diagnostic shares the classifier. See the
[diagnostic fields](../operate/debug-transport.md#codex-502-and-transport).

Unary Responses usage requires complete receipt; SSE usage comes from a supported terminal event. Decode supported compression only where observation requires it without changing client bytes. Retain valid provider cost ticks exactly. Missing, malformed, partial, over-limit, cancelled or unsupported observation stays unknown, not zero. Image/video use the media ledger rather than zero-token Responses rows.

Every plan also declares when its Provider Attempt settles. `terminalAt: "headers"` settles at the response headers (a WebSocket at its handshake) and leaves the body opaque; it is the default of the Codex and xAI profiles. `terminalAt: "body"` settles when the client body ends, after the plan's observers; Codex Responses, xAI Responses and media plans, and every Grok plan declare it. `bindsOutputFiles` marks a plan whose generated files become owner-bound before the client body may close. One rule in [the plan forward](../../src/proxy/plan-forward.ts) reads these properties and settles every Codex, Grok and xAI attempt: it is ok when the upstream accepted the request (HTTP 2xx, WebSocket 101) and, for a plan that settles at its body, the body reached the client to its end. A provider rejection records its upstream status and no error code; a client cancel during the body records `client_request_aborted`, a failed upstream read `provider_response_read_failed` and a rejected output binding `xai_file_binding_failed`. Every code a Provider Attempt can record is declared once in [the Provider Attempt module](../../src/proxy/provider-attempt.ts), and request history explains exactly that set. `executor` selects the executor module (Codex, or the Grok executor that also serves xAI) and `costBasis` what recorded usage is valued by. Every attempt, on every provider and transport, emits one metadata-only `provider_attempt_outcome` event (see [transport diagnostics](../operate/debug-transport.md#transport-trace-correlation)).

Credit admission is separate: an admitted charge is not computed from those observations or refunded based on guessed provider billing. See [credits](../operate/credits.md) and [usage](../operate/usage.md).

Codex Responses forwards upstream overload responses and their retry advice
through the same client-facing path. The client decides when to retry.

## Evidence and release

Before asserting wire compatibility, connect producer, wire type, ownership, consumer and behavioral test. A provider possibly accepting a payload is not evidence that a supported client sends it. Exact source plan registration remains authoritative; new capabilities require their own contract.

Use [gates.md](gates.md): relevant L0/L1 before submission, L2 for a changed deployed boundary, and the bounded semantic/release evidence required by [release.md](../operate/release.md). Do not run paid live calls for documentation-only work.

## Forwarding and egress

Forwarding is chosen by transport, never by provider, upstream or egress. One HTTP forwarder and one WebSocket relay in [the transparent proxy adapter](../../src/proxy/adapter.ts) serve every Codex, Grok and xAI operation on whichever upstream its plan names. Each sends the request once with `redirect: "manual"`, rejects every redirect without following it or exposing its `Location` (`502`, `api_error`, `upstream_redirect_rejected`), and classifies a fetch that fails once: a misconfigured egress keeps its own error, a cancelled client is `499 client_request_aborted`, and anything else is `502`, `api_error`, `provider_upstream_transport_error`. A plan that observes Responses takes the same forwarder with that observer attached. A WebSocket takes the relay because a handshake and a frame relay are a different transport. [The Codex executor](../../src/codex/execute.ts) never compares plan ids: which credential goes upstream, which request an operation accepts, which owner-bound media resource it names or creates and whether it records an admission receipt are properties the [Execution Plan](../../src/plans/execution-plans.ts) declares. Every forwarder sends upstream only the caller headers that the one rule in [the transparent proxy adapter](../../src/proxy/adapter.ts) admits: caller credentials, provider identity, network identity and Agency Relay's own control headers never leave with a request. One rule in the same adapter governs what every forwarder returns: provider response headers are preserved, including the provider's own `Via` and `CF-*` diagnostics, and only connection-owned headers, credentials and session state, and Agency Relay's control headers are removed.

Egress sits beneath every forwarder, like a system proxy setting. Each [Execution Plan](../../src/plans/execution-plans.ts) declares its upstream and upstream path, never an egress, and forwarders fetch the real upstream URL. The [upstream table](../../src/plans/upstreams.ts) defines the default HTTP policy. One row per origin says whether its HTTP requests leave `direct` or through the `proxy`. [The egress fetch](../../src/egress/fetch.ts) is installed once where the Worker receives a request, so it applies that policy by destination origin to every outbound request the Worker makes, ChatGPT account reads included; an origin outside the table and every WebSocket leave directly, because the proxy carries HTTP only. An administrator can override one declared origin on 服务路由 after reviewing both paths and confirming. The append-only `egress_changes` journal records actor, origin, old and new paths and time. Restoring the default appends a null selection. Each isolate caches a snapshot for up to 15 seconds. Existing requests keep their path. WebSockets always leave directly. Failed or missing checks never block a manual switch or cause an automatic switch.

The L1 check uses the manual HTTP forwarding primitive without credentials. A challenge or 403 indicates an edge refusal. A 401 can demonstrate application reachability. L2 uses an explicitly selected authorized binding and a zero-charge model catalog plan. It needs a usable model identifier. Some origins have no such plan. A shared ChatGPT account may flag direct access as unusual. The one-request egress selection cannot change policy. Results include time, location, HTTP status and duration. Traffic totals cover the last 24 hours by actual egress, excluding console probes and requests without an observed path. A recorded acceptance does not prove task completion.

A proxied request uses only the `EGRESS_PROXY` Workers VPC Service binding. It keeps the upstream path and query; control headers carry the upstream origin, the names of the headers to forward, the shared secret and a transport trace ID. The [egress proxy](../../deploy/egress-proxy/server.mjs) is a forward proxy with no list of routes or upstreams: it authenticates the Worker, requires the header manifest and exactly one transport trace, and forwards to the https origin the Worker names. It removes only the headers its own hop owns from the response; the adapter rule above remains the one response filter. A new operation, a new upstream or a policy change therefore needs no proxy release. A missing binding or secret fails closed when the request is sent. ChatGPT HTTP defaults to the proxy because ChatGPT rejected HTTP requests originating from Cloudflare. That observation has not been rechecked: Worker-direct `chatgpt.com` Responses WebSockets and Worker-direct `api.openai.com` HTTP currently succeed. Direct requests never carry the proxy's control headers. No request falls back between egresses.
