# Product surfaces and authority

This page owns host, grant, provider and resource-authority boundaries. Exact executable method/path registration remains in `src/plans/execution-plans.ts`; Worker host routing remains in `wrangler.jsonc`. [Organization access](organization-access.md) defines the accepted control-plane target. The provider route catalog is not expanded by that design.

## Human console and operator API

| Host/interface | Authentication | Authorization |
| --- | --- | --- |
| Dedicated `ADMIN_DASHBOARD_HOST`, currently `mini-proxy.uniweaver.com` | Feishu authorization code, then host-only session cookie | Current D1 active user, then self ownership or admin role |
| Console `/me/*` and native `/me/ui/*` | Same verified email principal | Current user only, including for an admin |
| Console `/admin/*` and native `/admin/ui/*` | Same verified email principal | Current active admin; object/lifecycle safeguards |
| `api.trustedtunnel.app/admin/*` | `Authorization: Bearer <ADMIN_SECRET>` | Restricted operator bootstrap, break-glass and recovery; not browser login |

All console browser writes require the central same-origin mutation guard. JSON mutations are not exempt. An API-host operator route must never accept the console session as a substitute; the dashboard must never accept `ADMIN_SECRET` as a login fallback.

The console session lasts 8 hours. Alternate hosts must not bypass the same Worker authentication boundary.

## Client ingress and gates

| Surface | Host | Exact issuable grant | Credential slot |
| --- | --- | --- | --- |
| Codex | `api.trustedtunnel.app` | `surface:codex:production` | `chatgpt_production` |
| Grok | `grok.trustedtunnel.app` | `surface:grok:production` | `grok_production` |
| Explicit xAI API | `xai.trustedtunnel.app` | `surface:xai:production` | `grok_production` |

Each row is one Provider profile in [`src/plans/execution-plans.ts`](../../src/plans/execution-plans.ts). A plan derives its host, grant, protocol and credential slot from that profile. Explicit xAI keeps the Grok production slot and shared-team authority. This classification does not add Runtime OAuth or a second route selector.

All use Agency Relay bearer API keys. Browser Access cookies, application role and another surface's grant never imply a client grant. No interactive login redirect is inserted into client API paths.

Admission requires a valid/unexpired key, active owning user, exact key grant, supported Execution Plan, usable stored binding, and an effective credit policy that permits the plan's charge. A personal policy overrides the organization default; a missing final policy fails closed. A finite zero cap permits otherwise-authorized zero-charge operations. See [credits](../operate/credits.md) for policy and issuance rules.

Defaults choose credentials only when a new key is issued. Runtime uses `api_key_surface_credentials`; replacements copy those bindings. Missing bindings fail closed. A default change does not silently reassign old keys.

## Codex

For shared organization credentials, canonical Codex ingress on `api.trustedtunnel.app` uses these exact registered Execution Plans. Registration defines transport routing, not proof of a successful provider business outcome:

- `GET /backend-api/codex/models` → shim `/models` → `https://chatgpt.com/backend-api/codex/models`;
- `POST /backend-api/codex/responses` → shim `/responses` → `https://chatgpt.com/backend-api/codex/responses`;
- `POST /backend-api/codex/realtime/calls` → shim `/realtime/calls` → `https://chatgpt.com/backend-api/codex/realtime/calls`;
- `POST /backend-api/codex/live` → shim `/live` → `https://chatgpt.com/backend-api/codex/live`;
- `POST /backend-api/transcribe` → shim `/transcribe` → `https://chatgpt.com/backend-api/transcribe`.

Transcription is that separate native path. It is not `/backend-api/codex/audio/transcriptions`. WebSocket `GET /backend-api/codex/responses` stays the typed `426` rejection. The HTTP shim does not forward Upgrade, and Agency Relay does not carry WebRTC UDP.

**Member-owned ChatGPT plan.** An explicitly bound personal key uses the same Codex ingress for two operations only: model discovery and HTTP Responses. After owner/credential admission, the relay sends only the selected member's authorized bearer to the fixed public `https://api.openai.com/v1/models` or `/v1/responses`. There is no shim, ChatGPT backend credential, caller-supplied workspace header or shared fallback. Audio, live/realtime and WebSockets are not personal-plan capabilities.

