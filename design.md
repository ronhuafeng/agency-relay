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
  badge-success:
    textColor: "{colors.ok}"
  badge-warning:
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
  badge-dark:
    backgroundColor: "{colors.dark-secondary}"
    textColor: "{colors.dark-muted-foreground}"
  badge-success-dark:
    textColor: "{colors.dark-ok}"
  badge-warning-dark:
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
- **Delegate.** Keep the service account visible throughout the same tasks.
  Preserve its own keys, balance and reports. Never send its actions into
  personal space.
- **Administrator.** Start with exceptions. Connect an investigation to the
  relevant request, connection or person. Keep grant and resource changes
  separate from observation. Show the exact subject before committing.
- **Visitor.** Identify the service, sign in and return to the intended task.
  An authorization handoff names both parties and the consequence.

Organization pages use a left task rail and personal spaces a horizontal task bar; both
mark the active destination with a cyan index and leave a quiet canvas in the content area. Keep the same type and color roles across themes. Use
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
border and `--shadow-overlay`;
the fixed status notice and the signed-out gate take `--shadow-pixel`; the switch
thumb is square; a pressed button shifts by its shadow offset. Content in the
page flow (cards, tables, charts, lists) stays flat, and pages never restate these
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
Separate rows with fine dividers. Give column headers a quiet contrasting surface. Align the desktop brand row with the first content row while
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
indicator. Selected rows use the accent background and a 3px cyan leading edge;
secondary metadata and state labels remain legible inside the selection.

## Typography

Use `system-ui` first so each platform selects its native UI typeface. Keep
PingFang SC, Microsoft YaHei, Noto Sans CJK SC and `sans-serif` as local fallbacks;
do not require a downloaded font or select fonts through user-agent detection.
Font metrics and glyphs may differ across platforms. Layouts must still preserve
readable text, wrapping and reachable controls. Use monospace for paths,
filenames and short identifiers, and for overview metrics. Table heads and state badges
keep the sans caption: their columns are sized by content, and wider glyphs change how
native and enhanced rows wrap. Prefer tabular numerals for metrics and times.
Do not turn an internal UUID into the largest item in a row when a useful identity
exists. An object without a human identity needs a truthful label and a
secondary stable identifier.

A visible 24px title names a creation or consequential task. Compact task views use their established heading size.
Inventory and report pages show their title so deep links preserve orientation.
Section titles are usually 14–16px; exact object titles use 18px. Large numbers are reserved for a useful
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
narrow container uses 16px between regions. A crumb sits 8px above its object's head,
and page tabs 16px above their panel, because each belongs to what follows it. These
are reference steps, not a requirement to separate every field. Keep row identity,
state and action together.

A field is as wide as its value, not its column: a name, header name, email or date
is 320px, a count or percentage 8rem, and an address, path or secret fills the
column. Paired fields share a row equally, and a form's button sits left-aligned
below its fields. Pages do not cap a form's width; the field's kind does.
Compact inventories use roughly 60–64px rows when the content fits. Short content
must not create a tall empty card.

An object or report page does not stack independent task regions for the reader to
scroll past. What every task needs (the crumb, the object's head with its state, facts
and actions, a report's range, coverage and totals) stays above URL-backed page tabs;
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
timeline section shows the object's latest entries and ends in one link to its full timeline.

A list page opens on its title, then its tabs or content; no introduction stands between
them. A section that is all of its tab takes its visible title from the tab and keeps its
heading for assistive technology only.

An object page (account, key, connection, tool service) opens with a crumb back to its
list, not with the view's title: the object's name is the page's one h1. Its state word
and identity share that line and its actions stand beside it. The identity names the
object's kind only where the crumb does not already say it (an account's role, 密钥);
an object with key facts ends its head with one row of them. Its timeline section and
its latest-change fact do not name the object itself: the page does. An account's own
changes read as 本人操作, and refusal counts leave out the object they are about. The
full timeline page names every object.

