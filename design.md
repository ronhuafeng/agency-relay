---
version: alpha
name: Agency Relay Console
description: Cyan actions, a task rail for the organization and a task bar for personal spaces, cool white workspaces and deep indigo dark surfaces.
colors:
  primary: "#00dbe9"
  primary-foreground: "#002a2f"
  background: "#eaedf2"
  card: "#ffffff"
  foreground: "#0f172a"
  muted-foreground: "#526174"
  border: "#cbd5e1"
  input: "#182131"
  secondary: "#f1f5f9"
  accent: "#d9f6f8"
  ok: "#13763a"
  warn: "#995c00"
  destructive: "#b4233e"
  destructive-foreground: "#ffffff"
  dark-primary: "#00dbe9"
  dark-primary-foreground: "#002a2f"
  dark-background: "#0f0b21"
  dark-card: "#1c182f"
  dark-foreground: "#f0edf8"
  dark-muted-foreground: "#b9b4cd"
  dark-border: "#5e566f"
  dark-input: "#8a81a3"
  dark-secondary: "#28233c"
  dark-accent: "#103c48"
  dark-ok: "#68e6a0"
  dark-warn: "#ffd078"
  dark-destructive: "#ff9bb0"
  dark-destructive-foreground: "#3b0b17"
typography:
  page-title:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    fontSize: 24px
    fontWeight: 750
    lineHeight: 1.25
  section-title:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    fontSize: 16px
    fontWeight: 650
    lineHeight: 1.4
  body:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5714285714285714
  label:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.5
  caption:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.5
  input-phone:
    fontFamily: 'system-ui, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  technical:
    fontFamily: 'ui-monospace, "SFMono-Regular", Consolas, monospace'
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
rounded:
  none: 0px
  control: 6px
  container: 14px
spacing:
  micro: 4px
  related: 8px
  compact: 12px
  content: 16px
  section: 20px
  page: 24px
  wide: 32px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    height: 44px
  button-secondary:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    height: 44px
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.destructive-foreground}"
    rounded: "{rounded.control}"
    height: 44px
  task-card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.container}"
    padding: 16px
  selected-row:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.foreground}"
  account-menu:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.container}"
    width: 280px
  caption:
    textColor: "{colors.muted-foreground}"
    typography: "{typography.caption}"
  divider:
    backgroundColor: "{colors.border}"
    height: 1px
  state-ok:
    textColor: "{colors.ok}"
  state-warning:
    textColor: "{colors.warn}"
  button-primary-dark:
    backgroundColor: "{colors.dark-primary}"
    textColor: "{colors.dark-primary-foreground}"
    rounded: "{rounded.control}"
    height: 44px
  button-secondary-dark:
    backgroundColor: "{colors.dark-card}"
    textColor: "{colors.dark-foreground}"
    rounded: "{rounded.control}"
    height: 44px
  button-destructive-dark:
    backgroundColor: "{colors.dark-destructive}"
    textColor: "{colors.dark-destructive-foreground}"
    rounded: "{rounded.control}"
    height: 44px
  page-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-foreground}"
  state-ok-dark:
    textColor: "{colors.dark-ok}"
  state-warning-dark:
    textColor: "{colors.dark-warn}"
  selected-row-dark:
    backgroundColor: "{colors.dark-accent}"
    textColor: "{colors.dark-foreground}"
  divider-dark:
    backgroundColor: "{colors.dark-border}"
    height: 1px
---

# Agency Relay design

## Overview

The repository path `design.md` is the console's agent-facing contract for visual
language, page composition, component selection, UI copy and accessible
presentation. The [Design System Governance Loop](docs/develop/design-system.md)
owns token authority, runtime generation and style ownership. [Product
experience](docs/product/experience.md) owns user journeys, operation meanings and
recovery. [Organization access](docs/product/organization-access.md),
[surfaces](docs/product/surfaces.md) and [security](SECURITY.md) retain their
authority. Design cannot create a permission, change a mutation or declare missing
data valid.

Agency Relay is a working console for members and administrators. It should help a person
identify the current object, assess its facts and take the next action without
reading a report first. Related facts and controls form one workspace. Content
density comes from useful comparison and grouping, not smaller text.

General layout, wording and adaptation principles belong to the
[product-design-loop design principles](.agents/skills/product-design-loop/references/design-principles.md).
This document records only the decisions specific to this console.

Start with the [console calls](docs/develop/console-api.md). Establish the actor,
the evidence available to that actor and what they can do next. A page address
preserves navigation and scope. It need not dictate the order or grouping of
facts. A browser-local step must never look like a remote confirmation.

- **Member.** Start from a service or a tool. Connect with an existing key,
  obtain an eligible key or follow the specific recovery path. Put the last
  observed outcome near the service. Allowance, usage and receipts explain
  different parts of that outcome. Keep personal subscriptions separate from
  organization connections.
- **Delegate.** Keep the service account visible throughout the same tasks:
  every page of its space names it in the heading and starts with 返回我的空间.
  Preserve its own keys, balance and reports. Never send its actions into
  personal space.
- **Administrator.** Start with exceptions. Connect an investigation to the
  relevant request, connection or person. Keep grant and resource changes
  separate from observation. Show the exact subject before committing.
- **Visitor.** Identify the service, sign in and return to the intended task.
  An authorization handoff names both parties and the consequence.

Organization pages use a left task rail and personal spaces a horizontal task bar; the
rail marks the active destination with the accent background and the bar with a cyan
underline, and both leave a quiet canvas in the content area. Keep the same type and color roles across themes. Use
a visible task title, then place actions with the object they affect. Prefer
a direct link over a new control panel duplicating the same choice.