Use a model offered by the selected account. Send `stream:true`, `store:false`, and the full conversation input on each turn, not `previous_response_id`. The relay preserves the request body rather than translating unsupported Codex tools or fields. A terminal `response.completed` confirms a successful streaming result; HTTP 200 alone does not. Local native-client loopback verifies the stateless request shape, not the provider's acceptance of every tool a production Codex build emits. Hosted registration, supported tools and a real two-turn conversation must be verified before enabling an actual account. See [provider request contract](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference), [preview limits](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) and [credential operations](../operate/credentials.md).

Previously configured clients may still call the same operations at the exact legacy paths `GET /v1/models`, `POST /v1/responses`, `POST /v1/realtime/calls`, `POST /v1/live`, and `POST /v1/audio/transcriptions`. Those paths are aliases onto the canonical plans. The alias copies method, query, headers and body unchanged. It does not convert a public-API JSON body into a ChatGPT backend body, and it does not make an old `/v1` client select backend-only request shapes. WebSocket `GET /v1/responses` aliases to the same `426`. Any other method or Upgrade on an aliased path fails closed with the canonical plan's method rule.

Verified end-user capability scope excludes `POST /backend-api/codex/live` and `POST /backend-api/transcribe`, including their exact legacy aliases. These retained opaque transports have no verified producer/wire contract or successful terminal business result. Do not present route registration as verified Live creation or file transcription support. Current Codex backend WebRTC sessions use `realtime/calls`, including FramelessBidi sessions; the non-backend Live branch does not establish a ChatGPT backend Live contract.

Unregistered host/method/path/Upgrade combinations fail closed without a Provider Attempt or Credit charge. This does not require body validation or conversion for retained opaque transports.

These Codex paths are not plans and must not reach a provider or a ledger charge: `POST /v1/audio/speech`, WebSocket `GET /v1/realtime`, WebSocket `GET /v1/live`, WebSocket `GET /v1/live/{call_id}`, and native-looking copies such as `/backend-api/codex/audio/speech`. Only personal-plan model discovery and HTTP Responses use `api.openai.com`. Native ChatGPT Realtime WebSocket and subscription speech remain unproven; they are not implemented here.

New Codex setup files, console downloads and examples use only `https://api.trustedtunnel.app/backend-api/codex`. Grok and xAI stay on their own `/v1` origins. A `base_url` ending in `/backend-api/codex` is necessary for Codex to choose the ChatGPT realtime JSON shape, but it is not sufficient for every first-party gate. Codex `supports_codex_backend_routes` also requires provider name `OpenAI`, and `uses_codex_backend` requires a compatible auth mode without `experimental_bearer_token`. Generated setup keeps `name = "Agency Relay Codex"` and `experimental_bearer_token` so Agency Relay API keys keep working. That combination does not advertise full first-party Codex fidelity.

Shared Models and Responses use the selected ChatGPT credential through the Codex egress shim. The ChatGPT backend has no `/responses/compact` path. Context compaction is a `compaction_trigger` input item on canonical `POST /backend-api/codex/responses`. Realtime call creation, Live call creation and transcription use the same ChatGPT credential. Bodies stay opaque.

Codex client voice uses Realtime/WebRTC call creation rather than a speech REST path. Do not infer new provider support from the console service name.

## Grok

`GET /v1/models` and `POST /v1/responses` target the official CLI gateway `https://cli-chat-proxy.grok.com`. Models are forwarded directly; Agency Relay does not cache, filter, rebuild or invent a fallback catalog. Provider-reported response models may differ from requested or advertised names. The gateway catalog is not an external client's release-bundled catalog authority.

Other admitted Grok plans target `https://api.x.ai` using the bound Grok production subscription credential:

