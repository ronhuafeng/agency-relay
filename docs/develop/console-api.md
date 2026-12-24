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

`GET /admin` also supports `/` on the console host. The selected `view` is a document address. Native page loads, links, GET filters and [enhanced navigation](../../src/console/client/navigation.ts) use the same address. [Background refresh](../../src/console/client/background-refresh.ts) sends the last revision to the read URL. An unchanged read leaves the UI intact. Preserve form drafts, selection, history and recovery URLs when composing views.

**Personal and delegated scope.** Use `/admin?area=me&view=…` for personal space. Let `P` be `/me` for the current member or `/me/service-accounts/{service}` for a delegated service. A delegated view uses `GET P?view=…`. Service accounts have no personal tools or subscriptions. Each view accepts exactly the fields its row in [`MEMBER_VIEWS`](../../src/console/member-href.ts) lists. See [member reads](../../src/console/member-console.ts), [access](../../src/console/member-access.ts) and [scope](../../src/console/member-scope.ts).

| View | Server read | Available decision |
| --- | --- | --- |
| `home` | `loadMemberHome` in [`member-home.ts`](../../src/console/member-home.ts): attention in the owner's scope (`readAttention`, with the account e-mail of the member's own subscriptions only), service availability, allowance, keys and latest results (`readServiceAccess`), and the service accounts the member manages or, for a delegated service account, its latest records (`loadTimelinePage`). Read beside it in personal space: the member's own tools (`readRuntimeMember`) | Act on what stopped the owner's keys, and see each service's state, use and latest result. |
| `catalog` | The operations catalog (`loadMemberCatalogPage`): services the owner's live keys reach, records of the owner only | Find an operation, whether it can be called now and why not, and the owner's latest result. |
| `timeline` | `loadMemberTimeline`: the owner's changes, denials and requests, and a shared connection only as the service it affected | Read what changed and what was refused, newest first. |
| `requests` | [`readRequestRecords`](../../src/console/request-records.ts) in the owner's scope: the owner's records only, in SQL, without the connection that served them | Inspect one request and its charged admission. |
| `usage` | `queryUsageSummary`, `queryMediaUsageSummary`, `queryUsageDaily`, `queryUsageCoverage` and an independent `listSurfaceCreditStates` | Inspect a bounded range and its measurement coverage alongside this month's remaining credits. |
| `keys` | `readMemberAccess`, personal `readActivePersonalConnections` | Inspect the exact key, its bindings, eligibility and replacement, and write a client's files locally; the held key stays in the browser. Never silently substitute another connection. |
| `credentials` | `readPersonalSubscriptions`; after the page opens, `GET /me/credentials/{credential}/allowance` for each serving connection | Manage personal ChatGPT credentials and their affected keys, and read what ChatGPT says is left of each plan. |
| `integrations` | `readRuntimeMember` | Inspect service address, setup, recorded grants, transport and permission guidance. Preserve revocation when access disappears. |

**Organization scope.** `GET /admin?view=…` uses [dashboard selection](../../src/console/dashboard.ts) and [loadDashboard](../../src/console/dashboard-data.ts). Each view accepts exactly the fields its row in the [page grammar](../../src/console/admin-location.ts) (`DASHBOARD_VIEWS`) lists; the console writes every organization link from that grammar. A field the selected view does not accept is a malformed address (400), like an unknown or repeated field.

