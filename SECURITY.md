# Security policy

## Supported development and reporting

Security fixes are handled on `main`. Report vulnerabilities through GitHub private vulnerability reporting where available or a private maintainer channel. Do not disclose credentials or sensitive provider content in public issues, PRs, logs or screenshots.

Safe evidence consists of reviewed metadata: Agency Relay object IDs, request correlations, safe key prefixes, timestamps, stage names and status/error codes. Do not include token/key hashes as evidence by default, raw provider resource identifiers, temporary URLs, bearer headers, whole responses, or exported auth files.

## Authentication and authorization

Identity, roles, ownership, JIT, and offboarding follow [organization-access.md](docs/product/organization-access.md).

## Runtime grant authority

Runtime stays closed unless the deployment sets `RUNTIME_MCP_ORIGIN`; without it
neither an installation nor its OAuth endpoints are published. The token engine
is `@node-oauth/oauth2-server` at the exact version pinned in `package.json`,
running under `nodejs_compat` on the compatibility date in `wrangler.jsonc`, with
one SQLite-backed Durable Object transaction.
The unmodified library owns token request validation, PKCE verification and token
generation; Agency Relay's model owns resource binding, grant generation and
atomic storage. [Verification gates](docs/develop/gates.md#evidence-interpretation)
owns what the client test proves.

Authorization-code consumption, refresh rotation and grant revocation share that
transaction. Expected protocol rejection commits consumption or replay revocation;
an unexpected/storage failure rolls the transaction back. An authorization code
is single-use, as required by [RFC 6749 section 4.1.2](https://www.rfc-editor.org/rfc/rfc6749#section-4.1.2).
Code replay is rejected and invalidates its grant, not another grant. Refresh
rotation also rejects replay and invalidates that grant's active credentials,
following [RFC 9700 section 4.14.2](https://www.rfc-editor.org/rfc/rfc9700#section-4.14.2).
A lost successful token response does not permit a second successful exchange;
the client must obtain fresh consent. A wrong PKCE verifier consumes the code,
matching the pinned library's policy. Refresh preserves the account, exact
resource and granted scope, and cannot add scope.

KV read-modify-write is not the authority, and no KV emulation or OAuth library
fork is used. The OAuth owner is `src/runtime/oauth.ts`, with HTTP roles in
`src/runtime/authorization.ts`.

Revocation advances the grant generation. The next use of an old bearer or refresh is denied. A response already returned stays returned. A later allow does not revive the old bearer. Rebinding to a different account advances the generation and the account together. Rebinding to the current account is rejected. Refresh of the same account issues new refresh and access material and leaves the account in place. A previously issued access token remains usable only until expiry, grant replay invalidation or a generation change.

### Runtime admission and lifecycle

One dedicated SQLite-backed OAuth Durable Object serves the organization,
separate from Provider TokenAuthority. It owns registered clients, pending
transactions, Client Consent, authorization codes, token families and replay
tombstones. The pinned library supplies protocol validation and credential
generation through its model interface; application consent, exact resources and
current entitlement remain Agency Relay policy. Authorization-code issuance uses
the library's authorize/model seam; there is no second authorization server.

One short `blockConcurrencyWhile` gate serializes grant reads/mutations while a
current D1 primary read is in flight. This is necessary because awaiting external
D1 I/O alone does not prevent a consent revocation from interleaving. Inside that
gate, validate the credential and current consent, then perform one joined D1
authority read and compare the captured access and Authority Revisions. For a
successful request, that D1 snapshot is the admission point. A grant revocation
cannot commit in the DO during this gate; a D1 revocation that commits before the
snapshot is observed and denies admission. A later revocation does not undo an
already admitted request. Missing/failed reads deny access. The gate is bounded
to five seconds and never contains upstream I/O or a response stream.

Use a direct D1 binding read or the first query of a fresh
`withSession("first-primary")` session, never a reused session/bookmark that can
select an older replica. This follows the documented
[D1 primary-read contract](https://developers.cloudflare.com/d1/best-practices/read-replication/#start-a-session-with-all-latest-data)
and [DO concurrency gate](https://developers.cloudflare.com/durable-objects/api/state/#blockconcurrencywhile).
D1 and DO still do not share a transaction: an OAuth result that overlaps a later
D1 revocation can be returned, but cannot authorize the next request under the
changed revisions. Short-lived consent captures authority when created and
revalidates the same revisions on Allow and token exchange, not a later authority
substituted after login.

Access tokens last ten minutes, authorization codes two minutes, and a token
family thirty days in absolute terms. Refresh never extends
that family deadline. Pending login/consent transactions expire after ten
minutes. Keep consumed-code and spent-refresh tombstones until the family ends;
individual credential expiry is not a safe deletion boundary while descendants
are valid. Revoke/replay blocks the whole affected family immediately. Alarm
cleanup selects at most 128 ended families after the ten-minute retention
margin and limits each child-record deletion to 256 rows. An ended, unrevoked
family keeps only its last unspent refresh hash for a further thirty days, so a
late refresh is refused as ended and attributed to its member; that hash can
never issue a token. Each pass deletes at most one batch per table and retains
each family until all its child records are removed. Delay or failure consumes storage but
cannot restore authority. Resource reads always check expiry and revision;
cleanup is not the expiry mechanism.

An unused registration expires after twenty-four hours. Each issued authorization
code or token renews a registration for ninety days, longer than any family it
issues. A client that registers once and reuses its ID, as ChatGPT does, can
therefore start a fresh authorization after its family ends; the ended family
stays ended. Relay never issues an expired ID again. A client that presents an
unknown ID in the issued UUID form with a callback that registration would
accept reaches a reconnect consent page that names the ID and callback origin;
its former self-asserted name is gone, so the client is named for its callback
host, the one fact Relay enforces. Only Allow registers that ID with that callback, under the same registration
rate and capacity limits, and Deny stores nothing. This grants no more than
an open registration followed by consent would. The caps are
100 registrations organization-wide and five live client consents per
member/installation. At capacity, reject new work; do not evict active grants.
Registration attempts use a durable organization limit of 100 per UTC hour;
token attempts use 30 per registered client per UTC minute, with an organization
limit of 300 per minute covering unknown clients too. Revocation cannot reset
these counters. Public request limits include malformed registration/token
traffic; an unambiguous registered client ID also consumes its per-client token
limit before the remaining form is validated. Authorization starts are limited
to 300 per organization and 30 per client per UTC minute, with at most 300 pending
transactions. Protocol bodies are limited to 8 KiB and a five-second read budget.

No CIMD, JWKS fetch, third-party registration metadata fetch, automatic consent,
or persistent MCP session is supported. Discovery advertises only the
authorization-code response, authorization-code and refresh-token grants, PKCE
`S256`, and public-client authentication `none`. Registration accepts one
redirect URI and allocates an independent public client ID; it does not update
or replace an older registration. An HTTP loopback redirect on `127.0.0.1`,
`localhost`, or `::1` may change only its port. The verifier has 43–128
characters. Unsupported self-asserted metadata is ignored without fetching it,
as required by [RFC 7591 §2](https://www.rfc-editor.org/rfc/rfc7591.html#section-2);
client-secret and JWK-based registration are rejected. The `runtime.use` scope
grants installation use, not per-tool or read-only authority; advertising a
scope does not enforce it. A consent screen must state the upstream authority
consequence. All token material stays out of audit and diagnostics.

Feishu requires explicit client consent for the exact service installation.
The confirmation covers the tools administrators enable over time, including
write operations and application-identity fallback. The member connects a matching Feishu account through the
console's one-use OAuth callback with PKCE and exact session binding.
The installation's credential owner encrypts each member's token pair.
The member, access revision, session epoch and installation credential version
bind that grant. A durable fence prevents replay of a potentially spent
refresh token. A late code exchange or refresh cannot recreate a disconnected
grant. Relay uses one Feishu identity per tool call. Discovery and calls use
the current installation tool policy and Feishu permissions. Existing valid
Feishu grants use that policy on their next request. The grant still binds the
client, resource, member access revision and installation authority revision.

The canonical console origin owns `/.well-known/oauth-authorization-server`,
`/runtime/register`, `/runtime/authorize`, `/runtime/token`, the exact opaque
`/runtime/consent/:id` return, and current-member `/runtime/clients` list/revoke.
Each current resource owns its path-specific metadata at
`/.well-known/oauth-protected-resource/<resource-path>`, as specified by
[RFC 9728 section 3.1](https://www.rfc-editor.org/rfc/rfc9728.html#section-3.1).
Resources use exact HTTPS URLs with one lowercase letter-led path segment
(letters, digits and hyphens, at most 64 characters), without a query or fragment.
`/healthz` is reserved. A descendant path is a different resource.
Selection and token admission use the full URL, never the first matching origin.
Distinct installations may share an origin, but not a resource URL. A resource
origin cannot also be a Provider or console origin. [Organization access](docs/product/organization-access.md#runtime-installation-and-member-authority)
owns resource reservation and the effect of a path change.
Registration and token exchange require no browser cookie/Origin; their explicit
uncredentialed CORS never advertises credentialed wildcard access. Consent and
client revocation use the existing console principal and exact-Origin write guard.
Only an opaque browser-bound, ten-minute transaction can survive Feishu return.
An authenticated pending transaction captures both authority revisions; an
anonymous start captures installation authority before login, then member access
when that verified identity first enters consent. Neither can adopt a newer
installation authority after rebind.

Tokens are opaque: the dedicated OAuth authority looks up their domain-separated
HMAC, expiry, exact resource and actual granted `runtime.use` scope. A bearer for
one resource is rejected by another. Provider
keys, upstream tokens, operator secrets and console cookies are not Runtime
bearers. Missing/invalid tokens receive a resource-metadata challenge. So does a
grant whose captured revisions no longer match current authority: the client may
still be eligible, and a new authorization re-checks that, refusing a person who
is not with a page at the authorization start. Missing `runtime.use` receives an
`insufficient_scope` 403 and unavailable authority receives 503. Own consent
metadata is not a cached entitlement.

The admitted snapshot freezes resource, profile/version, Authority Revision,
credential request header and the exact secret reference/version. Transport may not replace it with current
or default material. Profile drift or a cleaned/missing version fails closed.
The OAuth authority atomically reserves a ten-minute request lease after current
admission, with four per member/installation and sixteen per installation.
Terminal release and allowlisted latest-activity recording share a local SQL
transaction; recording runs outside the response lifetime. A missing release is
not a permission leak: expiry is enforced before the next reservation. Neither
a lease nor transport completion is a provider tool-success fact.

Runtime header projection is an explicit content/MCP allowlist, not a generic
credential denylist. [Surfaces](docs/product/surfaces.md#runtime-mcp-authorization)
owns the exact request and response headers, credential injection, upstream
redirect and 401/403 handling, supported versions and transport limits.

Keep automatic invocation logs and traces off for this Worker. Cloudflare's
[invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)
include URLs, and [trace attributes](https://developers.cloudflare.com/workers/observability/traces/spans-and-attributes/)
include full URLs/query strings and Durable Object SQL bindings. Application
logs remain enabled for allowlisted event categories, never callback queries,
credentials or raw client metadata. No-store applies to OAuth responses. Protocol,
token and redirect responses use no-referrer. The consent form HTML uses same-origin
to retain a native POST Origin; no referrer is sent to the external client callback.
Consent HTML blocks framing and permits form return only to the
validated callback origin. Do not collect raw OAuth traffic with live tail,
browser tracing or diagnostics.

## Browser protection

The console-session write guard, the Worker-side session and host boundary, and private non-cacheable console responses are defined in [Browser and transport safety](docs/product/organization-access.md#7-browser-and-transport-safety).

Member and administrator console documents require a per-response nonce for
executable scripts when scripts are enabled. They allow same-origin stylesheets
and inline CSS for UI controls and browser annotation overlays. This permits
inline styles to affect the entire page. Keep untrusted content out of HTML
and CSS and enforce authorization on the server.

## Keys and credentials

Key issuance, one-time plaintext, validity, family and overlap limits follow [API-key lifecycle](docs/product/organization-access.md#5-api-key-lifecycle); default and sticky bindings follow [Default and sticky credentials](docs/product/organization-access.md#6-default-and-sticky-credentials). Verify a key against its stored HMAC with a timing-safe comparison. Hashes and peppers are not public metadata.

Provider secrets stay encrypted in TokenAuthority; D1 holds only allowed metadata. Admin endpoints must not return raw shared token material. Upstream OAuth material, callback codes and refresh responses never enter saved drafts or audit. The browser console does not accept manual provider tokens/auth files.

Connection retirement, forced disconnection and their staged cleanup follow [Default and sticky credentials](docs/product/organization-access.md#6-default-and-sticky-credentials).

## Admission and residual provider authority

Allowance resolution, disabled-surface checks and atomic credit admission follow [Credit operations](docs/operate/credits.md).

The explicit xAI surface deliberately delegates shared provider-team authority, including derived client-secret creation. Console RBAC does not isolate provider resources per relay user. [Surfaces](docs/product/surfaces.md#explicit-xai-api-shared-team-authority) owns the grant rule and the residual authority.

Disabling a user rejects subsequent Agency Relay authorization/admission only. [Disable and logout](docs/product/organization-access.md#disable-and-logout) lists what it cannot recall and what offboarding also requires.

## Secret and evidence handling

Store Worker secrets in secret bindings, never source. Production operator values may live in ignored root `.env`; local-only Worker secrets belong in ignored `.dev.vars` and must not copy production values. [`.gitignore`](.gitignore) is the one list of local secret and state paths that must never be Git-visible, and CI rejects any tracked file it matches. The only `.codex` exception is `.codex/config.toml`, which holds plugin enablement and the Relay MCP URL and contains no credential values. Never commit development or production credentials.

Canonical mutation audit records only allowlisted metadata, actor identity/role snapshots, targets and results. No keys, key hashes, tokens, passwords, prompt/output content, raw SSE, media, whole bodies or OAuth callbacks. Success audit consistency follows [Audit and consistency](docs/product/organization-access.md#8-audit-and-consistency).

Egress must never log Authorization, `X-Egress-Secret`, request/response bodies or provider token material. The header manifest carries normalized names only; remove the egress secret and manifest before the backend request.

The only intentional provider-secret response exception is the explicitly delegated xAI client-secret endpoint, whose response remains opaque and unlogged. It is not permission to expose Agency Relay-held credentials elsewhere.
