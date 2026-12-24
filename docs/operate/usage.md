# Usage, provider metering and provisional billing

Agency Relay reports observed provider measurements and request outcomes. It does not settle bills, generate invoices or infer missing measurements. [Organization access](../product/organization-access.md) decides who may read reporting; it does not change the provider observation contract.

## Query scope

Normal members use 用量与额度 / `GET /me/usage`. The server fixes the user filter to the authenticated internal `user.id`. Reject or disregard attempts to inject another user or a global reporting scope without ever broadening the query. Counts, summaries, pagination, exports and media rows must remain personal. An administrator's `/me/usage` is personal too.

Global or selected-user reporting belongs to an active admin console session. The operator seam is:

```http
GET https://api.trustedtunnel.app/admin/usage
Authorization: Bearer <ADMIN_SECRET>
```

Use that bearer only for protected operator work, not normal browser login. The existing query requires one explicit time mode and a limit; no query parameters returns a machine-readable guide rather than reading D1.

Supported administrator filters are one of `scope=all`, `day=YYYY-MM-DD`, or `from=YYYY-MM-DD&to=YYYY-MM-DD`; optional exact `user_id`, `plan_id`, provider-reported `response_model`; optional literal `q` search (up to 256 characters); and `limit` from 1 to 1000. Both APIs use the same exact UTC date parser. `scope=all` on `/me/usage` means all time for the current user only, never all users. The personal API retains its no-parameter all-time default and default row limit of 100; explicit `limit` uses the same 1–1000 bounds.

`GET /admin/request-state` reports each route's real (non-probe) request, success and failure counts, latest success and failure, mean latency and upstream statuses over the inbox's range grammar: `range=1d`, `7d` (default) or `30d`, ending with the current UTC day. The response names the `range` it read. Any other parameter is a 400 `invalid_usage_range` before a database read. Every figure is read from `request_outcomes_hourly` by a seek on its hour, so neither this API nor the inbox's request totals read every retained request of its range.

Explicit `from`/`to` ranges are limited to 3,660 inclusive UTC days, independently of the trend UI's 30-day maximum; larger ranges must be split or use explicit `scope=all`. Impossible dates, repeated/unknown parameters, conflicting modes, incomplete or inverted ranges, and oversized ranges produce repairable 400 responses before database reads. A database read failure remains unavailable (503), never an empty result.

## Organization breakdown

Every detail row names its owner's `account_kind` and `display_name`. The organization report
requests `breakdown=credential` on `GET /admin/usage`. This adds `credential_id` and
`credential_label` to both sets of detail rows; a null `credential_id` is the member's own subscription.
The response granularity is `user_plan_model_credential`. Without this parameter the existing
aggregate API stays unchanged. Personal and delegated exports reject this parameter.

The additional dimension identifies the shared credential used at execution.
A current display label can change. It does not establish a provider billing identity.
Each ledger row carries the credential observed for that request, so the breakdown is a
grouping of the same rows the totals sum. Record images at observation and videos against
the start credential (`video_jobs.start_credential_id`), including the first terminal observation on another day. An empty
`credential_id` means the member's own subscription and has a null public identifier. Never infer ownership from a current default or binding.

The console groups by account by default. `group=credential` and `group=model` rearrange the
same split rows. A group of one record is shown as that record. Subtotals cover the listed
rows and identify truncation. Full-range totals and the independent export limit do not
change with presentation order. The displayed service account name is current. Stable user
IDs still own usage and filters.

## Daily trends

Usage pages offer only `range=1d`, `range=7d` and `range=30d`, inclusive of the current UTC day. `range=1d` is that single UTC day. The exact start and end dates stand beside the range. The chart's last day is labelled 今天, and a chosen day states its full date and that it is unfinished. Routine read timestamps are not displayed. The page ranges `today` and `all` return a recoverable 400; the API modes above remain available. 待处理 uses the same three page ranges; a page that reads no range rejects `range` like any field it does not accept. Administrators use organization Usage or its exact `person`, `plan` and `model` URL filters; the model filter applies only to Responses, not media. These same filters reach summaries, daily SQL aggregates, detail rows and the export. Personal Usage, including an administrator's personal area, fixes the owner on the server and does not ship an organization aggregate.

