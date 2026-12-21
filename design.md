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
  ok: "#15803d"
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
(popover, menu, dialog) take a 2px `--color-pixel` border and `--shadow-overlay`;
the fixed status notice and the signed-out gate take `--shadow-pixel`; the switch
thumb is square; a pressed button shifts by its shadow offset. Content in the
page flow (cards, tables, charts, lists) stays flat, and pages never restate these
shadows. Content surfaces use the card color; no inverse panels in ordinary pages.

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

Personal and delegated spaces have three destinations. Home prioritizes recovery,
recent activity and first use. Usage pairs reports with current allowance. Settings
groups keys and client setup with tools and subscriptions where authorized. Carry
the chosen service and connection into setup. Preserve direct URLs and native
navigation. A toast can confirm a completed action. Keep failures, consequences
and information needed for recovery available in context.
Organization screens have one lookup for requests, people and connections.
Keep all five task groups in a persistent desktop rail with the account menu
below them. Use a native disclosure beside the brand on small screens. Lead
with current connection problems, separate from historical request evidence.

Narrow screens place the brand and account menu in one compact navigation line. There is no global refresh
button, page-name breadcrumb, selected-object echo or routine update timestamp.
Browser refresh provides an explicit fresh read. A diagnostic panel that loads only when
opened (per-operation verification) may offer its own reread, because it takes no part in
the page's quiet reads. A compact transient status may show a pending
operation, unavailable update or deferred new data only while that state is useful.
It does not intercept the control that replaces that operation.
Place page actions beside their inventory, chart or exact task. Keep the page's
accessible heading; a visible heading must add task meaning.

Create and grant tasks show their action title. Configuration work identifies the selected client and file instead of repeating the navigation label. Do not create a title-only wrapper or a routine page-refresh action. Ordinary tasks open
with their collection and object context retained. A named close control ends the
local task; it is not a page Back button. Native close links read the same scoped
collection, retaining search and pagination. Keep submit and cancel in one action
group; closing and explicitly discarding a safe draft have different meanings.
OAuth callback tasks have a separate departure rule: the retained inventory is
read-only while authorization is pending, and cancel/close requires a fresh start.
Callbacks and pending sessions never enter the draft mechanism.

Group organization tasks by operational health, people and access, resources,
usage and costs, then investigation and audit. Link exceptions directly to
the relevant account or filtered evidence. Keep the selected account visible.

### Density and scroll

Use 4px for small alignment adjustments, 8–12px within a related group, 16px inside
ordinary task regions and 20–24px between tasks. These are reference steps, not a
requirement to separate every field. Keep row identity, state and action together.
Compact inventories use roughly 60–64px rows when the content fits. Short content
must not create a tall empty card.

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

