# Transport and admission diagnosis

Use read-only, secret-safe evidence to locate the failed boundary. A denied user, exhausted allowance or missing sticky binding is not a provider transport outage. The organization policy is in [organization-access.md](../product/organization-access.md); identify the deployed version before debugging it.

## Establish the last proven gate

Distinguish console session authentication, email-to-user resolution, current role/status, API-key validity, exact grant/plan, effective allowance, stored credential binding, token refresh, provider dispatch and terminal observation. An API key does not need an interactive browser session. A current organization default does not repair an older sticky binding.

A request refused before admission never reaches `request_audit`. When the presented key was identified, the refusal is counted in `admission_denials` by day, key, service, connection and reason; an unrecognised secret is never recorded. The timeline shows those counts beside the changes and connection tests of the same objects, so "why were this key's requests refused" is one read: open the timeline for the key or its connection and filter to 被拒. Counts coalesce for a few seconds per isolate before they are written and a failed write only logs `admission_denials_write_failed`, so a count is "at least N" and its absence does not prove that nothing was refused; the client's response never depends on that write.

For an ordinary member, expose only their own service/key state and sanitized recovery. Internal account IDs, provider-team inventories and global logs are administrator/operator diagnostics.

## Console document reads

Every console document GET, organization or personal and whatever its `Accept`
header, is one bounded read. For a failed document, match its displayed request
ID or `x-request-id` header to `request_id` in Workers Logs. A caller that did
not ask for HTML receives the JSON internal error instead of the recovery
document; its `x-relay-error-id` is that `request_id`. Relay generates this
reference independently of caller input. Read `stage`, `view`, `error_category`,
`error_kind` and `retried`. `view` is an organization view, `me:<view>` for a
personal page, or `personal` before the personal address is parsed. The log
excludes account identifiers, query values and exception text.

- `console_read_failed` covers failures outside the organization view read:
  `initial_session` (the session and, for a service page, its delegation),
  `dispatch`, `final_authority`, and the `view` read of a personal page. After a
  failed authority read the private response is withheld: a 503 with
  `X-Console-Authority: unverified` clears retained private state and offers a
  fresh GET. A failed personal view keeps the personal shell and a retry link.
- `admin_dashboard_read_failed` distinguishes the organization view read from
  rendering. A successful final authority check permits the console shell and a
  retry link for the same filters.
- `console_read_retry` records one additional attempt for a transient storage
  error (`error_category: transient_storage`). One budget covers the initial
  session check, the view read and the final authority check. The view is
  retried only when it reads D1 alone: not the credentials view (provider
  snapshot), the runtime and personal integrations views (Durable Object), a
  page shown after a write, or an organization task. The retry excludes provider
  operations, write handlers and rendering. Each authority check uses its
  current time.
- `console_read_degraded` records an optional read that a page shows as unknown
  instead of failing the document: the member access facts on personal home,
  keys and setup and the organization setup view (`keys`, `task_evidence`,
  `quotas`, `defaults`, `bindings`, `credential_metadata`, `xai_access`,
  `personal_connections`), and the personal home's `delegated_services` and
  `runtime_installations`. It carries `request_id`, `view`, `read` and
  `error_kind`, once per read name per document. Such a document still answers
  200, so an overload behind an "unknown" is visible only through this event.

`error_kind` is derived from the exception without copying it:

| `error_kind` | Exception | `error_category` |
| --- | --- | --- |
| `d1_overloaded` | D1 rejected queued work (`D1 DB is overloaded. Too many requests queued.` / `Requests queued for too long.`) | `transient_storage` |
| `d1_storage_reset` | D1's object was reset or unreachable (code update, startup, storage timeout, remote node, replica) | `transient_storage` |
| `connection_lost` | `Network connection lost.` | `transient_storage` |
| `sqlite_busy` | `SQLITE_BUSY` or a locked database | `transient_storage` |
| `d1_schema` | No such table or column | `schema_unavailable` |
| `d1_resource_limit` | D1 memory, CPU, 10-second resource window, response or storage size limit | `database_error` |
| `sqlite_constraint` | A constraint failed | `database_error` |
| `d1_error` | Any other `D1_*` or `SQLITE_*` error | `database_error` |
| `durable_object_error` | Another Durable Object error, or a platform error marked overloaded, remote or retryable | `read_failed` |
| `timeout` | A timeout | `read_failed` |
| `program_error` | `TypeError`, `RangeError`, `ReferenceError` or `SyntaxError` | `read_failed` |
| `unknown` | Anything else | `read_failed` |