Daily trends aggregate the complete matching ledgers in SQL, independently of the 100 personal / 250 administrator displayed groups. Exports default to 100 personal groups and 1000 administrator groups per ledger. A truncation note explains omitted detail groups; it does not imply truncated trend totals. The search (`q`), a field on the organization's 用量明细 and a link in a member's record, filters the full report on the server before aggregation and row limits. Responses match current person email/name, owner ID or recorded model; media matches person identity because it has no model dimension. Matching is a case-insensitive literal substring, not a wildcard expression. The same search reaches trends, details and export; range changes, background reads and login recovery preserve it. Existing exact person/plan/model conditions remain additional constraints.

Requests/errors are recorded Responses outcome counts. After a successful read, a day without rows can show recorded zero; this does not establish absence of traffic at all ingress routes. Tokens, costs, outputs and durations each retain their own measurement coverage. No measurements remains unknown; measured zero and partial coverage are distinct. Multi-day coverage sums numerators and denominators rather than averaging daily percentages. Only observed services and kinds of task get a series; opaque plans never receive invented zero records.

The chart has one series per service for responses and one per kind of image and video task; a record in the ledger keeps its exact Execution Plan. Bars are stacked and show one unit per UTC day. Personal and delegated reports open on response counts. Organization reports open on recorded tokens when responses exist. A range containing only image and video tasks opens on tasks started. Reports can switch between the metrics present. A range of one day has no chart. The days share one Tab stop; arrow keys, Home and End move between them, and each day is labelled with its date and series values. Choosing a day states the same sentence under the chart. Token coverage uses requests as its denominator. The token chart uses a baseline mark for a measured zero and a dashed outline for a day whose requests recorded no tokens. An inactive day has no mark, and its accessible value reports that there were no requests. Amounts stay in their own records and are never charted. Task starts belong to their start day and first terminal observations to their observation day; polling is not a new event. When more tasks ended in a range than began in it, the completed ones are counted beside the started ones. Image and video measurement opportunities are completed tasks: a failed or expired task has no output, duration or cost to measure.

Range selection uses native navigation. The selected UTC dates, totals, service rows, details and export share the committed report query. Changing the chart metric or hiding a series affects only the plot. A failed range read renders an unavailable response. Superseded responses cannot replace newer intent. Static bars, accessible measurements and the scoped record table remain available without script. Unobserved service/media categories are omitted, and a range of one day shows its totals without a chart.

Visible Usage pages read their current scoped Agency Relay ledgers in the background every five minutes. Read clocks alone do not replace the DOM. Changed data waits while a draft, filter, focused control, selected tab or open disclosure is in use; a compact status reports deferred data or a failed read. Normal reads stay quiet. Browser refresh provides an explicit new read. These statistics do not promise real-time upstream delivery. Background reads perform no provider calls, collection, historical backfill or recalculation.

## Ledgers

| Ledger | Grouping | Meaning |
| --- | --- | --- |
| `usage_daily` | UTC day + user + Execution Plan + response model + `credential_id` | Responses outcomes, tokens, separate provider / API-equivalent USD ticks and coverage |
| `media_usage_daily` | UTC day + user + Execution Plan + capability + `credential_id` | Image/video outcomes, outputs, duration, cost ticks and coverage |
| `request_outcomes_hourly` | UTC hour + Execution Plan + status + upstream status + error code + connection + user + key | Real (non-probe) requests with their first and latest time and latency, maintained with `request_audit` by its insert and retention delete, so it is not a durable ledger. Every request total, trend, operation record, source's traffic, `/admin/request-state` and an object's timeline read it in whole hours; a page never scans `request_audit` across the organization or a busy connection, because one such scan exhausts D1's per-database resource window and refuses every other query, the proxy's included |
| Surface Credit usage | User + surface + UTC month | Agency Relay admission units; not provider measurement |
| `control_changes` | Time + actor + action + subjects | Every control change, human or system; kept forever; not a usage ledger |
| `admission_denials` | UTC day + key + service + connection + reason | Requests refused before admission, counted per isolate and flushed within seconds, so a count is a lower bound; 30 days |
| `probes` | Start time + operation + upstream + connection + egress | Connection and egress tests and their outcomes; 30 days |

