# Maintenance routine

CI proves that the tests pass. It cannot prove that the running system still matches its contracts, that a merged change met its issue, or that a test can fail. This routine compares the running system against those contracts. Each sweep below names what to compare and the authority that owns how to do it; it adds no procedure of its own.

## When

- Weekly.
- After a release that applies a migration or changes the egress proxy, and the first scheduled run after any change to scheduled work.
- After an implementation for an issue merges, before the issue is closed.

## Rules

- Read-only. Production reads are bounded D1 `SELECT`s, Worker observability queries and console reads through a signed-in session. A sweep never mutates production data, settings, credentials or deployments; a fix is separate, authorized work.
- Every defect becomes one GitHub issue with its evidence ([GitHub tracker](../agents/issue-tracker.md)). Do not keep a run log, results file or checklist state in the repository.
- Record only counts, codes, timestamps, sanitized identifiers and verdicts ([stop and evidence rules](debug-transport.md#stop-and-evidence-rules)). Never record secrets, hostnames from private settings, raw traffic, prompts or response bodies.

## Sweeps

1. **Production signals.** Read the Worker's errors and exceptions since the last run, including every scheduled event (identity-version adoption and the daily retention cleanup, whose log reports each step's count or error). Compare the `request_audit` error-code distribution with the codes the console can explain, and confirm retention progress ([retention](usage.md#retention-and-safe-operations), [credits](credits.md)). Trace each unexplained error to its last proven gate ([diagnosis](debug-transport.md#establish-the-last-proven-gate)).
2. **Real journeys.** Run the [UI audit](../../.agents/skills/ui-audit/SKILL.md) over the main administrator and member tasks at desktop and mobile width, under the [console conditions](../develop/console-preview.md#visual-acceptance-sop). Include browser console errors and failed requests.
3. **Issue acceptance.** For each issue closed, or implemented but still open, since the last run, check every acceptance item against current source and a test that would fail without the behaviour. A merged commit is not an accepted issue. Items that need live evidence follow [acceptance evidence](release.md#acceptance-evidence).
4. **Test oracles.** Look for assertions that still pass with the behaviour removed: copy checks of text that never renders, fallbacks that satisfy the assertion automatically, and mocks standing in for SQL ([test authoring](../../tests/AGENTS.md)).
5. **Duplicate authority.** Over the areas changed since the last run, look for a fact owned in more than one place, a rule restated by a second reader, and code, tests or docs left behind by a replaced path. Two copies of one rule drift; report the drift and the single owner it should have.
6. **Dependency advisories.** Read the open Dependabot alerts and the open dependency update pull requests. Separate packages that reach the deployed Worker or egress proxy from development-only tooling, and report each runtime advisory with the package path that reaches it.
