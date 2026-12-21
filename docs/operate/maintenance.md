# Maintenance routine

CI proves that the tests pass. It cannot prove that the running system still matches its contracts, that a merged change met its issue, or that a test can fail. This routine compares the running system against those contracts. Each sweep below names what to compare and the authority that owns how to do it; it adds no procedure of its own.

## When

- Weekly. The window is the time since the previous run, by default the last 7 days, which is also how long Worker logs are kept.
- After a release that applies a migration or changes the egress proxy, and the first scheduled run after any change to scheduled work.
- After an implementation for an issue merges, before the issue is closed.

## Rules

- **Production is read-only.** Production reads are D1 `SELECT`s, Worker observability queries and console reads through a signed-in session. A sweep never mutates production data, settings, credentials or deployments. A fix is separate, authorized work.
- **Reads are cheap for production.** The proxy shares the one D1 database, so a sweep's queries compete with live traffic.
  - Bound every D1 read by an indexed column and the window.
  - Never run full-table aggregates, `min`/`max` over unindexed columns, or integrity pragmas against production.
  - Read query cost from D1 query insights instead of re-measuring it.
  - Query observability over long windows with grouped counts, not event lists.
  - Fetch console pages one at a time with a pause between them: a few parallel reads from one session are enough to overload D1.
- **Findings go to the tracker.**
  - A gap in a still-open issue becomes a comment on that issue.
  - Any other defect becomes one GitHub issue with its evidence ([GitHub tracker](../agents/issue-tracker.md)).
  - An open issue whose items all pass is reported as ready to close with its evidence; closing it is a separate write.
  - Process items, such as "no deployment in this PR", are notes, not gaps.
  - Do not keep a run log, results file or checklist state in the repository.
- **Evidence stays sanitized.** Record only counts, codes, timestamps, sanitized identifiers and verdicts ([stop and evidence rules](debug-transport.md#stop-and-evidence-rules)). Never record secrets, hostnames from private settings, raw traffic, prompts or response bodies.

## Sweeps

1. **Production signals.**
   - **Errors.** Group the Worker's error-level events by event, handler and hour. Align each burst with release and migration times before classifying it.
   - **Scheduled work.** Confirm that every run the schedule in `wrangler.jsonc` implies happened and succeeded. Each run reports its result per step or per channel. A missing run, a failed step, or a result that has not changed for many runs is a finding.
   - **D1 load.** Read D1 query insights for the last day and week, by total time and rows read, and map the top queries to source.
   - **Unexplained errors.** Compare the `request_audit` error distribution with what the console explains, including errors that carry no code. Trace each unexplained error to its last proven gate ([proxy](debug-transport.md#establish-the-last-proven-gate), [console reads](debug-transport.md#console-document-reads)). An error event that carries no class is itself a finding, because nothing can classify it.
   - **Retention.** Check each retained table's oldest row against its retention rule ([retention](usage.md#retention-and-safe-operations), [credits](credits.md#fact-backed-reconciliation)).
2. **Real journeys.**
   - **Links.** Fetch every console page, and every in-page link reached from it, as the signed-in administrator. Expect status 200 and no placeholder text such as `undefined`, `NaN` or `null` in the main content.
   - **Rendering.** Render each page at mobile width. Check that no visible element extends past the viewport, and read the browser console for errors and failed requests.
   - **Changed journeys.** Run the [UI audit](../../.agents/skills/ui-audit/SKILL.md) over journeys changed since the last run, under the [console conditions](../develop/console-preview.md#visual-acceptance-sop).
3. **Issue acceptance.**
   - **Scope.** Issues closed in the window, plus open issues that a pull request merged in the window implements. Find the second set from merged pull requests and commit messages that name the issue.
   - **Items.** Check every acceptance checkbox and contract bullet against current source and a test that would fail without the behaviour. Check outcome prose only where it makes a checkable claim. A merged commit is not an accepted issue.
   - **Replaced items.** Judge an item that a closing comment or later accepted change explicitly replaced against its replacement. A later change that no owning document records is a gap.
   - **Closure.** A closed issue must name its implementing change and, if released, the deployed revision.
   - **Live evidence.** Items that need it follow [acceptance evidence](release.md#acceptance-evidence), or for the egress node its [release readback](release.md#deploy-or-roll-back-the-egress-proxy). If no evidence exists, state the smallest read-only check.
4. **Test oracles.** Find assertions that still pass with the behaviour removed ([test authoring](../../tests/AGENTS.md)).
   - **Absence and inequality checks, whole tree.** Each one must inspect something current source emits or the test plants, in the medium where it would appear. For attributes and form values that means serialized HTML, not `textContent`.
   - **Tests changed in the window.** Also look for:
     - values supplied by a fallback or a schema default;
     - optional chaining into `.not` matchers;
     - `every` checks or loops over collections whose size is never asserted.
5. **Duplicate authority.** Over the areas changed in the window, look for:
   - a fact owned in more than one place;
   - a rule restated by a second reader;
   - code, tests or docs left behind by a replaced path.

   Two copies of one rule drift. Report the drift and the single owner it should have.
6. **Dependency advisories.** Read the open Dependabot alerts and dependency update pull requests. Separate packages that reach the deployed Worker or egress proxy from development-only tooling. Report each runtime advisory with the package path that reaches it.