| View | Server reads | Available decision |
| --- | --- | --- |
| `inbox` (default) | `loadInbox`: `readAttention`, request totals from `request_outcomes_hourly` and `admission_denials`, the latest changes | See what needs action with its impact and one action each, and whether traffic is healthy. |
| `search` | Parallel person, credential and exact request lookups via `searchPeople`, `listCredentials` and `findRequestRecords` for eligible request IDs | Open a matching object or its inventory. Each kind lists its first five matches. A kind that could not be read is named in `data-search-unreadable`; the no-match page appears only when every read succeeded. |
| `people` | `loadPeople`: the account list with today's requests and refusals (with the `add-person` and `add-service` tasks), the account page (with the `change-email`, `rename-service` and `give-access` tasks), the key page (with the `configure-client` task, which replaces the key, and the `configure-held-key` task, which writes files from a saved key) and the organization defaults tab | Identify an account or key before editing identity, ownership, grants, keys, limits or organization defaults. |
| `credentials` | `loadConnectionList`, `loadConnectionDetail`, issuance defaults or linked keys, retirement, usage and daily settings | Connect, test, inspect impact and timeline, configure defaults, migrate or retire. |
| `catalog` | `loadCatalogPage`: operation records and service denials in scope, the connection's latest test, upstream sources with egress and their tests | Find what each operation can do through a connection, by capability (`capability`), origin (`by=source`, `source`) or filter (`q`, `state`); open one operation (`op`); test a connection; and choose or test an origin's egress. |
| `runtime` | `readRuntimeAdmin`, `readToolObject` | Manage installation, members and Feishu tools under the current revision. |
| `timeline` | `loadTimelinePage`: changes, connection tests and denials by day, with each day's request total | Read what changed, by whom, what was refused, and how many requests a day had, for one object or the organization. |
| `requests` | `readRequestHistory` (over `readRequestRecords`), `readCompletionTime`, `readRequestSummary`, `readRequestFilterChoices` | Inspect filtered requests, their result mix and the eligible duration sample. |
| `usage` | Organization usage readers with shared credential breakdown | Compare by account, connection or model and export the same measurements. |

**Additional browser calls.** [Console HTTP](../../src/console/http.ts), [control HTTP](../../src/control/http.ts), [browser recovery](../../src/console/client/recovery.ts) and [credential updates](../../src/console/client/credential-status.ts) own these transports.

| Method and address | Consumer |
| --- | --- |
| `GET /me`, `GET /me/service-accounts/{service}` | Recheck the current identity or delegated scope on return. |
| `GET P/usage`, `GET /admin/usage` | JSON downloads for the selected owner and report parameters. |
| `GET /admin/credential-status`, WebSocket `/admin/events/credentials` | Organization status snapshots and live changes. Preserve fallback refresh. |
| `GET /admin/app.webmanifest`, `/admin/app-worker.js`, `/admin/app-icon-{192,512}.png` | [Installation and offline navigation](../../src/console/app.ts). No private document cache. |
| Versioned JS, CSS and dynamic chunks from the generated console asset manifest | Public shell and page-specific enhancements. The native form and document remain usable without hydration. |

## Commands, login and handoffs

In the following tables braces denote variable segments or a choice of suffix. Each command is a separate POST unless marked otherwise. [One write controller](../../src/console/client/mutations.ts) enhances the native actions with a [member](../../src/console/client/member-writes.ts) or [organization](../../src/console/client/organization-writes.ts) result reader. Confirm consequential effects against the same object. After an uncertain result, re-read before another attempt. Never replay a pending POST after login.

