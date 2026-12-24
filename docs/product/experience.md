# Agency Relay product experience

This page owns console journeys, client-setup outcomes and operation meanings. [Console design](../../design.md) owns presentation, components and UI copy. Identity/key policy belongs to [organization access](organization-access.md), and provider authority to [surfaces](surfaces.md).

## Promise and vocabulary

Organization members sign in with their verified work email, create and manage their own client keys, and understand their current access and usage. Administrators govern membership, allowances, and the credentials that make those keys usable.

The member journey is **Sign in → Choose a client → Use a saved key or create one → Configure the client → Check the result**. The administrator journey is **Prepare organization access -> Connect accounts -> Set defaults -> Govern people -> Recover safely**.

An organization login, a configured key, a positive allowance, a connected credential, a configuration download, and a completed client task are separate facts. Never collapse them into one green Ready indicator.

## Sign-in and account identity

Feishu is the only interactive sign-in entry. Agency Relay identifies the user by the verified canonical email, not by Feishu `open_id`. Signed-in identity uses the current server-projected email and role. Do not expose subject IDs or identity-linking controls.

A first eligible login creates an active ordinary user. It creates neither a key nor administrator privileges. A disabled member sees access denied with an administrator recovery path; signing in again cannot reactivate the account.

Different emails are different accounts unless an admin performs **Change email**. That action retains the internal user ID, keys, credit policy and history, shows the old and new email, rejects collisions and requires confirmation. User-editable email/profile identity is not provided. An existing target account is never silently merged.

**Sign out** ends the browser session and clears sensitive displayed content. It does not revoke client keys. **Revoke all my keys** is a separate explicit action. Ordinary members cannot disable their own Agency Relay account.

## One shell, distinct authority

