import { executionPlanById, profileForSurfaceGrant, type UsageObserver } from "../plans/execution-plans";
import { PRODUCT_ACCESS, type ProductAccessId } from "./client-setup";

export interface PlanLabels {
  /** The client surface of a catalog plan; null for an id outside the catalog. */
  profile: ProductAccessId | null;
  clientLabel: (typeof PRODUCT_ACCESS)[ProductAccessId]["label"] | "Client";
  usageLabel: string;
}

const USAGE_KIND: Readonly<Record<UsageObserver, string | null>> = { responses: "响应", image: "图像", video: "视频", none: null };

/** Operator-facing labels of a recorded plan id. An id outside the catalog is shown as itself and never inferred. */
export function planLabels(planId: string): PlanLabels {
  const plan = executionPlanById(planId);
  const profile = plan && profileForSurfaceGrant(plan.surfaceGrant);
  if (!plan || !profile) return { profile: null, clientLabel: "Client", usageLabel: planId };
  const clientLabel = PRODUCT_ACCESS[profile.id].label;
  const kind = profile.id === "codex" ? null : USAGE_KIND[plan.usageObserver];
  return { profile: profile.id, clientLabel, usageLabel: kind ? `${profile.id === "xai" ? "xAI" : clientLabel} ${kind}` : clientLabel };
}

/**
 * What a retained ok outcome of a plan shows: a plan that settles at the response headers records
 * HTTP acceptance, one that settles at the body end records a body relayed to its end. Neither
 * asserts client success.
 */
export function planOkEvidence(planId: string): "http_acceptance" | "recorded_result" {
  return executionPlanById(planId)?.terminalAt === "headers" ? "http_acceptance" : "recorded_result";
}