| Address | Behavior |
| --- | --- |
| GET and POST `/login`, GET `/login/callback`, GET and POST `/logout` | [Feishu sign-in](../../src/console/login.ts), return to a permitted read, exit browser session. |
| `P/keys`, `P/keys/revoke-all`, `P/keys/{key}/{rename,revoke,replace}` | Issue, revoke all in scope or change an exact key. New material is a one-time result. A console form receives a document; any other caller receives JSON. `surfaces` is an array of surface ids. The scope names the owner, so a body naming `user_id`, `owner_user_id` or `service_id` is refused (400 `owner_selection_forbidden`). The [member key route table](../../src/console/member-routes.ts) owns these addresses. |
| `/me/credentials/{connect,complete,cancel}`, `/me/credentials/{credential}/{reconnect,disconnect}` | Personal credential handoff and affected-key review. |
| POST `/me/verification` with `mcp.list` or `mcp.call` | [Personal MCP verification](../../src/verification/mcp.ts). Both require the signed-in owner's active personal Codex binding, `connection`, `generation` and `confirm: true`. Each listed tool includes [documentation](../../src/verification/mcp-types.ts) from the current discovery. It carries the supplied title, description, input and output schemas, annotations, execution settings, icons and [allowlisted app metadata](../../src/verification/mcp.ts). Omitted fields stay absent. Account records and session metadata stay server-side. Embedded link IDs and email addresses in linked documentation are masked. A call also requires the discovered tool hash in `tool`, an `arguments` object and `execute: true`. The server rechecks the subscription and tool in a fresh session. When the app requires an account, use the account-specific tool handle. Only the server resolves its link ID. No caller-supplied upstream, egress, session header or raw link ID. Only a scoped hash, time and outcome persist with the binding. |
| GET `/runtime/authorize`, GET and POST `/runtime/consent/{decision}` | [Client consent](../../src/runtime/authorization.ts) initiated externally. Review and allow or deny the exact client and service. |
| `/me/ui/runtime-clients/{consent}/revoke` | Revoke the member's exact client authorization. [Runtime locations](../../src/console/runtime-location.ts) own this address and its matcher. |
| `/runtime/feishu-user/{installation}/{connect,disconnect}`, GET `/runtime/feishu-user/callback`, GET `/runtime/feishu-user/{installation}/failed` | [Personal Feishu connection and recovery](../../src/runtime/connectors/lark-doc/user-routes.ts). |

**Organization forms.** All suffixes below follow `POST /admin/ui/`. See [mutation dispatch](../../src/console/mutations.ts). A form that returns to its own page sends that page as the one hidden field `return`. The result is shown there only when it is a console page of the result's view naming the result's own object ([`consoleResultPage`](../../src/console/return-target.ts)); otherwise it opens on that object's page. A surface is `codex`, `grok` or `xai`. A credential's capability source is `chatgpt` or `grok`.

| Suffix | Decision or consequence |
| --- | --- |
| `users`, `users/{person}/{role,email,status}` | Create or manage a member. Account changes can require a new login. |
| `services`, `services/{service}/{owner,name}` | Create, assign or rename a service account. |
| `keys`, `keys/{key}/{replace,revoke}`, `keys/{key}/credential-bindings/{surface}` | Issue, replace, revoke or change one service binding. |
| `users/{person}/xai-access/{credential}` | Grant or withdraw access to the selected shared team. |
| `credit-defaults`, `users/{person}/credits/{surface}` | Set organization policy or set or inherit a user limit. |
| `credential-defaults/{surface}` | Choose the default credential for new issuance. |
| `credentials` (with `capability_source`), `credentials/{credential}/{oauth/start,oauth/complete,refresh,logout,migrate,cleanup}` | Create, authorize, maintain or retire the exact credential. |
| `credentials/{credential}/{pause,resume,daily-usage}` | ChatGPT only: control admission, schedule or change a dated usage allowance. |
| `runtime-installations/{installation}` | [Tool operations](../../src/runtime/control.ts), the same command grammar as the operator API, use `configure`, `rename`, `path`, `supply`, `access`, `tools` (review then apply), `enable`, `disable`, `recover` or `retire`. |
| `catalog/{connection-test,egress-test,egress}` | Test a shared connection through the administrator's own bound key, test an origin's egress, or set or restore its egress under its current sequence. |

## Other entry points on the same host

The [request classifier](../../src/console/request.ts) also accepts the following paths. They are separate from the calls above. Replacing a document read with one of these calls would change which facts are available to the page.

| Interface | Contract outside the normal UI flow |
| --- | --- |
| `GET /me/service-accounts`, `GET /me/credentials`, `GET /me/service-availability`, `GET /runtime/integrations` | Direct read models. The workspace obtains its summaries on the server. |
| `GET P/credits`, `GET P/keys` | Explicit reads for the owner. The service scope is checked again after reads. |

Service execution, MCP registration/token exchange and operator-only APIs are separate consumers. A route existing in [the router](../../src/router.ts) does not establish a website call. Copying, selecting a client, opening an editor, computing a file or expanding local details does not submit a command. The site cannot observe installation of a downloaded file.