A retry event alone does not establish that a read succeeded. Use the response
and any failure with the same reference to identify the outcome.

## Runtime MCP discovery

Filter Workers Logs on the custom event `runtime_mcp`. The protocol and
authorization stages record handled rejections. Feishu discovery records
`initialize` and `tools/list`, including the negotiated protocol version,
eligible tool counts by identity, the number returned, and whether another
page exists. An empty page can report `lark_user_authorization_required`.
Feishu `tools/call` records the catalog tool name for allowed calls. The event
distinguishes Relay HTTP status, upstream HTTP status by UAT or TAT, bytes,
timing and transport completion. A fully observed small JSON call response
of up to 4 KiB can also report `result`, `tool_error` or `rpc_error`. Larger,
incomplete or non-JSON responses leave the RPC outcome unobserved.

Stitch discovery uses the explicit `Mcp-Method` header when present. The events
exclude URLs, credentials, account identities, client-supplied tool names
outside the consent and catalog, arguments and response content. Keep automatic
invocation logs off. For an attended production check, open Workers Logs Live
or use the project's Wrangler `tail --search runtime_mcp`. Display only these
application event fields because raw live-tail envelopes can include sensitive
invocation metadata.

For a failed Feishu member callback, filter `runtime_lark_user` by time. The
stage distinguishes session or state rejection, token exchange, identity
verification and grant storage. Provider failures include an HTTP status and a
numeric provider code when available. The event excludes authorization codes,
tokens, user identifiers and provider response text.

