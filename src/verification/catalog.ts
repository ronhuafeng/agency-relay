import { listExecutionPlans, type ExecutionPlan } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import { effectiveEgress, type Policy } from "../egress/settings";
import { external, references } from "./references";

const scenarios = new Map([
  ["codex.models", "codex.models"],
  ["codex.voices", "voices"],
  ["grok.models", "models"],
  ["xai.models", "models"],
]);
export function scenarioFor(p: ExecutionPlan) {
  return p.creditCharge === 0 && p.method === "GET" && !p.upgrade && !p.pattern ? scenarios.get(p.id) : undefined;
}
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
const methods: Record<string, string[]> = {
  "codex.personal_mcp_post": ["initialize", "tools/list", "tools/call"],
  "codex.personal_mcp_get": ["events"],
  "codex.personal_mcp_delete": ["terminate"],
};
export function catalog(policy: Policy, plans: readonly ExecutionPlan[] = listExecutionPlans()) {
  const byId = new Map(plans.map((p) => [p.id, p]));
  const entries = references.flatMap(([id, label, source, ref]) => {
    const p = byId.get(id);
    const upstream = p?.upstream.id ?? (source as UpstreamId);
    const origin = UPSTREAMS[upstream].origin;
    const setting = policy.get(origin);
    const egress = effectiveEgress(policy, origin, p?.upgrade === "websocket");
    return (methods[id] ?? [""]).map((method) => ({
      id: method ? id + "#" + method : id,
      label,
      upstream,
      ref: ref + " " + method,
      egress,
      route: p
        ? {
            path: p.path,
            aliases: p.aliases ?? [],
            grant: p.surfaceGrant,
            personal: !!p.personalOnly,
            revision: JSON.stringify([
              1,
              p.method,
              p.path,
              p.upstream,
              p.surfaceGrant,
              p.credentialSlot,
              p.upgrade,
              p.personalOnly,
              p.upgrade ? 0 : (setting?.seq ?? 0),
            ]),
            scenario: scenarioFor(p),
            reason: unprobedReason(p) ?? null,
          }
        : null,
    }));
  });
  return [
    ...entries,
    ...external.map(([label, ref]) => ({
      id: label + " " + ref,
      label,
      ref,
      upstream: null,
      egress: null,
      route: null,
    })),
  ];
}