Credit reconciliation uses committed admission facts, not reconstructed charges
from terminal audit counts or today's plan prices. [Credit operations](credits.md#fact-backed-reconciliation)
owns that invariant and how long admission facts are kept. A terminal confirmation can
exist without provider usage; a missing confirmation does not establish zero
Credit consumption. Responses totals count committed terminal outcomes, including
errors, only on observed Responses plans. They do not count every admitted route.

The `plan_id` reporting column identifies the exact Execution Plan. Do not collapse the same model reached through Grok and xAI into one authority bucket. `response_model` is provider-reported and applies to Responses rows, not media rows.

Missing coverage stays explicit and is never rewritten as a newly observed measurement.

Image requests belong in the media ledger, not synthetic zero-token Responses rows. Video start and first terminal observation retain exactly-once accounting. User email migration retains internal user IDs so historical ledgers stay attached to the account without copying records.

## Coverage

`ok_requests` counts attempts recorded ok: the upstream accepted the request and, because
every Responses plan settles at its body, the body reached the client to its end. The separate
`terminal_measurements` count covers observed terminal events, including errors
and incomplete responses. `confirmed_completions` requires a successful request,
a 2xx upstream result and an observed completion without cancellation.
`model_measurements` counts attempts with a reported response model.
None of these implies a token measurement. Subtract terminal measurements from
requests to find outcomes without a known end state. An attempt with no recorded terminal event has
no terminal coverage. Never infer its completion from status, model or tokens.
The request audit stores the normalized terminal state and observation error
code. The allowlisted requested model remains in Worker diagnostics only.

Read aggregates alongside their measurement counts:

```text
total_tokens                 + token_measurements
provider_cost_usd_ticks       + cost_measurements
api_equivalent_usd_ticks      + api_equivalent_measurements
outputs                      + output_measurements
video_seconds                + duration_measurements
```

Zero coverage means unknown, not free and not an observed zero. Preserve accumulated historical values but display 未记录, or 未提供 for an amount, where sufficient measurement is absent. A reported cost of exactly zero is measured and increments coverage; partial token details without a total do not establish an observed total of zero.

Responses cache read share is `cached_input_tokens / input_tokens`, shown beside the input in a record's detail only with a positive denominator. When a total was recorded without its parts, input and output are left out.

Beside a token total, “N 次请求没有记录” (“N 次没有记录” on a row) is the number of requests without a token measurement, not cache usage. A record's detail gives the exact counts. Amounts have independent coverage; token coverage does not establish price coverage.

## Provisional Billing

`provider_cost_usd_ticks` retains the exact provider-returned integer from final `usage.cost_in_usd_ticks`. One tick is `10^-10` USD. Grok/xAI amounts appear under **参考费用**, marked 上游计量 in a subtotal that also holds valued tokens: provisional provider-reported value, not a settled invoice. It already includes measured hosted-tool fees. Do not add a token-price estimate or sum cumulative stream totals.

Codex Responses amounts appear under **参考费用**, marked 折算 in a subtotal that also holds metered amounts: recorded text-token usage valued at official OpenAI **Standard API-key rates**, not ChatGPT subscription cash spend. The fixed Standard policy does not assert the upstream's actual service tier. It excludes separately charged tools, media and unobserved categories. It is stored in `api_equivalent_usd_ticks` with independent coverage and never fills a missing provider amount.

The versioned snapshot lives in [the pricing module](../../src/usage/api-value.ts). Each physical request uses its provider-reported exact model ID and sufficient input/cache/output buckets. GPT-5.6+ requires explicit cache-write tokens. Unknown models, missing/invalid buckets and unsafe values remain unpriced. Reasoning is already in output. Eligible models use the full-request long-context rate only above 272,000 input tokens. Calculate before daily aggregation, in integer ticks; store price version and cache writes beside the audit amount. Price updates affect new observations only. No inferred historical backfill.

Keep ChatGPT and Grok authorities distinct, including exact surface/capability breakdown and coverage. Multiple physical credentials do not justify inventing per-account dollar attribution absent ledger evidence. There is no unified cross-provider bill, balance, savings total or invoice. Surface Credits remain admission units, not USD.

