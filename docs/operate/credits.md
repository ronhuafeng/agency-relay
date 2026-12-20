# Surface Credit operations

This page specifies the explicit organization credit contract implemented by [`src/auth/credits.ts`](../../src/auth/credits.ts). [Release operations](release.md) own release and rollback; deployed acceptance and its evidence limits are recorded in [#336](https://github.com/ronhuafeng/agency-relay/issues/336).

## Meaning

Surface Credit is Agency Relay-owned request admission, separate from provider tokens, media measurements and Provisional Billing. Each exact Execution Plan owns its fixed `creditCharge`, currently zero or one. One credit is not a token, a dollar, an RPM allowance, a subscription balance or a hard cost cap.

Identity is `user_id + surface_grant + UTC calendar month`. All keys and key families belonging to one user share that month's surface usage. Rotation, rename, revocation, binding changes and new keys never reset usage.

## Effective policy

```text
personal explicit policy
 = unlimited | limited(N) | disabled
effective policy
 = personal explicit policy
 ?? organization limited default
 ?? disabled
```

`unlimited`, `limited(N)`, and `disabled` are distinct stored policies. A missing row, a very large integer, or a negative value is not Unlimited. Inheritance selects the organization default; it is not another spelling of Unlimited. A personal explicit policy wins over that default, so a personal Unlimited policy overrides an organization zero.

Defaults are D1 state controlled by admins, not Worker constants or environment values. The schema seeds the Codex, Grok and xAI defaults at zero; an operator explicitly configures the intended organization access.

Zero is a finite cap, not a missing override and not the same as disabled. A user's explicit zero wins over a positive default. A missing override inherits; removing an override means **Use organization default**, not Unlimited. If no personal policy and no organization default remain, admission fails closed.

The default is a per-member allowance, not one pooled organization budget. Changing it affects inheriting users, while explicit personal overrides stay unchanged. Using xAI requires a separate per-owner grant for the key's exact connection, including for zero-charge calls. A positive default changes only the allowance. See [product surfaces](../product/surfaces.md).

## Entitlement, remaining credit and changes

Explicit Unlimited enables the surface with no Agency Relay credit ceiling. A positive finite allowance enables it until the recorded cap is reached. A finite zero cap still admits a zero-charge operation and rejects a positive charge. Disabled, and a missing final policy, reject every charge including zero. Positive allowance with consumed credit at the cap means exhausted, not disabled.

Read models expose mode, effective allowance, source (`personal`/`organization`/`unconfigured`), consumed credits, remaining credits, period start and reset time for all three surfaces. Unlimited and Disabled have a null allowance; an unconfigured final policy is Disabled. Finite remaining credit is `max(0, allowance - consumed)`. Missing database reads are errors/unavailable, not successful zero balances.

Policy updates change the current monthly cap and subsequent admission; they do not grant an additional amount or rewrite historical consumption. Example: consumed 70, old cap 100, new cap 80 -> remaining 10. Lowering the cap to 50 leaves consumed 70 and remaining zero. Restoring inheritance does not erase those 70 credits.

A finite zero cap blocks positive-charge use without editing scopes or permanently revoking the key. Raising it can restore that use for otherwise valid scoped keys. New issuance and replacement require Unlimited or a positive finite allowance for every selected/copied surface, even when the current month is exhausted. A key does not itself confer additional allowance.

## Enforcement

Every supported plan, including zero-charge catalog/poll/control plans, first needs enabled-surface authorization. A zero charge never skips the entitlement check. When a positive allowance is exhausted, a supported zero-charge operation may still run; it does not refill or consume credit.

For a positive charge, enforce the effective cap and increment usage atomically before provider dispatch. Missing defaults, malformed configuration and database failures must not select an Unlimited path. Two concurrent attempts competing for one remaining credit admit at most one.

Keep `429 surface_credit_exhausted` and a truthful UTC reset/Retry-After for a genuinely exhausted positive cap. Disabled-surface denial must be distinguishable from monthly exhaustion and must not promise that the next reset will enable it. Preserve protocol-specific error rendering. No rejected authorization/admission may dispatch to the provider.

Credit represents admitted attempts rather than successful provider output. Do not add refund-on-provider-error, token-based billing or stream parsing as part of quota inheritance. Keep the plan-owned charge and existing metering boundaries; a changed charge schedule would require a separate product decision.

## Fact-backed reconciliation

The Credit month and admission timestamp are selected after Credential Slot
resolution, when admission begins. Request-audit and Provider usage retain their
existing request-start attribution. A request spanning midnight does not make
these different time scopes interchangeable.

[Domain language](../../GLOSSARY.md) distinguishes Credit Admission, Terminal
Confirmation and Provider Usage Measurement. The Provider Attempt Module owns
one Relay-generated attempt identity; caller correlation can repeat and is not
the accounting identity.

Every positive-charge admission stores the actual charge, exact user/key,
surface, Execution Plan, UTC period and admission time. That immutable admission
fact and the monthly counter increment share one D1 transaction. A rejected
conditional increment creates no fact; a fact-write failure rolls back the
increment. Zero-charge operations still check entitlement but do not create a
charged-admission fact.

The first fact-backed debit freezes the period's previous consumption as its
Opening Credit Balance. New periods start at zero. A period without fact-backed
admissions retains its existing consumption as an uncaptured historical balance.
No request identity, terminal result or provider measurement is fabricated for
that balance. A writer that changes a captured counter without a fact creates
an explicit reconciliation difference; the reader does not absorb it into the
opening balance.

For the same user, surface and UTC month:

```text
consumed credits = opening credits + recorded admission credits
recorded admission credits = terminal-confirmed credits + terminal-unconfirmed credits
```

The first equality is a checked invariant, not a derived definition of the
opening balance after capture. Terminal-unconfirmed means no retained terminal
confirmation; do not label it running, failed, refundable or unattempted without
separate evidence. The terminal confirmation commits with the matching audit
and Responses aggregate, never with another Credit debit. It survives normal
request-audit retention. Provider usage remains a separate measurement.

Existing credit reads expose source-qualified reconciliation totals, the opening
balance capture flag and a signed balance difference. Database read failure
remains unavailable, not a balanced zero. Historical consumption is visible but
does not acquire request-level coverage. A debit without a receipt, such as one made by a rolled-back Worker serving
recovery traffic, does not satisfy the reconciliation contract.

`charged_admissions` counts receipt records; `recorded_admission_credits` sums
their frozen charges. `admitted_attempts` is the existing monthly counter and
can include history without receipts. None of these counts is a provider token
measurement or a monetary charge. Confirmation counts a persisted terminal
outcome, including provider rejection or transport error, not just success.

The [state model](../../tests/models/CreditFacts.tla) is a design model: CI does
not execute it. It describes admission conservation and cap safety for two
owners, two months and competing attempts, and its missing-receipt configuration
describes the rejected counter-only commit. It permits absent terminal
confirmation and makes no provider-progress or unbounded refinement claim. Real
SQL tests, deployed D1 readback and completed provider tasks are the evidence.

### Member request lookup

From the exact personal or delegated service key, open **最近计次请求** to
see the last seven days of charged admissions in reverse time order, 20 per
page. This includes admissions without a terminal confirmation. A saved error,
HTTP acceptance, and a completed client task have different meanings. Audit
retention may remove outcome details while the admission fact remains.

For Codex Responses, the exact key owner can search with the UUID supplied in
`X-Client-Request-Id`. Each attempt keeps its own charge. The optional search
entry commits with the admission and contains an owner- and key-scoped HMAC.
The search form posts the UUID. Its result URL carries the scoped digest.
The query enforces the seven-day window even between cleanup runs. Scheduled
cleanup deletes expired lookup entries and keeps durable charge facts. Other
plans and admissions predating the index remain available by key and time.
Administrators can use the displayed Relay record ID to find a retained outcome
in Requests. An empty search cannot establish that a provider action is safe
to repeat.

### Live acceptance

The Credit reconciliation Job in the [live harness](../../tests/live/README.md)
owns the invocations. Its PASS proves projection deltas only. Accepting this
model for a deployed revision also requires the release operator to read back,
for the exact owner, the D1 admission receipts and their audit identities, and
to correlate each charged admission with a tested invocation. Counts alone
cannot distinguish unrelated traffic.

Require real text and successful terminal completion for positive tasks, a real
provider rejection for the negative model case, preserved opening balances,
exact per-surface admission and terminal deltas, and zero balance differences.
The first receipted charge freezes the opening balance, so its capture flag may
change from false to true; a captured opening must not change afterwards. Poll
only readback for bounded asynchronous persistence; never repeat a paid
operation to obtain a pass. Concurrent unrelated use of the dedicated identity,
or a UTC month rollover during the proof, makes the result inconclusive, not
permission to widen the window or discard rows.

Retain only revision and deployment identities, counts, status codes, coverage
and booleans: no prompts, responses, tokens, key hashes or provider resource
IDs. The result covers the tested operations, not a reconstructed historical
bill.

## Operator and member interfaces

Normal administration uses a Feishu-authenticated active admin in Quotas/People. Members see only their own state through `GET /me/credits`. `/me` is personal for admins too.

Operator paths:

| Path | Meaning |
| --- | --- |
| `GET /admin/users/:userId/credits` | All effective surface states, not only explicitly limited rows |
| `PUT /admin/users/:userId/credits/:surface` | Set a personal policy: `{monthly_allowance}` for a finite cap, or `{mode:"unlimited"}` / `{mode:"disabled"}` with no allowance |
| `DELETE /admin/users/:userId/credits/:surface` | Remove override and inherit organization default |

Here `:surface` is `codex`, `grok` or `xai`. Organization default management is admin-only. The operator paths use the [operator API](../product/surfaces.md#human-console-and-operator-api), which a console session never authorizes.

Every default/override mutation records actor, scope, previous/new mode and finite value, and result in canonical audit. Removing a policy must preserve usage. UI says Unlimited only for an explicit Unlimited policy and does not invent a remaining balance. It names whether a finite value is personal or inherited.

The organization settings form saves all three defaults in one database transaction with per-service audit records. Current administrator authority and all displayed prior caps must match before any default changes. A stale cap, missing service or audit failure leaves the complete settings unchanged. This does not reset recorded use or modify personal overrides. Per-service operator calls use the same commit boundary for their one requested default.

## Verification

Use synthetic users with real D1-compatible SQL tests for inheritance, explicit zero, zero-charge denial, positive-but-exhausted free operations, policy deletion, cap lowering/raising, month rollover, shared use across keys, database failure and concurrent last-credit admission.

A bounded deployed check may use a temporary user and small explicit allowances, then confirm metadata and revoke test keys. Do not publish secrets, prompts, output or provider credentials.

Reads, admission, issuance and replacement use explicit personal policies and organization inheritance. An existing key grant does not turn a missing policy into Unlimited. Inspect effective state through the operator credit read above and make any intended policy change through the normal audited policy interfaces.
