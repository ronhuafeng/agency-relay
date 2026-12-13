# Local console preview

This is the frontend debug and design-review workflow. It runs current Agency Relay pages
against local data so layout, copy, controls and their outcomes can be reviewed
together. [Console design](../../design.md) owns presentation;
[Design System Governance Loop](design-system.md) owns styling architecture and
[Product experience](../product/experience.md) owns action meanings and recovery.

Run `pnpm run console:preview` with Node 26 and the locked dependencies installed.
Open <http://127.0.0.1:4183/__preview>. Set `PREVIEW_PORT` to use another loopback
port. The workbench serves the real router, SSR, generated client and stylesheet.
Changes under `src/` or `tokens/` rebuild those assets; the workbench reports when a refresh is
ready. Refresh is explicit, so it does not silently replace an unfinished task.
Restart after changes to the preview harness, schema or dependencies.

Code refresh and product data refresh are separate. The workbench refresh applies
its selected role, scenario and theme, retains the current object URL, and loads
new generated assets. Eligible product pages also read their local data quietly
at the cadence defined in [Product experience](../product/experience.md#application-quality-and-lifecycle).
An unchanged model keeps its DOM; drafts and open controls defer changed data.

## Frontend debug and review workflow

1. Select administrator/member and the page. Choose populated, new-organization
   or long/paginated synthetic data. Use a private snapshot only when real inventory
   shape is needed; its missing usage and upstream data are not product failures.
2. Prepare the relevant states along the actual task, from search and exact
   selection through editing, cancellation, confirmation, recovery and return.
3. Apply the [Visual acceptance SOP](#visual-acceptance-sop) to each state.
   Use `design.md` for presentation and `design-system.md` for source ownership.
   Use the host platform's system fonts. Fixed widths emulate layout, not a
   physical device, keyboard or installed-app environment.
4. For implementation, edit the source, wait for the update notice and refresh.
   Repeat the affected checks in step 3 on the refreshed candidate. Local actions
   use real SQL and mutation handlers. **Reset example** restores the scenario.
   Use **Open standalone** to inspect the current product page outside the
   workbench's iframe. It retains the current selected-object URL and local data.
5. Keep review evidence scoped to role, scenario, page, width and theme. Shared
   screenshots/annotations must use synthetic data and exclude one-time secrets.
   Run the relevant [local preflight](gates.md#design-system-local-preflight-and-ci)
   before commit/push, then review the actual Actions result separately from design
   approval. Unavailable execution is not a passing check.

The **Tool services / integrated Runtime** scenario uses the actual Worker,
local D1 and Runtime OAuth/Credentials Durable Objects. It creates consent and a
bounded transport fact for Stitch through the production routes. It also gives the
member access to the Feishu Docs connector with a synthetic app and no linked
personal Feishu account. The external MCP task is synthetic.
No production credential or provider is loaded. This scenario allows
member setup/revoke and finite admin lifecycle review without a fixture-only consent
screen. Source rebuild resets this synthetic Runtime state; refresh remains explicit.

The workbench and standalone tabs share one local session. Changing role or
scenario, or resetting data, also affects those tabs on their next request.
Preserve needed work before reset. This workflow does not prove production
authentication, deployed provider behavior or completed client work.

## Visual acceptance SOP

Apply the [visual review procedure](../../.agents/skills/product-design-loop/references/visual-review.md)
and the [independent review rules](../../.agents/skills/product-design-loop/SKILL.md#review-independently-by-default).
Use light, dark and system settings. Check first paint and the enhanced console.
Record the browser, role and scenario. Use **Open standalone** for widths outside
the presets. Follow the [evidence limits](gates.md#ci-admission-and-safe-evidence).

For each changed page, record the user's decision, the facts and controls that
must stay together, the less frequent or irreversible path, and one alternative
rejected because of a concrete user consequence. A shared shell cannot answer
these questions for a detail pane. Keep these notes in the task.

Before measuring, list the groups in the rendered page, including detail panes,
paired values, form actions, disabled controls and expanded content. Compare
the visible buttons and text themselves, including controls inside forms with
different confirmation states. Record the expected relationship, observed
spread and disposition per group. A missing state or group limits the claim
to the observed part of the page.

For **Upstream connections**, open the team Codex connection in the long
scenario. At 857 × 820, compare both date labels and values, maintenance
buttons and the blocked disconnect with its explanation. Open migration and
verify the selection survives cancellation. Check the populated scenario for
a missing replacement. Cover the native confirmation path and the enhanced
path on both sides of the detail reflow.

For **My tools**, select **Tool services / integrated Runtime** and open
`integrations`. The [batch snapshots](#batch-snapshots) omit this case.
At 390, 624, 708 and desktop widths, follow both rows through to their
destinations. Verify the client disclosure and the Feishu connection step,
including the route back. Compare icon, title and action edges across rows.
Resize around the `runtime-member` container threshold in
[task-workspace.css](../../src/console/task-workspace.css). Use the member
lifecycle tests for same-name registrations and lost access.

## Batch snapshots

`pnpm run console:snapshot` builds once and renders a fixed list of administrator
and member pages, exact-object URLs and the primitive gallery in light and dark at
1280 and 390px. It uses the `populated`, `empty` and `long` scenarios, the
production router, SSR, client and stylesheet, and needs no Wrangler, Miniflare or
database setup beyond `pnpm install` and the lockfile Chromium. Pass a name fragment,
for example `pnpm run console:snapshot admin-person`, to refresh only matching
captures. Add `--native` to render with JavaScript disabled (the no-script form
fallbacks) into `tmp/console-snapshots-native/`. Screenshots and the first-width HTML
go to ignored `tmp/console-snapshots/`.
Use it for before/after comparison of layout work; the captures are review material,
not test baselines, and they stay read-only (no writes, workers or network).

The primitive gallery is also served at `/__preview/primitives` in the interactive
preview. It server-renders component states with the production stylesheet, so it
shows each primitive's pre-hydration rendering; the components and tokens remain the
appearance owners.

## Production metadata as a local scenario

Replay preserves connection admission and the selected owner's personal connection
display state. Local placeholders let the preview reconstruct historical bindings
before it restores paused or disconnected states. They cannot authorize upstream
calls. This scenario tests layout and navigation. It cannot verify live connectivity
or another account's data.

`PREVIEW_ENV_FILE=/absolute/path/to/operator.env pnpm run console:preview:pull`
reads the configured D1 database through Cloudflare's query API. The file must
supply `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN_D1_READ` (or the existing
`CLOUDFLARE_API_TOKEN`), and `WRANGLER_CONFIG_PATH` for the private config.
This explicit download performs SELECTs only. The preview
server itself loads no operator environment and has no remote database binding.

Add `--email person@example.com` to download exactly one human account and its
key display metadata, bindings, credit policies and reports. Queries are scoped
in D1, before data is downloaded. Organization defaults and their referenced
upstream display metadata are included as dependencies; owned service accounts
and other people's rows are not included. The download fails without replacing
the snapshot if the email does not resolve to exactly one human account.
Set `PREVIEW_ACCOUNT_EMAIL=person@example.com` when starting the preview to prefer
that person's local session within their actual role. This does not change roles
or grant access to a disabled or non-login account.

For large task histories, explicitly add `--request-limit 5000` (1–5000 allowed)
to import only the newest records, ordered by creation time and ID. The workbench
shows the imported and available record counts. Daily usage and credit counters
remain complete; filtering older task history can only search the imported rows.

The allowlists in `scripts/console-preview/snapshot.ts` include people, provider
account display metadata, key metadata, bindings, quota policies, service owners,
credit consumption, daily usage and request display metadata.
They exclude key hashes/prefixes, sessions, provider identifiers, tokens,
traffic and request bodies. A bounded query fails rather than silently truncates.
The local importer substitutes invalid key material and creates local-only
sessions with the existing role rules. Names, emails and internal object IDs are
still private data; this is not an anonymized public fixture.

The private snapshot is stored with owner-only permissions at
`tmp/console-preview/snapshot.json`, which Git ignores. It is never a test or CI
artifact. Select **Production snapshot / local copy** in the workbench. All edits
change the in-memory local database; resetting reloads the snapshot. A new download
replaces the snapshot file only after every selected table is read successfully.

Both download modes include credit consumption, daily usage aggregates and
request display metadata. Old snapshots without reports remain importable;
their missing history says nothing about production usage. Measurement coverage is retained;
request/session/thread/response correlation identifiers are excluded. The preview
only offers roles with a real active login-capable account in the snapshot.
Neither mode imports upstream credentials or proves provider availability.
External provider requests fail locally. Use synthetic scenarios for publishable screenshots;
never capture one-time keys or private snapshot rows into shared test artifacts.

## Rendering and interaction boundaries

The Node adapter maps the loopback origin to the canonical fixture origin and
injects a local session server-side. It retains the application's same-origin
write checks. Only the local adapter permits same-origin framing and forces the
selected theme for both color-scheme media queries and native controls. It does
not register a service worker.
No production CSP, cookie policy, routes or deployment configuration is changed.

The [preview implementation](../../scripts/console-preview/) owns toolbar controls,
scenario data and adapter behavior. Add a scenario there only when an affected task
cannot be reviewed with the existing data; do not create another rendering path or
copy product policy into the harness. A rendered preview remains a design candidate,
not visual approval.