For Codex Responses, `gpt-reserve` is a valuation alias for `gpt-5.6-luna`, not `gpt-6-luna`.
The [Codex source](https://github.com/openai/codex/blob/main/codex-rs/tui/src/model_catalog.rs)
identifies the slug as Luna Reserve, and [OpenAI](https://help.openai.com/en/articles/20001499-luna-reserve-in-codex-and-chatgpt-work)
identifies the fallback model as GPT-5.6 Luna. Use the same Standard rates and complete
usage requirements. Keep the recorded model ID in the audit and daily ledgers.
This does not measure reserve allowance or a subscription charge.

Keep three meanings separate:

- **Provider-reported metered value:** use final ticks once per physical request; retain measured, missing and partial coverage. Do not add prices or hosted-tool fees to an already inclusive amount.
- **API-equivalent value:** use versioned official Standard rates and sufficient per-request metadata before daily aggregation. Label its assumed tier, included cost categories and coverage; never write it into `provider_cost_usd_ticks` or use it to fill a missing provider measurement.
- **Settled charge:** require the relevant provider's financial authority and account contract. Neither public prices nor subscription ticks establish a cash invoice. Agency Relay Surface Credits remain admission units, not USD.

No historical recalculation or settled-bill reconciliation is part of this reporting contract.

## Observation boundary

Only plans declaring `responses`, `image` or `video` inspect bounded provider metadata. Opaque Chat, speech, catalogs, Files and realtime routes do not acquire measurement because the UI wants a total. `none` stays none until an exact usage contract is proven.

Observation follows the client-driven transparent stream. It does not retain prompts, generated text, reasoning, media, temporary URLs, raw provider identifiers or whole bodies. Parse, size, encoding, cancellation and persistence failures leave coverage unknown and cannot replace a successful client result. Control-plane transaction audit must not turn this non-interfering observer into a blocking provider-response dependency.

## Retention and safe operations

The member's **个人订阅** page covers the last 30 UTC days, today included. Under each personal connection it lists the requests of every key by the connection and key used at execution time, not the key's current binding, from `request_outcomes_hourly`. The column of counts names the period; when that ledger's earliest hour falls after the first day of the period, it names the UTC day the counts begin instead. On a phone each count carries the same words. The page shows no tokens. The member's own usage report totals them by service and model, together with any use of a shared connection; only the organization report's 按上游连接 grouping separates a member's own subscriptions, as one group, because the daily ledger does not say which personal connection carried a request. Zero is valid, missing is unknown. This is **Relay-observed** traffic only, not a lifetime total, ChatGPT account balance, external usage or a forecast of remaining plan allowance. The remaining share of each limit, shown per serving connection, is [ChatGPT's own figure](credentials.md#personal-chatgpt-connections), includes use that bypasses Relay, and is never derived from these counts. When the hourly ledger cannot be read, the connections and their recovery actions stay on the page. Duplicate terminal events for one physical attempt do not add another measurement. A new HTTP attempt is a new request, not an idempotent replay merely because a client reused an ID. Existing authorized organization reporting is separate from who may spend against a personal plan.

`request_audit` is bounded request metadata, kept 30 days; durable reporting uses daily ledgers. The request window is the code constant `REQUEST_RETENTION_DAYS` in `src/usage/queries.ts`, not a deployment setting, and the console states it beside every request, denial and connection-test list. The same scheduled cleanup deletes [credit admission facts](credits.md#fact-backed-reconciliation) no reader still needs, and `admission_denials` and `probes` rows older than the same window; `control_changes` is never deleted. `video_jobs` and Files HMAC state enforce their specific lifecycle/ownership contract, not billing. Do not reuse request-retention cleanup to erase canonical member or audit history without a separately owned retention policy.

Schema/debug work may use read-only D1 queries. Routine humans use scoped console reporting. Required data-read failures render unavailable, not normal zero usage. Store only sanitized request IDs, counts, coverage, timestamps and verdicts in release evidence.

See [credits](credits.md), [organization access](../product/organization-access.md), [Responses development](../develop/responses.md), and [verification](../develop/gates.md).

## Detail presentation

The 参考费用 column is reference cost in USD, not a settled invoice. The note under the table states, by service, what the amounts are and what they include. Each record has one detail, opened from its name, with its outcomes, measured values and their exact coverage, and the cache read share. Cache share describes observed input tokens, not request measurement coverage. A row states how many of its requests have no measurement; complete measurement adds nothing. Zero with measurements remains zero; absent measurements remain unknown. Credits remain a separate ledger.
