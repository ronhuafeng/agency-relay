---
version: alpha
name: Agency Relay Console
description: Cyan actions, a horizontal task bar, cool white workspaces and deep indigo dark surfaces.
colors:
  primary: "#00dbe9"
  on-primary: "#002a2f"
  background: "#eaedf2"
  surface: "#ffffff"
  on-surface: "#0f172a"
  muted: "#526174"
  border: "#cbd5e1"
  input-border: "#182131"
  secondary: "#f1f5f9"
  accent: "#d9f6f8"
  success: "#15803d"
  warning: "#995c00"
  error: "#b4233e"
  on-error: "#ffffff"
  dark-primary: "#00dbe9"
  dark-on-primary: "#002a2f"
  dark-background: "#0f0b21"
  dark-surface: "#1c182f"
  dark-on-surface: "#f0edf8"
  dark-muted: "#b9b4cd"
  dark-border: "#5e566f"
  dark-input-border: "#8a81a3"
  dark-secondary: "#28233c"
  dark-accent: "#103c48"
  dark-success: "#68e6a0"
  dark-warning: "#ffd078"
  dark-error: "#ff9bb0"
  dark-on-error: "#3b0b17"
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
    textColor: "{colors.on-primary}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    height: 44px
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label}"
    rounded: "{rounded.control}"
    height: 44px
  button-destructive:
    backgroundColor: "{colors.error}"
    textColor: "{colors.on-error}"
    rounded: "{rounded.control}"
    height: 44px
  task-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.container}"
    padding: 16px
  selected-row:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-surface}"
  account-menu:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.container}"
    width: 280px
  caption:
    textColor: "{colors.muted}"
    typography: "{typography.caption}"
  divider:
    backgroundColor: "{colors.border}"
    height: 1px
  badge-success:
    textColor: "{colors.success}"
  badge-warning:
    textColor: "{colors.warning}"
  button-primary-dark:
    backgroundColor: "{colors.dark-primary}"
    textColor: "{colors.dark-on-primary}"
    rounded: "{rounded.control}"
    height: 44px
  button-secondary-dark:
    backgroundColor: "{colors.dark-surface}"
    textColor: "{colors.dark-on-surface}"
    rounded: "{rounded.control}"
    height: 44px
  button-destructive-dark:
    backgroundColor: "{colors.dark-error}"
    textColor: "{colors.dark-on-error}"
    rounded: "{rounded.control}"
    height: 44px
  page-dark:
    backgroundColor: "{colors.dark-background}"
    textColor: "{colors.dark-on-surface}"
  badge-dark:
    backgroundColor: "{colors.dark-secondary}"
    textColor: "{colors.dark-muted}"
  badge-success-dark:
    textColor: "{colors.dark-success}"
  badge-warning-dark:
    textColor: "{colors.dark-warning}"
  selected-row-dark:
    backgroundColor: "{colors.dark-accent}"
    textColor: "{colors.dark-on-surface}"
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

Apply proximity, contrast, repetition and alignment to every viewport. Group each
label, field, feedback and action by task; keep related gaps smaller than gaps
between tasks. Reuse control sizes and alignment edges while preserving readable
differences between primary actions, secondary actions and supporting text.

Every visible wrapper must clarify a task group, interaction or responsive layout.
Remove nested surfaces, borders, headings and padding that repeat the parent's
purpose. Retain structural or semantic elements needed for forms, focus, tables
and reflow; a lower element count alone is not a design outcome.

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

Use a horizontal task bar with a cyan index under the active destination and a quiet canvas
in the content area. Keep the same type and color roles across themes. Use
a visible task title, then place actions with the object they affect. Prefer
a direct link over a new control panel duplicating the same choice.

Design in this order: user intent, operation meaning, information and controls,
layout, then observed results. For each main action, identify its exact object,
constraints, permitted effect, commit point and recovery before selecting a
component. Review the complete chain from control wording through code behavior
to state change and feedback. Opening an editor is not saving; generating a file
is not configuring a running client; stopping a browser wait is not cancelling a
server operation. State and chart meaning must remain readable without color.

