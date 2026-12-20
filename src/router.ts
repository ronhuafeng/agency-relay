/**
 * Thin request entry: hostname → auth → Execution Plan → codex/grok execute or admin.
 * Admin, Codex execution and Grok execution live in separate modules (no plugin registry).
 */
import { receiptCutoff } from "./usage/admission-receipts";
import { monthlyPeriodStart, pruneCreditHistory } from "./auth/credits";
import { authenticateEndUser } from "./auth/authenticate";
import { cleanupRequestAudit, requestAuditRetentionDays } from "./usage/queries";
import { cleanupVideoJobs } from "./grok/media-store";
import { errorResponse, jsonResponse, routeNotFound } from "./errors";
import { adoptIdentityVersions, IDENTITY_VERSION_CRON } from "./plans/identity-version";
import { executeCodexPlan } from "./codex/execute";
import { executeGrokPlan } from "./grok/execute";
import { canonicalIngressRequest } from "./plans/plan-paths";
import {
  matchExecutionPlan,
  planPathMatches,
  plansForHostname
} from "./plans/execution-plans";
import { hasReservedCredentialQuery, planPolicyRejection } from "./proxy/protocol";
import { isAdminSurface, routeAdmin } from "./control/http";
import { egressFetch } from "./egress/fetch";
import type { AppDependencies, RequestContext } from "./types";
import { runtimeAuthorizationResponse } from "./runtime/authorization";
import {relayRuntimeRequest} from "./runtime/relay";

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies = defaultDependencies()
): Promise<Response> {
  const clientRequestId = request.headers.get("X-Client-Request-Id") || undefined;
  const requestContext: RequestContext = {
    requestId: clientRequestId ?? crypto.randomUUID(),
    clientRequestId,
    startedAt: deps.now().getTime()
  };
  // Everything below fetches the real upstream URL; the egress policy applies beneath it.
  deps = { ...deps, fetch: egressFetch(env, deps.fetch, {context:requestContext}) };

  try {
    request = canonicalIngressRequest(request);
    const url = new URL(request.url);

    if (url.pathname === "/healthz" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "agency-relay", kind: "liveness" });
    }

    const hostPlans = plansForHostname(url.hostname);
    // The exact plan is known before authentication, so local denials stay in its ingress cohort.
    const plan = hostPlans ? matchExecutionPlan(request, hostPlans) : null;
    if (plan) {
      requestContext.traceId = crypto.randomUUID();
      requestContext.planId = plan.id;
      console.log(JSON.stringify({
        event: "plan_ingress",
        transport_trace_id: requestContext.traceId,
        plan_id: plan.id,
        ingress_at_ms: requestContext.startedAt
      }));
    }
    if (!hostPlans) {
      // Runtime never shares a host with an Execution Plan; its routes are tried before the console's.
      const runtime = await runtimeAuthorizationResponse(request, env)
        ?? await relayRuntimeRequest(request, env, ctx, deps);
      if (runtime) return runtime;
    }

    if (isAdminSurface(request, url, env)) {
      return await routeAdmin(request, env, url, deps, requestContext);
    }

    // Unknown hosts fail before authentication; a plan host authenticates, then matches one exact plan.
    if (!hostPlans) {
      throw routeNotFound();
    }
    // Every plan on a host requires that host's one surface grant.
    const auth = await authenticateEndUser(request, env, ctx, {
      requiredSurfaceGrant: hostPlans[0]!.surfaceGrant
    }, deps.now());
    requestContext.authCompletedAt = deps.now().getTime();

    if (!plan) {
      const pathPlans = hostPlans.filter((candidate) => planPathMatches(candidate, url.pathname));
      const pathKnown = pathPlans.length > 0;
      return await planPolicyRejection(
        request,
        auth,
        null,
        pathKnown ? "method_not_allowed" : "path_not_allowed",
        pathKnown ? 405 : 404,
        pathKnown ? [...new Set(pathPlans.map((candidate) => candidate.method))].join(", ") : undefined
      );
    }

    // Reserved credential query names are rejected on every surface after auth+grant.
    if (hasReservedCredentialQuery(url)) {
      const response = await planPolicyRejection(
        request,
        auth,
        plan.id,
        "query_credential_not_allowed",
        400
      );
      return recordLocalRejection(requestContext, response);
    }

    if (plan.protocol === "openai/codex") {
      return await executeCodexPlan(request, env, ctx, deps, requestContext, auth, plan);
    }

    return await executeGrokPlan(request, env, ctx, deps, requestContext, auth, plan);
  } catch (error) {
    return recordLocalRejection(requestContext, errorResponse(error, requestContext.requestId));
  }
}