| Group | Exact paths |
| --- | --- |
| Direct tasks | `POST /v1/chat/completions`, `POST /v1/tts`, `POST /v1/stt` |
| Catalogs | `GET /v1/language-models`, `/v1/image-generation-models`, `/v1/video-generation-models`, `/v1/tts/voices` and the corresponding `{model_id}` or `{voice_id}` detail paths |
| Tokenization | `POST /v1/tokenize-text` |
| Images | `POST /v1/images/generations`, `POST /v1/images/edits` |
| Videos | `POST /v1/videos/generations`, `/v1/videos/edits`, `/v1/videos/extensions`; owner-bound `GET /v1/videos/{request_id}` |
| Files | `POST /v1/files`; owner-bound `GET /v1/files/{file_id}`, `GET /v1/files/{file_id}/content`, `DELETE /v1/files/{file_id}` |

These are exact registration families, not prefix wildcards. Generic CLI-gateway model details, xAI Responses create/retrieve/delete/compact, deferred Chat retrieval, team-wide file listing, file update, chunked upload and public-URL management are not ordinary Grok-surface contracts. An opaque Chat body may request a deferred operation, but without a supported retrieval route Agency Relay does not promise an end-to-end deferred lifecycle.

Files upload binds returned provider IDs to the creating Agency Relay user before exposing them. Video start/poll uses bounded control-response observation and HMAC-only ownership state. Storage outputs are bound only where the exact plan owns that projection; raw IDs, temporary URLs, prompts and media are not persisted. Image output expiry is not guessed across independent files. Provider 404/delete can retire a matching projection.

Owner checks protect the declared Grok Files/video routes. Opaque media request bodies are not recursively inspected: an embedded provider file ID acts as a provider capability, not a new promise of comprehensive payload-level tenant isolation.

## Explicit xAI API: shared-team authority

The xAI hostname exists because its `/v1/models` and `/v1/responses` have different semantics from the Grok CLI gateway. It uses a separate exact grant, but not a separate credential-slot type:

```text
Agency Relay key + surface:xai:production + current entitlement
 -> key's explicit xAI binding and its owner's current grant to that connection
 -> fresh Grok production subscription authority
 -> exact api.x.ai plan
```

**This surface is not per-Agency Relay-user resource-isolated.** It can list/control shared provider-team resources and obtain a derived short-lived provider credential through the admitted client-secret endpoint. Application RBAC and private `/me` pages do not change that upstream authority. An administrator separately grants a member or service account access to a named Relay connection. The server checks that grant at key issuance, replacement, connection migration and request admission. Changing the personal cap or organization default changes the spending policy only. Initial xAI default is zero.

Revoking a connection grant or changing a user's role or allowance cannot revoke a provider credential already derived and returned by the provider. Nor can it retroactively terminate an existing opaque WebSocket. Keep these residual boundaries visible in administrator approval and release review. Narrowing the xAI API to owner-isolated routes would be a separate product change, not an implicit consequence of RBAC.

The exact xAI allowlist is:

| Group | Methods/paths |
| --- | --- |
| Read/catalog | `GET /v1/models`, `/v1/models/{model_id}`, `/v1/language-models`, `/v1/language-models/{model_id}`, `/v1/image-generation-models`, `/v1/image-generation-models/{model_id}`, `/v1/video-generation-models`, `/v1/video-generation-models/{model_id}`, `/v1/tts/voices`, `/v1/tts/voices/{voice_id}`, `/v1/custom-voices`, `/v1/batches`, `/v1/files` |
| Inference | `POST /v1/tokenize-text`, `/v1/chat/completions`, `/v1/tts`, `/v1/stt`, `/v1/responses`, `/v1/responses/compact`, `/v1/images/generations`, `/v1/images/edits`, `/v1/videos/generations`, `/v1/videos/edits`, `/v1/videos/extensions` |
| Deferred/response/video lifecycle | `GET /v1/chat/deferred-completion/{request_id}`, `GET /v1/responses/{response_id}`, `DELETE /v1/responses/{response_id}`, `GET /v1/videos/{request_id}` |
| Files | `POST /v1/files`; `GET /v1/files/{file_id}`, `GET /v1/files/{file_id}/content`, `DELETE /v1/files/{file_id}`; `POST /v1/files/{file_id}/public-url`, `POST /v1/files/{file_id}/public-url/revoke` |
| Batches | `POST /v1/batches`; `GET /v1/batches/{batch_id}`, `GET /v1/batches/{batch_id}/requests`, `GET /v1/batches/{batch_id}/results`; `POST /v1/batches/{batch_id}/requests`, `POST /v1/batches/{batch_id}:cancel` |
| Search/derived authority | `POST /v1/documents/search`, `POST /v1/realtime/client_secrets` |
| WebSocket | `GET` with upgrade on `/v1/responses`, `/v1/tts`, `/v1/stt`, `/v1/realtime` |