[Intent by Discovery](https://jakobnielsenphd.substack.com/p/intent-ux) informs this
focus on outcomes, constraints, authority and easy result inspection. Its AI
interaction proposals do not add chat, agents, approvals or automation to this
console. Use only capabilities established by the product authorities and source.

New screens are designed from Agency Relay's actual read models and API operations.
Generated counts, controls, roles, code examples and success claims are not product facts.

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
radius, shadows and control decisions there, then run `pnpm run console:build`.
The Markdown body remains reviewed guidance. Component and page geometry that is
still owned outside the shared theme is separate from this generated contract.
`design.md` is the only repository file path; “DESIGN.md” refers to the external
format/specification, not a second file.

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
light color. Runtime CSS uses the generated token names.

Success, warning and error colors must accompany a readable state or icon with an
accessible name. A valid key, enabled member, usable upstream account and successful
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
exists. Legacy objects without a human identity need a truthful label and a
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
Browser refresh provides an explicit fresh read. A compact transient status may show a pending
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
[browser layout specs](tests/browser/); this table keeps only each page's primary
organization and the decisions a reader could not infer, with their reason.

| Page | Primary organization and non-obvious decisions |
| --- | --- |
| Organization overview | Put current connection exceptions first. Follow with daily requests, investigation shortcuts, historical failures beside connections, resource totals and usage. A failed usage read leaves known resource facts visible, because one unavailable read must not hide unrelated facts. |
| Members and services | A retained, paginated collection beside the selected account's workspace, compared side by side when space permits so the list context survives inspection. Exact keys outside the current page still open, and a missing key never selects a substitute. |
| Upstream connections | Lead with the display name, provider and admission state. Distinguish duplicate names with a short identifier. Keep the full identifier available on demand. Keep health distinct from request admission. Align paired dates and routine maintenance actions. Group disconnect with its dependencies, migration and recovery so a blocked action explains the next step. Section links switch between connection management, daily limits, linked keys and upstream usage when available. Pending authorization stays in one task. On narrow screens a switcher collapses the catalog. The catalog links to organization defaults, which apply only to new keys. |
| Client configuration | Exact key selection above one two-column workbench with an always-visible public code preview. Held-key local generation is the initial mode because it creates no secret; replacement stays a separately confirmed consequential action. |
| Request activity | Show the completion interval only for applicable outcomes. Keep account, service, result and detail action together in responsive rows. Reflow before the table exceeds its container. The interval is calculated only on this page, for one selected Responses plan and successful measured rows, over at most 48 UTC hours. A longer selected range stays capped and marked; fewer than five rows in a token bucket stay visible but unplotted. Exact detail opens in-page and closing returns focus to the record. Missing, empty, insufficient and unavailable stay distinct because each implies a different next step. |
| Usage | Keep UTC dates with the 1/7/30-day selector while scrolling. Pin only the period on narrow layouts. A date change from the list returns to the updated details. Group organization details by upstream connection by default, with user and model alternatives. Show current service account names and keep identifiers in detail. Label unverifiable or private upstream attribution explicitly. Search and export precede the chart and share its committed query. Show range totals and missing model and token counts. Keep the coverage of the original scope when filtering by model. For a single day and series, present the value and exact breakdown without a redundant plot. Group the metric selector and legend above the daily bars. Keep each day legible in the seven-day phone view. Aligned service rows follow the plot. Keep display and export limits with the detail table. |
| Routes | Upstream tabs (ChatGPT, OpenAI, Grok, xAI) over a method/path/recorded-result table. One Relay service reaches several upstreams and one upstream serves several services, so each row names its service. Rows mark WebSocket transport, personal-only access, verification status from the capability catalog and accepted historical paths; the upstream address and egress stay in its details. Exact native hash links work without scripts. |
| Management records | An operation/object, historical actor, time and result table; secondary recorded identifiers on demand. |
| Organization allowance | Place inheritance and override counts beside each service input. Confirm the three values together. Link the xAI row to the separate permission decision in People. The selected account in People lists each xAI connection, its current permission, and its grant or revoke action. |
| My workspace | Prioritize blockers and recent activity. Align the actions across services regardless of key count. Offer setup for an existing key or scoped creation for a new service. On narrow screens, label these facts within each service. Show the time and key with the result. Prefer active keys. Label historical results when none are active. If only tools are available, put them before unavailable model services. A failed read stays unknown and never hides independent facts. |
| My allowance | One service table of cap, used and remaining credits. Finite zero, exhausted, unlimited, disabled and unavailable remain distinct. |
| My keys | Keep creation above the inventory and bulk revocation below it. Show the whole known inventory, including historical keys. Management expands below the exact row. An unconfirmed write blocks further writes until a fresh read, so a mutation cannot be repeated by accident. |
| My tools | Make the tool the unit of selection. One full-row link pairs its name and relevant status with the next action. Align icons, text starts and action edges. Show clients inside the tool. When a client name spans several tools, offer a reverse index by display name. Keep the actual grants distinct. Keep revocation behind each client's disclosure and confirmation. Retain a separate route to records only when their tool is no longer listed. |
| My client setup | Choose a client and use a saved key locally or open the scoped creation form with the client selected. The form reads eligibility and asks for confirmation. Direct setup works without inventory. An exact key link checks current bindings before narrowing the client options. |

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
| Edit an account's existing quota policy | Compare policy facts in a table, with a confirmed request-admission switch and edit icon. Keep the per-row editor and drafts mounted while collapsed; native rendering exposes the complete form. Enabling opens a policy choice rather than inventing a cap. |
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
Help gives short, actionable installation or recovery steps, not internal design
rules or an inventory of everything that might fail.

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
Use familiar names such as My keys, My usage, My quota, Members and services,
Client configuration and Upstream connections. “Account” alone must not blur a
member identity, service identity and provider credential.
Codex, Grok and xAI API are product labels. Execution Plans, credential slots,
raw grants, provider origins and database IDs belong in secondary diagnostics,
not ordinary onboarding copy.

| Context | Preferred visible wording | Avoid |
| --- | --- | --- |
| People categories | `成员`, `管理员`, `服务账号`, `待确认` | A repeated sentence explaining each row's type. |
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
| Legacy identity needing classification | `待确认账号` | admin | |
| Console identity of either kind | `账号` | all | `账号` for a provider credential |

Upstream connections:

| Concept | Term | Audience | Avoid |
| --- | --- | --- | --- |
| A connected ChatGPT/Grok credential | `上游连接`; specifically `ChatGPT 连接` / `Grok 连接` | admin | `账号`, `上游账号`, `账号连接` |
| The provider-side account behind a connection | `上游账号` | admin; runtime consent | A synonym for `上游连接` |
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
  rationale at their owners, then run `pnpm run console:build`.
- Do not add ornamental controls or copy unsupported
  reference-screen features.
- Do not shrink text or controls to compensate for weak information organization.
- Do not treat every noun as a heading, every fact as a card or every action as a
  toolbar button.
- Do not hide required task content in folding containers or secondary help.
- Do not mistake a screenshot, test count or download for design approval or
  completed client work.
- Do not create a second token authority, hand-edit generated design values or
  disable a native check to make an agent proposal appear compliant.

Review normal, empty, long-name, filtered, denied, stale, expired-login,
unavailable and uncertain-result states in the [local preview](docs/develop/console-preview.md).
Functional checks follow [verification gates](docs/develop/gates.md). Human review
must assess hierarchy, density, control choice and visual coherence in addition
to correct task completion.

The member workspace and administrator key form share one capability comparison. Show known capabilities and gaps, including experimental routes. Distinguish provider authority, personal-only access and verification status. Keep methods and public paths expandable. Never infer task success from route registration.
