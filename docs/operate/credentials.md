# Credential and key operations

This runbook owns credential bindings, defaults and retirement operations. [Organization access](../product/organization-access.md) owns identity and key-lifecycle policy.

## Separate identities

A member logs in through Feishu. Agency Relay keeps a host-only session for the verified organization mailbox. A Agency Relay API key authenticates a client. A provider credential authenticates Agency Relay upstream. `ADMIN_SECRET` is the protected non-interactive bootstrap/recovery identity. None is interchangeable with another.

Normal human administration uses the Feishu console session plus an active D1 admin role. On `https://api.trustedtunnel.app/admin/*`, the operator credential is `Authorization: Bearer <ADMIN_SECRET>`. [Surfaces](../product/surfaces.md#human-console-and-operator-api) owns the rule that neither substitutes for the other.

The browser console supports upstream OAuth and credential management. Restricted operator import is a recovery interface. [Security](../../SECURITY.md#keys-and-credentials) owns where provider secrets may live and what the console refuses to accept.

## Bootstrap and member lifecycle

Promotion, email change, offboarding, and JIT follow [organization-access.md](../product/organization-access.md).

## Provider binding model

```text
API key + exact surface grant
 -> stored credential binding
 -> Execution Plan credential slot
 -> fresh encrypted TokenAuthority state
 -> isolated provider attempt
```

The plan owns the slot type; the stored binding selects one credential. Clients cannot select an origin or override a credential. [Default and sticky credentials](../product/organization-access.md#6-default-and-sticky-credentials) owns how a binding is chosen and kept.

A shared credential's tokens live, encrypted, in one TokenAuthority Durable Object named by its credential ID, as one record of one shape for every provider. D1 holds only the record's non-secret projection. A personal ChatGPT grant lives in its own vault object, `personal-codex:<vault ID>`.

## Runtime installations

Runtime deployment binds one MCP Custom Domain and sets its HTTPS origin in
`RUNTIME_MCP_ORIGIN`. If that origin is absent, Runtime stays closed.
Cloudflare owns the host and certificate. D1 owns the
paths, enablement and access for Google Stitch and Feishu Docs on the configured
MCP origin.

In **Tool services**, choose a connector and create its configuration with an
unused path that follows the [resource path rule](../../SECURITY.md#runtime-admission-and-lifecycle).
Bind a credential, enable the service and grant access to eligible members.

The credential request header defaults to `X-Goog-Api-Key` for Stitch and
`X-Lark-MCP-TAT` for Feishu Docs. Use the rebind form to change the header and
save the corresponding credential together. Credentials are write-only. For
Feishu Docs, enter the dedicated application's App ID and App Secret. The relay
obtains and caches an application token (TAT) on demand and renews it near
expiry. Each credential version has its own cache. Automatic token renewal
preserves Relay OAuth consent. Saving a different credential or header in the
Feishu form is a rebind.

In **Tool services → Feishu Docs → 飞书工具**, select the tools to enable.
The console groups the tools published for the hosted endpoint
`https://mcp.feishu.cn/mcp` by operation and shows their Feishu application
scopes. The [OpenAPI MCP repository](https://github.com/larksuite/lark-openapi-mcp)
defines a broader catalog for its own server. Publish the corresponding scopes
in the Feishu app for the identity you intend to use. Initially, document search, document reading
and member search are enabled. Save changes in Relay to apply them to later
admissions. Existing clients can refresh the tool list to discover added tools
when their Feishu identity has the required permissions.

The Feishu tool tree uses the same MCP URL and shows the pinned upstream
`AllToolsZh` catalog. It starts with the enabled tools; 全部 shows the whole catalog.
Search by API name, business domain, or scope. An open domain's 全部启用 action
selects every configurable tool in it that matches the current filter and search,
including those not yet shown. It is 全部关闭 once all of them are enabled, and under
the 已启用 filter while any is. Review the selected and high-risk totals, the
names of newly enabled high-risk writes and the number being disabled. Confirm
to save the complete selection. Relay enables JSON endpoints when the tool definition matches a
documented permission and supported identity. Entries without that evidence and
tools that need custom SDK or file handlers remain visible without enable
controls. To rebuild the pinned catalog, run
`pnpm exec tsx scripts/update-feishu-openapi.ts`. Add `--read-api-docs`
to refresh the per-method scope evidence from public Feishu API documents.

For member authorization, register
`https://<console-host>/runtime/feishu-user/callback` as an OAuth redirect URL
in the bound Feishu app. Publish `contact:user.email:readonly`,
`contact:user.employee:readonly`, `offline_access` and the user scopes for the
enabled tools. Include the members in the app's availability range. Enable
user token refresh if Feishu exposes that setting. Members connect or update
their Feishu authorization under **设置 → 工具 → 飞书文档**, then grant
their MCP client access to that service in its login flow.

[Surfaces](../product/surfaces.md#runtime-mcp-authorization) owns which Feishu
identity a tool call uses. Relay refreshes
each member's token on demand and stores the rotated tokens encrypted.
For OpenAPI calls with TAT, Relay checks the scopes returned by the OAuth
client-credentials exchange. Reconnect when Feishu no longer accepts renewal. See
[Feishu remote tools and permissions](https://open.feishu.cn/document/mcp_open_tools/developers-call-remote-mcp-server)
and [Feishu user token refresh](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3).

The [revision table](../product/organization-access.md#runtime-installation-and-member-authority)
defines what a path change, a header change or a different upstream authority
invalidates. After a path change, members must update the URL and authorize the
client again. Use the operator API for an explicit future member access expiry.

Native Runtime forms allow 16 KiB for percent encoding a valid 4096-byte credential.
The Feishu installation form allows 128 KiB for the full list of tool IDs.
The decoded credential limit stays the same.

After an uncertain HTML operation, use its read-only recovery link. It offers
the recovery for the pending phase described below. A known write
stays known when a subsequent page read fails. Do not reload a native POST to seek
another result.
An expired console session rejects the native form without
performing the operation. Its login link retains only the console page the form names or was sent from;
sign-in does not replay the rejected POST.

| Operation | JSON endpoint |
| --- | --- |
| Declared inventory / one installation | `GET /admin/runtime-installations` / `GET /admin/runtime-installations/:id` |
| Configure, change path, enable, disable, rename, supply, retire, recover | `POST /admin/runtime-installations/:id` |
| Read / grant / revoke human access | `GET/PUT /admin/runtime-installations/:id/access/:user_id` |
| Reconcile a known operation | `GET /admin/runtime-installations/:id/operations/:operation_id` |

`configure` takes `action` and optionally `path` and creates disabled metadata.
Other installation
commands take `action`, `expectedRevision` from a fresh read and a new
`operationId` (1–96 ASCII letters, digits, `_` or `-`). `rename` also takes `label`.
`path` takes the proposed `path`. `supply` takes write-only `material`, an optional
`credentialHeader` and `authority`. Feishu rebind also accepts `appId` and
`appSecret` in place of `material`. `same` is an explicit
administrator declaration that the ChatGPT account or workspace is unchanged;
use `rebind` for a new header or upstream authority. Initial supply is a rebind.
Credential headers use `X-` names or `Api-Key`. Reserved forwarding, routing
and connector policy headers are rejected. Material must be a nonempty printable ASCII header value, at most 4096
bytes. JSON bodies are limited to 8192 bytes; extra fields are rejected.

Access PUT takes `state` (`granted` or `revoked`), `expectedRevision` (zero for an
absent relation) and `expiresAt` (null or a future canonical UTC timestamp). It
does not issue OAuth consent.

[Organization access](../product/organization-access.md#runtime-installation-and-member-authority)
owns what grants Runtime access, how revisions behave, the staged credential
sequence, the `writing` and `cleaning` phases and their recovery. The encrypted
candidate lives in the separate per-installation `RuntimeCredentials` SQLite
Durable Object. The configured `state` is not readiness: check `phase` and
`credential_ready`. `disable` preserves the bound credential; `retire` also
clears it and cannot be undone.

After a lost response, read the installation and operation stages; never resend
secret supply blindly. `phase: ready` shows that an operation finished; the stage
`runtime.cleanup.completed` appears only when a stored credential was removed.
`recover` requires the current revision and the pending
operation ID. After a `writing` recovery, supply a new credential.

Runtime encryption uses a domain-separated HMAC subkey from
`TOKEN_ENCRYPTION_KEY_V1`, bound to the installation and immutable version, then
AES-GCM. It does not change Provider encryption or TokenAuthority identities.
Neither metadata nor operation receipts return material or encrypted blobs.
A Worker [rollback](release.md#rollback) does not remove the D1 schema or the
Durable Object, and does not restore retired authority.

ChatGPT credentials are compatible with `surface:codex`. Grok credentials are compatible with `surface:grok` and `surface:xai`. There is no separate official xAI API-key slot. Endpoint compatibility and upstream subscription authority remain exact-plan facts.

## Operator credential endpoints

The operator endpoints manage shared credentials only. One family serves both
capability sources; the stored row names the source, so an id is never addressed
as the wrong one.

| Action | Endpoint |
| --- | --- |
| List | `GET /admin/credentials` returns `{credentials}`: shared credentials, ChatGPT first. |
| Create | `POST /admin/credentials` with `capability_source` (`chatgpt` or `grok`) and `label` returns `201 {credential}`. |
| Read | `GET /admin/credentials/:credential_id` returns `{credential}`. |
| Begin OAuth | `POST /admin/credentials/:credential_id/oauth/start` |
| Complete OAuth | `POST /admin/credentials/:credential_id/oauth/complete` |
| Import recovery material | `POST /admin/credentials/:credential_id/import` (`upstream_account_id` names the provider's own account) |
| Pause / resume admission | `POST /admin/credentials/:credential_id/pause` / `resume` (ChatGPT only) |
| Refresh | `POST /admin/credentials/:credential_id/refresh` |
| Disconnect | `DELETE /admin/credentials/:credential_id` |
| Retirement | `GET /admin/credentials/:credential_id/retirement`, `POST …/migrate`, `POST …/force-disconnect`, `POST …/cleanup` |

A disconnect deletes the stored token record; the D1 credential row alone carries `revoked`. The console also disconnects a credential whose first authorization never finished; that form states it, and the same commit refuses it with `409 credential_disconnect_rejected` once the credential was authorized. An id with no shared credential is `credential_not_found`.

ChatGPT and Grok creation each take only a safe label of 1–64 characters; it cannot be changed later, and another is `400 invalid_credential_label`. Creation without credential material is not readiness. OAuth callbacks/state and token values never belong in audit or saved drafts. Refresh changes token/expiry, not member keys, grants or configuration. A refresh failure only a new sign-in resolves (the provider refuses the refresh material, or the record holds none) is `401 reauth_required` on every provider and marks the connection for reconnection; any other failure is the provider's one transient code (`codex_token_refresh_failed` or `grok_token_refresh_failed`) and leaves the connection serving. The console shows either outcome on the connection.

The administrator console's `GET /admin/events/credentials` WebSocket sends only invalidation messages after credential metadata commits. `GET /admin/credential-status` reads safe local state without refreshing tokens or probing providers. Both require a current administrator console session; the operator bearer and member sessions cannot subscribe. The channel uses the separate `CREDENTIAL_EVENTS` Durable Object binding and `v2-credential-events` migration. It rechecks session authority before notifications and on a one-minute alarm; reconnect and browser polling recover missed events. Notification delivery failure does not change a credential operation's outcome. Local checks do not establish deployed connectivity.

## Daily usage control for a shared ChatGPT credential

An administrator sets one plan on the shared ChatGPT credential in the
console. Every charged request through that credential uses its daily
observations and allowance, regardless of which key submits it. The existing
credential ID owns the plan and observations.

The administrator sets a default whole percentage from 0 to 100 and can
override individual weekdays or UTC dates. A date override
wins over a weekday override, which wins over the default. Changes take
effect on subsequent requests. The observed amount stays with the UTC day
when settings change. Unused daily allowance expires at 00:00 UTC.

Before saving an enabled schedule or date override, the Worker reads the
credential's current upstream allowance. The console and save check combine
that read with the highest usage already observed for the same window.
The save check compares the remaining percentage
with the proposed total through the reported reset. The total includes
today's unused scheduled amount after recorded daily use and the full daily
limits for future UTC days before reset, including a partial final day. A
day that starts at the reset belongs to the next period. A plan that exceeds
the current read is rejected. For example, 30% remaining rejects a planned
70%. If the read is unavailable, the administrator can still disable the
schedule. After saving, upstream activity or a reset change can move the
plan above the current remaining allowance. The console shows the difference.

For a charged plan, the Worker reads the bound credential's upstream usage
before forwarding the request or debiting Surface Credits. It selects the
longest reported main allowance window of at least seven days. The percentage
uses that window's full allowance. The first available observation of the
day supplies the baseline. Later observations add positive changes within
the same upstream window and retain earlier usage across a reported upstream
reset. The console shows the observed daily amount, the time of the latest
successful observation, and the remaining percentage and reset time of the
long upstream window. Once the limit refuses charged requests, the connection
list and the head of its page say so. A delayed lower reading cannot reopen an exhausted
upstream window. Day boundaries may leave use between samples
unmeasured. External activity in the same upstream pool can increase the
observed usage.

A zero limit or a measured amount at the configured limit denies new
charged requests with `429 subscription_daily_usage_exhausted` and the next
UTC midnight in `Retry-After` and `X-Agency-Daily-Usage-Reset-At`. A missing
or incompatible observation, including a full upstream allowance that can
no longer measure extra use, denies new charged requests with
`503 subscription_daily_usage_unavailable`. Free plans still check their
normal authorization. The gate stops new Relay requests after a confirmed
threshold. Use can exceed the threshold before the provider reports it,
including during concurrent or already admitted work.

Credentials start with daily control disabled. This control uses the
ChatGPT included allowance. Purchased workspace credits, Grok and xAI have
no daily percentage setting.

## Pause one shared ChatGPT credential

Pause and resume require an administrator Console session or the protected
operator API, an exact ChatGPT credential ID, and confirmation: the form field
`confirm=1` or the JSON member `"confirm": true`. They set an independent
`admission_state` (`paused` or `enabled`), never the provider credential `status`.
Read the returned credential and its admission state to confirm the committed result;
`GET /admin/credentials/:credential_id` is the operator recovery read. Repeating the same
set-state command is safe and records another metadata-only operator command audit.
The state mutation, success audit and readback share one D1 batch and recheck current
administrator authority at commit. Concurrent explicit commands are ordered by
that database commit; a later command may change the state again.

Pausing preserves encrypted credentials, refresh capability, keys, grants, existing
sticky bindings/defaults, allowances and usage. Refresh, import, OAuth completion
and metadata projection cannot clear it. Resume removes only this administrative
block; revoked, expired or reauthorization-required credentials and normal key,
grant and credit checks still govern use. No provider logout or automatic failover
occurs. Other ChatGPT credentials and Grok/xAI are unaffected.

The admission boundary is the selected credential metadata read before encrypted-token
resolution for a provider attempt. A read observing `paused` fails with stable
`credential_paused` before dispatch and instructs the caller to contact an
administrator. An attempt already admitted before pause committed may continue,
including a token refresh already in progress. Pause does not cancel admitted
requests, streams, or external jobs. A later request must pass admission again.

Paused credentials are unavailable for new bindings, key replacement, defaults and
retirement replacement targets. Database write guards close the pause-versus-new-
assignment race. Existing defaults and bindings remain visible and unchanged; a
paused default makes new issuance unavailable until the credential is resumed or an
administrator explicitly selects another credential. The Console shows credential
health separately, identifies affected keys/defaults, and explains these effects
before confirmation. Notifications are best-effort invalidation after commit.

Native SQL and controlled browser checks establish this mechanism, not deployed
behavior. After an authorized deployment, capture bounded metadata readback and
forwarding evidence under the release procedure; additional paid probes need an
explicit budget. Neither pause implementation nor issue creation authorizes a
production account mutation.

## New-key defaults

Administrators configure independent default mappings for Codex, Grok and xAI. Grok and xAI may select the same credential but remain independently configurable. Using an xAI credential requires a separate grant for the key owner. Provision a distinct credential when changing upstream teams. A credential label alone cannot establish that two teams are the same. For shared team authority, see [surfaces](../product/surfaces.md).

`POST /me/keys` takes a safe name, eligible services and finite expiry. The human
may explicitly select an eligible personal ChatGPT connection using
`personal_codex_id` with the Codex surface.
The ID identifies an owner-scoped connection, not a provider credential. Omit it
to use the organization default. An unavailable explicit choice fails the entire
creation: it does not fall back to the shared connection.

The operator seam `POST /admin/users/:userId/keys` takes the key's exact surface grants in its `grants` field and one `credential_bindings` entry per grant; the response returns the same array as `key.grants`. All issuance follows the [canonical key policy](../product/organization-access.md#5-api-key-lifecycle); the interface cannot bypass expiry, capacity, entitlement or actor checks. Administrative assignment chooses among compatible organization connections only; it cannot attach, replace or rebind a member’s personal Codex binding.

## Personal ChatGPT connections

Members use the existing Codex OAuth client and fixed loopback redirect
`http://localhost:1455/auth/callback`. Start in **个人订阅**, authorize in
ChatGPT, then paste the returned callback address into the active Relay task.
The original Relay login and one-use PKCE challenge must still match.
The verified upstream user and account/workspace from the token exchange
identify the selected authorization. Reconnect with the same identity to
restore eligible bindings. A different identity needs a new connection and
an explicit selection on a new key. Relay names the two refusals apart:
`personal_account_mismatch` when a reconnection returns another account, and
`personal_account_connected` when a new connection returns one already added.

The connection's card carries the account email its last sign-in reported, or
none when ChatGPT reported none. Part of the connection ID is added only where
two connections would otherwise look the same. Only the owner's own pages and `/me` reads
return it; no organization page or operator read does.

`GET /me/credentials/{connection}/allowance` answers the owner with the plan,
limit windows and resets that ChatGPT reports for a serving connection. Relay
reads them with that connection's own grant, once after the page opens and again
only on 重新读取; it stores none of it. The vault checks the owner, the current
login and the authorized generation when asked and again, after any refresh,
before it releases the grant. An unread allowance is `null`, never zero, and a
failed usage read leaves the connection as it was. When the grant must be
refreshed first and ChatGPT refuses that refresh, the connection needs
reauthorization, as it would after a proxied request. A figure whose reset has
passed is withdrawn rather than shown as current. This read adds no proxy route: a key bound to a personal connection
could already call `GET /backend-api/wham/usage` with that connection's grant,
and a key bound to a shared connection cannot.

Before disconnect, review the member's affected Codex keys. Relay withdraws
and clears the local grant. Existing bindings and history stay available for
same-account reauthorization, which the member may start immediately. The
member revokes the upstream app grant in ChatGPT settings when needed.
Already-admitted work may finish. Read connection state before retrying an
uncertain result.

Isolated tests cover two-member ownership and usage attribution. A release that
changes this boundary uses one authorized ChatGPT account for a bounded provider
check of model discovery, HTTP Responses, continuation and usage attribution. See
[Product surfaces](../product/surfaces.md#codex).

## Explicit rebinding and retirement (organization credentials)

Existing exact-key seams are `GET /admin/keys/:id/credential-bindings` and `PUT /admin/keys/:id/credential-bindings/:surface` with a compatible `credential_id`. Organization endpoints omit personal bindings and cannot move them. Rebinding changes only the selected key/surface; it must not change the key's surface grants, other keys/surfaces or provider token material. The write commits first and a refusal names the one rule that failed: an unknown key `404 key_not_found`, a revoked key `409 key_not_active`, a surface the key does not hold `400 surface_not_granted`, an unknown credential or one that is not a shared credential of the surface's provider `400 invalid_credential`. The schema's binding triggers own which credential a key may newly be bound to, for an explicit issuance binding and a rebinding alike: a paused, retiring or disconnected credential is `409 credential_not_selectable` and an ungranted xAI team `403 xai_access_denied`, whether it held before the request or changed just before its commit.

Normal retirement with live bindings is **Migrate bindings and disconnect**:

1. Read the exact credential, impacted live bindings and default references; select and validate the compatible replacement.
2. Present the impact and provider-resource continuity limitation for explicit confirmation.
3. Prevent concurrent new assignment to the retiring credential. Commit the intended binding/default changes and metadata audit without partial D1 results.
4. Revoke the old encrypted TokenAuthority state, then confirm cleanup. If cleanup fails, leave the old credential non-selectable and expose a retry-safe recovery state.

The blocked normal disconnection covers `DELETE /admin/credentials/:credential_id` and dashboard logout. Break-glass is only `POST /admin/credentials/:credential_id/force-disconnect` with `ADMIN_SECRET`; it names the affected keys and writes an audit.

[Default and sticky credentials](../product/organization-access.md#6-default-and-sticky-credentials) owns the retirement policy: when disconnection is blocked, the staged sequence across D1 and TokenAuthority, truthful partial-completion reporting and the limit on provider-owned resources.

## Replacement and revocation

Replacement, rename, revocation, one-time plaintext, expiry, capacity and recovery from a lost response follow [API-key lifecycle](../product/organization-access.md#5-api-key-lifecycle). This runbook adds no key policy.

## Evidence hygiene

Use secret-free object IDs, safe prefixes, timestamps, stages and result codes for readback. Never put tokens on command-line arguments or into docs, issues, screenshots, logs or generated test fixtures. Review provider-supplied errors before sharing. Follow [security](../../SECURITY.md), [verification](../develop/gates.md), and [release](release.md).
