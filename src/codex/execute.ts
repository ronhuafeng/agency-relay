/**
 * Codex (openai/codex) Execution Plan handlers.
 */
import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json";
import {
  forwardCodexChatGptBackend,
  forwardModels,
  forwardResponses,
  type CodexChatGptBackendPath,
  type CodexProviderTerminalOutcome
} from "./adapter";
import { routeNotFound } from "../errors";
import { preparePersonalCodexRequest, forwardPersonalCodex, type PersonalCodexRequest } from "./personal-transport";
import { publicExecutionPlanPath, type ExecutionPlan } from "../plans/execution-plans";
import { admitProviderAttempt, type AdmittedProviderAttempt } from "../auth/provider-attempt";
import type { AuthenticatedUser } from "../auth/types";
import type { CodexTransportObservation } from "./types";
import type { ExecutionDependencies, RequestContext } from "../types";
import { requireFallbackIdentityVersion } from "../plans/identity-version";

const CODEX_SESSION_ID_HEADER = "session-id";
const CODEX_THREAD_ID_HEADER = "thread-id";

function rememberCodexCaller(requestContext: RequestContext, request: Request, auth: AuthenticatedUser): void {
  requestContext.userId = auth.user.id;
  requestContext.apiKeyId = auth.apiKey.id;
  requestContext.sessionId = request.headers.get(CODEX_SESSION_ID_HEADER) ?? undefined;
  requestContext.threadId = request.headers.get(CODEX_THREAD_ID_HEADER) ?? undefined;
}

function codexFreshToken(attempt: AdmittedProviderAttempt) {
  return {
    access_token: attempt.credential.accessToken,
    ...(attempt.credential.accountId ? { account_id: attempt.credential.accountId } : {})
  };
}

export async function executeCodexPlan(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: ExecutionDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan
): Promise<Response> {
  const backendPath = chatGptBackendEgressPath(plan.id);
  if (plan.id !== "codex.models" && plan.id !== "codex.responses" && !backendPath) throw routeNotFound();
  if (plan.id !== "codex.models") rememberCodexCaller(requestContext, request, auth);
  let fallbackIdentityVersion: string | null = null;
  let personalRequest: PersonalCodexRequest | undefined;
  const attempt = await admitProviderAttempt({
    env, ctx, now: deps.now, requestContext, auth, plan, signal: request.signal,
    beforeCredential: async (personalPlan) => {
      if (personalPlan) {
        personalRequest = preparePersonalCodexRequest(request, plan.id);
      } else {
        fallbackIdentityVersion = await requireFallbackIdentityVersion(env, plan.upstreamClientIdentity, request);
      }
    }
  });
  if (attempt.credential.personalPlan) {
    if (!personalRequest) throw new Error("Missing personal Codex request preflight");
    return forwardPersonalCodex(personalRequest, attempt, deps, ctx);
  }
  const freshToken = codexFreshToken(attempt);
  const identity = { upstreamClientIdentity: plan.upstreamClientIdentity, fallbackIdentityVersion };
  if (plan.id === "codex.models") {
    return forwardModels(request, env, freshToken, {
      ...identity, onTerminal: (outcome) => completeCodexProviderAttempt(attempt, outcome)
    });
  }
  const route = publicExecutionPlanPath(plan);
  if (backendPath) {
    return forwardCodexChatGptBackend(request, env, deps, requestContext, freshToken, backendPath, request.body, {
      ...identity, onTerminal: (outcome) => settleCodexTerminal(ctx, deps, requestContext, auth, attempt, route, outcome)
    });
  }
  return forwardResponses(request, env, deps, requestContext, freshToken, request.body, {
    ...identity,
    onTerminal: (outcome) => settleCodexTerminal(ctx, deps, requestContext, auth, attempt, route, outcome, {
      errorCode: outcome.errorCode ?? undefined,
      observation: outcome.observation
    }),
    waitUntil: (promise) => ctx.waitUntil(promise)
  });
}

const CHATGPT_BACKEND_EGRESS = {
  "codex.audio_transcriptions": "/transcribe",
  "codex.realtime_calls": "/realtime/calls",
  "codex.live": "/live"
} as const satisfies Record<string, CodexChatGptBackendPath>;

function chatGptBackendEgressPath(planId: string): CodexChatGptBackendPath | null {
  return CHATGPT_BACKEND_EGRESS[planId as keyof typeof CHATGPT_BACKEND_EGRESS] ?? null;
}

function settleCodexTerminal(
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: ExecutionDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  attempt: AdmittedProviderAttempt,
  route: string,
  outcome: CodexProviderTerminalOutcome,
  detail: { errorCode?: string; observation?: CodexTransportObservation } = {}
): void {
  if (!outcome.attempted) return;
  const completion = completeCodexProviderAttempt(attempt, outcome);
  ctx.waitUntil(completion.then((result) => {
    logOutcome(
      deps,
      requestContext,
      auth,
      attempt.credential.physicalAccountId,
      outcome.requestStatus,
      outcome.upstreamStatus,
      route,
      detail.errorCode,
      detail.observation,
      result.accountingCommitted ? undefined : "request_accounting_failed"
    );
  }));
}

function completeCodexProviderAttempt(
  attempt: AdmittedProviderAttempt,
  outcome: CodexProviderTerminalOutcome
) {
  return attempt.complete({
    requestStatus: outcome.requestStatus,
    providerResult: outcome.providerResult,
    upstreamStatus: outcome.upstreamStatus,
    errorCode: outcome.errorCode,
    usage: outcome.usage
  });
}

function logOutcome(
  deps: ExecutionDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  canonicalCodexAuthId: string | null,
  status: "ok" | "error",
  upstreamStatus: number | null,
  route: string,
  errorCode?: string,
  observation?: CodexTransportObservation,
  accountingErrorCode?: "request_accounting_failed"
): void {
  const latencyMs = deps.now().getTime() - requestContext.startedAt;
  const observationStatus = accountingErrorCode
    ? "error"
    : observation?.observation_status ?? "skipped";
  const observationErrorCode = accountingErrorCode
    ?? observation?.observation_error_code
    ?? null;
  const observationStage = accountingErrorCode
    ? "request_accounting"
    : observation?.observation_stage ?? "upstream_fetch";
  const contentEncoding = observation?.content_encoding ?? null;

  const outcome = {
    event: egressProtocol.transportTrace.events.workerOutcome,
    schema_version: egressProtocol.transportTrace.schemaVersion,
    request_id: requestContext.requestId,
    route,
    user_id: auth.user.id,
    key_id: auth.apiKey.id,
    codex_auth_id: canonicalCodexAuthId,
    status,
    upstream_status: upstreamStatus,
    error_code: errorCode ?? null,
    session_id: requestContext.sessionId ?? null,
    thread_id: requestContext.threadId ?? null,
    latency_ms: latencyMs,
    usage_captured: observation?.usage_captured ?? false,
    ...(observation ?? {}),
    observation_status: observationStatus,
    observation_error_code: observationErrorCode,
    observation_stage: observationStage,
    content_encoding: contentEncoding
  };
  const allowlistedOutcome = Object.fromEntries(
    egressProtocol.transportTrace.eventFields.workerOutcome
      .filter((field) => Object.hasOwn(outcome, field))
      .map((field) => [field, outcome[field as keyof typeof outcome]])
  );
  console.log(JSON.stringify(allowlistedOutcome));
}
