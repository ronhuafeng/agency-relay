/**
 * Codex (openai/codex) Execution Plan handlers.
 */
import { bindCreatedMedia, forwardCodexDirect, requestedResource, requireMediaOwner } from "./media";
import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json";
import {
  forwardCodexChatGptBackend,
  forwardModels,
  forwardResponses,
  type CodexChatGptBackendPath,
  type CodexProviderTerminalOutcome
} from "./adapter";
import { HttpError, routeNotFound } from "../errors";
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

// Workers can expose a zero-length PATCH as a stream. Stop at the first byte.
async function hasPayload(body: Request["body"]): Promise<boolean> {
  if (!body) return false;
  const reader = body.getReader();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return false;
      if (part.value.byteLength) {
        void reader.cancel().catch(() => undefined);
        return true;
      }
    }
  } finally {
    reader.releaseLock();
  }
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
  const fallbackIdentityVersion = await requireFallbackIdentityVersion(
    env,
    plan.upstreamClientIdentity,
    request
  );
  // The plan selects one ChatGPT Credential Slot. The caller key and Surface select its account.
  if (plan.id === "codex.models") {
    const attempt = await admitProviderAttempt({
      env, ctx, now: deps.now, requestContext, auth, plan, signal: request.signal
    });
    return await forwardModels(request, env, codexFreshToken(attempt), {
      upstreamClientIdentity: plan.upstreamClientIdentity,
      fallbackIdentityVersion,
      onTerminal: (outcome) => completeCodexProviderAttempt(attempt, outcome)
    });
  }
  if (plan.id === "codex.responses") {
    return await routeResponses(
      request, env, ctx, deps, requestContext, auth, plan, fallbackIdentityVersion
    );
  }
  const url = new URL(request.url);
  let body = request.body;
  if (plan.id === "codex.set_voice") {
    const params = url.searchParams;
    if (params.size !== 2 || params.get("feature") !== "voice_name" || !params.get("value")?.trim() || await hasPayload(body)) {
      throw new HttpError(400, "Expected only voice_name and its value", "invalid_request_error", "invalid_voice_setting");
    }
    body = null;
  }
  // Pairing and the device socket use an enrollment bearer, never the member OAuth token.
  const requiresServer = plan.id === "codex.remote_socket" || plan.id === "codex.personal_remote_pair"
    || plan.id === "codex.personal_remote_pair_status";
  const serverToken = requiresServer ? request.headers.get("x-agency-remote-token") : null;
  if (requiresServer && (!serverToken || !/^[A-Za-z0-9._~+/-]+=*$/.test(serverToken))) {
    throw new HttpError(400, "A remote control server token is required", "invalid_request_error", "remote_token_required");
  }
  const resource = requestedResource(url, plan.id);
  const direct = plan.id === "codex.cloud_models" || plan.upgrade === "websocket" || plan.id === "codex.audio_speech" || url.pathname.startsWith("/v1/");
  const path = resource?.kind === "file" ? `/files/${resource.id}/uploaded` as const : chatGptBackendEgressPath(plan.id, url.pathname);
  if (!direct && !path) throw routeNotFound();
  rememberCodexCaller(requestContext, request, auth);
  const attempt = await admitProviderAttempt({
    env, ctx, now: deps.now, requestContext, auth, plan, signal: request.signal,
    authorizeResource: resource
      ? account => requireMediaOwner(env, auth, account, resource, deps.now())
      : undefined
  });
  if (direct) return forwardCodexDirect(request, deps, ctx, attempt, plan, serverToken);
  if (path) {
    const token = serverToken ? { access_token: serverToken } : codexFreshToken(attempt);
    const response = await forwardCodexChatGptBackend(request, env, deps, requestContext, token, path, body, {
      upstreamClientIdentity: plan.upstreamClientIdentity,
      fallbackIdentityVersion,
      onTerminal: outcome => settleCodexTerminal(ctx, deps, requestContext, auth, attempt, publicExecutionPlanPath(plan), outcome)
    });
    if (plan.personalOnly) response.headers.set("Cache-Control", "no-store");
    return bindCreatedMedia(env, auth, attempt.credential.physicalAccountId, plan.id, response, deps.now());
  }
  throw routeNotFound();
}

const CHATGPT_BACKEND_EGRESS = {
  "codex.dot_accounts": "/wham/accounts/check",
  "codex.dot_socket": "/celsius/ws/user",
  "codex.dot_catalog": "/tbo",
  "codex.search": "/alpha/search",
  "codex.voices": "/settings/voices",
  "codex.set_voice": "/settings/account_user_setting",
  "codex.images_generations": "/images/generations",
  "codex.images_edits": "/images/edits",
  "codex.files_create": "/files",
  "codex.audio_transcriptions": "/transcribe",
  "codex.realtime_calls": "/realtime/calls",
  "codex.live": "/live"
} as const satisfies Record<string, CodexChatGptBackendPath>;

function chatGptBackendEgressPath(planId: string, pathname: string): CodexChatGptBackendPath | null {
  // The execution plan has already matched the full path and method.
  const path = pathname.slice("/backend-api".length);
  if (planId.startsWith("codex.personal_") || path.startsWith("/tbo/") || path.startsWith("/messaging/dots/")
    || path.startsWith("/messaging/rooms/") || path.startsWith("/estuary/")) {
    return path as CodexChatGptBackendPath;
  }
  return CHATGPT_BACKEND_EGRESS[planId as keyof typeof CHATGPT_BACKEND_EGRESS] ?? null;
}

async function routeResponses(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: ExecutionDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan,
  fallbackIdentityVersion: string | null
): Promise<Response> {
  rememberCodexCaller(requestContext, request, auth);
  const route = publicExecutionPlanPath(plan);
  const body = request.body;

  try {
    const attempt = await admitProviderAttempt({
      env, ctx, now: deps.now, requestContext, auth, plan, signal: request.signal
    });
    const onTerminal = (outcome: CodexProviderTerminalOutcome) => {
      settleCodexTerminal(ctx, deps, requestContext, auth, attempt, route, outcome, {
        errorCode: outcome.errorCode ?? undefined,
        observation: outcome.observation
      });
    };
    return await forwardResponses(request, env, deps, requestContext, codexFreshToken(attempt), body, {
      onTerminal,
      upstreamClientIdentity: plan.upstreamClientIdentity,
      fallbackIdentityVersion,
      waitUntil: (promise) => ctx.waitUntil(promise)
    });
  } catch (error) {
    void body?.cancel().catch(() => undefined);
    if (request.signal.aborted && !(error instanceof HttpError)) {
      throw new HttpError(499, "Client aborted request", "invalid_request_error", "client_request_aborted");
    }
    throw error;
  }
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
    usage: outcome.usage,
    observation: outcome.observation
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
  console.log(JSON.stringify({
    ...allowlistedOutcome,
    upstream_error: observation?.upstream_error ?? null,
    ...(requestContext.codexResponsesTraceId ? { ingress_at_ms: requestContext.startedAt } : {}),
    ...(observation?.requested_model ? { requested_model: observation.requested_model } : {})
  }));
}