For each main action, identify its exact object, constraints, permitted effect,
commit point and recovery before selecting a component. Opening an editor is not
saving; generating a file is not configuring a running client; stopping a browser
wait is not cancelling a server operation. State and chart meaning must remain
readable without color. The console has no chat, agent,
approval or automation interaction. Use only capabilities established by the
product authorities and source.

New screens are designed from Agency Relay's actual read models and API operations.
Generated counts, controls, roles, code examples and success claims are not product facts.

### Pixel character

Pixel character is a small, fixed accent set, not a texture spread over content.
It lives only where an element leaves the page flow or answers a press: overlays
that take over the page (dialog, help and search popovers) take a 2px `--color-pixel`
border and `--shadow-overlay`, and so does a gate, the one panel of a page outside the
workspace; the fixed status notice takes `--shadow-pixel`; the switch
thumb is square; a pressed button shifts by its shadow offset. Content in the
page flow (sheets, tables, charts, lists) stays flat, and pages never restate these
shadows. Content surfaces use the card color; no inverse panels in ordinary pages.

Weight follows interruption. A menu is a small list beside its button and interrupts
nothing, so it takes a 1px `--color-border` edge and the soft `--shadow-menu`. A box
never holds a second outlined box that says the same thing: inside a surface, group
with space, a divider or a row state.

### Authority and review

Pixel character, both color themes, task-based organization, shadcn interaction
patterns, suitable controls and concise copy are user requirements. Agency Relay owns local
styling; upstream defaults are not a second theme authority. Primitive appearance
is owned by `src/console/ui/components/primitives.css`. Component classes keep structure, state and interaction.
Page CSS may own unique task geometry; it does not restate primitive color, radius
or shadow. Page and workflow
boundaries can be redesigned within existing backend capabilities. The page
compositions below describe the current local design candidate and remain subject
to visual review. Refine a composition when review shows a better task flow; keep
the business contract intact.

Exact reusable values in the frontmatter are generated from
`tokens/console.resolver.json`. Change the shared palette, typography, spacing,
radius, shadows and control decisions there, then run `pnpm run design:update`
to rewrite the frontmatter; `pnpm run design:check` fails on drift. The
[Design System Governance Loop](docs/develop/design-system.md) owns that
pipeline. The Markdown body remains reviewed guidance. Component and page
geometry that is still owned outside the shared theme is separate from this
generated contract.

Numeric component heights are minimum targets; content may grow. Current
implementation choices are not a ban on better controls. Do not use document
headings or token inventories as executable product acceptance tests.

