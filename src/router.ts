/**
 * Thin request entry: hostname → auth → Execution Plan → codex/grok execute or admin.
 * Admin, Codex execution and Grok execution live in separate modules (no plugin registry).
 */
import { receiptCutoff } from "./usage/admission-receipts";
import { authenticateEndUser } from "./auth/authenticate";
import { cleanupRequestAudit, requestAuditRetentionDays } from "./usage/queries";
import { cleanupVideoJobs } from "./grok/media-store";
import { jsonResponse, routeNotFound } from "./errors";
import { adoptIdentityVersions, IDENTITY_VERSION_CRON } from "./plans/identity-version";
import { executeCodexPlan } from "./codex/execute";
import { executeGrokPlan } from "./grok/execute";
import { canonicalIngressRequest } from "./plans/plan-paths";
import {
  listExecutionPlans,
  matchExecutionPlan,
  planPathMatches,
  plansForHostname
} from "./plans/execution-plans";
import {
  hasReservedCredentialQuery,
  renderPlanError,
  planPolicyRejection
} from "./proxy/protocol";
import { isAdminSurface, routeAdmin } from "./control/http";
import { egressFetch } from "./egress/fetch";
import type { AppDependencies, ExecutionDependencies, RequestContext } from "./types";
import { runtimeAuthorizationResponse } from "./runtime/authorization";
import {relayRuntimeRequest} from "./runtime/relay";

const codexResponsesPlan = listExecutionPlans().find((plan) => plan.id === "codex.responses");

export async function handleRequest(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: ExecutionDependencies = defaultDependencies()
): Promise<Response> {
  const clientRequestId = request.headers.get("X-Client-Request-Id") || undefined;
  const requestContext: RequestContext = {
    requestId: clientRequestId ?? crypto.randomUUID(),
    clientRequestId,
    startedAt: deps.now().getTime()
  };
  // Everything below fetches the real upstream URL; the egress policy applies beneath it.
  deps = { ...deps, fetch: egressFetch(env, deps.fetch) };

  try {
    request = canonicalIngressRequest(request);
    const url = new URL(request.url);

    if (codexResponsesPlan && url.hostname === codexResponsesPlan.hostname
      && request.method === codexResponsesPlan.method && planPathMatches(codexResponsesPlan, url.pathname)) {
      const traceId = crypto.randomUUID();
      requestContext.codexResponsesTraceId = traceId;
      console.log(JSON.stringify({
        event: "codex_responses_ingress",
        transport_trace_id: traceId,
        ingress_at_ms: requestContext.startedAt
      }));
    }

    if (url.pathname === "/healthz" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "agency-relay", kind: "liveness" });
    }

    const hostPlans = plansForHostname(url.hostname);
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
    const surfaceProbe = hostPlans[0]!;
    const auth = await authenticateEndUser(request, env, ctx, {
      requiredSurfaceGrant: surfaceProbe.surfaceGrant
    }, deps.now());
    requestContext.authCompletedAt = deps.now().getTime();

    const plan = matchExecutionPlan(request, hostPlans);
    if (!plan) {
      const pathPlans = hostPlans.filter((candidate) => planPathMatches(candidate, url.pathname));
      const pathKnown = pathPlans.length > 0;
      const response = await planPolicyRejection(
        request,
        auth,
        { id: surfaceProbe.id },
        pathKnown ? "method_not_allowed" : "path_not_allowed",
        pathKnown ? 405 : 404,
        pathKnown ? [...new Set(pathPlans.map((candidate) => candidate.method))].join(", ") : undefined
      );
      return recordLocalResponsesRejection(requestContext, response);
    }

    // Reserved credential query names are rejected on every surface after auth+grant.
    if (hasReservedCredentialQuery(url)) {
      const response = await planPolicyRejection(
        request,
        auth,
        { id: plan.id },
        "query_credential_not_allowed",
        400
      );
      return recordLocalResponsesRejection(requestContext, response);
    }

    if (plan.protocol === "openai/codex") {
      return await executeCodexPlan(request, env, ctx, deps, requestContext, auth, plan);
    }

    return await executeGrokPlan(request, env, ctx, deps, requestContext, auth, plan);
  } catch (error) {
    return recordLocalResponsesRejection(requestContext, renderPlanError(error, requestContext.requestId));
  }
}

function recordLocalResponsesRejection(context: RequestContext, response: Response): Response {
  if (context.codexResponsesTraceId && !context.codexResponsesDispatched && response.status >= 400) {
    console.log(JSON.stringify({
      event: "codex_responses_local_rejection",
      transport_trace_id: context.codexResponsesTraceId,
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

function defaultDependencies(): ExecutionDependencies {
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
  retention_days: number;
  cutoff: string;
}> {
  const retentionDays = requestAuditRetentionDays(env.REQUEST_AUDIT_RETENTION_DAYS);
  const now = deps.now();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const [requestAuditDeleted, videoJobsDeleted] = await Promise.all([
    cleanupRequestAudit(env, cutoff),
    cleanupVideoJobs(env, cutoff),
    env.DB.prepare("DELETE FROM credit_admission_lookups WHERE admitted_at < ?").bind(receiptCutoff(now)).run()
  ]);
  return {
    request_audit_deleted: requestAuditDeleted,
    video_jobs_deleted: videoJobsDeleted,
    retention_days: retentionDays,
    cutoff
  };
}