All xAI plans transparently target `https://api.x.ai`. Caller credentials, CLI-only helper headers and inappropriate handshake metadata are removed; the refreshed bound bearer is injected. HTTP bodies and WebSocket frames remain opaque. Accepted sockets use the existing half-open-aware bidirectional relay. Ordinary Grok owner-binding modes are not silently applied to this hostname.

Management API, `management-api.x.ai`, custom-voice mutations, `PUT /v1/files/{file_id}` and every unlisted endpoint remain closed. Endpoint conformance is not equivalence to an official xAI API-key contract. A direct success on one endpoint never authorizes a wildcard. New plans require exact same-authority evidence before admission.

## Upstream client identity

Plan-declared compatibility identity is `codex_cli`, `grok_build`, or `none`. It never authenticates a caller, selects a credential, or changes grants.

For shared Codex credentials, `codex.models` and `codex.responses` select `codex_cli`. Personal authorized requests use only the public HTTP credential and do not impersonate a Codex client. `grok.production.models` and `grok.production.responses` select `grok_build`. Direct xAI-backed Grok plans, xAI API plans, Codex transcriptions/realtime/live and the local Codex WebSocket rejection select `none`.

A native Codex bundle includes official Originator/User-Agent and, for models, one matching client version. A Grok bundle includes matching version, identifier and User-Agent; optional client mode must be interactive or headless. Preserve a complete native bundle as a group, including older versions. Remove mixed/conflicting/incomplete bundles together and use only the reviewed stable-channel fallback when a valid adopted version exists. Never combine caller and fallback identity fields. Invalid channel candidates cannot replace a valid stored version; channel movement alone cannot change the reviewed wire shape.

## Observation and bytes

Each plan explicitly declares `responses`, `image`, `video`, or `none`. Do not infer metering from hostname. Direct Chat/TTS/STT, catalogs, Files and other opaque plans do not acquire token/media measurement by being exposed in a user dashboard.

Responses metadata enters `usage_daily`; image/video measurement enters `media_usage_daily`. Video terminal accounting stays exactly once. xAI image outputs do not acquire ordinary Grok owner binding; xAI video identifiers may be HMAC-held for accounting without becoming an authorization gate.

Observation failure leaves coverage unknown and cannot replace the client result. Preserve status, response bytes and encoding outside plan-owned safety rules; leave re-encoding to the Workers runtime rather than incorrectly marking decoded bytes manually compressed. The client-secret response is an intentional provider-secret delegation exception, remains opaque, and is never logged as content.

Details: [usage](../operate/usage.md), [Responses development](../develop/responses.md), and the exact source/test catalog.

## Runtime MCP authorization

Provider profiles above do not admit an MCP client. A Runtime client presents a resource-bound OAuth bearer to one exact resource. That grant is separate from an Agency Relay API key, a console session, and a Provider credential.