| Page | Question it answers | Composition and non-obvious decisions |
| --- | --- | --- |
| 待处理 (default) | What needs me now? | One sentence per item: object, condition, cause and since when, how many keys or accounts are affected, one action. An item disappears with its condition; there is no dismiss or snooze. The action opens the affected account, key or connection itself, or the list of accounts when there are several. One condition is one item: while a provider's connections that can be restored are all blocked, their items name the services new keys cannot use; a service asks for a default only when a usable connection can be chosen, and for a new connection when the provider has none or only retiring ones. With nothing to do the page says so in one sentence. One line under the list names what was checked and how many. Below it one line of request totals for the range (requests, failures, refusals), each linking to its records, and the latest changes. No trend chart, shortcut or count cards: each fact has its page. |
| 成员与服务 | Who can use what? | Two tabs: 账号 (the paginated list with the services each account can use now, today's requests and refusals; every account, disabled ones included, is under 全部, and the filters 没有有效密钥 and 已停用 find the accounts to review) and 组织默认额度 (each service's default with how many accounts inherit it; the values save together under one confirmation). An account page: state and actions above the tabs 服务与额度 (default: each service's allowance) · 密钥 (with the live count; creating a key opens here) · 权限 (xAI connection permissions beside tool eligibility or the service's manager, then managed services) · 账号信息 · 时间线. A key page: state, dates → replace, revoke, configure a client → the connection each service uses, changed in its own row → timeline. The replacement checks appear only when one of them blocks or is unknown. Configuring a client is a task on the key page; held-key local generation is the initial mode because it creates no secret. A missing key never selects a substitute. |
| 上游连接 | Is each connection serving, and whom does it affect? | The list leads with name, provider, admission state and a reached daily limit; duplicate names carry a short identifier. A connection page: name, state word and provider on one line with only its maintenance actions (refresh, reconnect) at content width, then one grid of facts below a rule: admission (the pause switch), today's daily limit linking to its tab, the latest connection test with its test action, expiry, upstream account, last refresh, last successful request and the identifier with copy. A fact the kind lacks is absent, never a placeholder row. Tabs: 影响范围 (default: one strip of live keys, accounts by kind, the defaults it holds and its operations, then the bound keys at full width with migration and disconnect in that region's header; migration names each key with its account, starts with nothing chosen and offers 全选; a blocked disconnect names only its short reason) · 每日用量 (ChatGPT: today's state and the upstream allowance on one line, the rules beside dated limits) · 上游用量 (ChatGPT: only what the provider reported — plan, windows, credits and spend in one strip, daily tokens beside reset credits; while paused it says that nothing is read) · 时间线 (one row per day of requests against the busiest day, one per change or test, then the full timeline). Creation is a timeline event. Health stays distinct from admission; pending authorization replaces the facts and the tabs and stays one task. A link to read the connection again appears only when a pushed change has made the page's actions stale. A connection that never finished its first authorization can be disconnected, which takes it out of 待处理. |
| 接口目录 | Can this operation be used? | One page for administrators and members with different scope. Capability group → operation rows with path, protocol, whether it is charged, current access and the latest record through the selected connection; only connected operations by default. One form sets the text filter and the connection; the chosen connection's strip links to its page and holds its test. Grouping by upstream source shows each origin with its egress (proxy or direct), then switch, restore and both tests, all in view on a desktop. The selected operation opens beside the list with aliases, authorization, references and links to its timeline and records. Members see a shared connection only as its service, and only the services their own live keys reach. |
| 工具服务 | Which tools run, for whom? | The list is one table: service, state, address, granted accounts, latest change; a service opens as its own page. A service page: state and its one state action, with impact and the newest change as four facts in its head (address, upstream credential, granted accounts, latest change) → page tabs 服务配置, 成员资格, 飞书工具 and 时间线, so the object's latest entries are a tab rather than a section below the work. 服务配置 groups name and path, then credentials, each beside what it changes; retirement stands apart. 飞书工具 is full width: search, status and the domain list stay in view while the page scrolls, each domain is one table of tool, calling identity and read/write, and pending changes pin one save bar. Every change saves under the current revision. |
| 时间线 | What happened to this object in this window? | Changes, connection tests, refusals and request failures merged and grouped by day, newest first; filter by kind and window, scope to one subject. A kind shows its count only when it was read: with one kind chosen the others show no number. Each row names actor, object and result in words; a row states a result only when it is not the expected one; one entry opens beside the list. Members see only their own subjects, and a shared connection only as the service it affected or as 团队连接. |
| 请求记录 | What happened to these requests? | Filters (key, connection, result, range) with the applied range stated, the result mix and refusals, then the completion interval once a Responses route is selected, then the record table. Detail opens in-page. Missing, empty, insufficient and unavailable stay distinct because each implies a different next step. |
| 用量报告 | Who used what, and how completely was it measured? | UTC range selector, coverage and totals once above the tabs, with one line naming what the totals count and where the other requests are recorded; tabs 按服务 (default: the per-service chart) · 用量明细 (grouping, search and export above the details grouped by connection, user or model); a range keeps the open tab. Partial measurement is stated once per report; rows carry only their own coverage numbers. |
| 首页 (member) | Can I work now, and what needs me? | The member's own attention items with their start when it is recorded, absent when there are none, then one row per service: state, cause, allowance and one next step, which is absent when the member has none, then the member's tools as the tools page lists them. A service is unavailable only when none of the member's live keys can use it; while another key still works, its attention item counts the blocked keys. A shared connection is never named. |
| 接口 (member) | What can my keys call now? | The 接口目录 in member scope: a tab per service the member's live keys reach, operations only a personal subscription serves hidden until asked for or named by the filter and left out for a service account, the member's own latest record per operation and a call example. |
| 记录 (member) | Why did my request fail, and what did I use? | Tabs 时间线, 我的请求 (list and detail, including whether a request was charged) and 用量与额度 (usage beside this month's remaining credits). |
| 设置 (member) | Which keys, subscriptions and tools do I hold? | Tabs 密钥与客户端 (creation above the inventory; the row toggle is the only open/close control; an open key explains only the services it cannot use now; configuring a client writes its files locally, or gives each service's reason when the key can use none), 个人订阅 (one card per connection: its plan and state, the share left of each limit as the page's largest figure, then the keys that use it; 重新授权 and 断开连接 sit in the card's 管理 menu, and a connection that cannot serve says why beside the one action that restores it) and 工具. A delegated service account has only 密钥与客户端. |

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
| Change a reversible binary account state | Slide switch with stable accessible label. Ask for confirmation when the existing action requires it; change the thumb only after confirmed server state. |
| Show identity kind, role or a read-only state | Short label or badge. A service account is a kind; administrator is a role. Do not imply they are interchangeable. |
| Select several allowed services | Labeled square checkboxes for member creation, or service switches that stage a new administrator-issued key. Neither edits an existing key's scopes. |
| Choose one small finite option | Labeled native select or round radio group. |
| Find an exact member/key in a bounded inventory | Searchable picker with server search, pagination and exact target links; name what is being selected. |
| Mark an action that ends access (revoke, withdraw, disable, disconnect, retire) | The outlined `danger` button on a page, red text with its icon in a menu; only its confirmation is filled. Pausing, enabling and granting stay ordinary buttons. |
| Choose a time range or grouping | The segmented control, as links. |
| Switch local views of the same selected object | Tabs; only show tabs when there is a real choice. Arrow-key behavior and focus follow the primitive. |
| Reach an object's rarely used actions | One borderless 管理 button that opens a native popover menu (`ActionMenu`) beside it. Its items are plain rows with an icon, never buttons with their own outline. An action the object needs now leaves the menu and stands on the page. |
| Submit a task | Text button beside the input or affected object. Use primary emphasis for that task's main action. |
| Confirm a consequential change | Alert dialog with target, effect, explicit cancel and action label; retain the native form confirmation path. |
| Edit an account's existing credit policy | Compare policy facts in a table, with one editor per row that changes the mode (`限额` / `不限` / `停用`) and the amount under one confirmation. Keep the per-row editor and drafts mounted while collapsed; native rendering exposes the complete form. The server refuses a change made from a policy that is no longer the current one. |
| Compare a chart with daily ledger values | Label the metric and UTC dates. The days share one Tab stop: arrow keys, Home and End move between them, and each day is labelled with its date and the value of every shown series. Place the scoped account/model detail table after the chart. The default chart and its measurements are available without script. |
| Read secondary help or diagnostic facts | Labeled popover with title, close control, bounded size and keyboard access. Main task facts remain visible. |
| Access account identity and sign-out | Compact avatar/menu trigger with a dropdown; use the current server-projected identity. |
| No objects or no matching search results | Empty state that names the condition and offers the relevant next step. Failed reads are errors, not empty states. |

Buttons perform actions; links navigate. A key lifecycle badge must not become a
switch merely because it says active. A link inside a sentence, list or table cell
takes the link color and an underline from one base rule; pages do not restate it. An editable account state and a computed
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
express comparable records. A read-only status remains a badge or text, not an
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
| Account-state action | `已启用` / `已停用`; confirmation `启用账号` / `停用账号` | An isolated “enable” fact that looks editable but has no control. |
| Setup selection | `选择成员与密钥` | `使用已有密钥` when the action actually opens a selection list. |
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
| Operations allowed at 0 | `不计额度的操作` | admin; member pages say `额度为 0` | `零消耗操作` |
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
pixels. On a narrow container a list row without buttons of its own opens from
anywhere outside its other links. Use native validation, persistent labels, visible
keyboard focus, logical reading order and non-color state cues. Read-only record states in rows use
the badge primitive with a word (for example `已启用` / `已停用`); tone only
reinforces the word, and a colour swatch alone never carries a state. Popovers and dialogs must fit small and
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
  configuration source previews keep their dark code surface in both themes. Use the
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
