import { planCostBasis } from "../plans/execution-plans";
import type { UsageSummaryTotals, MediaUsageSummaryTotals } from "../usage/types";

/** The one name of each cost basis wherever Usage shows an amount. */
export const COST_LABELS = { api_equivalent: "API 费率折算", provider_reported: "上游计量金额" } as const;

/** Keep reported amounts and API valuation distinct in all Usage views. */
export function usageCost(plan: string, row: UsageSummaryTotals | MediaUsageSummaryTotals) {
  switch (planCostBasis(plan)) {
    case "openai_standard":
      return "api_equivalent_usd_ticks" in row ? {
        basis: "api_equivalent" as const, label: COST_LABELS.api_equivalent, ticks: row.api_equivalent_usd_ticks,
        measurements: row.api_equivalent_measurements,
        help: "OpenAI Standard · 仅令牌；不是订阅实付金额。缺少计价字段的请求未计入。"
      } : null;
    case "provider_reported":
      return { basis: "provider_reported" as const, label: COST_LABELS.provider_reported, ticks: row.provider_cost_usd_ticks,
        measurements: row.cost_measurements,
        help: "上游返回的暂定美元金额；含已计量的工具费用，不是结算账单。" };
    case "none": return null;
  }
}
