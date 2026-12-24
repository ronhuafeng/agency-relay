# Product surfaces and authority

This page owns host, grant, provider and resource-authority boundaries. The execution plans in `src/plans/execution-plans.ts` are the only route catalog; Worker host routing remains in `wrangler.jsonc`. [Organization access](organization-access.md) owns the control plane; it adds no provider route.

## Human console and operator API

| Host/interface | Authentication | Authorization |
| --- | --- | --- |
| Dedicated console host, named by `CONSOLE_HOST` | Feishu authorization code, then host-only session cookie | Current D1 active user, then self ownership or admin role |
| Console `/me/*` and the native Runtime client revoke `/me/ui/runtime-clients/{consent}/revoke` | Same verified email principal | Current user only, including for an admin |
| Console `/admin/*` and native `/admin/ui/*` | Same verified email principal | Current active admin; object/lifecycle safeguards |
| `api.trustedtunnel.app/admin/*` | `Authorization: Bearer <ADMIN_SECRET>` | Restricted operator bootstrap, break-glass and recovery; not browser login |

An API-host operator route must never accept the console session as a substitute; the dashboard must never accept `ADMIN_SECRET` as a login fallback. Console browser writes, the session and the host boundary follow [organization access](organization-access.md#7-browser-and-transport-safety).

## Client ingress and gates

| Surface | Host | Exact issuable grant | Credential slot |
| --- | --- | --- | --- |
| Codex | `api.trustedtunnel.app` | `surface:codex` | `chatgpt` |
| Grok | `grok.trustedtunnel.app` | `surface:grok` | `grok` |
| Explicit xAI API | `xai.trustedtunnel.app` | `surface:xai` | `grok` |

Each row is one Provider profile in [`src/plans/execution-plans.ts`](../../src/plans/execution-plans.ts). A plan derives its host, grant, protocol and credential slot from that profile. Explicit xAI keeps the Grok production slot and shared-team authority. This classification does not add Runtime OAuth or a second route selector.

All use Agency Relay bearer API keys. Browser Access cookies, application role and another surface's grant never imply a client grant. No interactive login redirect is inserted into client API paths.

Admission requires a valid/unexpired key, active owning user, exact key grant, supported Execution Plan, usable stored binding, and an effective credit policy that permits the plan's charge. [Credits](../operate/credits.md) owns that policy and the issuance rules.

Each request uses the key's stored binding in `api_key_surface_credentials`; a missing binding fails closed. [Organization access](organization-access.md#6-default-and-sticky-credentials) owns defaults, sticky selection and replacement.

## Capability discovery

Open **接口目录** (administrators) or **接口** (members). The directory names each capability with the services that offer it; open one to list its operations, or search by operation name, service, path or alias and, as an administrator, filter by the latest record. Lists hold only connected operations; an administrator can include the others, which are marked 尚未接入. Each operation reads stored facts only: whether it is charged, its capability evidence and the latest record through the selected connection. A member sees only the services their own live keys reach, and a shared connection only as 团队连接.

The [operation catalog](../../src/catalog/) holds every upstream and local protocol reference, including App Server and external services; an interface without a plan is not connected. They require their own runtime and authorization. A reference cannot admit a request. HTTP, WebSocket and MCP operations are distinct.

A **connection test** is the explicit probe: an administrator tests a shared connection through one of their own active keys bound to it, using the existing admission and credential authorities and no plaintext key. It sends fixed zero-charge catalog reads only and reports 通过, 未通过 or 需要条件; a missing grant, resource or account prerequisite is a reason to stop, never a failure of the connection. Writes and paid work require separate arrangements. An origin's egress is tested and switched on its row under **接口目录 → 按上游来源**.

**接口 → Codex → 应用工具会话** lets the owner choose one personal subscription with an active bound Codex key. Opening the page reads local metadata only. **发现工具** starts a fresh MCP session and reads every page of the selected subscription's tool list. It includes built-in and installed apps. The list is private to the member. Shared connections, including those held by administrators, and delegated service accounts cannot discover or call these tools.

Search by app, tool, description or parameter. Choose an app to browse matching tools in pages of 25, then choose a tool. Return via the app name to keep the current page and search. Select **全部应用** to return to the filtered directory. The tool page groups the parameter table with tabs for a tools/call template, input, output and metadata. Replace required placeholders with typed values. The verification editor accepts the arguments object alone. Required fields come first. The input and output Schema sections preserve nested definitions, references, defaults and constraints. A missing output schema means the provider did not declare one. It says nothing about whether the tool returns a result. **工具元数据** shows provider hints and extensions as inert data. Documentation can change on refresh. Reading it after discovery costs no extra requests.

If an application requires a linked account, select one from the accounts advertised for that tool. **在线验证** opens a confirmation dialog naming the subscription, account and tool. Cancel has initial focus. Escape returns without executing. Only **确认执行一次** submits. This performs one real tool call, which may change external data or incur provider charges. Check the target and arguments even when the provider marks the tool read-only. Each MCP POST costs one Codex credit. Discovery takes three requests for one page. Verification repeats discovery and adds one call. Each additional page costs one more credit. The console reports the protocol result only. A successful asynchronous submission does not prove that the external job finished. If the result is unknown, check the application before another attempt. The latest status belongs to that subscription, grant generation, app link and tool definition. Refreshing the directory retrieves it without repeating the call.

The catalog describes credential families, including partial implementations and candidates for testing. A key's actual grants, credit allowance, upstream plan and model still apply.

- **已实测** applies to the named task on a test connection. It does not certify every model, account or adjacent operation. See the [API examples](../../tests/live/README.md#codex-api-examples) for reproducible checks.
- **未实测** indicates a registered transport without sufficient business-result evidence.
- **探索中** identifies a candidate interface without confirmed subscription support, including attempts the upstream rejected.
- **仅限个人连接** requires a member-owned ChatGPT connection. It makes no claim about the provider's other products.
- Grok and explicitly delegated xAI share a credential family with different grants. An xAI operation does not confer equivalent access through Grok.

Keep public routes tied to explicit plans and display their evidence and authority separately.

## Codex

[Execution plans](../../src/plans/execution-plans.ts) own the exact method, path, Upgrade and Credit charge. Each plan also declares its upstream and alias paths, and never an egress: the [egress policy](../develop/responses.md#forwarding-and-egress) applies by destination origin; [plan paths](../../src/plans/plan-paths.ts) rewrites aliases without converting bodies. Unmatched operations fail before admission.

Use the API key's bound ChatGPT credential for each attempt. A personal connection must pass owner, session and credential-generation checks. Never fall back to another connection. A key whose personal connection fails them is refused with 403 `personal_connection_unavailable` before the provider: the binding is intact and its owner restores it by authorizing the same account again, unlike the 503 `missing_credential_binding` of a key with no binding. A ChatGPT binding can only name an existing ChatGPT connection, so no other unreadable binding reaches this check. Relay requires a personal connection for voice preference writes, private rooms and content, video job creation and status, and temporary Realtime credentials. See the [personal API examples](../../tests/live/README.md#personal-subscription). A returned temporary credential can outlive Relay authorization and must be kept private.

- ChatGPT HTTP leaves by the [egress policy](../develop/responses.md#forwarding-and-egress). Which operations exist is decided by the plans alone. V2 compaction uses a `compaction_trigger` input on Responses.
- The Worker connects Responses WebSockets directly to the ChatGPT Responses path. Realtime and Live WebSockets go to fixed `api.openai.com/v1` paths. Standalone speech, audio translation, image variations, video creation and status, temporary Realtime credentials and hangup are exploratory HTTP operations on that origin. Replace the client bearer before dispatch. The egress proxy carries no upgrades or WebRTC media.
- Bind call IDs from Location and file IDs from the creation envelope to the user, key and credential before returning them. Store HMACs only. Sideband, hangup and file finalization require a matching binding within 24 hours. Clients PUT bytes to the issued upload URL, then confirm the upload. Signed download URLs and optional voice preview URLs are also dynamic. Keep Relay and subscription credentials off third-party storage requests. The gateway has no arbitrary URL forwarding route.
- Each admitted socket handshake costs one Credit. Frames remain opaque. An accepted handshake proves neither task completion nor token usage.

Generated setup uses `/backend-api/codex` for inference and the Relay's `wss://api.trustedtunnel.app/v1` for realtime control. A custom provider and Relay bearer do not enable every first-party client feature. Route registration does not establish upstream subscription support. Verify client availability and terminal outcomes separately.

### ChatGPT subscription boundaries

- `POST /v1/realtime/client_secrets` can issue a [short-lived client secret](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create) for a personal connection. The application keeps its Relay key server-side. The secret authorizes a separate upstream session. Relay returns it with `Cache-Control: no-store`.
- A room ID identifies a messaging destination. It cannot be derived from an API key. Use a room the member controls. Fetch Estuary paths through Relay. Fetch issued HTTPS storage links on subdomains of `oaiusercontent.com` or `blob.core.windows.net` directly without Relay credentials. Reject redirects. Use the [Dot catalog](#dot-messaging) to discover personal rooms.
- For a Frameless WebRTC call, send JSON with `sdp` and `session` to `POST /backend-api/codex/realtime/calls?intent=quicksilver&architecture=avas` with `OpenAI-Alpha: quicksilver=v2`. Use the returned Location ID and the same Relay key and protocol header for the observer at `/v1/live/{call_id}` or `/v1/realtime?call_id={call_id}`. Standalone WebSocket sessions require their own session initialization and upstream authorization.
- For [live video](https://developers.openai.com/api/docs/guides/voice-webrtc), offer an H.264 send-only video track with the microphone before creating the call. WebRTC media travels directly between peers. If a client handles a delegation by sending a still frame to Responses, the user can receive a visual answer without the Live model interpreting the video. The [video probe](../../tests/live/README.md#video-conversation) exercises a camera call with client delegation enabled. Relay does not capture frames or run client tools.
- The catalog lists the public API multipart operations `POST /v1/live` and `POST /v1/realtime/calls` separately as 尚未接入. They require a distinct upstream contract. The current Relay alias preserves the payload and targets the backend Live path. Supporting a distinct public multipart upstream would require explicit dispatch and call ownership checks. Do not retry a failed creation against a different origin.
- Realtime audio output does not establish standalone speech billing eligibility. Search results can contain text references without the requested image bytes. Verify the returned media separately.
- A shared credential represents one upstream identity. A member's Relay key alone cannot establish ownership of a voice preference, room or attachment. Any future shared access design needs explicit upstream resource authorization for writes, metadata reads and subsequent content fetches. Test private operations with a personal connection and a room owned by the tester.

### Personal Codex services

Use a Relay key bound to your own ChatGPT connection on `api.trustedtunnel.app`. The
[execution plans](../../src/plans/execution-plans.ts) list the exact personal backend
methods and paths below `/backend-api` and their aliases; the console capability catalog
shows the same registry. Each admitted request costs one Relay Credit. Responses
are private and use `no-store`. Upstream plans, workspace roles and enrollment still apply.
The [service examples](../../tests/live/codex/services.test.ts) exercise reads without
publishing content or changing the member's connections.

- Use synthetic traces when testing trace summarization. Report access may require
  workspace privileges.
- Follow signed storage links for apps, skills and plugins directly, without Relay credentials.
- MCP clients preserve the returned session ID and negotiated protocol. Tool calls can
  change external resources.
- Each plan fixes its upstream origin. Relay does not accept a caller-selected gateway.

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

These operations use the Relay Codex host, the `/backend-api` prefix and a personal ChatGPT
connection; the [execution plans](../../src/plans/execution-plans.ts) list them.
Relay preserves the method, body and query and charges one Credit per admission.
Use the [Dot probe](../../tests/live/README.md#dot-messaging) for an application example.

- Discovery never creates a DM. Opening a viewer DM for a shared Dot is an explicit write.
- Send a message with the same UUID in `request_id` and `idempotency_token`. Reconcile an
  uncertain send against the message page instead of sending again.
- The presence lease is an SSE stream; a renewed lease has a new subscription ID.
- The notification WebSocket URL is sensitive and temporary. The client connects to it
  directly without a Relay bearer.

A personal entry can expose `messaging_room_id`. Only use the room after checking
its `aeon_id`, membership and participants. A shared Dot's private DM does not give
access to another viewer's messages. The upstream enforces room and automation permissions.
Relay has no general room creation, member management or message deletion endpoint.

## Grok

`GET /v1/models` and `POST /v1/responses` target the official CLI gateway `https://cli-chat-proxy.grok.com`. Models are forwarded directly; Agency Relay does not cache, filter, rebuild or invent a fallback catalog. Provider-reported response models may differ from requested or advertised names. The gateway catalog is not an external client's release-bundled catalog authority.

Other admitted Grok plans target `https://api.x.ai` using the bound Grok connection: direct Chat, TTS and STT tasks, model and voice catalogs, tokenization, Images, Videos and Files. The [execution plans](../../src/plans/execution-plans.ts) hold their exact methods and paths; video status and Files reads and deletion are owner-bound.

These are exact registration families, not prefix wildcards. Generic CLI-gateway model details, xAI Responses create/retrieve/delete/compact, deferred Chat retrieval, team-wide file listing, file update, chunked upload and public-URL management are not ordinary Grok-surface contracts. An opaque Chat body may request a deferred operation, but without a supported retrieval route Agency Relay does not promise an end-to-end deferred lifecycle.

Files upload binds returned provider IDs to the creating Agency Relay user before exposing them. Video start/poll uses bounded control-response observation and HMAC-only ownership state. Storage outputs are bound only where the exact plan owns that projection; raw IDs, temporary URLs, prompts and media are not persisted. Image output expiry is not guessed across independent files. Provider 404/delete can retire a matching projection.

Owner checks protect the declared Grok Files/video routes. Opaque media request bodies are not recursively inspected: an embedded provider file ID acts as a provider capability, not a new promise of comprehensive payload-level tenant isolation.

## Explicit xAI API: shared-team authority

The xAI hostname exists because its `/v1/models` and `/v1/responses` have different semantics from the Grok CLI gateway. It uses a separate exact grant, but not a separate credential-slot type:

```text
Agency Relay key + surface:xai + current entitlement
 -> key's explicit xAI binding and its owner's current grant to that connection
 -> fresh Grok connection authority
 -> exact api.x.ai plan
```

**This surface is not per-Agency Relay-user resource-isolated.** It can list/control shared provider-team resources and obtain a derived short-lived provider credential through the admitted client-secret endpoint. Application RBAC and private `/me` pages do not change that upstream authority. An administrator separately grants a member or service account access to a named Relay connection. The server checks that grant at key issuance, replacement, connection migration and request admission. Changing the personal cap or organization default changes the spending policy only. Initial xAI default is zero.

Revoking a connection grant or changing a user's role or allowance cannot revoke a provider credential already derived and returned by the provider. Nor can it retroactively terminate an existing opaque WebSocket. Keep these residual boundaries visible in administrator approval and release review. Narrowing the xAI API to owner-isolated routes would be a separate product change, not an implicit consequence of RBAC.

The [execution plans](../../src/plans/execution-plans.ts) hold the exact xAI allowlist. Beyond catalogs and inference over HTTP and WebSocket, it includes shared-team operations: deferred, response and video lifecycle reads, Files with public-URL management, Batches, Documents Search and derived Realtime client secrets.

All xAI plans transparently target `https://api.x.ai`. Caller credentials, CLI-only helper headers and inappropriate handshake metadata are removed; the refreshed bound bearer is injected. HTTP bodies and WebSocket frames remain opaque. Accepted sockets use the existing half-open-aware bidirectional relay. Ordinary Grok owner-binding modes are not silently applied to this hostname.

Management API, custom-voice mutations and file replacement are outside the current xAI integration. Record such gaps separately from subscription availability. A direct success on one endpoint never authorizes a wildcard.

## Upstream client identity

Plan-declared compatibility identity is `codex_cli`, `grok_build`, or `none`. It never authenticates a caller, selects a credential, or changes grants.

`codex.models` and `codex.responses` select `codex_cli` for both personal and shared ChatGPT connections. `grok.models` and `grok.responses` select `grok_build`. Direct xAI-backed Grok plans, xAI API plans, all other Codex plans select `none`.

A native Codex bundle includes official Originator/User-Agent and, for models, one matching client version. A Grok bundle includes matching version, identifier and User-Agent; optional client mode must be interactive or headless. Preserve a complete native bundle as a group, including older versions. Remove mixed/conflicting/incomplete bundles together and use only the reviewed stable-channel fallback when a valid adopted version exists. Never combine caller and fallback identity fields. Every `grok_build` bundle, native or fallback, also carries the Grok CLI gateway's token-authentication headers. Admission resolves the identity once, before the credential slot or any Credit: a request that needs a fallback without an adopted version fails with `503 upstream_identity_unavailable`. Invalid channel candidates cannot replace a valid stored version; channel movement alone cannot change the reviewed wire shape.

An hourly scheduled run ([`identity-version.ts`](../../src/proxy/identity-version.ts)) reads each channel's stable version and reports one result per channel: `adopted` (a new version is stored), `unchanged`, or `read_failed` with its kind (`http_error` with the status, `invalid_response` or `fetch_failed`). A failed read keeps the stored version and makes the run log `scheduled_identity_version_failed` at error level, so a stale fallback is visible in the logs.

Relay preserves complete native `codex_exec` headers. When a Codex request needs a fallback, Relay sets `Originator` to `codex_exec` and `User-Agent` to `codex_exec/<version> (Mac OS 27.2.1; arm64) dumb (codex_exec; <version>)`. Both version fields and the model catalog's `client_version` use the same adopted Codex stable release.

## Observation and bytes

Each plan explicitly declares `responses`, `image`, `video`, or `none`. Do not infer metering from hostname. Direct Chat/TTS/STT, catalogs, Files and other opaque plans do not acquire token/media measurement by being exposed in a user dashboard.

Responses metadata enters `usage_daily`; image/video measurement enters `media_usage_daily`. Video terminal accounting stays exactly once. xAI image outputs do not acquire ordinary Grok owner binding; xAI video identifiers may be HMAC-held for accounting without becoming an authorization gate.

Observation failure leaves coverage unknown and cannot replace the client result. Preserve status, response bytes and encoding outside plan-owned safety rules; leave re-encoding to the Workers runtime rather than incorrectly marking decoded bytes manually compressed. The client-secret response is an intentional provider-secret delegation exception, remains opaque, and is never logged as content.

Details: [usage](../operate/usage.md), [Responses development](../develop/responses.md), and the exact source/test catalog.

## Runtime MCP authorization

Provider profiles above do not admit an MCP client. A Runtime client presents a resource-bound OAuth bearer to one exact resource. That grant is separate from an Agency Relay API key, a console session, and a Provider credential.

The canonical console origin owns the OAuth issuer role. The deployment configures
an MCP origin separate from the console and Providers, in the same Worker. The
console configures each connector's path on that origin.
[Security](../../SECURITY.md#runtime-admission-and-lifecycle) owns discovery and
OAuth paths, registration and PKCE rules, the resource path rule, scope
enforcement, grant limits, request leases and cleanup.
[Organization access](organization-access.md#runtime-installation-and-member-authority)
owns installation state, revisions, the effect of a path change and the
browser-write guard around consent and revocation. Protected MCP forwarding,
described here, is a separate transport boundary, not established by discovery
or token issuance.

There are no aliases or redirects between resources. The existing Stitch
installation retains `/google-stitch` until an administrator changes it.
Synthetic identity, task output and controlled clocks are test inputs, not live
Feishu, upstream capability or transport-capacity evidence.

The relay implements request-scoped POST to the exact resource. The
`google.stitch` profile fixes the upstream to `https://stitch.googleapis.com/mcp`.
The `lark.doc` profile fixes the upstream to `https://mcp.feishu.cn/mcp`.
The relay injects the exact admitted credential under a validated
administrator-configured header. Profile-owned headers come from code: for
Feishu tool requests it derives `X-Lark-MCP-Allowed-Tools` from current policy. An incoming path,
query, body, header or client version cannot set the upstream URL, header or
credential. No query is allowed. A present Origin must equal the resource origin.

Feishu tool discovery and execution share one policy. The member grants the client
access to the named service. Its candidate tools are those currently enabled by
the administrator, including tools added after consent. The catalogue can also
list tools without an execution mapping; those cannot be enabled. For a tool that
supports member identity, Relay uses UAT when the member token has the required scopes.
When those scopes are absent, a dual-identity tool can use TAT. A disconnected or expired UAT
does not establish missing scopes. Each call uses one identity with no retry
under a different identity. Discovery can merge one bounded JSON tool list per
identity. Feishu consent without an explicit tool list is invalid.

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
sixty-second idle upload/response-read limit, and the admission lease whose
duration and caps [Security](../../SECURITY.md#runtime-admission-and-lifecycle) owns.
Only the lease bounds the wait for upstream response headers, because a hosted tool
such as Stitch screen generation sends nothing until it finishes.
Other profiles have no aggregate response-byte cap or JSON parse. The Worker cancels its
relay at lease expiry or client disconnect and releases admission on EOF/error;
it does not claim that the upstream tool action was undone. The OAuth authority
holds no response stream. Recovery cannot reuse a lease or replay an upstream request.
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

Antigravity, Claude and Gemini are not supported. `GET /healthz` on Worker/egress proves process liveness only, not organization admission, credential readiness, catalogs or a completed task.
