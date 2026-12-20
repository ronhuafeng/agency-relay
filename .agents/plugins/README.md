# Project plugins

`marketplace.json` owns plugin sources. Each Git source's `ref` selects the
tracking branch; `sha` selects the committed installation revision.
The project `.codex/config.toml` owns enablement. Plugin code stays in Codex's
host-local cache, not this repository.

From a trusted checkout, install or refresh the declared plugins:

```sh
plugin_repo_root=$(git rev-parse --show-toplevel)
for project_plugin in $(node -p "require('$plugin_repo_root/.agents/plugins/marketplace.json').plugins.map(p => p.name).join(' ')"); do
  codex \
    -c 'marketplaces.agency-relay.source_type="local"' \
    -c "marketplaces.agency-relay.source=\"$plugin_repo_root\"" \
    plugin add "$project_plugin@agency-relay"
done
```

The marketplace overrides apply only to those commands. They do not register
this checkout globally. Keep these plugin IDs disabled in user configuration
and enabled in project configuration. The CLI installer can enable a plugin
in user configuration; check that setting after each install or refresh.

The [Plugin updates workflow](../../.github/workflows/plugin-updates.yml) checks
every declared Git plugin daily at 09:17 Asia/Shanghai and can be run manually
on `main`. GitHub may delay scheduled runs. It resolves each tracking branch
once, updates the `sha` selectors, runs `codex plugin marketplace upgrade`, and
verifies each plugin with the native installer. For this local marketplace,
`marketplace upgrade` alone does not advance plugin selectors; the revision
updater owns that Git change. Unsupported source kinds or failed
resolution/installation stop the run before publication.

Changed selectors arrive as a draft pull request titled `chore(plugins): update
upstream plugin revisions`, opened by the workflow from the
`automation/plugin-revisions` branch. Nothing is committed to `main` directly.
While such a pull request is open, later runs leave it in place and open no
second one. A pull request that touches the marketplace, the workflow or the
updater scripts runs the same plugin verification. Review the selectors and
merge the pull request like any other change. No upstream code or runner cache
is committed.

Merging is not live host synchronization. Pull the project, refresh the
installed plugins, verify the loaded content, and start a new session. A new
host needs its own installation and authentication. Hosts that have not refreshed
can still have an older installed revision.

Stitch uses the project MCP connection declared in `.codex/config.toml`. That
file holds the connection URL and plugin enablement and contains no credential
value. The Cloudflare plugin bundles its upstream MCP connection; account access
needs separate host-local authentication. Keep credentials outside committed
plugin configuration.

## Vendored skills

`.agents/skills/product-design-loop` and `.agents/skills/ui-audit` are copies of
upstream skill directories. Update both together from one verified upstream
commit. Compare each installed directory with its upstream Git tree, then verify
[role setup](../skills/ui-audit/references/codex.md) and project skill discovery
in a new session. Keep role files local.
