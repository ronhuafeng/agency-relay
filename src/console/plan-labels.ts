import { executionPlanById, surfaceOf, type ExecutionPlan } from "../plans/execution-plans";
import { PRODUCT_ACCESS, type ProductAccessId } from "./client-setup";

interface PlanLabels {
  /** The client surface of the plan. */
  profile: ProductAccessId;
  clientLabel: (typeof PRODUCT_ACCESS)[ProductAccessId]["label"];
}

/** Every recorded plan id is a catalog plan. */
function catalogPlan(planId: string): ExecutionPlan {
  const plan = executionPlanById(planId);
  if (!plan) throw new Error(`Plan ${planId} is not in the catalog`);
  return plan;
}

/** Operator-facing labels of a recorded plan id. */
export function planLabels(planId: string): PlanLabels {
  const plan = catalogPlan(planId);
  const surface = surfaceOf(plan.surfaceGrant);
  const clientLabel = PRODUCT_ACCESS[surface].label;
  return { profile: surface, clientLabel };
}

/**
 * What a retained ok outcome of a plan shows: a plan that settles at the response headers records
 * HTTP acceptance, one that settles at the body end records a body relayed to its end. Neither
 * asserts client success.
 */
export function planOkEvidence(planId: string): "http_acceptance" | "recorded_result" {
  return catalogPlan(planId).terminalAt === "headers" ? "http_acceptance" : "recorded_result";
}
