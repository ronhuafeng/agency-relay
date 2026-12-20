# Product surfaces and authority

This page owns host, grant, provider and resource-authority boundaries. The execution plans in `src/plans/execution-plans.ts` include the personal backend methods shared with the egress shim in `deploy/codex-egress-shim/egress-protocol.json`; Worker host routing remains in `wrangler.jsonc`. [Organization access](organization-access.md) defines the accepted control-plane target. The provider route catalog is not expanded by that design.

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

## Capability discovery

Members can open **比较客户端能力** in their workspace. Administrators see the same catalog when issuing a key. Expand an interface count to see exact methods and paths. The catalog describes credential families, including partial implementations and candidates for testing. A key's actual grants, quota, upstream plan and model still apply.

- **已实测** applies to the named task on a test connection. It does not certify every model, account or adjacent operation. See the [API examples](../../tests/live/README.md#codex-api-examples) for reproducible checks.
- **未验证** indicates a registered transport without sufficient business-result evidence.
- **探索中** identifies a candidate interface without confirmed subscription support, including attempts the upstream rejected.
- **仅限个人连接** requires a member-owned ChatGPT connection. A dash means no integration for that service. It makes no claim about the provider's other products.
- Grok and explicitly delegated xAI share a credential family with different grants. An xAI operation does not confer equivalent access through Grok.

Document known capabilities even before implementation or successful upstream verification. Keep public routes tied to explicit plans and display their verification and authority separately.

## Codex

[Execution plans](../../src/plans/execution-plans.ts) own the exact method, path, Upgrade and Credit charge. Each plan also declares its upstream, egress and historical alias paths; [plan paths](../../src/plans/plan-paths.ts) rewrites aliases without converting bodies. Unmatched operations fail before admission.

Use the API key's bound ChatGPT credential for each attempt. A personal connection must pass owner, session and credential-generation checks. Never fall back to another connection. Relay requires a personal connection for voice preference writes, private rooms and content, video job creation and status, and temporary Realtime credentials. See the [personal API examples](../../tests/live/README.md#personal-subscription). A returned temporary credential can outlive Relay authorization and must be kept private.

- The Worker sends the HTTP shim each plan's declared ChatGPT path, such as `/backend-api/codex/responses` or `/backend-api/transcribe`, unchanged. With each request it names the plan's route template, such as `/backend-api/tbo/{dot}`. The shim forwards to the fixed `https://chatgpt.com` origin any method and `/backend-api/` path that matches its template, and logs only the template. The Worker's plan catalog alone decides which endpoints exist, so a new ChatGPT endpoint needs only a Worker release. Requests without a template, from Workers released before it, use a transition table in the shared [egress protocol](../../deploy/codex-egress-shim/egress-protocol.json). V2 compaction uses a `compaction_trigger` input on Responses.
- The Worker connects Responses WebSockets directly to the ChatGPT Responses path. Realtime and Live WebSockets go to fixed `api.openai.com/v1` paths. Standalone speech, audio translation, image variations, video creation and status, temporary Realtime credentials and hangup are exploratory HTTP operations on that origin. Replace the client bearer before dispatch. The HTTP shim carries no upgrades or WebRTC media.
- Bind call IDs from Location and file IDs from the creation envelope to the user, key and credential account before returning them. Store HMACs only. Sideband, hangup and file finalization require a matching binding within 24 hours. Clients PUT bytes to the issued upload URL, then confirm the upload. Signed download URLs and optional voice preview URLs are also dynamic. Keep Relay and subscription credentials off third-party storage requests. The gateway has no arbitrary URL forwarding route.
- Each admitted socket handshake costs one Credit. Frames remain opaque. An accepted handshake proves neither task completion nor token usage.

Generated setup uses `/backend-api/codex` for inference and the Relay's `wss://api.trustedtunnel.app/v1` for realtime control. A custom provider and Relay bearer do not enable every first-party client feature. Route registration does not establish upstream subscription support. Verify client availability and terminal outcomes separately.

### ChatGPT subscription boundaries

- `POST /v1/realtime/client_secrets` can issue a [short-lived client secret](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create) for a personal connection. The application keeps its Relay key server-side. The secret authorizes a separate upstream session. Relay returns it with `Cache-Control: no-store`.
- OpenAI [discontinued the Sora API](https://help.openai.com/en/articles/20001152-what-to-know-about-the-sora-discontinuation) on September 24, 2026. Relay retains `POST /v1/videos` and `GET /v1/videos/{id}` as exploratory routes. A camera conversation uses WebRTC and does not create a video job.
- A room ID identifies a messaging destination. It cannot be derived from an API key. Use a room the member controls. Fetch Estuary paths through Relay. Fetch issued HTTPS storage links on subdomains of `oaiusercontent.com` or `blob.core.windows.net` directly without Relay credentials. Reject redirects. Use the [Dot catalog](#dot-messaging) to discover personal rooms.
- For a Frameless WebRTC call, send JSON with `sdp` and `session` to `POST /backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas` with `OpenAI-Alpha: quicksilver=v2`. Use the returned Location ID and the same Relay key and protocol header for the observer at `/v1/live/{call_id}` or `/v1/realtime?call_id={call_id}`. Standalone WebSocket sessions require their own session initialization and upstream authorization.
- For [live video](https://developers.openai.com/api/docs/guides/voice-webrtc), offer an H.264 send-only video track with the microphone before creating the call. WebRTC media travels directly between peers. If a client handles a delegation by sending a still frame to Responses, the user can receive a visual answer without the Live model interpreting the video. The [video probe](../../tests/live/README.md#video-conversation) exercises a camera call with client delegation enabled. Relay does not capture frames or run client tools.
- The public API's multipart `POST /v1/live` contract differs from ChatGPT backend call creation. The current Relay alias preserves the payload and targets the backend Live path. Supporting a distinct public multipart upstream would require explicit dispatch and call ownership checks. Do not retry a failed creation against a different origin.
- Realtime audio output does not establish standalone speech billing eligibility. Search results can contain text references without the requested image bytes. Verify the returned media separately.
- A shared credential represents one upstream identity. A member's Relay key alone cannot establish ownership of a voice preference, room or attachment. Any future shared access design needs explicit upstream resource authorization for writes, metadata reads and subsequent content fetches. Test private operations with a personal connection and a room owned by the tester.

### Personal Codex services

Use a Relay key bound to your own ChatGPT connection on `api.trustedtunnel.app`. The
[personalBackend map](../../deploy/codex-egress-shim/egress-protocol.json) lists exact methods
and suffixes below `/backend-api`. Each admitted request costs one Relay Credit. Responses
are private and use `no-store`. Upstream plans, workspace roles and enrollment still apply.
The [service examples](../../tests/live/codex/services.test.ts) exercise reads without
publishing content or changing the member's connections.

| Application task | Native boundary |
| --- | --- |
| Summarize traces | POST to `/backend-api/codex/memories/trace_summarize` or its `/v1/memories/trace_summarize` alias. Use synthetic traces for tests. |
| Account, policy and reports | `/backend-api/wham` includes the personal profile, usage and available reset credits. The internal maintenance paths under `/account` remain private. Report access may require workspace privileges. |
| Apps, skills and plugins | Browse connectors and plugin directories, read installed skills, and manage installations and workspace releases. Follow signed storage links separately without Relay credentials. |
| MCP | POST JSON-RPC, GET event streams or DELETE a session at `/backend-api/ps/mcp`. Preserve the returned session ID and negotiated protocol. Tool calls can change external resources. |
| Remote control | Enroll or refresh with the installation ID header. Pair, poll pairing status or open the server WebSocket with the enrollment token as described below. Environment clients can be listed or revoked. |
| Configuration, usage and models | `/codex/config/bundle` aliases `/backend-api/codex/config/bundle`. The default for `/v1/organization-messages` and `/v1/usage/me` is the fixed OpenAI API origin. Codex can instead use a separately enrolled gateway. Relay does not accept a caller-selected gateway. Turn costs go to `api.chatgpt.com` and may require API-key auth. Cloud `/v2/models` goes to `codex-cloud-backend.chatgpt.com`. |

For `POST /backend-api/wham/remote/control/server/pair`, its `/status` child and
`WS /backend-api/wham/remote/control/server`, keep the Relay bearer in `Authorization`.
Supply the server's own enrollment bearer in `X-Agency-Remote-Token` without a prefix.
Relay uses that bearer on these three operations only. The client must preserve the
native server and installation headers. Never store pairing codes or device tokens in logs.

Treat the key as permission to act on your connection. Sending a credit email, sharing
feedback, consuming a reset, changing plugin access, publishing, pairing and revoking
clients can have lasting effects. Verify state before retrying a write. Registration of
an operation does not guarantee account entitlement or first-party client support.

### Dot messaging

These paths use the Relay Codex host, the `/backend-api` prefix and a personal ChatGPT connection.
Relay preserves the method, body and query and charges one Credit per admission.
Use the [Dot probe](../../tests/live/README.md#dot-messaging) for an application example.

| Method | Path | Use |
| --- | --- | --- |
| GET | `/wham/accounts/check` | Check account inventory and session access |
| GET | `/tbo`, `/tbo/primary`, `/tbo/{dot}` | List Dots with cursor pagination, get the primary profile or inspect a selected Dot |
| POST | `/messaging/dots/{dot}/dm` | Explicitly open a viewer DM for a shared Dot. Discovery must not create DMs. |
| GET | `/messaging/rooms/{room}` | Verify active membership, Dot identity and read receipts |
| GET | `/messaging/rooms/{room}/messages` | Page by `before` or `after`, filter by `reply_root_message_id` |
| POST | `/messaging/rooms/{room}/messages` | Send text or attachments with the same UUID in `request_id` and `idempotency_token`. Use `reply_to.message_id` for a reply. Reconcile an uncertain send against the message page. |
| POST, DELETE | `/messaging/rooms/{room}/messages/{message}/reactions` | Set or remove the viewer’s reaction |
| POST | `/messaging/rooms/{room}/read`, `/messaging/rooms/{room}/responding_heartbeat` | Advance `last_read_at` or signal typing |
| POST | `/messaging/rooms/{room}/live` | Keep the SSE presence lease open. A renewed lease has a new subscription ID. |
| GET | `/celsius/ws/user` | Obtain a sensitive temporary WebSocket URL. The client connects directly without a Relay bearer and subscribes to `calpico-chatgpt-messaging` and `calpico-room-live:{room}`. |
| GET | `/tbo/{dot}/automations` | List authorized automation tasks with a cursor |

A personal entry can expose `messaging_room_id`. Only use the room after checking
its `aeon_id`, membership and participants. A shared Dot's private DM does not give
access to another viewer's messages. The upstream enforces room and automation permissions.
Relay has no general room creation, member management or message deletion endpoint.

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

Management API, custom-voice mutations and file replacement are outside the current xAI integration. Record such gaps separately from subscription availability. A direct success on one endpoint never authorizes a wildcard.

## Upstream client identity

Plan-declared compatibility identity is `codex_cli`, `grok_build`, or `none`. It never authenticates a caller, selects a credential, or changes grants.

`codex.models` and `codex.responses` select `codex_cli` for both personal and shared ChatGPT connections. `grok.production.models` and `grok.production.responses` select `grok_build`. Direct xAI-backed Grok plans, xAI API plans, all other Codex plans select `none`.

A native Codex bundle includes official Originator/User-Agent and, for models, one matching client version. A Grok bundle includes matching version, identifier and User-Agent; optional client mode must be interactive or headless. Preserve a complete native bundle as a group, including older versions. Remove mixed/conflicting/incomplete bundles together and use only the reviewed stable-channel fallback when a valid adopted version exists. Never combine caller and fallback identity fields. Invalid channel candidates cannot replace a valid stored version; channel movement alone cannot change the reviewed wire shape.

Relay preserves complete native `codex_exec` headers. When a Codex request needs a fallback, Relay sets `Originator` to `codex_exec` and `User-Agent` to `codex_exec/<version> (Mac OS 27.2.1; arm64) dumb (codex_exec; <version>)`. Both version fields and the model catalog's `client_version` use the same adopted Codex stable release.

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