The canonical console origin owns the OAuth issuer role. The deployment configures an MCP origin separate from the console and Providers,
in the same Worker. The console configures each connector's path on that origin.
Exact discovery and
OAuth paths are listed in [Security](../../SECURITY.md#runtime-admission-and-lifecycle).
Public registration and token routes stay outside the console browser-write
guard. Consent and own-client revocation stay inside it; administrator Authority
Rebind remains the installation control operation, not a public OAuth route.
[Organization access](organization-access.md) owns that guard. Empty declarations
keep the OAuth surface closed. Protected MCP forwarding is a separate transport
boundary, not established by discovery or token issuance.

Each protected resource is the exact current installation URI. A
descendant path is a different resource. A bearer for one resource is rejected
by another. Production admission enforces the actual `runtime.use` consent for
installation use, not per-tool read-only authority. Advertising a scope does not
enforce it. Browser, Provider and operator credentials cannot replace that bearer.

Discovery advertises only the authorization-code response, authorization-code
and refresh-token grants, PKCE `S256`, and public-client authentication `none`.
Registration accepts one redirect URI and allocates an independent client ID;
it cannot replace an older registration. An HTTP loopback redirect on
`127.0.0.1`, `localhost`, or `::1` may change only its port. The verifier has
43–128 characters. Registration rejects client-secret/JWK authentication and
does not fetch unrecognized metadata. Production grant limits, protocol body
bounds and cleanup are owned by [Security](../../SECURITY.md#runtime-admission-and-lifecycle).
Synthetic identity, task output and controlled clocks are test inputs, not live
Feishu, upstream capability or transport-capacity evidence.

Runtime resources use one lowercase letter-led path segment (letters, digits
and hyphens, at most 64 characters). Two installations can share the MCP origin.
D1 reserves each full URL through creation, change and retirement. Path changes
invalidate the installation's client consent and close the old URL. There are no
aliases or redirects between these resources. The existing Stitch installation
retains `/google-stitch` until an administrator changes it.

The relay implements request-scoped POST to the exact resource. The
`google.stitch` profile fixes the upstream to `https://stitch.googleapis.com/mcp`.
The `lark.doc` profile fixes the upstream to `https://mcp.feishu.cn/mcp`.
The relay injects the admitted credentials and, for Feishu tool requests,
derives `X-Lark-MCP-Allowed-Tools` from current policy. An incoming path,
query, body, header or client version cannot set the upstream URL, header or
credential. No query is allowed. A present Origin must equal the resource origin.

Feishu tool discovery and execution share one policy. The member grants the client
access to the named service. Its candidate tools are those currently enabled by
the administrator, including tools added after consent. The catalogue can also
list tools without an execution mapping; those cannot be enabled. For a tool that
supports member identity, Relay uses UAT when the member token has the required scopes.
When those scopes are absent, a dual-identity tool can use TAT. A binding with
only a manual TAT can use application tools. A disconnected or expired UAT
does not establish missing scopes. Each call uses one identity with no retry
under a different identity. Discovery can merge one bounded JSON tool list per
identity. Earlier Feishu consent without an explicit tool list is invalid.

Feishu OpenAPI definitions are published from the pinned `AllToolsZh` catalog.
Relay serves their schemas under the same MCP URL and calls fixed Feishu OpenAPI
methods and paths for supported JSON tools. It resolves path parameters from
the registered schema, ignores client-supplied credential headers and applies
the same tool policy to both backends. Scope evidence comes from the selected
token. Resource access remains a Feishu decision. The combined tool list uses
bounded pages so authorized schemas do not need to fit in one response.

Both connector profiles accept `2024-11-05`, `2025-06-18`, `2025-11-25`, and `2026-07-28` in the envelope's `Mcp-Protocol-Version` header. The Feishu profile also accepts `2025-03-26`, the version its hosted service can negotiate during initialization. Other versions are rejected before dispatch. An absent version
during initialization is forwarded, not synthesized. The
2025 compatibility subset forwards initialize and notifications but supports
only stateless POST exchanges. Modern requests do not need a relay-owned
initialize step. Feishu compares the JSON-RPC envelope with routing headers.
The upstream owns tool parameter validation and negotiated versions.

GET/DELETE, Upgrade, `Mcp-Session-Id` and `Last-Event-ID` are unsupported.
They cannot authenticate or resume a session. An upstream session header is
rejected rather than exported as a working handle. A profile requiring persistent
session or resumability must not be enabled under this contract. Opaque
application handles still carry shared upstream authority, not per-member object
isolation.

Request projection preserves content negotiation/encoding, `Mcp-Protocol-Version`,
`Mcp-Method`, `Mcp-Name` and `Mcp-Param-*`, except connection-owned hop fields.
All other request headers are removed before credential injection. Response
projection permits content type/encoding/language, the three named MCP headers
and Retry-After; custom headers, cookies, credentials, redirects and upstream
authentication challenges are not exported. When the complete forwarded bytes
are available without waiting for upstream I/O and are at most 64 KiB, the response
carries `Content-Length` equal to that exact count. An upstream length is not copied.
A longer body or one that still requires asynchronous delivery stays a
pull-driven stream and has no `Content-Length`. Responses are no-store. JSON/SSE
bytes and SSE envelopes remain opaque except for Feishu discovery.
Feishu client requests have a 1 MiB bound. Relay reads the JSON-RPC
method and tool name, checks matching routing headers, and limits each of the
two upstream JSON discovery results to 256 KiB. Tool arguments and tool-call
results pass through. Workers own content re-encoding.

Upstream 3xx is rejected as 502 without following Location. Upstream 401/403 is
mapped to 502 `upstream_credential_unavailable`, without its body/challenge or
an Agency Relay OAuth re-login instruction. An absent/failed exact secret read
returns 503 before dispatch. Other upstream statuses and bodies are preserved.
The downstream OAuth challenge remains exclusively the admission owner's rule.

The V1 transport envelope is a streamed request of at most 8 MiB, a
sixty-second idle upload/header/response-read limit, and a ten-minute admission lease.
Other profiles have no aggregate response-byte cap or JSON parse. The Worker cancels its
relay at lease expiry or client disconnect and releases admission on EOF/error;
it does not claim that the upstream tool action was undone. The OAuth authority
owns at most four outstanding leases per member/installation and sixteen per
installation, without holding response streams. Expired leases are removed
before admission; recovery cannot reuse a lease or replay an upstream request.
The idle read timer runs while a read waits, not while downstream backpressure
withholds a pull. The absolute lease still bounds that hold. A declared oversize
Content-Length rejects before dispatch; an unknown-length upload can be stopped
after partial delivery. It cannot undo a tool action. Each admitted HTTP request
has at most one tool execution dispatch. Mixed-identity Feishu discovery may
issue two list requests. Client retry is a distinct request. Provider Responses
limits remain unchanged.

The request path uses one primary D1 authority snapshot, one OAuth admission
transaction with capacity reservation, exact secret-owner reads and one terminal
release. Terminal recording is background work and cannot pull ahead or delay
close/cancel. The OAuth owner retains only the newest admitted request's completed
transport facts per member/installation, with a thirty-day cleanup horizon:
client authorization
reference, profile/Authority Revision, attempt/status/category, timings and observed
byte counts. These counts describe stream chunks seen by Agency Relay, not encoded
network volume or provider billing. Older delayed completion cannot replace newer
facts. Cleanup can be delayed. Failed recording stays unknown; stale leases expire. No per-event write,
tool count, semantic success, token/cost measurement or Provider ledger entry is
created. HTTP 200 or clean SSE EOF is not a tool outcome.

The local Worker fixture tests connector isolation and exact header projection.
The native Codex fixture uses real OAuth and MCP handlers to discover and call a
synthetic tool. Its completion marker comes from the local upstream. Deployed
reachability and completed vendor tasks require evidence from the deployed surface.

Codex may still authenticate to the existing Provider surface with a static API key or access token. Those Provider plans stay unchanged.

The grant authority is one Durable Object transaction, as stated in [Security](../../SECURITY.md). Source availability does not activate a production installation or call Stitch.

## Non-product ingress and health

Staging hostnames are not product ingress; subscription environment remains metadata where present. Antigravity, Claude and Gemini are not added by this design. `GET /healthz` on Worker/egress proves process liveness only, not organization admission, credential readiness, catalogs or a completed task.
