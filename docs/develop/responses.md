# Responses and adapter development

Use this page for Responses adapters, model discovery, egress, transport probes and Worker releases. Organization console work is governed by [organization-access.md](../product/organization-access.md); it must preserve the proxy boundaries below.

## Ownership

Agency Relay owns authentication, exact grants/plans, current surface admission, stored credential bindings/slots, secret/header isolation, declared compatibility metadata, metadata accounting, redirect containment and cancellation propagation. Providers own payload validity, model semantics, accepted error bodies and their protocol behavior. External clients own their sessions, tools, compaction and UI.

The organization redesign separates browser email principals from client API keys. Do not make a proxy client perform Feishu login, infer grants from an admin role, choose today's default credential at request time, or skip disabled-surface checks because a plan has zero charge.

Bodies and WebSocket frames remain opaque outside exact owned contracts. No general parse, repair, conversion, fallback provider or payload-based route inference belongs in this work.

## Plan-declared metering

Each exact Execution Plan selects `responses`, `image`, `video` or `none`. Neither hostname nor the console's reporting needs can infer an observer.

The client-facing path preserves status, provider headers, encoding and bytes. For an exact HTTP 200 Responses request already classified as SSE by the caller's exact `Accept: text/event-stream`, Agency Relay may complete a missing Content-Type with `text/event-stream` only under the existing plan-owned policy. It never overwrites a provider header or applies this to an error response. Codex owns this in its adapter; the exact Grok/xAI Responses plans declare their equivalent policy.

A bounded observer may consume only proven terminal metadata. It follows the client stream, stops on cancellation and must not keep draining upstream only for accounting. A failure cannot replace an otherwise successful client result. Do not make canonical control-plane mutation audit a new blocking dependency of provider-response observation.

When a Codex Responses HTTP 200 omits Content-Type and the exact SSE Accept
rule does not apply, the metering observer classifies up to 4 KiB of the
decoded stream. It feeds recognized SSE or JSON to the existing terminal
parser, including the sampled bytes exactly once. Unknown data stays unmetered.
This decision never sets response headers, changes routing, or reads ahead of
the client. The separate wire diagnostic shares the classifier. See the
[diagnostic fields](../operate/debug-transport.md#codex-502-and-transport).

Unary Responses usage requires complete receipt; SSE usage comes from a supported terminal event. Decode supported compression only where observation requires it without changing client bytes. Retain valid provider cost ticks exactly. Missing, malformed, partial, over-limit, cancelled or unsupported observation stays unknown, not zero. Image/video use the media ledger rather than zero-token Responses rows.

Credit admission is separate: an admitted charge is not computed from those observations or refunded based on guessed provider billing. See [credits](../operate/credits.md) and [usage](../operate/usage.md).

Codex Responses forwards upstream overload responses and their retry advice
through the same client-facing path. The client decides when to retry.

## Evidence and release

Before asserting wire compatibility, connect producer, wire type, ownership, consumer and behavioral test. A provider possibly accepting a payload is not evidence that a supported client sends it. Exact source plan registration remains authoritative; new capabilities require their own contract.

Use [gates.md](gates.md): relevant L0/L1 before submission, L2 for a changed deployed boundary, and the bounded semantic/release evidence required by [release.md](../operate/release.md). Do not run paid live calls for documentation-only work.

## Forwarding and egress

Forwarding is chosen by transport, never by upstream or egress. One Codex HTTP forwarder in [the Codex adapter](../../src/codex/adapter.ts) serves every Codex HTTP operation on whichever upstream its plan names, Models included; the Responses plan declares a response observer and takes the same forwarder with that observer attached. A WebSocket takes the transparent relay because a handshake and a frame relay are a different transport. [The Codex executor](../../src/codex/execute.ts) never compares plan ids: which credential goes upstream, which request an operation accepts, which owner-bound media resource it names or creates and whether it records an admission receipt are properties the [Execution Plan](../../src/plans/execution-plans.ts) declares. Every forwarder sends upstream only the caller headers that the one rule in [the transparent proxy adapter](../../src/proxy/adapter.ts) admits: caller credentials, provider identity, network identity and Agency Relay's own control headers never leave with a request. One rule in the same adapter governs what every forwarder returns: provider response headers are preserved, including the provider's own `Via` and `CF-*` diagnostics, and only connection-owned headers, credentials and session state, and Agency Relay's control headers are removed.

Egress sits beneath every forwarder, like a system proxy setting. Each [Execution Plan](../../src/plans/execution-plans.ts) declares its upstream and upstream path, never an egress, and forwarders fetch the real upstream URL. The [upstream table](../../src/plans/upstreams.ts) is the egress policy: one row per origin says whether its HTTP requests leave `direct` or through the `proxy`. [The egress fetch](../../src/egress/fetch.ts) is installed once where the Worker receives a request, so it applies that policy by destination origin to every outbound request the Worker makes, ChatGPT account reads included; an origin outside the table and every WebSocket leave directly, because the proxy carries HTTP only. Changing an origin's egress is a one-row change.

A proxied request uses only the `EGRESS_PROXY` Workers VPC Service binding. It keeps the upstream path and query; control headers carry the upstream origin, the names of the headers to forward, the shared secret and a transport trace ID. The [egress proxy](../../deploy/egress-proxy/server.mjs) is a forward proxy with no list of routes or upstreams: it authenticates the Worker and forwards to the https origin the Worker names. A new operation, a new upstream or a policy change therefore needs no proxy release. A missing binding or secret fails closed when the request is sent. ChatGPT HTTP uses the proxy because ChatGPT rejected HTTP requests originating from Cloudflare. That observation has not been rechecked: Worker-direct `chatgpt.com` Responses WebSockets and Worker-direct `api.openai.com` HTTP currently succeed. Direct requests never carry the proxy's control headers. No request falls back between egresses. Worker upload and deployment use the same computed Git SHA and exact `release $GIT_SHA` annotation.
