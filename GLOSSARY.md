# Agency Relay

Language for request admission, provider outcomes, recorded usage and Runtime access.

## Credentials and plans

**Credential**:
A stored provider authority Agency Relay uses for upstream requests: one `credentials` row, named by its `credential_id`. Its `capability_source` names the provider, and its `kind` is `shared` (organization-wide) or `personal` (one member's own). Its `status` is `pending_credential`, `active`, `reauth_required`, `retiring` or `revoked`. A ChatGPT credential also has an `admission_state` (`enabled` or `paused`) that is independent of its status. The console calls it 上游连接.
_Avoid_: Credential account, upstream account, provider account, upstream connection, Codex auth, subscription account

**Capability Source**:
The provider whose authority a Credential holds: `chatgpt`, which serves the Codex surface, or `grok`, which serves the Grok and xAI surfaces. It is not a surface and not a credential kind.
_Avoid_: `codex` as a source, provider kind

**Upstream Account ID**:
The identifier of the provider's own account or workspace behind a Credential (`upstream_account_id`). It names the provider-side owner, never the Credential itself.
_Avoid_: Account ID for a credential

**Execution Plan**:
The one exact contract for an accepted ingress: host, method and path, surface grant, credential slot, upstream origin, request and response handling, usage observation and fixed Surface Credit charge. A request that matches no plan is rejected; there is no provider routing or fallback between plans.
_Avoid_: Route rule, provider routing

**Surface Credit**:
Agency Relay's monthly admission unit per user and surface. Each Execution Plan charges a fixed number of credits. It is not a provider measurement or a cash charge.
_Avoid_: Quota, token charge, provider credit

## Request accounting

**Provider Attempt**:
One Agency Relay-owned attempt under an exact Execution Plan and selected provider authority. Its identity is independent of caller-supplied request correlation.
_Avoid_: User task, provider bill

**Credit Admission**:
The committed authorization to consume an Execution Plan's fixed Surface Credit charge. It is not evidence of provider success or cash expenditure.
_Avoid_: Successful request, token charge

**Terminal Confirmation**:
Durable evidence that the same Provider Attempt's terminal accounting committed. Absence means no retained confirmation, not necessarily a running request.
_Avoid_: Completion inferred from time, provider invoice

**Provider Usage Measurement**:
Usage supplied by the provider and captured under the Execution Plan's observation contract. Missing measurement is unknown, not zero.
_Avoid_: Surface Credit, settled charge

**Denial**:
A request from an identified key that Agency Relay refused before Credit Admission, counted by day, key, service, connection and reason. Counts are lower bounds.
_Avoid_: Failed request, error

## Evidence

**Change**:
One committed control action, by a person, the operator interface or the system, naming every object it touched as its subjects.
_Avoid_: Audit log, management record

**Connection Test**:
A probe of one connection or one upstream's egress with a zero-charge operation; its result is current only while the connection, its generation and the egress are unchanged.
_Avoid_: Verification, validated

**Timeline**:
Changes, Connection Tests, request counts and Denials of the same objects, read together in time order.
_Avoid_: Activity feed, audit page

**Attention**:
A condition that is true now and needs an administrator or member to act; it disappears when the condition does.
_Avoid_: Notification, alert, dismissable task

## Runtime access

**Runtime Installation**:
A reviewed shared upstream capability with a stable Agency Relay identity and resource URI. Changing its display name does not change its authority.
_Avoid_: Credential, arbitrary MCP URL

**Installation Access**:
An administrator's explicit permission for one eligible human member to use one Runtime Installation. It does not authorize a client on that member's behalf.
_Avoid_: Provider allowance, client consent

**Client Consent**:
A member's permission for one registered client to use one Runtime Installation within the stated scope and authority. It depends on current Installation Access.
_Avoid_: Browser login, organization membership

**Authority Revision**:
The identity of an installation's current upstream authority. A disable, retirement or upstream authority change invalidates consent tied to an earlier revision.
_Avoid_: Display revision, secret version

**Secret Rotation**:
Replacement of credential material for the same declared upstream authority. It is not evidence that two credentials belong to the same account.
_Avoid_: Account rebind

**Authority Rebind**:
An explicit change to the provider-side owner or workspace behind an installation. Old Client Consent does not authorize the replacement authority.
_Avoid_: Refresh, secret rotation
