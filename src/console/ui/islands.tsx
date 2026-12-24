import { buildClientSetupTemplates, CLIENT_SETUP_TOKEN_PLACEHOLDER } from "../client-setup";
import type { AccessChoiceControl, MemberKeyFormModel, CopySecretControl, DisclosureControl } from "./models";
import type { AccountMenuControl } from "./account-menu";
import type { SetupWorkbenchControl } from "./setup-workbench";
import type { RequestFiltersControl } from "./request-filters";
import type { UsageComparisonControl } from "./usage-comparison";
import type { TaskEditorControl } from "./task-editor";
import type { CreditTableRow } from "./credit-table";
import type { PeopleCreateControl } from "./people-create";
import type { SubscriptionAllowanceControl } from "./subscription-allowance";
import { ISLANDS, islandPropsId, type IslandKind, type IslandProps, type IslandRender } from "./island-registry";
import { LAZY_ISLAND_VIEWS } from "./lazy-islands";

function islandView<K extends IslandKind>(kind: K): IslandRender<K> {
  const view = ISLANDS[kind].view;
  return view === "lazy" ? (LAZY_ISLAND_VIEWS as {readonly [P in IslandKind]?: IslandRender<P>})[kind]! : view;
}

/** Server render of one registry island: its view in the root element, then its props. */
function Island<K extends IslandKind>({kind, value}: {readonly kind: K; readonly value: IslandProps[K]}) {
  const {root, className} = ISLANDS[kind];
  const id = root(value);
  return <><div id={id} className={className}>{islandView(kind)(value)}</div><script type="application/json" id={islandPropsId(id)} data-ui-props={kind} dangerouslySetInnerHTML={{__html: JSON.stringify(value).replaceAll("<", "\\u003c")}} /></>;
}

export function PeopleCreateIsland({control}: {readonly control: PeopleCreateControl}) { return <Island kind="people-create" value={control}/>; }
export function CreditTableIsland({rows}: {readonly rows: readonly CreditTableRow[]}) { return <Island kind="credit-table" value={rows}/>; }
export function TaskEditorIsland({control}: {readonly control: TaskEditorControl}) { return <Island kind="task-editor" value={control}/>; }
export function UsageComparisonIsland({control}: {readonly control: UsageComparisonControl}) { return <Island kind="usage-comparison" value={control}/>; }
export function RequestFiltersIsland({control}: {readonly control: RequestFiltersControl}) { return <Island kind="request-filters" value={control}/>; }
export function AccountMenuIsland({control}: {readonly control: AccountMenuControl}) { return <Island kind="account-menu" value={control}/>; }
export function SetupWorkbenchIsland({control}: {readonly control: SetupWorkbenchControl}) {
  return <><script type="application/json" id="console-setup-config" dangerouslySetInnerHTML={{__html: JSON.stringify({templates: buildClientSetupTemplates(), placeholder: CLIENT_SETUP_TOKEN_PLACEHOLDER}).replaceAll("<", "\\u003c")}} /><Island kind="setup-workbench" value={control}/></>;
}
export function AccessChoiceIsland({choice}: {readonly choice: AccessChoiceControl}) { return <Island kind="access-choice" value={choice}/>; }
export function MemberKeyFormIsland({model}: {readonly model: MemberKeyFormModel}) { return <Island kind="member-key-form" value={model}/>; }
export function CopySecretIsland({control}: {readonly control: CopySecretControl}) { return <Island kind="copy-secret" value={control}/>; }
export function SubscriptionAllowanceIsland({control}: {readonly control: SubscriptionAllowanceControl}) { return <Island kind="subscription-allowance" value={control}/>; }
export function DisclosureIsland({control}: {readonly control: DisclosureControl}) { return <Island kind="disclosure" value={control}/>; }

export function McpToolsIsland({choices}:{readonly choices:IslandProps["mcp-tools"]}) { return <Island kind="mcp-tools" value={choices}/>; }
