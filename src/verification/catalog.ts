import { surfaceSource, type CapabilitySource } from "../auth/credential-policy";
import { CATALOG_OPERATIONS, operationOfPlan, type ProbeScenario } from "../catalog/catalog";
import { effectiveEgress, type Policy } from "../egress/settings";
import { executionPlanById, listExecutionPlans, type ExecutionPlan } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";

/**
 * What a test can send: each plan with the probe scenario its catalog operation declares, the egress
 * it leaves through now and the route revision a recorded test is current for. A connection's test
 * is its service's free model-list read.
 */

/** The probe scenario of a plan, as its catalog operation declares it. */
export function scenarioFor(p: ExecutionPlan): ProbeScenario | undefined {
  return operationOfPlan(p.id)?.scenario;
}

const isConnectionTest = (scenario: ProbeScenario | undefined) => scenario === "codex.models" || scenario === "models";

/**
 * Free read-only plans reviewed and left without a probe. Every other plan has a scenario or a
 * reason that follows from its declared facts (credit charge, resource pattern, method); a plan
 * with none of these has no disposition, and the catalog test fails until one is declared.
 */
const UNPROBED_CATALOG = "缺少安全的只读验证场景";
const unprobed: Record<string, string> = {
  "grok.language_models": UNPROBED_CATALOG,
  "grok.image_generation_models": UNPROBED_CATALOG,
  "grok.video_generation_models": UNPROBED_CATALOG,
  "grok.tts_voices": UNPROBED_CATALOG,
  "xai.language_models": UNPROBED_CATALOG,
  "xai.image_generation_models": UNPROBED_CATALOG,
  "xai.video_generation_models": UNPROBED_CATALOG,
  "xai.tts_voices": UNPROBED_CATALOG,
  "xai.custom_voices": UNPROBED_CATALOG,
};
/** Why a plan has no probe; undefined when it has a scenario or no declared disposition. */
export function unprobedReason(p: ExecutionPlan): string | undefined {
  if (scenarioFor(p)) return undefined;
  if (p.creditCharge) return "会消耗额度，需单独授权";
  if (p.pattern) return "需要指定已授权资源";
  if (p.method !== "GET") return "需单独授权或隔离测试资源";
  return unprobed[p.id];
}

export interface TestItem {
  /** The plan id. */
  id: string;
  upstream: UpstreamId;
  egress: UpstreamEgress;
  grant: string;
  /** The route revision a test of this plan records; a test is current only while it matches. */
  revision: string;
  scenario: ProbeScenario | null;
  reason: string | null;
  /** The plan is its service's connection test. */
  connectionTest: boolean;
}

function testItem(policy: Policy, p: ExecutionPlan): TestItem {
  const origin = UPSTREAMS[p.upstream.id].origin;
  const scenario = scenarioFor(p);
  return {
    id: p.id,
    upstream: p.upstream.id,
    egress: effectiveEgress(policy, origin, p.upgrade === "websocket"),
    grant: p.surfaceGrant,
    revision: JSON.stringify([
      1, p.method, p.path, p.upstream, p.surfaceGrant, p.credentialSlot, p.upgrade, p.personalOnly,
      p.upgrade ? 0 : (policy.get(origin)?.seq ?? 0),
    ]),
    scenario: scenario ?? null,
    reason: unprobedReason(p) ?? null,
    connectionTest: isConnectionTest(scenario),
  };
}

export function catalog(policy: Policy): TestItem[] {
  return listExecutionPlans().map((p) => testItem(policy, p));
}

/** The plan a connection test of this service reads; undefined for anything but a catalog service. */
export function connectionTestPlan(surface: string): ExecutionPlan | undefined {
  const operation = CATALOG_OPERATIONS.find((entry) => entry.surface === surface && isConnectionTest(entry.scenario));
  return operation ? executionPlanById(operation.planIds[0]!) : undefined;
}

/** Where a connection test of this provider reads now: each of its services' test plans. */
export function connectionTestTargets(policy: Policy, source: CapabilitySource): TestItem[] {
  return listExecutionPlans()
    .filter((p) => isConnectionTest(scenarioFor(p)) && surfaceSource(p.surfaceGrant) === source)
    .map((p) => testItem(policy, p));
}
