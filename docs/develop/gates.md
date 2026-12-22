# Verification ladder

This file owns verification layers, proof selection, CI admission and evidence limits for Agency Relay. Use the smallest native/static/live proof that crosses the changed Agency Relay-owned boundary. A design document or test count is not evidence of production behavior. [Test authoring](../../tests/AGENTS.md) owns how a test is written, and [release operations](../operate/release.md#acceptance-evidence) owns release acceptance evidence.

## Native authority

Use TypeScript, Vitest and Wrangler for Worker code; the owning native egress checker/tests for the egress proxy; and the actual deployment plus bounded live tests for deployed behavior. Current commands are declared in [package.json](../../package.json).

Select relevant commands; do not run every expensive or paid gate merely because a file changed. Do not add wrappers whose purpose is only to dispatch, parse or aggregate other native runners. Documentation headings, Markdown wording and file inventories must not become executable product acceptance inputs.

## Layers and selection

| Layer | Owns | Does not prove |
| --- | --- | --- |
| L0: source/static | Types, bindings, syntax and artifact validity | Correct runtime authorization or a production policy |
| L1: deterministic contracts | Agency Relay behavior through its owning interface and SQL-backed invariants | Actual IdP/Access deployment or provider capability |
| L2: deployed reachability | Worker/edge/egress and affected endpoint reachability | A completed user task |
| L3: Agency Relay user outcome | Bounded real user-visible Agency Relay flow under `tests/live/` | External client product correctness |
| L4: release acceptance | Deployed artifact, migration and rollback evidence | Another repository's release/CI status |

Documentation/issue metadata needs no product correctness gate: inspect consistency, scope and external-write readback. Changed Worker behavior needs owning static checks and focused Vitest contracts. Auth, schema, Surface Credit, keys and ownership require focused SQL/integration evidence. Egress changes require its native tests. Real provider/edge behavior needs bounded L2/L3 only when that changed boundary actually depends on it. L4 is owned by [release.md](../operate/release.md).

Each implementation issue owns the tests for the contract it changes; do not defer correctness to a final catch-all testing ticket. Proxy changes keep the existing test seams of the contracts in [Responses development](responses.md); organization work adds no route, conversion, failover or client-lifecycle test to them.

## Failure and admission rules

A selected failure, missing input/tool/result, cancellation, timeout or unresolved
selection is not success. An irrelevant change may produce a truthful terminal
non-selection result. Do not use retries, `continue-on-error`, `|| true` or automatic
baseline updates to manufacture green results.

GitHub Actions is the final CI signal for the actual revision. Maintainers must
not merge when applicable selected CI is failed, missing or unresolved. Branch
protection may enforce this signal; it is not a separate correctness proof.

Local/task verification and repository admission have different scopes. During
implementation, select the smallest native evidence that can falsify the changed
boundary. For repository admission, every pull request targeting `main` and every
push to `main` runs all mandatory CI contract groups plus the full Chromium and
WebKit console-browser suites. A hard prerequisite failure may block dependent
evidence; that is a blocked candidate, not a pass and not a reason for a manual
one-off substitute. Repair or update the candidate and let the normal workflow run
again.

## Design-system local preflight and CI

The [Design System Governance Loop](design-system.md#source-policy) owns what the
design checks enforce; the [Stylelint](../../stylelint.config.mjs) and
[ESLint](../../eslint.config.mjs) configurations own the rules. Before committing a
style change, run `pnpm run design:check`, `pnpm run console:build`,
`pnpm run lint:css` and `pnpm run lint:classes`. CI runs the same pinned commands as
direct steps in the existing workflow and reports independent design failures in
the same run; a stale design document fails CI. Do not copy the browser matrix into
these checks or create a second workflow for them. Passing design checks establishes
the covered deterministic contracts, not visual approval.

## SQL and concurrency proof

Use the existing SQLite/D1-backed seams under `tests/support/` and `tests/schema/` for database behavior. Add a bounded actual Worker/D1 proof only when a runtime difference remains material. Do not treat a stub recording `batch()` as proof of a transaction.

An application `SELECT -> await -> INSERT` can race. Conditions/constraints in the committing operation must preserve uniqueness, family count, last-admin existence and credit caps. Test competing requests and rejected writes. A conditional statement changing zero rows is not necessarily a SQL exception: verify dependent statements and success audit cannot commit a false/partial operation.

D1 and TokenAuthority are distinct stores. Test the retirement sequence with failures before metadata commit, after reassignment and during encrypted-token cleanup. Retry must not duplicate effects, revive retired authority or report unconfirmed cleanup as done. Readback verifies external effect, not a second provider task.

## Frontend debug and design review

Use the [local preview workflow](console-preview.md#frontend-debug-and-review-workflow)
to review the real console before selecting automated checks. It owns startup,
scenario selection, source refresh, reset, standalone review and private snapshots.
Apply the [console acceptance conditions](console-preview.md#visual-acceptance-sop)
to every visual review and recheck.
Review presentation against [Console design](../../design.md) and source ownership
against the [design-system architecture](design-system.md). Changes to action
meaning also use [Product experience](../product/experience.md). A preview or a
passing browser suite does not establish design approval.

## Browser and human evidence

Rendering tests prove data projection and route guards, not human usability or a deployed Access policy. Add real-browser evidence where interaction, origin/cookie behavior, navigation, one-time secret handling and session expiry are the changed boundary. Use controlled identities and synthetic secrets; never a production credential in a fixture.

Relevant user journeys include eligible first login, own-key creation, client configuration, replacement/revoke, disabled-member rejection, admin member and organization-default allowance management and account retirement recovery. Test role-appropriate UI without shipping hidden privileged payloads. Physical-device installation/OAuth-return evidence is required only for claims about those platform behaviors; a manifest alone is insufficient.

Do not use live provider operations to test a locally decidable CSRF or role rule.

## Evidence interpretation

For subscription API changes, choose the [bounded Live scope](../../tests/live/README.md#codex-api-examples) that exercises the affected task. Record the credential family, requested model when relevant, and the last confirmed outcome. A successful handshake, media negotiation or local forwarding check alone cannot establish task completion. Keep exploratory failures separate from scheduled acceptance.

Keep three levels separate: mechanism confirmed by source/deterministic tests; current trigger observed from a supported client/provider/runtime; and user impact observed crossing Agency Relay. Historical rationale deserves investigation but cannot override the accepted authority contract or a reproducible local correctness defect.

A bounded probe not observing a behavior is negative evidence for that experiment only. A timeout proves the desired result was not established in its window, not which component failed. Counts, timings, order and intermediate trajectories are diagnostics unless an owned contract guarantees them.

The [Runtime OAuth client test](../../tests/runtime/oauth-codex.test.ts) uses the
installed Codex CLI selected by `CODEX_TEST_BIN` or `codex` on `PATH`. It checks
that the binary starts before allocating fixture resources. CI installs the one
version pinned by the [Codex CLI action](../../.github/actions/codex/action.yml),
with lifecycle scripts disabled, and records it in a separate step. A missing
client fails the test.

Bound the experiment, not the implementation. Do not repeatedly mutate/retry a product to seek a green sample. Preserve valid historical transport constraints and prefer one owning regression seam over duplicated proof stacks.

## Artifacts, writes and stop rules

Reuse an already-built artifact when its identity and inputs are unchanged. For an authorized external write, distinguish pre-write correctness proof from post-write effect readback. Confirm each issue/PR/deployment identity; reconcile unknown creation results before retrying.

Stop when the owning uncertainty is resolved. A failure can belong to implementation, fixture/probe, environment or external authority; classify the last proven boundary before changing credentials or product behavior. External clients own their own source, Stories, CI and releases.

## Local console browser regression

Run `pnpm run design:check` and `pnpm run console:build`, then `pnpm run test:browser --project=chromium`;
use `--project=webkit` for the second engine. Install the lockfile browser with
`pnpm exec playwright install --with-deps chromium webkit`. The fixture needs
Node 26 (`node:sqlite`), OpenSSL and loopback sockets. Use a task-specific
`PLAYWRIGHT_BROWSERS_PATH` when installing a separate runtime so cleanup cannot
remove another task's browsers.

Local checks use platform system fonts. The [browser workflow](../../.github/workflows/console-browser.yml)
sets `BROWSER_REFERENCE_FONTS=1` in its Linux reference environment, and the
[visual spec](../../tests/browser/visual.spec.ts) verifies those font inputs. Do not
replace checksums to hide an environment change.

### Fixture and test ownership

[Playwright configuration](../../playwright.config.ts) owns engines and runner
settings; [tests/browser](../../tests/browser/) owns the fixture, scenarios, widths,
themes and interaction assertions. Add the smallest regression to the owning feature
instead of maintaining another scenario inventory here. A selected failure must
be fixed or attributed to its actual blocker, not skipped into a success claim.

The fixture runs the production Worker route and SSR against SQLite with synthetic
identities, a Node transport adapter and an ephemeral loopback origin; external
destinations fail closed. It proves Agency Relay routes, not deployed D1, Feishu,
edge policy, Durable Objects, a physical device, browser-chrome zoom, BFCache
support beyond what a spec observes, or operating-system installation.

### CI admission and safe evidence

The [CI workflow](../../.github/workflows/ci.yml) calls the reusable
[browser workflow](../../.github/workflows/console-browser.yml) once per engine: every
pull request targeting `main` and every push to `main` runs the complete console suite
in both Chromium and WebKit, without changed-path selection or a partial-engine shortcut.
Automatic retries stay off; a rerun is a separate attempt and cannot turn a failed
candidate into success.

Each engine's suite is split with Playwright's `--shard` across separate runners. A
shard job has its own fixture servers, loopback ports and SQLite databases and keeps
the configured single worker. Its shard is its position in the matrix and the total
is the matrix size, so the shard jobs of one engine always run the whole suite once.
`Chromium browser contracts` and `WebKit cross-engine contracts` are the engines'
checks: each passes only when every shard of its engine passed, and reports a failed
or cancelled shard as a failure rather than a skipped check. Choose the shard counts
in the CI workflow from measured job times; a count is a runner allocation, not a test
selection.

Trace, video and automatic screenshots stay disabled, even with synthetic local
authority. Locator assertion failures can include page context, so check secret
presence or removal with booleans or counts; never compare, log or assert on a
locator that may contain a secret value. Playwright can record failure headers,
so probe missing or forged headers from a separate cookie-free API context. Only the visual spec's display captures
and their metadata are uploaded; the spec rejects populated one-time results before
capture. Never upload HTML reports, failure DOM, traces, video, storage state or
network bodies, and never use private preview snapshots as CI fixtures. A capture is
not a passing test, and pixel baselines are never updated automatically.
