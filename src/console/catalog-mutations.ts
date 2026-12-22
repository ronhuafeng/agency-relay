import type { Actor } from "../auth/actor";
import type { ConsolePrincipal } from "../auth/principal";
import { isCapabilitySource } from "../auth/credential-policy";
import { readConnectionTest } from "../catalog/records";
import { type JsonObject, requireConfirmation } from "../control/input";
import { egressProxyReady } from "../egress/fetch";
import { effectiveEgress, POLICY_BOUND_MS, policySnapshot } from "../egress/settings";
import { HttpError } from "../errors";
import { executionPlanById } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import type { AppDependencies } from "../types";
import { probeConnections, verification } from "../verification/service";
import { CONNECTION_TEST_PLAN } from "./catalog-data";
import { consoleUnknownOutcome } from "./dashboard";
import type { DashboardMutationFlash } from "./dashboard-data";
import { consoleReturnTarget } from "./return-target";
import { consoleError } from "./ui/messages";
import { adminHref } from "./ui/href";

/**
 * The catalog page's native forms: a connection test, an egress test and an egress switch. Each
 * goes through the verification service the probes and egress settings already own, so the
 * page adds no second authority; the result page is the catalog the form was submitted from.
 */

export type CatalogAction = "connection-test" | "egress-test" | "egress";
export const CATALOG_ACTION = /^\/admin\/ui\/catalog\/(connection-test|egress-test|egress)$/;

const refused = () => new HttpError(403, "Verification unavailable", "authentication_error", "verification_forbidden");
const text = (body: JsonObject, field: string) => typeof body[field] === "string" ? body[field] as string : "";

/** Only a catalog location the console wrote; anything else returns to the default catalog. */
function catalogReturn(value: string): string {
  const target = value ? consoleReturnTarget(value) : null;
  return target && new URL(target, "https://console.invalid").searchParams.get("view") === "catalog" ? target : adminHref("catalog");
}

function upstreamOf(body: JsonObject): UpstreamId {
  const id = text(body, "upstream");
  if (!Object.hasOwn(UPSTREAMS, id)) throw refused();
  return id as UpstreamId;
}

export async function catalogMutation(request: Request, env: Env, deps: AppDependencies, admin: Actor, action: CatalogAction, body: JsonObject):
  Promise<{ flash: DashboardMutationFlash; status: number } | Response> {
  const return_url = catalogReturn(text(body, "return"));
  if (!admin.userId) throw refused();
  const principal: ConsolePrincipal = { id: admin.userId, email: admin.email ?? "", role: "admin", status: "active", sessionEpoch: admin.sessionEpoch ?? 0 };
  try {
    let message: string;
    if (action === "connection-test") {
      const credential = text(body, "credential");
      const colon = credential.indexOf(":");
      const surface = text(body, "surface");
      const plan = Object.hasOwn(CONNECTION_TEST_PLAN, surface) ? executionPlanById(CONNECTION_TEST_PLAN[surface as keyof typeof CONNECTION_TEST_PLAN]) : undefined;
      const id = credential.slice(colon + 1);
      if (colon <= 0 || !isCapabilitySource(credential.slice(0, colon)) || !plan) throw refused();
      // The test reads through the administrator's own key bound to this connection, at its current generation.
      const choice = (await probeConnections(env, principal, deps.now())).find(row => row.connection === id && row.grant === plan.surfaceGrant);
      if (!choice) throw refused();
      const policy = await policySnapshot(env.DB, true);
      await verification(request, env, principal, deps, {
        action: "L2", upstream: plan.upstream.id, egress: effectiveEgress(policy, UPSTREAMS[plan.upstream.id].origin, false),
        operation: plan.id, connection: id, generation: choice.generation, confirm: true
      });
      const test = await readConnectionTest(env, id);
      message = test?.outcome === "success" ? "连接测试通过。" : "连接测试已完成，没有通过。";
    } else if (action === "egress-test") {
      const upstream = upstreamOf(body);
      const egresses: UpstreamEgress[] = egressProxyReady(env) ? ["proxy", "direct"] : ["direct"];
      await Promise.all(egresses.map(egress => verification(request, env, principal, deps, { action: "L1", upstream, egress, confirm: true })));
      message = `${UPSTREAMS[upstream].label} 的出口测试已完成。`;
    } else {
      requireConfirmation(body, "Egress");
      const upstream = upstreamOf(body);
      const change = text(body, "change"), egress = text(body, "egress"), seq = Number(text(body, "seq"));
      if (change !== "switch" && change !== "restore" || !Number.isSafeInteger(seq)) throw refused();
      await verification(request, env, principal, deps, { action: change, upstream, egress, seq, confirm: true });
      message = `${UPSTREAMS[upstream].label} 的出口已保存，${POLICY_BOUND_MS / 1000} 秒内对所有 HTTP 请求生效。`;
    }
    return { flash: { kind: "catalog_changed", return_url, message }, status: 200 };
  } catch (error) {
    if (error instanceof HttpError && [400, 403, 409, 429].includes(error.status)) {
      return { flash: { kind: "catalog_error", return_url, ...consoleError(error.code) }, status: error.status };
    }
    return consoleUnknownOutcome(return_url, action === "egress" ? "出口切换的结果尚未确认。请重新打开页面查看当前出口，不要重复提交。" : "测试结果尚未确认。请重新打开页面查看最近的测试记录。");
  }
}
