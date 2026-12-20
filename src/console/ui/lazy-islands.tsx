import { Verification } from "./verification";
import { RoutesView } from "./pages/routes";
import { UsageComparison } from "./usage-comparison";
import { RequestFiltersView } from "./request-filters";
import { SetupWorkbenchView } from "./setup-workbench";
import type { IslandRender, LazyIslandKind } from "./island-registry";

/** Views of the registry's on-demand islands; the client loads them in one separate chunk. */
export const LAZY_ISLAND_VIEWS: {readonly [K in LazyIslandKind]: IslandRender<K>} = {
  "verification": () => <Verification/>,
  "routes": routes => <RoutesView routes={routes}/>,
  "usage-comparison": control => <UsageComparison control={control}/>,
  "request-filters": control => <RequestFiltersView control={control}/>,
  "setup-workbench": control => <SetupWorkbenchView control={control}/>
};
