# Console calls and task boundaries

This map starts at the browser. It covers calls made by the website, including native forms, callbacks, documents, downloads, background refresh, and the installable app. A page read often runs several server functions without another HTTP request. The routes and functions below own the implementation. For the meaning of each operation see [Product experience](../product/experience.md).

## What can the user establish?

| Question | Evidence | What would be misleading |
| --- | --- | --- |
| Can I use a service? | Entitlement, allowance, active keys and per-service binding, followed by dated observations for the selected key | Inferring a successful client task from configuration, an HTTP response or a different key |
| Where can I connect a tool? | Installation resource, personal Feishu state when applicable, recorded clients, transport observations | Promising a browser app launch, guessing which computer owns a registration or declaring a live connection from a consent |
| What did I spend? | Scoped daily usage, recorded token coverage, request or media summary and allowance period | Treating missing measurements as zero or adding unrelated units |
| Who can I change? | Current actor, selected human or delegated account, target identity, existing grants and impact | Applying a change to a fallback object or carrying the last user's details into a new scope |
| What needs attention? | Failure observations in a named time window and current connection or configuration state | Treating historical events as current health or automatically retrying a write with an unknown outcome |

## Browser reads

`GET /admin` also supports `/` and `/admin/` on the console host. The selected `view` is a document address. Native page loads, links, GET filters and [enhanced navigation](../../src/console/client/navigation.ts) use the same address. [Background refresh](../../src/console/client/background-refresh.ts) sends the last revision to the read URL. An unchanged read leaves the UI intact. Preserve form drafts, selection, history and recovery URLs when composing views.

**Personal and delegated scope.** Use `/admin?area=me&view=…` for personal space. Let `P` be `/me` for the current member or `/me/service-accounts/{service}` for a delegated service. A delegated view uses `GET P?view=…`. Service accounts have no personal tools or subscriptions. See [member reads](../../src/console/member-console.ts), [access](../../src/console/member-access.ts) and [scope](../../src/console/member-scope.ts).

| View or selection | Server read | Available decision |
| --- | --- | --- |
| `home` | `readMemberAccess`, personal `listDelegatedServices`, `readRuntimeMemberInstallations` and usable personal Codex connection presence | Choose a service, find a blocked prerequisite, inspect a recent request or switch responsibility. The tool summary has only ID, label and state. |
| `keys`, optional `key` for detail or `client` for an editable creation choice and optional personal Codex `connection` | `readMemberAccess`, personal `readPersonalSubscriptions` | Inspect exact key, coverage, eligibility, replacement, history and personal connection choices. Recheck the owner and availability. Never silently substitute another connection. |
| `keys&key=…&receipts=…`, optional `before` | `readKeyReceipts` | See the dated accounting result for one key. |
| `setup`, optional `client` and `key` | Public templates. Only an explicit key reads `readMemberAccess` to validate scope and current bindings. | Generate a file locally for Codex CLI, Grok Build or xAI API. The held key stays in the browser. |
| `quota` | `listSurfaceCreditStates` | Compare remaining credits, reset, source and consumption per service. |
| `usage` | `queryUsageSummary`, `queryMediaUsageSummary`, `queryUsageDaily`, filtered report context from `queryUsageCoverage` and an independent `listSurfaceCreditStates` | Inspect a bounded range, model and measurement coverage alongside this month’s remaining credits. Opening quota details preserves the range, model and export query. |
| `integrations`, optional `installation`, `section` and `consent` | `readRuntimeMember` | Inspect service address, setup, recorded grants, transport and permission guidance. Retain the selected registration across navigation. Preserve revocation when access disappears. |
| `subscriptions` | `readPersonalSubscriptions` | Manage personal ChatGPT connections and their affected keys. |

**Organization scope.** `GET /admin?view=…` uses [dashboard selection](../../src/console/dashboard.ts) and [loadDashboard](../../src/console/dashboard-data.ts). The person, key, connection, installation, task, filter, range, section and pagination belong to the URL when supported by the selected view.

| View | Server reads | Available decision |
| --- | --- | --- |
| `search&q=…` | Parallel account, connection and exact request lookups via `dashboardPeoplePage`, `listCodexAuths`, `listSubscriptionAccounts` and `readRequestHistory` for eligible request IDs | Open a matching object or its full inventory. Each category reports unavailable reads separately from empty results. |
| `overview` | `dashboardInventoryCounts`, `queryRequestAttemptState`, daily usage and daily request observations, Codex and subscription account lists | Triage exceptions and drill into matching records or connections. |
| `access` | `dashboardPeoplePage`, selected user, key page and exact key, credit states, owner, assigned service impact, xAI access and eligible accounts | Identify a person or service before editing identity, ownership, grants, keys or limits. |
| `setup` | Active key page, owners, exact key and target member access | Choose an exact client and key, compare task evidence and replacement eligibility. |
| `credentials` | Account lists, issuance defaults or linked keys, retirement, selected account usage and daily settings | Connect, inspect, configure defaults, migrate or retire. |
| `runtime` | `readRuntimeAdmin` | Manage installation, members and Feishu tools under the current revision. |
| `quotas` | `listOrganizationCreditDefaults`, `dashboardCreditImpact` | Review scope before changing defaults. |
| `audit` | `readRequestHistory`, `readCompletionTime` | Inspect filtered requests and the eligible duration sample. |
| `usage` | Organization usage readers with reconciled shared connection breakdown | Compare by connection, user or model and export the same measurements. |
| `surfaces` | `listExecutionPlans`, `queryRequestAttemptState` | Review supported routes and recent results. |
| `control-audit` | `readControlAudit` | Inspect management activity, optionally for one subject. |

