import { McpTools } from "./mcp-tools";
import { UsageComparison } from "./usage-comparison";
import { RequestFiltersView } from "./request-filters";
import { SetupWorkbenchView } from "./setup-workbench";
import { SubscriptionAllowanceView } from "./subscription-allowance";
import type { IslandRender, LazyIslandKind } from "./island-registry";

/** Views of the registry's on-demand islands; the client loads them in one separate chunk. */
export const LAZY_ISLAND_VIEWS: {readonly [K in LazyIslandKind]: IslandRender<K>} = {
  "mcp-tools": choices => <McpTools choices={choices}/>,
  "usage-comparison": control => <UsageComparison control={control}/>,
  "request-filters": control => <RequestFiltersView control={control}/>,
  "setup-workbench": control => <SetupWorkbenchView control={control}/>,
  "subscription-allowance": control => <SubscriptionAllowanceView control={control}/>
};
