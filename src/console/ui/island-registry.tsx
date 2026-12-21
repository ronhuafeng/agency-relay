import type { ReactElement } from "react";
import { AddAccountView, AccessChoiceView, MemberKeyForm } from "./forms";
import { CopySecretView, DisclosureView } from "./secrets";
import type { AddAccountControl, AccessChoiceControl, MemberKeyFormModel, CopySecretControl, DisclosureControl } from "./models";
import { AccountMenuView, type AccountMenuControl } from "./account-menu";
import { SetupFilesView, type SetupFilesControl } from "./setup-files";
import { TaskEditorView, type TaskEditorControl } from "./task-editor";
import { CreditTableView, type CreditTableRow } from "./credit-table";
import { PeopleCreateView, type PeopleCreateControl } from "./people-create";
// Infrequent page islands stay out of the initial client bundle: types only here,
// their views live in ./lazy-islands behind the client's on-demand import.
import type { SetupWorkbenchControl } from "./setup-workbench";
import type { RequestFiltersControl } from "./request-filters";
import type { UsageComparisonControl } from "./usage-comparison";
import type { RouteRow } from "./pages/routes";
import { SECTION } from "../sections";

/** The props each island's server renders and its client hydrates from the same build. */
export interface IslandProps {
  "people-create": PeopleCreateControl;
  "credit-table": readonly CreditTableRow[];
  "task-editor": TaskEditorControl;
  "verification": true;
  "routes": readonly RouteRow[];
  "usage-comparison": UsageComparisonControl;
  "request-filters": RequestFiltersControl;
  "account-menu": AccountMenuControl;
  "setup-files": SetupFilesControl;
  "setup-workbench": SetupWorkbenchControl;
  "add-account": AddAccountControl;
  "access-choice": AccessChoiceControl;
  "member-key-form": MemberKeyFormModel;
  "copy-secret": CopySecretControl;
  "disclosure": DisclosureControl;
}
export type IslandKind = keyof IslandProps;
export type IslandRender<K extends IslandKind> = (value: IslandProps[K]) => ReactElement;
interface IslandDefinition<K extends IslandKind> {
  /** Id of the element the view renders into; the props script id replaces a trailing `-root` with `-props`. */
  readonly root: (value: IslandProps[K]) => string;
  readonly className?: string;
  /** "lazy": the view is loaded on demand from ./lazy-islands. */
  readonly view: IslandRender<K> | "lazy";
}

const DEFINITIONS = {
  "people-create": {root: () => "people-create-root", className: "people-create-root", view: control => <PeopleCreateView control={control}/>},
  "credit-table": {root: () => "person-credit-table-root", view: rows => <CreditTableView rows={rows}/>},
  "task-editor": {root: control => `${control.id}-root`, view: control => <TaskEditorView control={control}/>},
  "verification": {root: () => "verification-root", view: "lazy"},
  "routes": {root: () => "routes-root", view: "lazy"},
  "usage-comparison": {root: control => `${control.id}-root`, view: "lazy"},
  "request-filters": {root: () => "request-filters-root", view: "lazy"},
  "account-menu": {root: () => "account-menu-root", className: "account-menu-root", view: control => <AccountMenuView control={control}/>},
  "setup-files": {root: control => `${control.id}-root`, view: control => <SetupFilesView control={control}/>},
  "setup-workbench": {root: control => `${control.id}-root`, view: "lazy"},
  "add-account": {root: () => "add-account-root", view: control => <AddAccountView control={control}/>},
  "access-choice": {root: choice => `access-choice-${choice.id}-root`, view: choice => <AccessChoiceView choice={choice}/>},
  "member-key-form": {root: () => SECTION.memberKeyForm, view: model => <MemberKeyForm model={model}/>},
  "copy-secret": {root: () => "copy-secret-root", view: control => <CopySecretView control={control}/>},
  "disclosure": {root: control => `${control.id}-root`, view: control => <DisclosureView control={control}/>}
} as const satisfies {readonly [K in IslandKind]: IslandDefinition<K>};

/** The one island registry: kind, root element and view, shared by SSR and hydration. */
export const ISLANDS: {readonly [K in IslandKind]: IslandDefinition<K>} = DEFINITIONS;
export type LazyIslandKind = {[K in IslandKind]: (typeof DEFINITIONS)[K]["view"] extends "lazy" ? K : never}[IslandKind];

export function isIslandKind(value: string | undefined): value is IslandKind {
  return value !== undefined && Object.hasOwn(ISLANDS, value);
}
export function islandPropsId(rootId: string): string {
  return `${rootId.replace(/-root$/, "")}-props`;
}