The format follows the [Google design.md specification](https://github.com/google-labs-code/design.md/blob/main/docs/spec.md).


## Colors

The console uses a solid canvas in each theme. Light mode uses cool gray,
white task surfaces, dark ink, and cyan. Each task object, chart, ledger and
collection uses one surface with one boundary. A page, and a section that only groups sheets, has no
extra frame. Use the foreground ink for names and facts; muted text is secondary, not a
substitute for a missing label. Light mode stays cool and light, with calm boundaries around sheets.
Separate rows with fine dividers. Column headers are muted captions on the sheet's own surface. Align the desktop brand row with the first content row while
keeping the navigation surface continuous.
Cyan identifies the primary action and current selection. The darker teal focus
outline stays visible against white; dark mode uses a light cyan outline. Action
color is not an availability signal.

The `dark-*` tokens replace the corresponding light roles under the system color
scheme. They preserve the same meanings. Do not infer a dark value by dimming a
light color. A frontmatter color and its runtime CSS custom property share the
canonical token name: `card` and `dark-card` are both `--color-card`, switched by
the color scheme.

Success, warning and error colors must accompany a readable state or icon with an
accessible name. A valid key, enabled member, usable credential and successful
task are separate facts with separate labels. Do not merge them into one green
indicator. Selected rows use the accent background;
secondary metadata and state labels remain legible inside the selection.

## Typography

Use `system-ui` first so each platform selects its native UI typeface. Keep
PingFang SC, Microsoft YaHei, Noto Sans CJK SC and `sans-serif` as local fallbacks;
do not require a downloaded font or select fonts through user-agent detection.
Font metrics and glyphs may differ across platforms. Layouts must still preserve
readable text, wrapping and reachable controls. Use monospace for paths,
filenames and short identifiers. Table heads keep the sans caption: their columns are
sized by content, and wider glyphs change how native and enhanced rows wrap. Use tabular
numerals for metrics and times.
Do not turn an internal UUID into the largest item in a row when a useful identity
exists. An object without a human identity needs a truthful label and a
secondary stable identifier.

Every page has one 24px h1: the page's title, or the object's name on an object page, so
deep links preserve orientation. Section titles are usually 14–16px. Large numbers are reserved for a useful
metric, such as remaining allowance. Body text is 14px with a 22px line height. Metadata uses 12–13px text.
Phone inputs use at least 16px. Long names wrap; full timestamps and identifiers
remain available when shortened for scanning. Local review uses the current
platform's fonts. Reference screenshots are compared only within a matching
platform, browser and font environment; Linux CI's pinned font inputs do not
become a product font-installation requirement.

## Layout

### Shared shell

Personal, delegated and organization spaces use the destinations of the
[navigation vocabulary](#vocabulary); [page compositions](#current-page-compositions)
state what each holds. Carry the chosen service and connection into setup. Preserve direct URLs and native
navigation. Keep failures, consequences
and information needed for recovery available in context.
Organization screens have one lookup for requests, people and connections; its
result page keeps the lookup filled for the next try. The lookup is a labeled
popover that leaves the page behind it usable.
Keep the organization groups in a persistent desktop rail with the account menu
below them. Use a native disclosure beside the brand on small screens. Lead
with current connection problems, separate from historical request evidence.

Narrow screens place the brand and account menu in one compact navigation line. There is no global refresh
button, page-name breadcrumb, selected-object echo or routine update timestamp.
Browser refresh provides an explicit fresh read. A
compact transient status may show a pending
operation, unavailable update or deferred new data only while that state is useful.
It does not intercept the control that replaces that operation.
Place page actions beside their inventory, chart or exact task. Keep the page's
accessible heading; a visible heading must add task meaning.

Create and grant tasks show their action title. Configuration work identifies the selected client and file instead of repeating the navigation label. Do not create a title-only wrapper or a routine page-refresh action. Ordinary tasks open
with their collection and object context retained. A named close control ends the
local task; it is not a page Back button. Native close links read the same scoped
collection, retaining search and pagination. Keep submit and cancel in one action
group; closing and explicitly discarding a safe draft have different meanings.
OAuth callback tasks have a separate departure rule: while authorization is pending
the connection's page holds only that task, and leaving or cancelling it requires a fresh start.
Callbacks and pending sessions never enter the draft mechanism.

Link exceptions directly to
the relevant account or filtered evidence. Keep the selected account visible.

### Density and scroll

Use 4px for small alignment adjustments, 8–12px within a related group, 16px inside
ordinary task regions and 24px (`space-page`) between regions and between columns; a
narrow screen uses 20px between regions. A crumb sits 4px above its object's head,
because it belongs to what follows it. These
are reference steps, not a requirement to separate every field. Keep row identity,
state and action together.

A field is as wide as its value, not its column: a name, header name, email or date
is 320px, a count or percentage 8rem, and an address, path or secret fills the
column. Paired fields share a row equally, and a form's button sits left-aligned
below its fields. Pages do not cap a form's width; the field's kind does.
Compact inventories use roughly 60–64px rows when the content fits. Short content
must not create a tall empty card.

An object or report page does not stack independent task regions for the reader to
scroll past. What every task needs (the crumb, the object's head with what stops it
and its actions, a report's range, coverage and totals) stays above URL-backed page tabs;
each tab holds one task region, or regions read together, and the default tab answers
the page's main question. A tab is an address (`section`, omitted for the default), so
a link, a form's return and a result open the tab that holds the changed region, and
a page reads only the data its open tab shows. Regions that are read together stay in
one tab rather than being split for symmetry.

Use available width for comparison or the next task. Do not stretch a few lines
across a blank canvas or add count cards solely to fill it. A region deserves a
border when it groups a task; do not frame each field or nest decorative cards.

The document is the primary vertical scroll area. A wide comparison table may own
a labeled, focusable horizontal region. Menus and help popovers may scroll within
the viewport. Ordinary list/detail panes must not create competing vertical scroll
areas. Never hide document overflow to conceal a broken layout.

### Current page compositions

Exact geometry, sizes and per-page states are owned by the page source and the
[browser layout specs](tests/browser/); this table keeps each page's question, its order
of content and the decisions a reader could not infer.

Every object page reads in the same order: **state → actions → impact → timeline**. The
timeline section shows the object's latest entries and has one link to its full timeline.

A list page opens on its title, then its tabs or content; no introduction stands between
them. A section that is all of its tab takes its visible title from the tab and keeps its
heading for assistive technology only.

An object page (account, key, connection, tool service) opens with a crumb back to its
list, not with the view's title: the object's name is the page's one h1. Its identity
shares that line and its actions stand beside it. The identity gives only what the crumb
and the name do not (an account's role, a key's prefix and expiry, a connection's kind
and upstream account, whose account a tool uses), and a state only when it is not the
ordinary one (已停用). What stops the object now is said under the head, with its cause.
Rarely used actions are in one 管理 menu; one that needs input opens as a task under the
head. Its timeline section does not name the object itself: the page does. An account's
own changes read as 本人操作, and refusal counts leave out the object they are about. The
organization's full timeline names every object; there a change reads as 本人操作 when its
sentence already names the person who made it.

| Page | Question it answers | Composition and non-obvious decisions |
| --- | --- | --- |
| 待处理 (default) | What needs me now? | The heading answers with the number of items, or says that nothing needs action; when the checks could not be read it does neither. One item states, in this order: object and condition as one sentence, what it costs (affected keys and accounts, refusals so far), its cause and since when or the way out, and one action. Only the first item's action is filled, and only when something is broken. An item disappears with its condition; there is no dismiss or snooze. The action opens the affected account, key or connection itself, or the list of accounts when there are several; a refusal for a spent or closed allowance, or of a disabled account, names the account when it is only one. One condition is one item: while a provider's connections that can be restored are all blocked, their items name the services new keys cannot use; a service asks for a default only when a usable connection can be chosen, and for a new connection when the provider has none or only retiring ones. One sentence names what was checked and how many. Below stand the range's request totals (admitted, failed, refused), each row linking to its records, beside the latest changes. No trend chart, shortcut or count cards: each fact has its page. |
| 成员与服务 | Who can use what? | Two tabs: 账号 (20 accounts a page with the services each can use now, today's requests and today's refusals; the most refused today come first, then the busiest; of the rest, enabled accounts with live keys lead and disabled ones are last; every account is under 全部, and the filters 今天被拒, 没有有效密钥 and 已停用 find the accounts to review) and 组织默认额度 (each service's default with how many accounts inherit it; the values save together under one confirmation). Creating a member or a service opens a sheet above the list. An account page: who it is, what refuses its requests today and the next action above the tabs 服务与额度 (default: each service's allowance, connections and today) · 密钥 (with the live count; creating a key opens here) · 权限 (xAI connections and tools in one ledger, then the service's manager or the managed services) · 时间线. The 管理 menu changes a member's email or a service's name in a task under the head, and role and status after a confirmation; each of these results returns to the tab it was made from. A key page: prefix and expiry → replace, or raise the allowance that stops it → the connection each service uses, changed in its own row, with today's state (a connection that does not serve is named even when today's requests are unread; a revoked key or a disabled account keeps its refusals without colour) → timeline; configuring a client with a held key and revoking are in the menu. Replacement is offered only when the page knows of nothing that would refuse it; otherwise one sentence says what to resolve. Configuring a client is a task page under the key: 更换密钥 opens it on replacement, 配置客户端 on the held key, which creates no secret. A missing key never selects a substitute. |
| 上游连接 | Is each connection serving, and whom does it affect? | The list puts what stopped first and a disconnected connection last. A row holds the name with its kind and services, its state, the last successful request, live keys, accounts and at most one repair; only what differs from serving speaks: a pause, a failing refresh, a reached daily limit (amber) and a connection test only while its current result is a failure. Duplicate names carry a short identifier. 新密钥的默认连接 says for each service whether a new key can use it and, if not, what to do; 更改 appears only when another connection is usable and opens the editor in that row (`task=default-<service>`). Adding a connection is a sheet under the head. A connection page: name, kind and upstream account; beside them its repair (重新连接, 连接 or 恢复接收请求) or otherwise 测试连接, and 管理 with every other action: refresh, reconnect, pause, copy the identifier, migrate, disconnect. An expired connection offers 刷新连接 first with 重新连接 beside it, because its token may still be refreshable; one that needs reconnecting offers 重新连接 alone. An action that cannot be used stays in the menu and gives its short reason. A note says what stops or threatens the connection and whom that affects: that no key can use a service only when no other connection serves it, otherwise how many keys are bound to this one; a retiring connection and members' personal ChatGPT connections still serve. A serving connection has no note. One line of evidence follows: last successful request, latest test, authorization refresh and expiry. Tabs: 影响范围 (default: live keys and accounts in the title, the defaults it holds, every bound key with live ones first, what must happen before disconnecting; for Grok, the accounts that share its xAI identity) · 每日用量 (ChatGPT: today against its limit and what is left upstream, then the weekly rules beside dated limits) · 上游用量 (ChatGPT: only what the provider reported: limits beside reset credits, then at most 14 days of tokens; a reached upstream limit is amber, also when the provider reports no window for it, and red is only for a provider refusal without a reached limit; while paused it says that nothing is read) · 时间线 (the connection's latest records by day, each day's requests in its heading, then the full timeline). Migration is a task of the page (`task=migrate-credential`), a sheet under the head that names each key with its account, starts with nothing chosen and offers 全选. Pending authorization replaces the notes, actions and tabs and stays one task. A link to read the connection again appears only when a pushed change has made the page's actions stale. A connection that never finished its first authorization can be disconnected, which takes it out of 待处理. |
| 接口目录 | Can this operation be used? | Two tabs. 按能力 is a directory: each capability once under its group, with the services that offer it and how many of its operations last failed; capabilities only a personal connection serves share one last group, and unconnected interfaces appear on request, also from a search that matches some. 按上游来源 lists each origin with its egress (proxy or direct), the latest test through each, its requests, and its test and switch. A capability, an origin, the text search or a latest-record filter opens a list of operations: path, what sets the operation apart (WebSocket, 不计额度, 仅限个人连接), capability evidence and the latest record. One note above the list gives today's refusals per service with every reason's own count. Records can be read through one connection: its test stands at the foot of the list while it is the expected one, and under the head when the connection cannot serve, its authorization expired, or the test failed, needs a condition or is outdated. An operation is its own page: successes, failures and refusals with their latest time and cause, then what a call needs; its crumb returns to the list and row it was opened from. |
| 工具服务 | Which tools run, for whom? | The list is one table: service, state with its consequence, upstream account and granted members; a column with the one next step appears only while a service needs one. A service opens as its own page: its name, whose upstream account it uses, one primary action when it is stopped or unfinished, and a 管理 menu with rename, disable and retire → page tabs 服务配置, 成员资格, 飞书工具 (Feishu only) and 时间线. 服务配置 is read first: each setting states its current value and what changing it does, and opens its form in its own row at its own address. 飞书工具 is one table grouped by business domain that starts with the enabled tools; filters and search narrow it, and each closed domain then says how many of its tools match; a tool's permissions open under it, and pending changes pin one save bar. Every change saves under the current revision. |
| 时间线 | What happened to this object in this window? | Grouped by day, newest first. A day's heading states its requests and failures as the link to those records, with each service's share when there were several; under it stand changes, connection tests and refusals. Filter by kind and window; 全部时间 belongs to 变更, the only record kept that long. Scoped to one object, the page is titled with its name under a crumb back to all records. A kind shows its count only when it was read: with one kind chosen the others show no number. Each row is one sentence, with who did it or whom it concerned beside it; only an exception takes colour, on the sentence and its icon, and there is no separate result word. Changes made in one minute that show the same actor beside them share one entry, each sentence with its own link; an exception stands alone. One entry opens beside the list, above it on a phone, and lists the objects it names by kind. Members see only their own subjects, and a shared connection only as the service it affected or as 团队连接. |
| 请求记录 | What happened to these requests? | One range for everything on the page: 1, 7 (default) or 30 days, or chosen dates. The head holds the search for a record ID or request ID and 筛选, which opens the form for account, key, connection, operation and dates; when it is closed each applied filter is a button that removes it. The results 已放行, 成功, 失败 and 被拒 carry counts only while the counts describe the listed requests; under an account, key or connection filter the daily strip still counts everyone and says so. Then the requests of each day beside the operations that failed most, or beside the completion times once one Responses operation is selected, then the records. 被拒 replaces the charts and records with the reasons, because a refused request has no record. An identifier is looked up at any date and without the charts. A record is a page: its result and cause in one sentence, its facts, then its identifiers; the way back returns to its row under the same filters and page. Missing, empty, insufficient and unavailable stay distinct because each implies a different next step. |
| 用量报告 | Who used what, and how completely was it measured? | The UTC dates and the range segment in the page head, then the range's totals once above the tabs, each with what it is missing; tabs 每日用量 (default: one stacked chart per metric beside each service's or task type's totals, with one line naming what is counted and where the other requests are recorded) · 用量明细 (grouping by account, connection or model, search and export above one ledger whose subtotals open into their records). A record opens in full under its own row. A range keeps the open tab and the grouping. A filter is one sentence with 清除筛选. A subtotal shows amounts valued at the API rate and amounts the upstream metered side by side, never added. |
| 搜索结果 | Which object did I mean? | The filled search field, then one table for accounts and connections (name, kind) and one for request records. Each kind lists its first five matches and links to the rest; connections have no text filter, so their link opens the whole list. A kind that could not be read is named above the results. Only a search in which every read succeeded says 没有找到匹配项, and it then lists what each inventory can be searched by, with unfiltered links. |
| 首页 (member) | Can I work now, and what needs me? | The headline answers it: what stopped, or else what works and whether some keys are blocked, with at most one step beside it that restores or starts work. Then one row per service: what holds now with its start when it is recorded, the refusals since as a lower bound that opens their explanation, this month's use, and the latest result. The state column is absent when every service works without an exception, the result column when no live key reaches a service. There is no separate list of things to do: each attention item stands in the row of the service or key it concerns, and one that belongs to no single row stands as a line under the head. Then the member's live keys, the first to expire first, their tools and the service accounts they manage. A service is unavailable only when none of the member's live keys can use it; while another key still works, the row counts the keys a team connection blocks and names the member's own subscription that must be authorized again. A shared connection is never named. A service account's home names the account, adds its latest records, has no tools, and states a disabled account once instead of in each row. |
| 接口 (member) | What can my keys call now? | The directory in member scope, one tab per service the member's live keys reach. What stops a service is said once above it, with links to what charges nothing when only the allowance stops it; a capability the keys cannot call now is muted, and one whose latest own request failed says when. Capabilities only a personal subscription serves stand last; without a subscription they are counted in one line until asked for or named by the search, and a service account never lists them. An operation's page has why it cannot be called now, the one step that changes that, a call example, and the member's own latest request. A shared connection is only 团队连接. Within a personal MCP session, show apps first, then a paged tool ledger. Keep the chosen tool’s parameters, reference tabs, account and verification together. Confirm execution in an alert dialog with cancel focused. |
| 记录 (member) | Why did my request fail, and what did I use? | Tabs 时间线 (refusals are added up by day and reason, never by the connection that refused them. An opened refusal says first what it means and what to do, then its count, keys, time and the code the client saw; a spent allowance asks for nothing once its month has ended, and a refusal the member fixes with a key asks for nothing once that key was replaced or revoked after it. A key filter appears when there are several keys and applies on choice), 我的请求 (the last 30 days by result and key, with a search for a record ID or request ID; a request opens as its own page, which states whether it was charged and gives the record ID to pass to an administrator; refusals are on 时间线) and 用量与额度 (this month's allowance per service, then the range's totals, chart and one table by model or task; a record's detail can narrow the page to its model). |
| 设置 (member) | Which keys, subscriptions and tools do I hold? | Tabs 密钥与客户端 (the keys as one table, live ones first and the one that ends soonest on top; 创建密钥 opens its form above the table and says beside each service why it cannot be chosen, and one reason replaces the form when no key can be created; a key opens its own page with its services, connections, what works now and its last results, one recommended step, and a 管理 menu with 重命名 and 撤销密钥; renaming, replacing and configuring a client each have their own address; configuring a client writes its files locally, or gives each service's reason when the key can use none), 个人订阅 (one sheet per connection, named by its plan and account: the share left of each limit as the page's largest figure beside the keys that use it. A connection that cannot serve gives the reason and the one action that restores it; its other actions sit in its 管理 menu, and the first connection that needs its owner carries the page's one filled button. Authorizing is one page with two steps, opening ChatGPT and submitting the callback address) and 工具 (one table: each tool, whose account it uses, its authorized clients and what needs the member; grants for tools the member has lost follow in their own table. A tool opens as its own page with its clients, what to reconnect and why, and the latest request; until a client is authorized that page is the setup). A delegated service account has only 密钥与客户端. |
| 登录、恢复与授权 (outside the workspace) | What am I asked, and what follows? | One gate: brand, the question or result as h1, its consequence straight below, then one decision row. Sign-in, sign-out, recovery, a command's outcome, a missing page without a readable workspace and the offline page use the 440px panel. Client consent and the scriptless review of tool changes use the 600px panel. In consent the facts to check (client, client ID, callback origin, service address, permission, account) stand between the consequence and the decision, and the decision row stays at the bottom of the view while the facts scroll. |
| 打不开的页面 (inside the workspace) | Why is there nothing here? | The navigation stays. Title, one sentence, one action, and the request ID after a failed read, on the canvas without a card. An organization page keeps its own title and names the failure below it. |

On narrow containers, stack the retained collection and task in reading order.
Selection focuses the task; close returns focus to the row that opened it, opening
that row's group if it is closed. Breakpoints respond to usable container width and text
magnification, not a presumed device. Reflow must preserve selection and safe
in-document drafts. Native document departure has the separate privacy lifecycle
defined in the product contract.

## Elevation & Depth

Use a single quiet outline to separate independent work surfaces. Group related
records with dividers. Keep persistent controls flat. Reserve stronger elevation
for floating content, and clear spatial separation for consequential actions.

Keyboard focus uses a clear teal or cyan outline. Hover cannot be the only way to discover
an action or state. Respect reduced motion; feedback does not require animation.

## Shapes

Use the control and container radii from the token source. A tab uses an
underline. Meters pair a continuous fill with a number. Status words, short
identifiers, calendar dates and service names are reading units. Reflow the
record before splitting them. Long unbounded IDs and addresses remain readable
in details. Check actual text line boxes on both sides of the shell and content
breakpoints. A page without horizontal scroll can still have broken text.

## Components

Use [shadcn/ui](https://ui.shadcn.com/docs/components) for component anatomy,
semantics and interaction patterns. The source-owned primitives in
[`src/console/ui/components`](src/console/ui/components) are Agency Relay code and use Radix
behavior where appropriate. Apply Agency Relay's semantic tokens rather than upstream
default styling, and selectively adopt upstream interaction/accessibility fixes.

Compose the existing primitives directly. Extract a shared Agency Relay composition only
after real tasks demonstrate repeated layout or interaction. Pages bind actual data
and operations; they do not redefine primitive internals or semantic tokens. SSR
and native form/popover fallbacks preserve the same actions before enhancement.

Styling ownership and runtime-geometry exceptions follow the
[Design System Governance Loop](docs/develop/design-system.md).

### Choose by user intent

| Intent | Control and treatment |
| --- | --- |
| Go to another page, category or exact object | Native link with truthful URL and `aria-current`; do not make a server query into a local tab. |
| Compare many objects on the same dimensions | Table with real headers, or aligned rows that stack on narrow screens. |
| Change an account's or a connection's state | An action named for the change (`停用账号`, `暂停接收请求`) in the object's 管理 menu, with its confirmation. Change the shown state only after the server confirms it. |
| Show identity kind, role or a read-only state | A short word in the identity line or its own column. A service account is a kind; administrator is a role. Do not imply they are interchangeable. |
| Select several allowed services | Labeled square checkboxes on a member's key, or on an administrator-issued key one switch per service with its connection beside it. Neither edits an existing key's scopes. |
| Choose one small finite option | Labeled native select or round radio group. |
| Find an exact member or key in an inventory | A search field above the list, with server search, pagination and exact target links; name what is being searched. |
| Mark an action that ends access (revoke, withdraw, disable, disconnect, retire) | The outlined `danger` button on a page, red text with its icon in a menu, an ordinary text action in a ledger row; only its confirmation is filled. Pausing, enabling and granting stay ordinary buttons. |
| Choose a time range or grouping | The segmented control, as links. |
| Switch local views of the same selected object | Tabs; only show tabs when there is a real choice. Arrow-key behavior and focus follow the primitive. |
| Reach an object's rarely used actions | One borderless 管理 button that opens a native popover menu (`ActionMenu`) beside it. Its items are plain rows with an icon, never buttons with their own outline. An action the object needs now leaves the menu and stands on the page. |
| Submit a task | Text button beside the input or affected object. Use primary emphasis for that task's main action. A search field submits with Enter and keeps its submit button for assistive technology only. |
| Confirm a consequential change | Alert dialog with target, effect, explicit cancel and action label; retain the native form confirmation path. |
| Edit an account's existing credit policy | Compare policy facts in a table, with one editor per row that changes the mode (`限额` / `不限` / `停用`) and the amount under one confirmation. Keep the per-row editor and drafts mounted while collapsed; native rendering exposes the complete form. The server refuses a change made from a policy that is no longer the current one. |
| Compare a chart with daily ledger values | Label the metric and UTC dates. The days share one Tab stop: arrow keys, Home and End move between them, and each day is labelled with its date and the value of every shown series. The scoped ledger follows the chart, or has its own tab in the organization report. The default chart and its measurements are available without script. |
| Read secondary help or diagnostic facts | Labeled popover with title, close control, bounded size and keyboard access. Main task facts remain visible. |
| Access account identity and sign-out | Compact avatar/menu trigger with a dropdown; use the current server-projected identity. |
| No objects or no matching search results | Empty state that names the condition and offers the relevant next step. Failed reads are errors, not empty states. |

Buttons perform actions; links navigate. A key's lifecycle word must not become a
switch merely because it says active. Link appearance is shared and pages do not restate
it: the name that opens a row is ink, a text action takes the link color, and a link
inside a sentence is underlined. An editable account state and a computed
eligibility fact are different. Native and enhanced paths must preserve the same
meaning. Main configuration, installation paths and task results must not hide in
`details` or a help popover. The narrow navigation disclosure is a separate use.

### UI copy

Let the layout do the explaining. Avoid secondary labels and descriptions that
repeat what grouping, order, controls or the primary label already convey. When a
page is unclear without one, fix the layout, control or primary label before adding
text. Keep text that states a consequence, disambiguates a state or measurement,
identifies an object or names a control; layout cannot carry those facts.

Use the native meaning of elements before adding explanatory copy: links navigate,
buttons act, labeled fields accept input, switches edit binary states, and tables
express comparable records. A read-only status remains text, not an
editable control. Do not move every removed paragraph into a new help button.

Avoid generic process headings such as “Operation instructions and confirmation”.
Name the user's object or action. Explain unfamiliar consequences at the point of
decision, once: enhanced forms confirm on submission; native forms expose the
same consequence beside their required acknowledgement. Enhanced forms explain
consequences in the confirmation dialog; do not add a separate help button for the
same text, and do not retain a second instruction panel when the confirmation
dialog already owns that decision.

Write each consequential confirmation in two parts. Primary (`data-confirmation`,
about 40 characters at most): what happens to which object, now. Details
(`data-confirmation-details`): what does not change, what remains possible and how
to recover. Authority changes, irreversibility and xAI shared-team effects stay in
the primary sentence. The dialog shows the primary sentence first and the details
below it; the native acknowledgement names the primary sentence and its help shows
both, so no fact is lost without JavaScript.

Write the object and outcome in familiar words. Remove explanations that merely
describe how to operate a clear control. Keep a short impact statement beside a
control when the consequence cannot be expressed by the control alone. Place an
error that belongs to one field beside it; any other rejection uses the
[write notice](#presentation-states-and-access). Never
remove information needed to understand authority or irreversible effects for
visual neatness.
Use the familiar names of the [vocabulary](#vocabulary). “Account” alone must not blur a
member identity, service identity and provider credential.
Codex, Grok and xAI API are product labels. Execution Plans, credential slots,
raw grants, provider origins and database IDs belong in secondary diagnostics,
not ordinary onboarding copy.

| Context | Preferred visible wording | Avoid |
| --- | --- | --- |
| People categories | `成员`, `管理员`, `服务账号` | A repeated sentence explaining each row's type. |
| Account state | `已停用`, shown only while it holds; action and confirmation `启用账号` / `停用账号` | An isolated “enable” fact that looks editable but has no control. |
| Local file generation | `生成配置文件` | Wording that suggests it creates a key or verifies a task. |
| New secret and package | `更换密钥并下载配置包` | `创建安装包` when issuance is the consequential effect. |
| Task evidence | `尚无记录`, or the dated recorded outcome | `就绪` based only on a download or model-list response. |
| Routine data reads | Quiet background reads; show only an actionable failure or deferred update | A global refresh button, `刚刚更新` row or permanent freshness warning. |
| Request identifiers | `请求 ID`, with secondary diagnostic help | Backend field names as the main label. |
| Unknown mutation | `结果尚未确认`, with a read-only recovery action | A success claim or a retry that may repeat the mutation. |

#### Vocabulary

Each object and action has one visible Chinese name. Audience `admin` terms appear
only on organization pages; member pages use the member wording. `diagnostics`
terms stay in help popovers or detail facts. Tests may pin these terms exactly
(see [test authoring](tests/AGENTS.md)); other copy is free to change.

Identities:

| Concept | Term | Audience | Avoid |
| --- | --- | --- | --- |
| Human with an organization email | `成员` | all | `用户`, `人员` (the page name `成员与服务` stays) |
| Administrator role | `管理员` | all | |
| Non-login identity for automation | `服务账号` | all | `服务` alone when the identity is meant |
| Console identity of either kind | `账号` | all | `账号` for a provider credential |

Credentials:

| Concept | Term | Audience | Avoid |
| --- | --- | --- | --- |
| A connected ChatGPT/Grok credential | `上游连接`; specifically `ChatGPT 连接` / `Grok 连接` | admin | `账号`, `上游账号`, `账号连接` |
| The provider-side account behind a credential (`upstream_account_id`) | `上游账号` | admin; runtime consent | A synonym for `上游连接` |
| Add / authorize / reconnect / refresh / disconnect | `添加上游连接` / `连接` / `重新连接` / `刷新连接` / `断开` | admin | `添加账号`, `刷新账号` |
| Admission pause on a connection | `暂停接收请求` / `恢复接收请求` | admin | `暂停请求准入` |
| Default for new keys | `新密钥的默认连接` | admin | `默认账号` |
| Key → connection assignment | `密钥使用的上游连接` (`绑定` in admin detail) | admin | `密钥使用的账号` |
| A member's own subscription, as a source of usage | `个人连接`; member pages say `个人订阅` | admin | A connection name |
| OAuth/refresh material | `凭据` (`清理旧凭据`) | admin | `令牌` (reserved for usage) |

Keys:

| Concept | Term | Audience | Avoid |
| --- | --- | --- | --- |
| API key | `密钥` | all | `secret`, `API 密钥` unless the API context is required |
| Create key | `创建密钥` | all | `发行`, `授予新的访问` |
| Replace key (active or expired source) | `更换密钥` | all | `换发`, `续发` |
| Replace with a one-time package | `更换密钥并下载配置包` | admin setup | `换发密钥并下载配置包` |
| Rename / revoke | `重命名` / `撤销` | all | |
| Key family capacity | `最多 5 个有效密钥（更换期间的新旧密钥算一个）` | all | `家族`, `密钥家族` |
| Replacement overlap | `更换中（新旧密钥都有效）` | all | `重叠`, `同家族` |

Allowance:

| Concept | Term | Audience | Avoid |
| --- | --- | --- | --- |
| Monthly credit allowance | `额度` (unit `credits`) | all | `配额` |
| Policy mode | `限额` / `不限` / `停用` | admin | `策略` |
| Organization default | `组织默认额度` | all | |
| Personal override | `个人额度` | all | `账号额度`, `自定义额度` |
| Daily limit of a ChatGPT connection | `每日上限`; reached: `今日已达上限` | admin | `用量控制`, `每日限额` |
| Operations allowed at 0 | `不计额度的操作`; the allowance itself reads `额度为 0` | all | `零消耗操作` |
| xAI shared-team effect | `团队共享资源` | all | `派生凭据权限` outside diagnostics |

Clients, tools and records:

| Concept | Term | Audience |
| --- | --- | --- |
| Codex CLI / Grok Build / xAI API | `客户端` | all |
| Local file / one-time package | `配置文件` / `配置包` | all |
| Runtime MCP service | `工具服务` | all |
| OAuth grant to a runtime client | `客户端授权` | all |
| Permanent runtime retirement | `退役` | admin |
| Request audit page | `请求记录` | admin |
| ID the client sent, shared by its retries | `请求 ID` | all |
| ID of one retained request record | `记录 ID` | all |
| Usage tokens | `令牌` | all |
| What a usage report counts as a request | `模型响应请求` | all |
| Image and video work, counted apart from requests | `图像和视频任务` | all |
| Read failure | `暂时无法读取` | all |
| Unconfirmed write | `结果尚未确认` | all |

Navigation:

| Space | Destinations |
| --- | --- |
| Organization rail | `待处理`; `成员与服务`; `上游连接`, `接口目录`, `工具服务`; `时间线`, `请求记录`, `用量报告` |
| Personal space | `首页`; `接口`; `记录` (`时间线`, `我的请求`, `用量与额度`); `设置` (`密钥与客户端`, `个人订阅`, `工具`) |
| Delegated service space | the personal destinations; `设置` holds only `密钥与客户端` |

Links name their destination with these words, scoped by the URL (`请求记录`, not `此账号的请求`).

State families never share a word, because each answers a different question:

| Family | States | Question |
| --- | --- | --- |
| Latest record | `最近成功` / `最近失败` / `HTTP 已接受` / `尚无记录` | What did real traffic through this connection last show for this operation? |
| Capability evidence | `已实测` / `未实测` / `探索中` | Has a test account ever completed this task? |
| Connection test | `通过` / `未通过` / `需要条件` | Did the latest test through this connection reach the upstream? |

Business verbs still mean exactly what the [product contract](docs/product/experience.md#setup-and-safe-verbs)
defines. If concise wording would hide a new secret, a changed binding or shared
upstream authority, keep the impact explicit. Do not display all backend fields
and then use folding to compensate for their volume.

### Presentation states and access

WCAG 2.2 AA is the baseline. Primary touch controls target at least 44 by 44 CSS
pixels. A record's row opens from anywhere outside its other links and buttons; in a list
of objects it does so only on a narrow container, so that the facts beside the name stay
selectable on a wide one. Use native validation, persistent labels, visible
keyboard focus, logical reading order and non-color state cues. A state is a word. The
expected state is quiet text; only an exception takes color, weight and an icon, and a
color swatch alone never carries a state. Popovers and dialogs must fit small and
magnified viewports. Cancellation returns focus and preserves safe editable work.
Test semantics in both scripted and native form paths; a decorative component
must not create an inert action without JavaScript.

Pending actions show what is waiting. Cancellation of a browser wait must not
claim to cancel a server operation. Distinguish confirmed changes, unavailable
reads, stale retained facts, expired login and unconfirmed results. One write notice
carries the pending, rejected or unconfirmed state. It stays in view at the top of the
content while the form keeps its place and its input, and a new write replaces the
previous result except an unsaved one-time key. A routine change that the page already
shows gets a brief status; a lasting notice means something remains to do or the page
could not be read.

## Do's and Don'ts

- Keep cyan emphasis for the current destination and primary action.
- Keep the light workspace cool and the navigation on the card surface.
  Configuration source previews keep their dark code surface in both themes. Use the
  separate indigo token set for dark mode.
- Group by user activity; make identity, useful facts and the next action scannable.
- Choose a component for its behavior, then apply Agency Relay's theme.
- Keep paths, the selected target and consequential impact directly visible.
- Use shared primitives and compositions. Change canonical tokens and the authored
  rationale at their owners, then run `pnpm run design:update`.
- Do not add ornamental controls or copy unsupported
  reference-screen features.
- Do not hide required task content in folding containers or secondary help.
- Do not mistake a screenshot, test count or download for design approval or
  completed client work.
- Token authority, generated values and native checks follow the
  [Design System Governance Loop](docs/develop/design-system.md).

Review normal, empty, long-name, filtered, denied, stale, expired-login,
unavailable and uncertain-result states in the [local preview](docs/develop/console-preview.md).
Functional checks follow [verification gates](docs/develop/gates.md). Human review
must assess hierarchy, density, control choice and visual coherence in addition
to correct task completion.

Administrators and members read one operations catalog with different scope. Show known capabilities and gaps, including experimental operations. Distinguish provider authority, personal-only access, capability evidence and the latest record. Never infer task success from route registration.