**Additional browser calls.** [Console HTTP](../../src/console/http.ts), [control HTTP](../../src/control/http.ts), [browser recovery](../../src/console/client/recovery.ts) and [connection updates](../../src/console/client/credential-status.ts) own these transports.

| Method and address | Consumer |
| --- | --- |
| `GET /me`, `GET /me/service-accounts/{service}` | Recheck the current identity or delegated scope on return. |
| `GET P/usage`, `GET /admin/usage` | JSON downloads for the selected owner and report parameters. |
| `GET /admin/credential-status`, WebSocket `/admin/events/credentials` | Organization status snapshots and live changes. Preserve fallback refresh. |
| `GET /admin/app.webmanifest`, `/admin/app-worker.js`, `/admin/app-icon-{192,512}.png` | [Installation and offline navigation](../../src/console/app.ts). No private document cache. |
| Versioned JS, CSS and dynamic chunks from the generated console asset manifest | Public shell and page-specific enhancements. The native form and document remain usable without hydration. |

## Commands, login and handoffs

In the following tables braces denote variable segments or a choice of suffix. Each command is a separate POST unless marked otherwise. [Member forms](../../src/console/client/member-mutations.ts) and [organization forms](../../src/console/client/mutations.ts) enhance the native actions. Confirm consequential effects against the same object. After an uncertain result, re-read before another attempt. Never replay a pending POST after login.

| Address | Behavior |
| --- | --- |
| GET and POST `/login`, GET `/login/callback`, GET and POST `/logout` | [Feishu sign-in](../../src/auth/feishu-login.ts), return to a permitted read, exit browser session. |
| `P/ui/keys`, `P/ui/keys/revoke-all`, `P/ui/keys/{key}/{rename,revoke,replace}` | Issue, revoke all in scope or change an exact key. New material is a one-time result. |
| `P/keys/{key}/receipts` | Lookup by request identifier. This POST is a lookup. |
| `/me/subscriptions/{connect,complete,cancel}`, `/me/subscriptions/{connection}/{reconnect,disconnect}` | Personal subscription handoff and affected-key review. |
| GET `/runtime/authorize`, GET and POST `/runtime/consent/{decision}` | [Client consent](../../src/runtime/authorization.ts) initiated externally. Review and allow or deny the exact client and service. |
| `/me/ui/runtime-clients/{consent}/revoke` | Revoke the member's exact client authorization. |
| `/runtime/feishu-user/{installation}/{connect,disconnect}`, GET `/runtime/feishu-user/callback`, GET `/runtime/feishu-user/{installation}/failed` | [Personal Feishu connection and recovery](../../src/runtime/connectors/lark-doc/user-routes.ts). |

**Organization forms.** All suffixes below follow `POST /admin/ui/`. See [mutation dispatch](../../src/console/mutations.ts). A surface is `codex`, `grok` or `xai`. A provider collection is `codex-auths` or `subscriptions`.

| Suffix | Decision or consequence |
| --- | --- |
| `users`, `users/{person}/{role,email,status}` | Create or manage a member. Account changes can require a new login. |
| `services`, `services/{service}/{owner,name,classify}` | Create, assign, rename or classify a service account. |
| `keys`, `keys/{key}/{replace,revoke}`, `keys/{key}/credential-bindings/{surface}` | Issue, replace, revoke or change one service binding. |
| `users/{person}/xai-access/{account}` | Grant or withdraw access to the selected shared team. |
| `credit-defaults`, `users/{person}/credits/{surface}` | Set organization policy or set or inherit a user limit. |
| `credential-defaults/{surface}` | Choose the default connection for new issuance. |
| `{provider}`, `{provider}/{account}/{oauth/start,oauth/complete,refresh,logout,migrate,cleanup}` | Create, authorize, maintain or retire the exact connection. |
| `codex-auths/{account}/{pause,resume,daily-usage}` | Control admission, schedule or change a dated usage allowance. |
| `runtime-installations/{installation}` | [Tool operations](../../src/runtime/console.ts) use `configure`, `rename`, `path`, `supply`, `access`, `tools` (review then apply), `enable`, `disable`, `recover` or `retire`. |

## Other entry points on the same host

The [request classifier](../../src/console/request.ts) also accepts the following paths. They are separate from the calls above. Replacing a document read with one of these calls would change which facts are available to the page.

| Interface | Contract outside the normal UI flow |
| --- | --- |
| `GET /me/service-accounts`, `GET /me/subscriptions`, `GET /me/service-availability`, `GET /runtime/integrations` | Direct read models. The workspace obtains its summaries on the server. |
| `GET /me/service-accounts/{service}/setup` | Alternate document address for delegated configuration. |
| `GET P/credits`, `GET P/keys` | Explicit reads for the owner. The service scope is checked again after reads. |
| `POST P/keys`, `POST P/keys/{key}/replace`, `POST P/keys/revoke-all`, `PATCH P/keys/{key}`, `DELETE P/keys/{key}` | Programmatic key management. Browser forms use the scoped UI routes above. |
| `POST /admin/ui/credit-defaults/{surface}` | Single-service update. The current policy editor submits all three together. |
| `GET /admin/console.js` | Compatibility address for the console client. Current documents point to content-addressed assets. |

Service execution, MCP registration/token exchange and operator-only APIs are separate consumers. A route existing in [the router](../../src/router.ts) does not establish a website call. Copying, selecting a client, opening an editor, computing a file or expanding local details does not submit a command. The site cannot observe installation of a downloaded file.
