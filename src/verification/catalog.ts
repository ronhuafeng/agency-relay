import { listExecutionPlans, type ExecutionPlan } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import type { Policy } from "../egress/settings";
import { external, references } from "./references";

export const scenarios = new Map([
  ["codex.models", "codex.models"],
  ["codex.voices", "voices"],
  ["grok.models", "models"],
  ["xai.models", "models"],
]);
export function scenarioFor(p: ExecutionPlan) {
  return p.creditCharge === 0 && p.method === "GET" && !p.upgrade && !p.pattern ? scenarios.get(p.id) : undefined;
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
    const egress = p?.upgrade ? "direct" : (setting?.selection ?? UPSTREAMS[upstream].egress);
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
            reason: scenarioFor(p)
              ? null
              : p.creditCharge
                ? "会消耗额度，需单独授权"
                : p.pattern
                  ? "需要指定已授权资源"
                  : p.method !== "GET"
                    ? "需单独授权或隔离测试资源"
                    : "缺少安全的只读验证场景",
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
