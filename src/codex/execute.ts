/**
 * Codex (openai/codex) Execution Plan handlers.
 */
import { bindCreatedMedia, forwardCodexWebSocket, requestedResource, requireMediaOwner } from "./media";
import egressProtocol from "../../deploy/egress-proxy/egress-protocol.json";
import { forwardCodexBackend, forwardResponses, type CodexProviderTerminalOutcome } from "./adapter";
import { HttpError } from "../errors";
import { type ExecutionPlan } from "../plans/execution-plans";
import { upstreamUrl } from "../plans/plan-paths";
import { admitProviderAttempt, type AdmittedProviderAttempt } from "../auth/provider-attempt";
import type { AuthenticatedUser } from "../auth/types";
import type { TransportObservation } from "../proxy/observation";
import type { FreshAccessToken } from "../auth/token-records";
import type { AppDependencies, RequestContext } from "../types";
import { requireFallbackIdentityVersion } from "../plans/identity-version";

const CODEX_SESSION_ID_HEADER = "session-id";
const CODEX_THREAD_ID_HEADER = "thread-id";

function rememberCodexCaller(requestContext: RequestContext, request: Request, auth: AuthenticatedUser): void {
  requestContext.userId = auth.user.id;
  requestContext.apiKeyId = auth.apiKey.id;
  requestContext.sessionId = request.headers.get(CODEX_SESSION_ID_HEADER) ?? undefined;
  requestContext.threadId = request.headers.get(CODEX_THREAD_ID_HEADER) ?? undefined;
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
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan
): Promise<Response> {
  const fallbackIdentityVersion = await requireFallbackIdentityVersion(
    env,
    plan.upstreamClientIdentity,
    request
  );
  const url = new URL(request.url);
  let body = request.body;
  try {
    if (plan.requestGuard === "voice_setting") {
      const params = url.searchParams;
      if (params.size !== 2 || params.get("feature") !== "voice_name" || !params.get("value")?.trim() || await hasPayload(body)) {
        throw new HttpError(400, "Expected only voice_name and its value", "invalid_request_error", "invalid_voice_setting");
      }
      body = null;
    }
    const remoteToken = plan.upstreamCredential === "remote_token" ? request.headers.get("x-agency-remote-token") : null;
    if (plan.upstreamCredential === "remote_token" && (!remoteToken || !/^[A-Za-z0-9._~+/-]+=*$/.test(remoteToken))) {
      throw new HttpError(400, "A remote control server token is required", "invalid_request_error", "remote_token_required");
    }
    const resource = requestedResource(url, plan);
    const target = upstreamUrl(plan, url);
    rememberCodexCaller(requestContext, request, auth);
    // The plan selects one ChatGPT Credential Slot. The caller key and Surface select its account.
    const attempt = await admitProviderAttempt({
      env, ctx, now: deps.now, fetch: deps.fetch, requestContext, auth, plan, signal: request.signal,
      authorizeResource: resource
        ? account => requireMediaOwner(env, auth, account, resource, deps.now())
        : undefined
    });
    const token: FreshAccessToken = remoteToken
      ? { access_token: remoteToken }
      : {
        access_token: attempt.credential.accessToken,
        ...(attempt.credential.upstreamAccountId ? { upstream_account_id: attempt.credential.upstreamAccountId } : {})
      };
    // A WebSocket is a different transport: a handshake, then a frame relay.
    if (plan.upgrade) return await forwardCodexWebSocket(request, target, deps, ctx, attempt, plan, token);
    const route = plan.path;
    const options = {
      upstreamClientIdentity: plan.upstreamClientIdentity,
      fallbackIdentityVersion,
      onTerminal: (outcome: CodexProviderTerminalOutcome) =>
        settleCodexTerminal(ctx, deps, requestContext, auth, attempt, route, outcome),
      waitUntil: (promise: Promise<void>) => ctx.waitUntil(promise)
    };
    // Every HTTP operation takes one forwarder; the plan says whether its response is observed.
    const forward = plan.usageObserver === "responses" ? forwardResponses : forwardCodexBackend;
    const response = await forward(request, deps, requestContext, token, target, body, options);
    if (plan.personalOnly) response.headers.set("Cache-Control", "no-store");
    return await bindCreatedMedia(env, auth, attempt.credential.credentialId, plan.createdResource, response, deps.now());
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
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  attempt: AdmittedProviderAttempt,
  route: string,
  outcome: CodexProviderTerminalOutcome
): void {
  if (!outcome.attempted) return;
  const completion = attempt.complete({
    requestStatus: outcome.requestStatus,
    providerResult: outcome.providerResult,
    upstreamStatus: outcome.upstreamStatus,
    errorCode: outcome.errorCode,
    usage: outcome.usage,
    observation: outcome.observation
  });
  ctx.waitUntil(completion.then((result) => {
    logOutcome(
      deps,
      requestContext,
      auth,
      attempt.credential.credentialId,
      outcome.requestStatus,
      outcome.upstreamStatus,
      route,
      outcome.errorCode ?? undefined,
      outcome.observation,
      result.accountingCommitted ? undefined : "request_accounting_failed"
    );
  }));
}

/** Every field the Worker outcome event may carry besides the three `logOutcome` appends, in emitted order. */
const WORKER_OUTCOME_FIELDS = [
  "event",
  "schema_version",
  "transport_trace_id",
  "request_id",
  "route",
  "user_id",
  "key_id",
  "credential_id",
  "status",
  "upstream_status",
  "error_code",
  "session_id",
  "thread_id",
  "latency_ms",
  "usage_captured",
  "upstream_headers_ms",
  "first_sse_chunk_ms",
  "first_sse_event_ms",
  "stream_duration_ms",
  "stream_bytes",
  "stream_chunks",
  "terminal_event",
  "client_aborted",
  "transport",
  "observation_status",
  "observation_error_code",
  "observation_stage",
  "content_encoding"
] as const;

function logOutcome(
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  credentialId: string | null,
  status: "ok" | "error",
  upstreamStatus: number | null,
  route: string,
  errorCode?: string,
  observation?: TransportObservation,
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
    event: "worker_request_outcome",
    schema_version: egressProtocol.transportTrace.schemaVersion,
    request_id: requestContext.requestId,
    route,
    user_id: auth.user.id,
    key_id: auth.apiKey.id,
    credential_id: credentialId,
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
    WORKER_OUTCOME_FIELDS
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