/** An error generated before the upstream fetch for a request that matched a plan at ingress. */
function recordLocalRejection(context: RequestContext, response: Response): Response {
  if (context.traceId && !context.dispatched && response.status >= 400) {
    console.log(JSON.stringify({
      event: "plan_local_rejection",
      transport_trace_id: context.traceId,
      plan_id: context.planId ?? null,
      ingress_at_ms: context.startedAt,
      http_status: response.status
    }));
  }
  return response;
}

export function handleScheduled(
  controller: ScheduledController,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies = defaultDependencies()
): void {
  if (controller.cron === IDENTITY_VERSION_CRON) {
    const adoption = adoptIdentityVersions(env, deps.fetch)
      .then((result) => {
        console.log(JSON.stringify({
          trigger: "scheduled_identity_version",
          cron: controller.cron,
          scheduled_time: new Date(controller.scheduledTime).toISOString(),
          ...result
        }));
      })
      .catch(() => {
        console.error(JSON.stringify({
          trigger: "scheduled_identity_version_failed",
          cron: controller.cron
        }));
      });
    ctx.waitUntil(adoption);
    return;
  }
  const cleanup = runRetentionCleanup(env, deps)
    .then((result) => {
      console.log(JSON.stringify({
        trigger: "scheduled_retention_cleanup",
        cron: controller.cron,
        scheduled_time: new Date(controller.scheduledTime).toISOString(),
        request_audit_deleted: result.request_audit_deleted,
        video_jobs_deleted: result.video_jobs_deleted,
        credit_admissions_deleted: result.credit_admissions_deleted,
        credit_usage_deleted: result.credit_usage_deleted,
        retention_days: result.retention_days,
        cutoff: result.cutoff
      }));
    })
    .catch(() => {
      console.error(JSON.stringify({
        trigger: "scheduled_retention_cleanup_failed",
        cron: controller.cron
      }));
    });
  ctx.waitUntil(cleanup);
}

function defaultDependencies(): AppDependencies {
  return {
    // Bind via wrapper: method-style deps.fetch(...) must not rely on
    // fetching through a detached global fetch reference.
    fetch: (input, init) => globalThis.fetch(input, init),
    now: () => new Date()
  };
}

async function runRetentionCleanup(
  env: Env,
  deps: AppDependencies
): Promise<{
  request_audit_deleted: number;
  video_jobs_deleted: number;
  credit_admissions_deleted: number;
  credit_usage_deleted: number;
  retention_days: number;
  cutoff: string;
}> {
  const retentionDays = requestAuditRetentionDays(env.REQUEST_AUDIT_RETENTION_DAYS);
  const now = deps.now();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const receipts = receiptCutoff(now);
  // An admission is read for the current credit period, a retained request's detail and
  // the key receipt window; anything older than all three has no reader.
  const creditCutoff = [cutoff, receipts, `${monthlyPeriodStart(now)}T00:00:00.000Z`].sort()[0]!;
  const [requestAuditDeleted, videoJobsDeleted, , credit] = await Promise.all([
    cleanupRequestAudit(env, cutoff),
    cleanupVideoJobs(env, cutoff),
    env.DB.prepare("DELETE FROM credit_admission_lookups WHERE admitted_at < ?").bind(receipts).run(),
    pruneCreditHistory(env, creditCutoff, now)
  ]);
  return {
    request_audit_deleted: requestAuditDeleted,
    video_jobs_deleted: videoJobsDeleted,
    credit_admissions_deleted: credit.admissions,
    credit_usage_deleted: credit.usage,
    retention_days: retentionDays,
    cutoff
  };
}