| Page | Question it answers | Composition and non-obvious decisions |
| --- | --- | --- |
| Organization overview | Is anything broken now, and is traffic healthy? | Connections that need action first; setup steps only while no connection is active and accepting requests; the daily request trend with recent failures beside it; the connection list; one usage row with the range's recorded tokens and a link to Usage. No shortcut or count cards and no second usage chart: each fact has its page. A failed usage read is an alert with a retry, never zero. |
| Members and services | Who has access, and what does this account hold? | The retained, paginated list beside the selected account from an 880px container; beside a detail the list shows only identity and state. The account header links to 用量报告, 请求记录 and 管理记录 for that account; an in-page jump list reaches its sections. Exact keys outside the current page still open, and a missing key never selects a substitute. |
| Credentials | Which upstream connections serve requests, and what blocks one? | Lead with display name, provider and admission state; distinguish duplicate names with a short identifier. Health stays distinct from request admission. Disconnect is grouped with its dependencies, migration and recovery. The list's first row returns to the defaults for new keys. Pending authorization stays one task. |
| Client configuration | How does this client reach Relay with this key? | Exact key selection above one workbench with a public code preview. Held-key local generation is the initial mode because it creates no secret; replacement is a separately confirmed action. |
| Request activity | What happened to these requests? | Filters with the applied range stated, then the completion interval (one Responses plan, successful measured rows, at most 48 UTC hours), then the record table whose path column takes the remaining width. Detail opens in-page; its outcome block appears only for failed or unrecognized records. Missing, empty, insufficient and unavailable stay distinct because each implies a different next step. |
| Usage | Who used what, and how completely was it measured? | UTC range selector, search and export above the chart; totals and coverage once; details grouped by connection, user or model. Partial measurement is stated once per report; rows carry only their own coverage numbers. |
| Routes | What does Relay accept for this upstream, and is it working? | One tab per upstream. A header line names the origin, the service when there is only one, and how requests leave. Rows name the operation family above its path and show a recorded result only when there is one. With scripts on a wide container, an inspector beside the list replaces per-row detail popovers; without them each row keeps its native popover. Exact hash links work without scripts. |
| Per-operation verification | Does each operation work through this connection? | One toolbar (connection, filter, reread) above a state filter whose counts follow the text filter. Operations group by upstream, then family; family coverage counts every operation in it. Verification stays behind its confirmation; an unimplemented entry sends nothing. |
| Management records | Who changed what, and when? | Operation/object, actor, time and result table. Scoped to one account it links to that account's 请求记录. |
| Organization allowance | What does each service allow per account per month? | Each service input shows how many accounts use the organization default and how many have a personal allowance. The three values save together under one confirmation. xAI permission is granted per connection in People. |
| My workspace | Can I work now, and what needs me? | Services in lanes: needs action, recently used, unused, ready to connect, unavailable. Metric labels appear once beside the first lane on wide layouts and per row on narrow ones. Unavailable services show only their reason, with one shared line about whom to contact. Verification and capability comparison sit together under 服务能力. |
| My allowance | How much can I still use this month? | One table of remaining, cap and used credits per service. Finite zero, exhausted, unlimited, disabled and unavailable stay distinct. |
| My keys | Which keys exist and what can each do? | Creation above the inventory, bulk revocation below. The row toggle is the only open/close control; the expanded detail adds only what the row lacks (creation time, recent results, bindings) and one group of key actions. An unconfirmed write blocks further writes until a fresh read. |
| My tools | Which tools and client grants do I have? | The tool is the unit of selection; one full-row link pairs name and status with the next action. Clients and their revocation sit inside the tool behind a confirmation. |
| My client setup | How do I configure a client? | Choose a client, then use a saved key locally or open the scoped creation form with that client selected. Direct setup works without inventory. |

On narrow containers, stack the retained collection and task in reading order.
Selection focuses the task; close restores the collection's safe context when
available. Breakpoints respond to usable container width and text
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
| Select several allowed services | Labeled checkboxes for member creation, or service switches that stage a new administrator-issued key. Neither edits an existing key's scopes. |
| Choose one small finite option | Labeled native select or radio group. |
| Find an exact member/key in a bounded inventory | Searchable picker with server search, pagination and exact target links; name what is being selected. |
| Switch local views of the same selected object | Tabs; only show tabs when there is a real choice. Arrow-key behavior and focus follow the primitive. |
| Submit a task | Text button beside the input or affected object. Use primary emphasis for that task's main action. |
| Confirm a consequential change | Alert dialog with target, effect, explicit cancel and action label; retain the native form confirmation path. |
| Edit an account's existing credit policy | Compare policy facts in a table, with a confirmed request-admission switch and edit icon. Keep the per-row editor and drafts mounted while collapsed; native rendering exposes the complete form. Enabling opens a policy choice rather than inventing a cap. |
| Compare a chart with daily ledger values | Label the metric and UTC dates. Each focusable bar and missing-measurement marker identifies its day and series. Place the scoped account/model detail table after the chart. The default chart and its measurements are available without script. |
| Read secondary help or diagnostic facts | Labeled popover with title, close control, bounded size and keyboard access. Main task facts remain visible. |
| Access account identity and sign-out | Compact avatar/menu trigger with a dropdown; use the current server-projected identity. |
| No objects or no matching search results | Empty state that names the condition and offers the relevant next step. Failed reads are errors, not empty states. |