A subscription can preselect the exact personal connection for key creation. If it becomes unavailable, ask for a new choice. Administrators can look up a request, person or connection from any organization page, follow a request to its account and return to the request history filtered to that account. `/me` retains its personal meaning for administrators; personal and organization actions keep distinct authority and context. [Console design](../../design.md#layout) owns their shared navigation presentation.

The role-neutral `/` entry resolves the current principal on every request. **My space** and **Organization management** are separate areas for administrators. Personal HTML uses `/admin?area=me&view=…` with the views of the [personal page table](../../src/console/member-href.ts), and `/me` APIs keep their own-only meaning. Responsive navigation exposes the same authorized destinations; its open state carries no authorization. Accepted navigation updates identity from the current server projection for the same actor. Before returning a private dashboard or an unchanged-read acknowledgement, the server checks the current session, account, and role again. A delegated-service read also checks the current assignment after it loads its data.

The server resolves the current principal and selects a role-appropriate page model. Do not render organization data and hide it with CSS. Ordinary HTML, JSON, search results, aggregate counts, setup files and error payloads must not disclose other members or internal upstream account details.

The public sign-in names Feishu as the next destination. A known callback failure opens a dedicated recovery page. An inactive account, ambiguous mailbox or incomplete organization identity directs the member to an administrator. Other recognized failures explain how to try again. The logout confirmation links to personal keys and tool-client grants and lets the member return to the workspace before submitting.

A stable console deep link survives an expired session through an allowlisted return target stored with the one-use login state. Only the opaque state goes to Feishu; callbacks do not select their own destination. The destination checks the newly resolved principal again. Section fragments are carried by the login enhancement; the native no-script flow retains the exact path and query. Unknown or unsafe return URLs are rejected rather than normalized to another object.

On document departure, enhanced pages discard private content, drafts, one-time results and hydrated controls. A restored document offers a fresh, exact GET instead of reusing old authority or replaying a submission. Returning from the background rechecks the current identity and role through `/me`; unchanged authority preserves unfinished work without reload. A failed or changed-authority check clears the old view and offers recovery; so does an in-page read or write that finds the session expired or the role lost. An account that lost an organization page is sent to the home page. A pending write can remain committed on the server even after the page stops waiting.

Deep links always load the exact authorized object. Missing, foreign, expired and unavailable objects never fall back to another person's key or account. A browser opening an unknown address or a missing object gets one page with the way back, which does not say which case applies. A page whose required read fails shows one message with its request ID and a link that reads the same address again. A native form that no page of its own answers gets one outcome page with one next step: a known rejection gives its reason and returns to the console page the form names, or else the one it was sent from; an expired session offers login with that page as the return; a lost administrator role or service account opens the home page; an unexpected failure is unconfirmed, never rejected, and carries the request ID. API clients and in-page reads keep the JSON error. All writes enforce ownership/role and the browser-mutation guard server-side.

## Member Home

Home answers: which services work now, what stopped, and what to do next. Its headline is that answer, with at most one step beside it that restores or starts work. Distinguish past success from current admission.

Each service row gives what holds now, since when, how many requests were refused, this month's allowance and the latest observed result of the member's live keys. Something that needs the member stands in the row of the service or key it concerns, never in a second list; what belongs to no single row stands under the headline. Personal Home links directly to each tool installation the current member may inspect, including when all three API allowances are zero. Read failures for attention, keys, tools, delegated services and a service account's latest records have independent recovery. When attention cannot be read, the page says so and the service rows keep the reasons the access facts give; the headline never says that a service works when its state could not be read. A delegated service Home shows only that service's facts, with its latest records; a member's own records are in 记录.

Service states must distinguish:

| State | Meaning and next action |
| --- | --- |
| Disabled | Explicitly disabled; contact an administrator. |
| Finite zero | No positive-charge admission or new issuance; already-authorized zero-charge operations may continue. |
| Enabled, remaining credits | Organization permits chargeable work; key/bound-account readiness is still separate. |
| Monthly allowance exhausted | No chargeable admission until the allowance changes or the next UTC month; show reset time. |
| Administrator setup required | Entitlement exists but a default needed for new key creation is not usable. |
| Existing key unavailable | Its stored binding or key lifecycle prevents use; a different current default does not repair it. The service is unavailable only when this holds for every live key that includes it. When its keys have only expired, the next step is to replace one, or to create a key when none can be replaced. |
| Service account disabled | All its keys stop; only an administrator can enable it. |
| Unknown/unavailable | A required read failed; never display a fabricated zero or an empty inventory. |

Inventory, credit allowance explanation, new-default metadata and task observations have independent failure states. A default or credit read failure cannot hide already-known keys or their rename/revoke controls. Existing keys use their own stored binding; new defaults affect only new issuance. Per-account metadata is deduplicated without refreshing TokenAuthority or probing providers. Metadata eligibility is not provider health.

Recent successful work is dated and attributed to the exact key and service. Models probes, configuration downloads, and a previous key's task cannot verify a replacement. Readiness snapshots are not continuous monitoring guarantees.

## My keys

The inventory exposes safe key metadata and replacement relationships. An exact-key URL presents that key with an explicit return to its scoped collection; missing selection never substitutes another key. Name validation, expiry and family capacity are defined once in [API-key lifecycle](organization-access.md#5-api-key-lifecycle).

The empty inventory shows the creation form for the first key. Other inventories keep **Create key** in the page head, which opens the form above the table, and bulk revocation below the table, where it appears while any key is not revoked. When no key can be created, the page gives the reason in place of the form. Each row names the connection its services use: the team's, or the member's own subscription, by name when the member has several. A key whose other version is also live says so. A key opens its own page; renaming it, replacing it and configuring a client are tasks with their own addresses there. An open creation form and unsaved input defer background replacement. Key links and forms work without scripts and use the same scope and server authorization. The key list and the key page open the same local configuration task. The list offers it while any key is live and starts from the first client a live key can serve, if there is one. A key's page starts from the first client that key can serve. Both leave the choice editable; an address without a client asks for it, unless the key named in it can serve only one.

Creation asks for a name, eligible services and expiry. The server resolves current defaults for the selected services. Selecting xAI discloses access to shared team resources and provider-issued credentials that may outlive the Relay key.

When issuance is unavailable, show its current eligibility or family-capacity reason in the creation task and keep existing keys listed. Replacement confirmation explains rotation overlap; do not call overlapping secrets one secret.

Creation is all-or-nothing under the [issuance contract](organization-access.md#6-default-and-sticky-credentials). If one selected surface lacks a usable default, show which service needs administrator setup without disclosing credentials.

Show plaintext only in the confirmed successful creation response. A required page-data read failing afterward must not discard this one-time result. If the response is lost, offer the exact read-only metadata address for this submission. When a key exists and the member did not save its secret, they can revoke it and create a new key. A recognized native submission replay returns metadata only under the [issuance contract](organization-access.md#5-api-key-lifecycle).

### Replace safely

**Replace key** follows the [replacement contract](organization-access.md#replacement). The user chooses a fresh expiry.

Show both key prefixes and the actual old-key lifecycle. Verify the new configuration against the replacement itself, then explicitly revoke the old key. Do not automatically retire the old secret after a download or a guessed timer. Block another replacement while that overlap remains live.

When the contract blocks a replacement, explain the available recovery: create a separately eligible key or ask an admin to repair bindings.

Rename and revoke act on the selected key. Before revocation show the member account or service name and stable service ID, the key name and its public prefix. Other keys stay usable under their own policies. Work already in progress can continue. A confirmed write with a failed refresh retains its result. A lost response locks further writes and offers a read-only check of this key. A new attempt requires a new confirmation under current authority.

A member's 我的请求 lists the requests of their own keys, filterable by key, result, day or operation, and each request states whether it was charged. A Codex client UUID can refer to several charged attempts; each attempt has a separate Relay record number. Its result label preserves the observed HTTP status or reports an unknown upstream outcome. HTTP acceptance establishes that the upstream accepted the request. An absent terminal record leaves upstream execution unresolved. A member can share a public record number with an administrator to locate the corresponding retained request.

## 用量与额度

用量与额度 shows this month's allowance for each service in the current account above its usage: remaining credits, consumed credits against the cap and the next UTC reset. One sentence under the table names the policy source, says that all keys share the allowance, and says what still works without one. The meter uses consumed credits divided by a known positive finite cap; Home uses the same used/cap figures. A zero allowance, an exhausted allowance, a disabled policy, an unlimited policy and a failed read each have a distinct display. The used column is absent when no service has an allowance or any use. A replacement key keeps the current period's consumption. [Credit operations](../operate/credits.md)

Usage remains own-only, including for an administrator in the personal area, and never names a team connection. Personal and delegated usage open on daily response counts when the selection contains responses. Members can switch to recorded tokens, or to image and video tasks when there are any. A range containing only tasks opens on them. A single day shows its totals and its table without a chart. The dates of the range stand in the sheet's head in UTC; the last bar is labelled 今天, and choosing a day states its full date and values. Use the ranges and measurement semantics in [Usage](../operate/usage.md#daily-trends). The page has no search field: a record's detail narrows the page to its model, on the server, for the totals, chart, table and export together, and the applied filter is stated with a link that clears it. Missing measurements stay visible when filtering by model. Range links use native document navigation and return to the usage they changed; a failed range read renders its unavailable response rather than presenting the old range as current. An older response cannot replace the latest selection. Do not render team aggregates and filter them in the browser.

## Administrator People and credit policy

People uses canonical email as the visible member identity, with role and active/disabled state. JIT is normal onboarding; a member is never identified by a manually invented name with an optional email. Administrative provisioning, when used, requires a valid unique organization email and grants no implicit key or administrator role. The server generates the internal ID.

The inventory opens on 全部, which includes every account, disabled ones included, and says which are administrators or service accounts. The filters by role and those for accounts to review (今天被拒, 没有有效密钥, 已停用) apply before server search and pagination. Each row carries the services the account can use now, today's requests and refusals. A service is listed only while its charged requests would be admitted: the account is active and has allowance left, and a live key holds the service on a connection that serves and, for xAI, that the account has permission for. A page holds 20 accounts; resizing does not change the current page. Add member and Create service account open one form above the list; switching or cancelling retains editable input in the current document. Native links open the same form without scripting.

Selecting a member opens a shareable, exact-user detail with keys, allowance overrides and lifecycle controls. Search/pagination must not change the exact selected target. Service-key coverage uses the complete authorized read, independently of the visible key page or search. Account state, key validity and request admission remain separate facts. Counts represent the authorized inventory, not only the visible page. Tabs lead directly to service allowances, keys, permissions and the timeline; identity, role and account status are in the account's menu on every tab. Assigned-service facts remain reachable when present or unread. Hide a verified-empty assignment region, but retain the copied-service-key consequence in disable confirmation.

Admins can promote/demote members, disable/enable accounts, change email and manage their keys under the [administrator lifecycle rules](organization-access.md#administrator-lifecycle). Confirmation identifies the target, change and consequences. Email migration preserves identity/history and API keys but expires prior browser sessions; disable/re-enable cannot revive those sessions. Self-demotion ends at the personal area and self-email migration at reauthentication, without rereading a now-forbidden admin page. Native and enhanced forms retain the same confirmed result when a later read fails. An uncertain result requires read-only reconciliation rather than replay.

The 组织默认额度 tab of 成员与服务 shows the affected scope before submission: default changes affect inheriting members, while personal overrides remain independent. **Use organization default** removes an override; it does not grant Unlimited. Keep finite zero, Disabled and exhausted states distinct under [Credit operations](../operate/credits.md#entitlement-remaining-credit-and-changes).

People shows xAI permission for each Grok credential of the selected member or service account. A grant permits access to shared team resources and derived provider credentials through that credential. Before revocation, show that new Relay requests through it will be refused while previously issued provider credentials and established connections can remain usable. Approval, cancellation and recovery keep the same actor, subject and credential. A failed permission read offers a fresh read and preserves independent key controls. A connection that cannot take a new grant stays listed with its state, and only revocation is available on it.

Member Home and My keys evaluate each existing xAI key against its stored connection. The current default controls new key creation. A member can keep using an authorized existing key when the new default is unavailable or unauthorized. Show the affected key and the next action without displaying internal connection names. Dated task evidence stays visible after access changes.

### Service accounts in People

People also shows **Service account** context.
The same exact-account detail owns keys, current allowance and access state;
there is no separate service ledger or duplicate management application. A service
uses its unique display name. The stable ID in detail identifies the same service
across renames. Search includes the label. Login-email and role-promotion controls are absent
for services, and the server rejects those operations independently.

**Add service account** asks for a label, explains the non-login identity and
Disabled initial policies, then opens the created target. Administrators name,
disable/enable, configure allowance and manage keys through that detail.
Creating or renaming a service with an invalid name, or one already held by another
service, including a disabled one, keeps the entered name editable and shows the
reason beside the field in both native and enhanced forms, on the list it was opened from. No plaintext key
or upstream secret belongs in service metadata, identity audit or screenshots.

### Assigned service management

Personal Home lists only services explicitly assigned to the signed-in human.
Selecting one opens `/me/service-accounts/:id`, where every page names the service in
its heading, keeps service-scoped navigation and starts with a return to My space. Its keys, credits, usage
and setup use that explicit context. Operations and one-time key results identify
the service; personal `/me` pages do
not merge service keys or usage. Current authorization controls each read and the
committing write, even when a page was opened before transfer or human disable.

Service detail in People lets an administrator assign one current active human,
transfer management or remove the assignment using the reviewed relation revision.
A stale form requires a fresh review. An unavailable current owner is shown as
current context, while the new-owner field requires an explicit eligible human or
removal choice; a missing field cannot delete the assignment. Confirmation states that management access
changes while all existing bearer credentials remain unchanged; the former owner
may still make API calls with copied keys. Safe key names, prefixes, status and
expiry remain reviewable beside a separate link to deliberate revoke/replace.
Cancelling changes nothing; transfer does not automatically disable or rotate.

Human detail also shows a bounded administrator-only offboarding impact view,
with explicit truncation and links to each service account and each of its keys in People. Failed
assignment or key reads are unknown, never an empty inventory. Current assignments
do not establish which other service credentials the person may have copied.
The human-disable confirmation distinguishes personal console/API authentication
from service bearers: services, assignments and copied keys remain unchanged until
a separate deliberate revoke/replace action. Cancellation has no effect.

A disabled service remains visible to its active assigned owner with an explicit
recovery explanation. Creation and replacement are unavailable, while existing
keys can be inspected, renamed or revoked, including revoke-all. Re-enabling is an
administrator action and never revives revoked keys. Native and enhanced forms
retain exact service/key GET recovery locations, metadata-only replay receipts,
private/no-store responses, one-time secrets and read-only reconciliation of
uncertain outcomes.

## Administrator credentials

Credentials are ChatGPT and Grok credentials, not Agency Relay member accounts. Ordinary members never see this inventory. Search/read models, exact selection, state and pagination remain bounded and truthful. Duplicate labels or IDs across providers do not change selection.

Create a credential, then connect through OAuth; the console offers no file upload or token field ([Security](../../SECURITY.md#keys-and-credentials)). Opening the inventory must not probe every credential; opening a selected detail may load its own optional snapshot.

An unfinished OAuth session and callback remain only in the current task response. Until completion or cancellation the connection's page shows only its name, its state and this step, without its keys, tabs or other actions. Cancel, close or page departure ends that page's authorization step; returning requires a fresh start. Do not put callbacks or pending sessions into drafts, GET recovery URLs or cached pages.

Keep **connected**, **expiring soon**, **access expired**, **retiring**, **reconnect required**, **disconnected** and **authorization pending** distinct. Expiry alone does not mean reconnect is needed: the token may be refreshable. A failed optional provider read is unavailable, not disconnected.

A rejected Codex refresh shows its safe failure message and current stored credential state in the same response. Recognized expired, reused or invalidated refresh credentials require reconnection; transient refresh failures do not prove revoked authorization. Rendering this failure must not retry the provider operation. Stored connection status is not real-time provider health.

When TokenAuthority commits changed credential metadata, a session-authorized WebSocket invalidates the administrator's credential display. Pages displaying credentials subscribe and reread local metadata; personal pages and other administration tasks do not. Updates change credential states, expiry/refresh times, recovery hints and refresh eligibility without replacing the selected task or unfinished input, and pause during navigation or submission. Notifications carry no credential details. Reconnect, foreground return and a two-minute poll reconcile missed notifications; read failure retains the last confirmed facts. This reports changes Agency Relay has detected, not unobserved upstream revocation. Session expiry or lost administrator authority ends the channel and requires a fresh authorized read.

For each service, an admin may select a default compatible account. Grok and xAI defaults are separate even if they currently select the same account. The default-change impact must be clear: **Changing this default affects new keys only. Existing keys keep their account. Replacements copy their previous binding.**

A key-detail **Use account** action changes one explicit key/surface binding. It does not change scopes, tokens, another surface, or other keys. Show the intended impact and audit it.

### Retirement and recovery

A connection's page states how many live keys and which new-key defaults depend on it, and what must happen before it can be disconnected; its menu keeps disconnect visible with the short reason while it is blocked. Unrevoked keys, expired ones included, and defaults block it. A retiring connection asks for migration while any remain, and for disconnection once none does. Keep disconnect unavailable while impact is unknown or dependencies remain. Show a fresh read when impact is unknown. A compatible replacement lets an administrator choose which bindings and defaults to migrate. Confirm the old connection, target and selected items. Nothing is chosen beforehand, and an empty choice stops before the confirmation. A refused migration moves nothing and names the accounts or items it was refused for. Cancel changes nothing. Migration and disconnect require separate decisions. Without a replacement, explain what blocks migration. Protected force-disconnection stays outside this routine flow.

Migration moves future requests to another upstream identity. It does not copy provider files, conversations, jobs, or other provider-owned resources. Show this limitation before execution.

After submission, report the actual stage of the [staged retirement](organization-access.md#6-default-and-sticky-credentials): bindings/defaults migrated, old account unavailable for new assignment, and token cleanup confirmed or still requiring recovery. Unknown results require readback, not a second blind migration.

### Pause and resume ChatGPT admission

Administrators can pause one exact ChatGPT account without disconnecting it.
Show administrative admission independently from credential health, with the
impacted keys and retained default references before confirmation.
[Credential operations](../operate/credentials.md#pause-one-shared-chatgpt-credential)
defines what pause blocks, what it preserves, what resume restores and the
recovery read.

## Setup and safe verbs

| Verb | Changes | Must not imply |
| --- | --- | --- |
| Create key | New family/secret, eligible scopes and default-derived bindings | A completed client task |
| Replace key | New overlapping secret in the same family; copied bindings | Old key revoked or default account adopted |
| Revoke key | Selected secret permanently unusable | Browser logout or another key revoked |
| Rename key | Display name only | Secret, identity or credit policy changed |
| Sign out | Browser session/display state | API keys revoked |
| Set allowance | Effective future admission policy | A key scope rewrite, refund or usage reset |
| Use organization default | Remove personal override | Unlimited access |
| Pause / resume account | Administrative admission for the selected ChatGPT account | Disconnect, token revocation, key rotation or cancellation of admitted work |
| Refresh account | Provider token/expiry state | Key rotation or client configuration changed |
| Reconnect account | Renew provider authorization | Member role or key secret changed |
| Migrate bindings and disconnect | Explicit upstream reassignment and retirement | Provider-owned resources copied |
| Sync configuration | Local file made from a key already held | Any server mutation |

Client configuration produces a selected client's configuration from a key the user already holds; generating a file grants no authority. An administrator configures a client as a task on the exact key's page: replacing the key and writing files from a saved key are two separate tasks. A member does so on the client setup page under 密钥与客户端, for any key they saved or for one exact key. Supported artifacts and destinations are:

| Client | Artifact | Destination |
| --- | --- | --- |
| Codex CLI | `codex-config.toml` | `~/.codex/config.toml` |
| Grok Build | `grok-config.toml` | `~/.grok/config.toml` |
| xAI API | `xai-api.env` | Client environment, with explicit base URL |

Provider client surfaces use Agency Relay bearer keys. xAI clients must explicitly pass `https://xai.trustedtunnel.app/v1`; do not claim arbitrary SDKs automatically read a base-URL environment variable. Caller keys are never forwarded to providers. Runtime MCP clients use the separate explicit-consent OAuth flow; a Provider configuration cannot grant Runtime access.

A one-time setup package is part of the key creation response. Later local configuration sync requires a key the user already possesses and must not send it back for server storage. Local generation requires scripting; without scripting do not expose an inert secret input. Download, installation, authenticated use, and dated real work remain distinct outcomes.

## Runtime client consent

An eligible member reviews the service's name, their organization account, the client's self-asserted
name (or, for a client that registered without one or is reconnecting after its
registration lapsed, its callback host) and public registration ID, the callback origin, the exact installation URI
and the `runtime.use` permission before Allow or Deny. The registration ID also
appears when revoking a client, so a member can distinguish two registrations
with the same name. For Stitch, consent grants the installation's tools, including
supported changes to shared resources.
Show the thirty-day maximum and explain that browser logout does not revoke the
client. Long untrusted names and resource addresses must remain readable on a
narrow screen without pushing decision controls out of view.

Feishu Docs consent grants access to the service. It describes write operations
and application identity fallback, and displays the tools currently enabled.
Members connect a Feishu account that matches their Relay organization email.
That connection ends with the service authority it was made under, so disabling
the service, changing its path or saving its Feishu app asks every member to
connect again; each of those confirmations says so.
Tool changes take effect for existing grants on the next client refresh.
Members can update their Feishu scopes when a tool needs additional permissions.
Disabling a tool removes it from discovery and prevents new calls.
Disconnecting removes access through the member's credential. Its confirmation
names the service and account and says that client authorizations remain.

Feishu permission notices name the affected tool and any verified missing
scopes. Application scope failures direct the administrator to Feishu Open
Platform. Member scope failures direct the member to update Feishu authorization
in Relay. Document access failures identify the calling identity and direct the
member to request access to the document or knowledge base. The member sees
these facts at the top of the tool's page, from its latest transfer. A missing member
scope is shown only while the tool is usable and the Feishu account is connected, and
leaves once the granted scopes cover it. When no notice applies, the latest request still
says that it met a Feishu permission problem. A generic upstream
failure or an omitted tool alone does not identify a permission problem.

When Feishu account authorization fails, an expired Relay session requires a
fresh login. A verified email mismatch requires the member to select the matching
Feishu account. Withdrawn service access requires an organization administrator.
After a failed token exchange the member can start a fresh authorization. If
Relay cannot verify the cause, the recovery link opens the current configuration.

Expired, invalid or
unavailable consent shows a safe recovery: return to the client and start a new
authorization. A browser that starts an authorization for an address no service
has is told to replace the address in the client; other callers keep the exact
protocol error. Do not automatically repeat a decision, restore permission or
switch accounts. A successful protocol return is not a completed upstream task.

[Organization access](organization-access.md#runtime-installation-and-member-authority)
and [Security](../../SECURITY.md#runtime-admission-and-lifecycle) define what a
revocation stops and what a recorded consent proves. Present a recorded consent
as a record, never as current entitlement or provider health.

Tools lists only the member's current Installation Access, including
disabled, retired and cleanup-pending states. An administrator in My space has
the same personal scope. A removed entitlement hides that installation and its
transport facts; its own unexpired recorded client authorization remains available
to revoke. Direct links never select a substitute. Browser login, access, recorded
consent, credential metadata readiness and last transport are separate facts.

Each row in **Tools** names the account the tool uses, its authorized clients and
what needs the member, and opens the tool's own page. Until a client is
authorized that page is the setup, with the Feishu account step first when a
connection is needed. Otherwise it lists the recorded clients and flags any that
need new authorization, naming a changed service address as its own cause. A
request to reconnect ends once a client of the same name holds a current
authorization. While the tool can be connected, a client refused after its
authorization ended stays listed without a revoke action. A count describes
records only. Connecting one more client has its own stable URL
(`section=setup`). A stopped tool explains why and offers no setup; its recorded
clients can still be revoked.

Keep each client record in one place. Only records whose tool has left the
member's list appear on the list page, under **不能再使用的授权**. Each client shows
its name, expiry and revoke action, and on the tool's page its authorization
time; an identifier appears beside the name only when another client has the same
name. Confirm the member, client, tool and consequence before revoking that record.

The exact installation task provides a URL-only `[mcp_servers.<id>]` configuration
and `codex mcp login <id>`. Merge the snippet into an existing configuration; trusted
project configuration and local OAuth token storage follow the
[official Codex MCP guide](https://learn.chatgpt.com/docs/extend/mcp?surface=cli).
The UI names the CLI version established by the native Runtime test, not universal
client compatibility. The URL contains no upstream secret, but client-managed
OAuth tokens remain sensitive. Expired, revoked or lost client tokens need a new
login when access still exists. Upstream credential failure, disabled service or
pending cleanup needs administrator recovery, not repeated member OAuth login.

Tool services in organization management exposes the reviewed connectors on the
configured MCP host. Administrators can create and change each resource path,
configure the credential request header and bind a write-only credential.
The [revision table](organization-access.md#runtime-installation-and-member-authority)
defines what each change invalidates; show that consequence before confirmation.
Same-authority material rotation and authority
rebind are distinct confirmed actions; a rebind does not migrate upstream
resources. Native forms and enhanced forms use the same lifecycle;
credential fields are write-only and enhanced submission clears them immediately.
They are never saved as drafts or exported to members.
The Feishu form accepts App ID and App Secret; saving them rebinds the installation.
The tool editor counts the full draft, including matches outside the visible
list, and a draft restored after navigation is still shown against the saved
tools. Before either an enhanced or a native save, the administrator can review each newly enabled high-risk write tool and the number being disabled. A stale
revision or lost response leads to a read of the current configuration.

Member access search and pagination run in SQL, not on an all-organization client
payload. Accounts with a grant come first. Browser grants and renewals create
non-expiring access. Existing timed grants keep their UTC deadline and appear expired afterwards. Revocation preserves
the access revision history. Only
eligible active organization humans can receive a grant; existing access for an
ineligible human remains visible for revocation. A retired installation is final.
An uncertain write leaves a public read-only recovery page and never resubmits.
The page offers the [recovery](organization-access.md#runtime-installation-and-member-authority)
for the pending phase, using its stored operation ID and a fresh revision.

Last Runtime transport is the latest member/installation fact, not a request log
or a tool-task success assertion. Status, observed bytes, terminal state and duration
stay separate from Provider Credit, tokens and money. Runtime pages use existing
scoped reads and refresh deferral, without a member CredentialEvents subscription.

## Application quality and lifecycle

The same functionality, permissions and meanings apply across responsive layouts. Reflow, rotation and split-screen preserve exact selection and safe in-progress work. Presentation and accessibility rules are maintained in [Console design](../../design.md).

Core task acceptance is unassisted correct completion plus understanding of the result, not merely screenshots or interaction counts. Test normal, empty, long-content, permission-denied, stale, expired-login, unavailable and uncertain-mutation states. Existing quality targets remain p75 LCP <= 2.5s, INP <= 200ms and CLS <= 0.1, with mobile/desktop and lab/field evidence distinguished. These are acceptance targets, not observed results. Field p75 LCP, INP and CLS remain unverified without authorized real-user samples and an observation window. Lab interaction timings and blocking diagnostics cannot substitute for field INP. Keep measured findings with the owning issue/PR, and remeasure only changed journeys; obtaining field evidence is a separate bounded task, not permission to add telemetry.

The optional installed app uses the dedicated dashboard host, manifest and icons. Installation adds no authority. The exact manifest, icon and worker paths remain protected by the canonical host and a current active console session for either role; business administration retains its separate role checks. Both signed-in areas declare the credentialed manifest, and its start URL is `/`. Launch opens role-appropriate Home; authorized deep links retain their target. The service worker is network-only for navigation and may show a generic offline retry/Home page. It must not cache sensitive HTML, keys, auth responses or APIs, intercept/queue writes, or force-reload an unfinished task. A manifest alone does not prove physical-device install or OAuth return behavior.

Ordinary page links and GET search forms use native document navigation, with server-owned query and fragment targets and no prefetching of management views. Exact-task selection and close/return may enhance in-document navigation to retain safe drafts and scroll/filter/focus context. A failed in-document task read preserves the current task and a native recovery link; a superseded response cannot replace the latest destination. Native page failure and login responses replace the departed document. A missing/foreign selection cannot expose substitute data.

Non-sensitive drafts may survive in-document navigation, refresh and resize, isolated by operation and exact object. Opening an inline form moves to its first field. Cancel closes the form and keeps its input; a closed form with kept input shows Unsaved changes, and Discard is the only action that drops it. Never restore secrets, passwords, callbacks, hidden fields, confirmations or one-time packages. A changed server default or unavailable choice requires review rather than silently restoring stale authority. Drafts remain in memory, not local storage, history payloads or page caches; leaving the document clears them.

Only one UI mutation may be pending in a document, while database safety still handles multiple tabs. Confirm success before clearing the matching draft. Stop waiting cancels the browser wait, not the server operation. An unknown result requires fresh-state reconciliation: leaving the page asks first, except through the link that reads the current state. Native forms remain available without scripting and use the same backend rules.

Eligible visible console pages perform quiet scoped reads every two minutes, or five minutes for Usage. Selected upstream snapshots and creation/write-result pages are not background probes. A changed business model can replace idle content; read clocks alone cannot. Retain current drafts, focus, scroll, filters and open controls, deferring changed data while a task is in use. Show only meaningful pending, deferred-update or failure status; browser refresh is the explicit fresh-read action. Foreground authority recovery remains a separate check. Remove one-time secrets before page restoration. Required read failures are unavailable, never fabricated zero/empty success.

## Reporting and diagnostics

待处理 states the request totals for the selected 1, 7 or 30 UTC days: admitted requests (connection tests excluded), explicit failures and refusals, each linking to its records. A failed read shows that the totals are unavailable, never zero.

Admin Requests offers one bounded, administrator-only request list; a record opens on its own page by its exact internal audit ID. The list covers the last 7 UTC days unless other dates are chosen, and its counts, daily totals, failing operations, completion times and refusals cover the same days. Connection tests are in neither the counts nor the list; one is found by its identifier. Exact account, key, connection, operation and result filters stay in the address. A safe record or correlation ID is looked up at any retained date. A record is read whatever the list's filters are, and the way back preserves its filter and cursor context. Refusals are counted by reason as lower bounds and have no record. A completion-time interval on this page is a separate read: it runs only while the page is open, only for one selected Responses plan, and only for successful measured rows inside at most 48 UTC hours. A range that includes today ends at the time of the read. A longer range is capped to its latest 48 hours and says so, while the list keeps the selected dates. An unavailable interval does not hide the list. Retained metadata, current labels and unrecorded stages stay distinct; a missing record never proves no request occurred. Read-only recovery links do not retry provider work. See [request diagnosis](../operate/debug-transport.md#retained-request-drilldown) for evidence and disclosure boundaries. 时间线 shows control-plane changes and actor roles; requests and changes are distinct evidence streams. Usage retains exact service/plan/model or media-capability dimensions and coverage-qualified Provisional Billing, never an invoice or fake cross-provider total. Provider cost is never estimated from tokens or model names.

A request record shows the Relay result with its cause, the upstream HTTP status and what was charged. A recorded charge must match the attempt, account, key and execution plan. An absent receipt leaves the charge unknown. The operator checks the client separately for its task outcome.

接口目录 shows the exact operations catalog with canonical public path labels, not raw regular expressions. Its directory names every capability with the services that offer it; a capability, an upstream origin or a filter lists operations with method, path, service, whether an operation is charged, capability evidence and the latest record through the selected connection, and an operation's page adds its recorded outcomes and authority facts. A recorded success is not a live availability probe; the connection test is the explicit probe. Filters change only which rows are shown, never backend scope, totals or permissions. A member reads the same catalog scoped to the services their own live keys reach.

For an xAI grant decision, the event row shows the stable connection, the recorded permission change and its revision.

时间线 merges changes, connection tests and refusals in the selected window, newest first, states each day's requests and failures in that day's heading, and says when more records exist. Only changes are kept for all time; the other records keep the request window. Scoped to one object it reads only records about that object. Each xAI decision identifies the target account and the credential by stable ID and shows the recorded grant state before and after the decision and the revision. Current object names and exact links aid navigation. The actor is shown by its current name; the opened entry adds the role recorded at the time of the event. Retirement, disconnect, credential cleanup and cleanup retry are distinct events. A failed cleanup leaves the committed disconnect visible. Every subject is shown by its current name. A timeline for an object that does not exist is 404. Members read only their own subjects.

Configuring a client from an exact key's page refers to that key only; a missing or foreign key never selects a substitute. Writing files from the saved key offers only the clients that key serves and shows that key's own task evidence; one client choice controls its download and destination. A replacement action must disclose that it issues a new key. See [Console design](../../design.md#layout) for page composition.

Members and delegated services generate local configuration on the client setup page under 密钥与客户端 from a key they already hold. An exact link can include a public key ID and client. Verify the active key and its current bindings in the selected account. Show its prefix, limit the choices to ready bindings, and give each service's reason instead of the task when none is ready; an expired, revoked or paused key says so instead of the task. If the requested client is not available, say so and leave the choice open. If the key cannot be read, say so and keep local generation available. If the key does not exist in this account, say so and link to the key list. Never select a substitute. A client choice is kept in the address and survives a return from key creation. The creation form rechecks the account’s eligibility and leaves the selection editable. Recent task observations belong to the exact key's page. Generating a file grants no authority and does not establish successful client work.

The key page shows, for each of its services, the connection it uses, why that connection does not serve now if it does not, and today's requests, refusals and used-up allowance. The account's allowance table shows the same connection state. A member's personal connection is only named as personal; its state is for that member alone. When the account's status, a service's allowance or a connection already rules out a replacement, the page says so instead of offering one; the replacement task lists its checks when it cannot offer a replacement. A held key can produce local files separately.

The credit policy impact summary counts enabled accounts for each service. It separates accounts that inherit the monthly default from accounts that have a personal amount, unlimited access under the credit policy, or a disabled credit policy. These counts describe the source of the allowance. Connection permission is a separate check.

The organization credit policy uses one settings table and one confirmed Save below it. Before submission, explain inheritance, retained personal overrides/use, zero-allowance semantics and the separate xAI connection permission in People. The complete set of defaults and its audit records commit together, conditional on current administrator authority and the displayed prior values; a stale or missing default rejects the whole save. Native and enhanced HTML retain the confirmed values even if the following page read fails, with a canonical GET recovery link. Native forms display a POST result: cancel a browser resubmission prompt and follow the read link. There is no Post/Redirect/Get guarantee or automatic replay. Existing per-service JSON contracts remain supported through the same mutation boundary.

Agency Relay does not expand Codex, Grok or provider semantics through console work. Client product features and releases remain external authorities.

## Contextual task help

Key operations retain their confirmation and replacement guidance. Personal and
delegated-service setup state on the page where the file goes, how to confirm it with
one request, and where that request then appears: 我的请求 when it was served, 时间线
when it was refused.
Configuration destinations are generated by
the same `client-setup` templates as downloads; control props contain file metadata only.
The help distinguishes current server eligibility, saved task evidence and local
file generation; it does not add a help application, new authority or retry path.
Existing configuration must be backed up and selectively merged, not replaced
wholesale. These explanations remain readable without JavaScript or private
repository access; browser-local file generation still requires JavaScript.

A member's 接口 page reads the same operations catalog as an administrator's 接口目录, scoped to the services the member's live keys reach, including untested and personal-only operations. A service account cannot connect a personal subscription, so its page leaves personal-only operations out. Opening an operation shows its public method, path and a call example without granting access or invoking a provider. See [Product surfaces](surfaces.md#capability-discovery).

On the personal MCP operation page, the member chooses a bound subscription before discovery. Search and filter the returned tools locally. Open the app and then one tool for its purpose, parameter reference, full input and output schemas and provider hints. Show missing documentation explicitly. Never render remote markup or auto-fill an account identifier from schema examples. A tool check shows its arguments, selected subscription and potential side effects before one explicit confirmation. Discovery, validation and an external task's completion are separate outcomes. See [Capability discovery](surfaces.md#capability-discovery).

Member Home blockers and their existing next actions are visible beside the affected service. Known keys remain manageable under independent credit/default read failures. Service configuration links retain a validated client choice on the client setup page; an entry without a client requires an explicit selection, unless its key can serve only one. A retained success of a plan that settles at its response headers establishes HTTP acceptance; one that settles at its body establishes that the body reached the client. Neither is completed client work. Recent evidence retains exact key, plan and time.

Usage keeps results primary, with one per-record detail for cost basis, measurement scope, coverage and cache share. A service label distinguishes equivalent model names across sources; no cross-authority bill is implied.
