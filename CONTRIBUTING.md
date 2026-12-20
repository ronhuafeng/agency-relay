# Contributing

Start with [the documentation map](docs/README.md), the current source and the issue that owns the requested outcome. [AGENTS.md](AGENTS.md) holds the repository rules for every change, and [test authoring](tests/AGENTS.md) the rules for tests.

## Setup

```bash
pnpm install --frozen-lockfile
pnpm run types:generate
pnpm run design:check
pnpm run console:build
pnpm run egress:build
```

Use the Node version in `.node-version`; `packageManager` owns the pnpm version.
Preparation generates ignored runtime inputs. `typecheck`, `test` and
`egress:test` consume those inputs without rebuilding them. After changing a
generator's source, rerun that generator before its checks. Console preview owns
its watch/rebuild loop; the Wrangler development command performs initial Console
generation only. Neither preview nor runtime builds update `design.md`. After
editing canonical tokens, run `pnpm run design:update`, review the projection,
then run `pnpm run design:check`.

## Where each rule lives

Select and run checks through [verification gates](docs/develop/gates.md); GitHub Actions on the actual revision is the admission signal. Review frontend changes in the [local preview](docs/develop/console-preview.md#frontend-debug-and-review-workflow) and follow the [Design System Governance Loop](docs/develop/design-system.md) for tokens, CSS and primitives. Responses and egress changes follow [Responses development](docs/develop/responses.md). Database changes, releases and rollback follow [release operations](docs/operate/release.md). Issues follow the [tracker conventions](docs/agents/issue-tracker.md). Secrets and shareable evidence follow [SECURITY.md](SECURITY.md).
