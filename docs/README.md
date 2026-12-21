# Documentation

This is the sole documentation map. Documentation owns accepted contracts; current source and deployment evidence establish what is implemented and deployed, so a document is not a deployment or migration record. GitHub Issues own implementation progress, not a parallel Markdown roadmap.

Use the row that matches the changed boundary. The product-design-loop owns the reusable procedure for resolving a task's execution environment and evidence; this map and current source own Agency Relay-specific answers. Frontend work starts with Console design and the local preview workflow; token, CSS, primitive or style-ownership changes also use the Design System Governance Loop. Read Product experience when action meanings or recovery change. Policy and reporting changes use their domain contract. A Feishu mailbox alone never grants administrator authority.

| Question | Authority |
| --- | --- |
| What does Agency Relay own? | [Product North Star](product/north-star.md) |
| Admission, terminal confirmation and usage vocabulary | [Domain language](../GLOSSARY.md) |
| Email identity, JIT, roles, ownership, key lifecycle, sticky credentials, Runtime installation revisions and the browser write guard | [Organization access contract](product/organization-access.md) |
| Member/admin journeys and safe actions | [Product experience](product/experience.md) |
| Design-token authority, runtime generation, source policy and architectural rationale | [Design System Governance Loop](develop/design-system.md) |
| Agent-facing design context: reviewed visual/interaction guidance plus generated design-token projection | [Console design](../design.md) |
| Project-agnostic procedure for resolving UI execution context, evidence-driven design, review and repair | [Product design loop](../.agents/skills/product-design-loop/SKILL.md) |
| Hosts, grants, exact provider authority and xAI risk | [Product surfaces](product/surfaces.md) |
| Executable route registration | [`src/plans/execution-plans.ts`](../src/plans/execution-plans.ts) |
| Browser calls, document reads, form actions and handoffs | [Console API map](develop/console-api.md) |
| Frontend debug/review workflow, local scenarios and private metadata snapshots | [Console preview](develop/console-preview.md) |
| Screenshot review, visual acceptance or recheck | [Visual review](../.agents/skills/product-design-loop/references/visual-review.md) and [console conditions](develop/console-preview.md#visual-acceptance-sop) |
| Project plugins, their update pull requests and vendored skills | [Project plugins](../.agents/plugins/README.md) |
| Auditing running UI tasks or independently verifying an issue list | [UI audit](../.agents/skills/ui-audit/SKILL.md) and [Codex role setup](../.agents/skills/ui-audit/references/codex.md) |
| Test layers and selection, local pre-commit checks, CI admission and evidence limits | [Verification ladder](develop/gates.md) |
| Responses compatibility, forwarding and the egress design | [Responses development](develop/responses.md) |
| Release, acceptance evidence and rollback safety | [Release operations](operate/release.md) |
| Bootstrap, upstream credentials, defaults and sticky bindings | [Credential operations](operate/credentials.md) |
| Surface Credit defaults, overrides and admission | [Credit operations](operate/credits.md) |
| Personal/admin reporting and measurement coverage | [Usage](operate/usage.md) |
| Authorization/admission versus transport failure | [Diagnosis](operate/debug-transport.md) |
| Recurring read-only sweeps: production signals, journeys, issue acceptance, test oracles, duplicate authority and dependencies | [Maintenance routine](operate/maintenance.md) |
| Issues, publication and dependency conventions | [GitHub tracker](agents/issue-tracker.md) |
| Existing triage vocabulary | [Triage labels](agents/triage-labels.md) |
| Runtime grant authority, admission limits, secret handling and security boundaries | [Security policy](../SECURITY.md) |

Root entrypoints are [README](../README.md), [AGENTS](../AGENTS.md) and [CONTRIBUTING](../CONTRIBUTING.md). Live Agency Relay evidence is owned by [`tests/live/`](../tests/live/) and the release issue, not another product's CI or Stories.

Engineering documentation is **English**, one language per file. The vendored [UI audit](../.agents/skills/ui-audit/SKILL.md) skill is an upstream copy and stays in its upstream language. Keep current contracts concise and linked; do not add duplicate indexes, design histories or migration journals.
