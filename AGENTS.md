# Agent instructions

## Read first

Read [docs/README.md](docs/README.md), the sole documentation map, and select the authority for the changed boundary. Inspect the current source and owning issue before interpreting documentation as an implemented capability. For executable changes also read [verification gates](docs/develop/gates.md). Frontend work uses [Console design](design.md) and the map's local-preview workflow; read the [Design System Governance Loop](docs/develop/design-system.md) when tokens, CSS, primitives or style ownership change. Tests alone do not establish design approval.

For any test addition, review, repair or removal, read [test authoring and refinement](tests/AGENTS.md). That scoped file owns independent test oracles, counterexamples, asynchronous test ownership and refinement; [verification gates](docs/develop/gates.md) remains the sole owner of test selection, CI and release evidence.

For Agency Relay UI/product-design work, use the in-repository
[product-design-loop](.agents/skills/product-design-loop/SKILL.md) skill as the
project-agnostic procedure. Resolve Agency Relay-specific execution answers from this
repository's accepted authorities and current source rather than treating the skill
as another source of stack configuration. For the current web console,
[design.md](design.md) is the single agent-facing design context: its prose owns
reviewed visual/interaction guidance and its generated token frontmatter is a
projection, not a second machine source. The Design System Governance Loop owns
shared style/token architecture and the canonical DTCG source; Console preview owns
the real-UI review path; Verification gates owns proof selection and limits; relevant
product documents keep task, permission, consequence and recovery meaning. Do not
add a parallel product-design configuration or hand-maintained design mirror merely
to restate those facts, and do not project the console's runtime, component system
or evidence tooling onto another surface without that surface's authority.

## Visual acceptance

For every console UI review, visible change and recheck, apply the repository
[visual review procedure](.agents/skills/product-design-loop/references/visual-review.md)
with the [console conditions](docs/develop/console-preview.md#visual-acceptance-sop).
Before coding, make a design decision for each affected page and distinct task
state. Use the [page review conditions](docs/develop/console-preview.md#visual-acceptance-sop)
to track what was designed and what was actually checked.
Use the repository [UI audit](.agents/skills/ui-audit/SKILL.md) for requested
task audits and independent verification of an issue list.

## Development and verification

Plan and deliver the complete user goal. Explicit user requirements for quality,
verification and delivery take precedence over these defaults.

- Identify affected contracts, design decisions and dependencies first. Fix
  shared causes at their owner. Retire obsolete code and tests together while
  preserving coverage of each remaining contract.
- Use fast checks during development. Complete independent changes before
  verifying each affected boundary. Collect independent failures, fix them
  together and rerun only affected local checks. Reuse passing results only
  while their inputs and dependencies remain unchanged.
- Reserve full local regression runs for final verification or changes whose
  effects cannot be isolated. Follow the [verification gates](docs/develop/gates.md)
  for required CI on the actual candidate.
- Share one checkout and use at most one task scratch directory by default.
  Limit concurrent heavy jobs. Run long checks in the background while working
  on unrelated inputs. Collect results and clean up task-owned resources.
- Avoid repeated builds and releases for intermediate edits. When authorized,
  push related commits together and follow CI to completion. A push to `main`
  can deploy to production and requires release authorization. Follow
  [release operations](docs/operate/release.md).

## Design-system changes

Choose design tools to suit the task. Review the rendered console with the
local preview workflow. Keep accepted decisions in the owning document and
keep design-tool exports, prompts and session history out of the checkout.

Read [Design System Governance Loop](docs/develop/design-system.md) before frontend
style work. Preserve one-way ownership: DTCG machine source → generated runtime
theme / `design.md` → Agency Relay-owned primitives → task compositions → pages. Do not add
a parallel token/theme authority or private compiler without an explicit reviewed
architecture change.

Run the relevant native local checks before commit/push and fix violations at their
owner. Do not hand-edit generated values, bypass tokens with page styling, or weaken
checks to make an agent proposal green. Preserve narrowly owned runtime geometry;
zero inline styles is not the contract.

## Proxy boundary

Preserve exact proxy contracts. xAI's explicit shared-team authority is not made owner-isolated by console RBAC. Do not add provider routing, automatic credential failover, generic protocol conversion, or multi-tenancy to satisfy a control-plane ticket.

## Repository boundaries

This repository owns Agency Relay. External Codex/Grok clients may be used to prove a specific Agency Relay contract, not the correctness of those products. Grok Provider and Harness Goal/Workflow implementation, Stories, source, branches, CI and releases belong to `Harness-X-Harness/codex`.

GitHub Issues in this repository own implementation/PRD tracking. Avoid duplicate roadmap files, migration journals, current-version ledgers or issue mirrors. History belongs in Git history. Documentation owns current accepted contracts; source and bounded deployment evidence own actual behavior.

## Verification and effects

Prefer native TypeScript, Vitest, Wrangler and egress checkers. Do not add wrappers that merely dispatch/parse/aggregate other native runners. Do not make Markdown headings, keywords or inventories executable product acceptance inputs.

Use semantic tests of the owning boundary. Database invariants need real SQL behavior; a mock's recorded call count cannot prove atomic authorization or rollback. Do not assume a zero-row conditional write rolls back a whole batch or that D1 and TokenAuthority share a transaction.

For authorized external writes, confirm effects through authoritative readback. Do not repeat a creation with unknown result before reconciling it. Do not widen Access, mutate production data or deploy as an incidental side effect of documentation/issue work.

Never record secrets, raw traffic, prompts or response bodies in docs, issues, logs, screenshots or test artifacts.