Buttons perform actions; links navigate. A key lifecycle badge must not become a
switch merely because it says active. An editable account state and a computed
eligibility fact are different. Native and enhanced paths must preserve the same
meaning. Main configuration, installation paths and task results must not hide in
`details` or a help popover. The narrow navigation disclosure is a separate use.

### UI copy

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
control when the consequence cannot be expressed by the control alone. Place field
errors beside the field; place a request failure beside the failed task. Never
remove information needed to understand authority or irreversible effects for
visual neatness.
Use familiar names such as My keys, My usage, My credits, Members and services,
Client configuration and Credentials. “Account” alone must not blur a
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
| Task evidence | `尚无任务请求记录`, or the dated recorded outcome | `就绪` based only on a download or model-list response. |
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
| Policy mode | `额度政策`: `限额` / `不限` / `停用` | admin | `策略` |
| Organization default | `组织默认额度` | all | |
| Personal override | `个人额度` | all | `账号额度`, `自定义额度` |
| Allowance admission switch | `请求准入` | admin | On member pages: `可用` / `已停用` |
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
| Latest dated key evidence | `最近任务结果` | all |
| Usage tokens | `令牌` | all |
| Read failure | `暂时无法读取` | all |
| Unconfirmed write | `结果尚未确认` | all |

Navigation:

| Space | Destinations |
| --- | --- |
| Organization rail | `组织概览`; `成员与服务`, `客户端配置`; `上游连接`, `工具服务`, `服务路由`; `用量报告`, `额度政策`; `请求记录`, `管理记录` |
| Personal space | `首页`; `接口`; `记录` (`时间线`, `我的请求`, `用量与额度`); `设置` (`密钥与客户端`, `个人订阅`, `工具`) |
| Delegated service space | the personal destinations; `设置` holds only `密钥与客户端` |

Links name their destination with these words, scoped by the URL (`请求记录`, not `此账号的请求`).

State families never share a word, because each answers a different question:

| Family | States | Question |
| --- | --- | --- |
| Route recorded result | `最近失败` / `HTTP 已接受` / `最近记录成功` / `尚无记录` | What did real traffic last show on this route? |
| Capability evidence | `已实测` / `未实测` / `探索中` | Has a test account ever completed this task? |
| Per-operation verification | `未验证` / `验证中` / `已验证` / `验证未通过` / `需要条件` / `尚未接入` | Does this operation work through this connection now? |

Business verbs still mean exactly what the [product contract](docs/product/experience.md#setup-and-safe-verbs)
defines. If concise wording would hide a new secret, a changed binding or shared
upstream authority, keep the impact explicit. Do not display all backend fields
and then use folding to compensate for their volume.

### Presentation states and access

WCAG 2.2 AA is the baseline. Primary touch controls target at least 44 by 44 CSS
pixels. Use native validation, persistent labels, visible keyboard focus, logical
reading order and non-color state cues. Read-only record states in rows use
the badge primitive with a word (for example `已启用` / `已停用`); tone only
reinforces the word, and a colour swatch alone never carries a state. Popovers and dialogs must fit small and
magnified viewports. Cancellation returns focus and preserves safe editable work.
Test semantics in both scripted and native form paths; a decorative component
must not create an inert action without JavaScript.

Pending actions show what is waiting. Cancellation of a browser wait must not
claim to cancel a server operation. Distinguish confirmed changes, unavailable
reads, stale retained facts, expired login and unconfirmed results. Display each
state near its affected task; routine success does not demand another banner.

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

The member workspace and administrator key form share one capability comparison. Show known capabilities and gaps, including experimental routes. Distinguish provider authority, personal-only access and verification status. Keep methods and public paths expandable. Never infer task success from route registration.