For an unexpected Worker request failure, look up the response's `x-relay-error-id` in
`internal_error_redacted.error_id`. The Worker generates this reference independently
of the client request ID. The event contains the error category, stage and
`error_kind` (the table in [Console document reads](#console-document-reads)).
`request_accounting_failed` carries the same `error_kind` for a terminal outcome
whose accounting did not commit.

## Codex 502 and transport

Check the Worker `provider_upstream_transport_error` event, its fetch stage and transport trace ID. Every Codex, Grok and xAI forwarder emits it for a fetch that failed after dispatch. Check whether an upstream status was received. Confirm whether the connection's TokenAuthority `fresh` read succeeded before classifying credential versus transport failure.

Proxied egress uses only the `EGRESS_PROXY` VPC binding. A recognized `vpc_error` code in the transport event (for example `connection_refused`, `destination_unavailable`, `dns_error`, `connection_read_timeout`) locates the failure between the Worker and the egress proxy, and the VPC Service Metrics show connection errors. Check proxy/cloudflared service health and `egress_request_accepted` in the relevant window. A proxy 403 `invalid_egress_origin` means the request did not name one plain https origin, and a proxy 400 `invalid_transport_trace` means it did not carry exactly one valid transport trace; a released Worker sends neither. Proxy events name the upstream origin, never the request path. Correlate the Worker `provider_attempt_outcome` with the egress outcome using the transport trace ID.

Do not blame the ChatGPT account when the egress never accepted the request. Health proves reachability, not a completed model task. Current egress infrastructure and rollback are owned by [release.md](release.md).

For a Responses SSE `error` or `response.failed`, read `provider_attempt_outcome.upstream_error` alongside `upstream_status` and `terminal_event`. The same fields are available for observed JSON errors. The record includes recognized provider codes and types and the normalized delay from structured `Retry-After` advice when present. Unknown strings are reported as `other`. The error message, response body, and raw headers are excluded. Relay observation failures have their own `observation_error_code` field.

For a Codex Responses HTTP 200 without a Content-Type, correlate
`codex_responses_missing_content_type` by `transport_trace_id`. The Worker records
the allowlisted media ranges in the request's Accept header and whether the
existing exact SSE rule matched. It classifies up to the first 4 KiB of an
identity-encoded response as SSE, JSON, HTML, other or unknown, and reports any
rate-limit, usage-limit or overload hint seen in that sample. Unknown Accept
ranges are reported as `other`; parameters and raw header text are omitted.
`sample` distinguishes the prefix limit, stream end, cancellation, read failure
and unavailable bytes. A missing hint only describes the sample. The diagnostic
follows client reads and keeps the prefix in request memory only.

The prefix diagnostic describes the wire. For missing Content-Type and no
exact SSE Accept match, the observer recognizes SSE or JSON independently
on its bounded decoded copy. Read the resulting transport, terminal event and
usage capture separately. An unknown prefix remains skipped.

A Codex Responses outcome also carries `requested_model`. The Worker inspects up to the first 256 KiB of the identity-encoded JSON upload while forwarding the original bytes. It records only a top-level model string that matches public OpenAI model identifiers. The field is null when the name is unavailable or ambiguous, and for every other plan. Treat it as the requested model for that attempt; the request audit's response model comes from the provider response.

## Transport trace correlation

Every request that matches an Execution Plan receives a Worker-generated `transport_trace_id` at ingress, never the client-supplied request ID. Its events share that trace and `plan_id`:

| Event | Meaning |
| --- | --- |
| `plan_ingress` | The request matched the plan, before key authentication and admission. |
| `plan_upstream_dispatch` | The forwarder started the upstream fetch, including fetches that later fail. |
| `plan_local_rejection` | An HTTP error the Worker generated before dispatch. Group by `http_status`. |
| `provider_attempt_outcome` | The one terminal record of an admitted Provider Attempt. |

A request whose method and path match no plan on its host is rejected with `route_policy_rejection` and a null `plan_id`; it has no ingress trace.

`provider_attempt_outcome` has one metadata-only schema for every provider and transport. It carries the request, plan, user, key, credential and egress identifiers; `status`, `upstream_status`, `error_code` and whether request accounting committed (`accounting_committed`); `ingress_at_ms` and `latency_ms`; the admission timings `auth_ms`, `credential_slot_ms`, `credit_admission_ms` and `request_to_admission_ms`; and the transport observation: `upstream_headers_ms`, first SSE chunk and event, stream duration, bytes and chunks, terminal event, client abort, transport, usage capture, observation status, code and stage, content encoding, `upstream_error` and `requested_model`. Every duration counts from the Worker receiving the request. Null measurement means unobserved, not zero latency. A plan that settles at response headers reports the observation at that moment; its body is not observed.

### Ingress counts and completion rate

Use Workers Logs for an ingress cohort of one plan. The Codex Responses
canonical `POST /backend-api/codex/responses` and its `POST /v1/responses`
alias are one plan, `codex.responses`. Ingress is recorded before key
authentication and admission, so local denials including credit and
authentication denials enter the denominator. Requests blocked or disconnected
before reaching this Worker are outside this measurement.

Filter logs by `plan_id` and the same half-open `ingress_at_ms` range
`[start, end)` for all four events. Set the log query end late enough to include
terminal observations for that cohort. Count unique `transport_trace_id` values.
Match dispatches, local rejections and outcomes to the ingress traces before
counting them. Confirmed Responses completions are `provider_attempt_outcome`
rows with `terminal_event = response.completed`, a 2xx `upstream_status` and
`client_aborted = false`.

Overall confirmed completion rate is confirmed completions divided by ingress
requests. Display it as unavailable for an empty cohort. Unfinished and
unobserved outcomes remain in the denominator. Dispatch measures the Worker
starting the egress fetch, including transport failures. The proxy's
`egress_request_accepted` event confirms the request reached the proxy when that
distinction matters. The trace is generated by the Worker for each HTTP
invocation, including retries with the same client-supplied request ID.

## Grok and xAI

Grok Models/Responses use the official CLI gateway; direct-task and explicit xAI plans use their exact declared origins. `provider_upstream_transport_error` indicates a fetch failure. An account in `reauth_required` may fail before any fetch, so correlate the selected stored credential rather than only the latest default.

Credit-denied requests must not appear as successful provider attempts. Provider metering observer failure must not be recast as a failed client response. xAI shared-team authority and opaque WebSockets limit what Agency Relay can prove about provider resources or ongoing sessions; do not infer owner isolation from a personal console page.

## Local terminal evidence

A Codex rollout is the authority for a terminal error it already persisted. With the exact local home and session, this is read-only:

```bash
CODEX_HOME=/absolute/path/to/codex-home \
session-management rollout <SESSION_ID> --include-archived \
| jq -c '
  select(
    .type == "event_msg"
    and .payload.type == "task_complete"
    and .payload.error != null
  )
  | {
      timestamp,
      turn_id: .payload.turn_id,
      error: .payload.error
    }
'
```

This preserves recorded terminal error semantics, not transient events that were never persisted. Provider-supplied error text may be sensitive; review before sharing. Do not make availability of this external client tool an Agency Relay acceptance requirement.

## Stop and evidence rules

Record the last proven stage and mark inconclusive root causes honestly. A timeout only proves that the desired result was not established inside the bounded experiment. Do not repeat paid/state-changing probes to manufacture success or change provider credentials on speculation.

Logs, issues and screenshots remain metadata-only: no bodies, tokens, secret-bearing headers, raw provider IDs/URLs, or key hashes. Use [the verification ladder](../develop/gates.md) for the smallest further proof and [SECURITY.md](../../SECURITY.md) for disclosure hygiene.

## Retained request drilldown

Administrators can open Activity → Request records, filter by UTC dates, exact
plan, current email or stored user ID, Agency Relay result and safe request correlation,
then open a specific internal audit ID. Correlation IDs are caller-provided and
can repeat; they do not identify one record. Pagination orders by recorded time
and internal ID. Detail and return links retain the filter and page context.

This is a read-only projection of existing `request_audit` rows. Its explicit SQL
allowlist reads internal audit/request/user/key/credential IDs, the stored plan
and canonical path, outcome/error/HTTP status, recorded total duration, token
counts, provider cost ticks and timestamp. Current user email and key name are
left-joined labels, visibly marked as current; deleted objects retain the stored
IDs. Method is not stored: the separately labeled current plan-catalog method is
not historical evidence. Unknown or unsafe identifiers, noncanonical paths and
unrecognized error text are not exposed. Provider response/resource IDs,
session/thread values, raw traffic, token/key hashes and live authority are not
selected. No export or additional collection is introduced.

The current write boundary is `commitTerminalOutcome` in
`src/proxy/provider-attempt.ts` → `commitProviderAttemptAccounting` / its explicit
insert in `src/usage/accounting.ts`; the schema is the files in `migrations/`, applied in order. The saved timestamp is the
request start, with total elapsed duration when supplied. Per-phase timing,
terminal-event provenance and observer error detail are logs-only or unavailable
here. A retained row does not prove every intermediate gate. HTTP 200 does not
prove SSE completion, and HTTP 101 does not prove a whole WebSocket session.
Token and amount coverage are independent; missing values stay unknown, while a
saved zero remains measured. Media ledgers cannot be reconstructed per request.

Stable recognized errors offer a read-only current key/person check or this
manual. A current default, scope, allowance or binding never explains historical
admission. Missing rows may be uncollected or removed by existing retention;
read failures are unavailable, not empty success. Daily usage and canonical
management audit remain separate. Do not extend retention or retry paid requests
to make a historical picture look complete.
