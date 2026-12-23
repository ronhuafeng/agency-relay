/**
 * Thin request entry: hostname → auth → Execution Plan → codex/grok execute, the operator API or the console.
 * The operator API, the console, Codex execution and Grok execution live in separate modules (no plugin registry).
 */
import { monthlyPeriodStart, pruneCreditAdmissions, pruneCreditUsage } from "./auth/credits";
import { authenticateEndUser } from "./auth/authenticate";
import { recordDenial } from "./usage/denials";
import { cleanupRequestAudit, REQUEST_RETENTION_DAYS } from "./usage/queries";
import { cleanupVideoJobs } from "./grok/media-store";
import { d1ChangeCount } from "./records";
import { HttpError, errorResponse, jsonResponse, normalizeError, routeNotFound } from "./errors";
import { adoptIdentityVersions, IDENTITY_VERSION_CRON } from "./proxy/identity-version";
import { executeCodexPlan } from "./codex/execute";
import { executeGrokPlan } from "./grok/execute";
import { canonicalIngressRequest } from "./plans/plan-paths";
import {
  CODEX_API_HOSTNAME,
  matchExecutionPlan,
  planPathMatches,
  plansForHostname
} from "./plans/execution-plans";
import { hasReservedCredentialQuery, planPolicyRejection } from "./proxy/protocol";
import { routeOperatorApi } from "./control/http";
import { routeConsole } from "./console/http";
import { isConsoleNavigation, isDashboardRoute } from "./console/request";
import { consoleFailure } from "./console/dashboard";
import { isConsoleOrigin } from "./console/browser-write";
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
  // A body is read once: a refused native form names its page in this copy.
  const form = request.method === "POST" && isConsoleNavigation(request, env) && isConsoleOrigin(request, env, new URL(request.url)) ? request.clone() : null;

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

    // The operator API host admits only ADMIN_SECRET; the console host only a session.
    if (url.hostname === CODEX_API_HOSTNAME && url.pathname.startsWith("/admin/")) {
      return await routeOperatorApi(request, env, url, deps, requestContext);
    }
    if (isDashboardRoute(request, url, env)) {
      return await routeConsole(request, env, url, deps, requestContext);
    }

    // Unknown hosts fail before authentication; a plan host authenticates, then matches one exact plan.
    if (!hostPlans) {
      throw routeNotFound();
    }
    // Every plan on a host requires that host's one surface grant.
    const surfaceGrant = hostPlans[0]!.surfaceGrant;
    const auth = await authenticateEndUser(request, env, ctx, {
      requiredSurfaceGrant: surfaceGrant,
      onIdentified: key => { requestContext.identified = { ...key, surfaceGrant }; }
    }, deps.now());
    requestContext.authCompletedAt = deps.now().getTime();

    if (!plan) {
      const pathPlans = hostPlans.filter((candidate) => planPathMatches(candidate, url.pathname));
      return await planPolicyRejection(request, requestContext, auth, null, pathPlans.length ? "method_not_allowed" : "path_not_allowed",
        [...new Set(pathPlans.map((candidate) => candidate.method))].join(", "));
    }

    // Reserved credential query names are rejected on every surface after auth+grant.
    if (hasReservedCredentialQuery(url)) {
      return await planPolicyRejection(request, requestContext, auth, plan.id, "query_credential_not_allowed");
    }

    if (plan.executor === "codex") {
      return await executeCodexPlan(request, env, ctx, deps, requestContext, auth, plan);
    }

    return await executeGrokPlan(request, env, ctx, deps, requestContext, auth, plan);
  } catch (thrown) {
    // A plan request's unread body is released, and a failure after its client left is the client's abort.
    let error = thrown;
    if (requestContext.planId) {
      void request.body?.cancel().catch(() => undefined);
      if (request.signal.aborted && !(error instanceof HttpError)) {
        error = new HttpError(499, "Client aborted request", "invalid_request_error", "client_request_aborted");
      }
    }
    const response = isConsoleNavigation(request, env)
      ? await consoleFailure(request, normalizeError(error), requestContext.requestId, form)
      : errorResponse(error, requestContext.requestId);
    if (response.status >= 400) recordDenial(env, ctx, requestContext, error instanceof HttpError && error.code ? error.code : "server_error", deps.now(), deps.sleep);
    return recordLocalRejection(requestContext, response);
  } finally {
    void form?.body?.cancel().catch(() => undefined);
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
      .then((channels) => {
        const failed = Object.values(channels).some((channel) => channel.result === "read_failed");
        (failed ? console.error : console.log)(JSON.stringify({
          trigger: failed ? "scheduled_identity_version_failed" : "scheduled_identity_version",
          cron: controller.cron,
          scheduled_time: new Date(controller.scheduledTime).toISOString(),
          channels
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
      const failed = Object.values(result.steps).some((step) => "error" in step);
      (failed ? console.error : console.log)(JSON.stringify({
        trigger: failed ? "scheduled_retention_cleanup_failed" : "scheduled_retention_cleanup",
        cron: controller.cron,
        scheduled_time: new Date(controller.scheduledTime).toISOString(),
        ...result
      }));
    })
    .catch((error: unknown) => {
      console.error(JSON.stringify({
        trigger: "scheduled_retention_cleanup_failed",
        cron: controller.cron,
        error: cleanupError(error)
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

type CleanupStep = { deleted: number } | { error: string };

/** The error's kind and message only: D1 messages carry no bound values. */
function cleanupError(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 300);
}

/** One step's outcome; a failed step never stops the steps after it. */
async function cleanupStep(run: () => Promise<number>): Promise<CleanupStep> {
  try {
    return { deleted: await run() };
  } catch (error) {
    return { error: cleanupError(error) };
  }
}

async function runRetentionCleanup(
  env: Env,
  deps: AppDependencies
): Promise<{ retention_days: number; cutoff: string; credit_cutoff: string; steps: Record<string, CleanupStep> }> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - REQUEST_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  // An admission is read for the current credit period and a retained request's detail;
  // anything older than both has no reader.
  const creditCutoff = [cutoff, `${monthlyPeriodStart(now)}T00:00:00.000Z`].sort()[0]!;
  // Sequential: the steps share one database, and each reports its own result.
  const steps: Record<string, CleanupStep> = {
    request_audit: await cleanupStep(() => cleanupRequestAudit(env, cutoff)),
    // Denial counts and probes are request-level evidence: they share the request window.
    admission_denials: await cleanupStep(async () => d1ChangeCount(
      await env.DB.prepare("DELETE FROM admission_denials WHERE last_at < ?").bind(cutoff).run())),
    probes: await cleanupStep(async () => d1ChangeCount(
      await env.DB.prepare("DELETE FROM probes WHERE started < ?").bind(cutoff).run())),
    video_jobs: await cleanupStep(() => cleanupVideoJobs(env, cutoff)),
    credit_usage: await cleanupStep(() => pruneCreditUsage(env, now)),
    credit_admissions: await cleanupStep(() => pruneCreditAdmissions(env, creditCutoff, now))
  };
  return { retention_days: REQUEST_RETENTION_DAYS, cutoff, credit_cutoff: creditCutoff, steps };
}

