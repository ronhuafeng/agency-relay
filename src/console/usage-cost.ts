import { planCostBasis } from "../plans/execution-plans";
import type { UsageSummaryTotals, MediaUsageSummaryTotals } from "../usage/types";

/** What an amount is: tokens valued at the API rate, or the amount the provider metered. The two are never added. */
export type CostBasis = "api_equivalent" | "provider_reported";
interface UsageCost { readonly basis: CostBasis; readonly ticks: number; readonly measurements: number }

/** The one amount a usage row has under its plan's basis; null when the plan has none. */
export function usageCost(plan: string, row: UsageSummaryTotals | MediaUsageSummaryTotals): UsageCost | null {
  switch (planCostBasis(plan)) {
    case "openai_standard":
      return "api_equivalent_usd_ticks" in row
        ? { basis: "api_equivalent", ticks: row.api_equivalent_usd_ticks, measurements: row.api_equivalent_measurements } : null;
    case "provider_reported":
      return { basis: "provider_reported", ticks: row.provider_cost_usd_ticks, measurements: row.cost_measurements };
    case "none": return null;
  }
}
