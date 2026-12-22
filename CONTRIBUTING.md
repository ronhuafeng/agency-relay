# Contributing

Start with [the documentation map](docs/README.md), the current source and the issue that owns the requested outcome. [AGENTS.md](AGENTS.md) holds the repository rules for every change, and [test authoring](tests/AGENTS.md) the rules for tests.

## Setup

```bash
pnpm install --frozen-lockfile
pnpm run types:generate
pnpm run design:check
pnpm run console:build
```

Use the Node version in `.node-version`; `packageManager` owns the pnpm version.
Preparation generates ignored runtime inputs. `typecheck`, `test` and
`egress:test` consume those inputs without rebuilding them. After changing a
generator's source, rerun that generator before its checks. Console preview owns
its watch/rebuild loop; the Wrangler development command performs initial Console
generation only. Token edits update `design.md` as the
[Design System Governance Loop](docs/develop/design-system.md#authority-and-status) describes.

