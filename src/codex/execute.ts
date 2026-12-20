/**
 * Codex (openai/codex) Execution Plan handlers.
 */
import { bindCreatedMedia, forwardCodexWebSocket, requestedResource, requireMediaOwner } from "./media";
import { observeRequestedModel } from "./requested-model";
import { diagnoseMissingContentType } from "./response-prefix-diagnostic";
import { HttpError } from "../errors";
import { type ExecutionPlan } from "../plans/execution-plans";
import { upstreamUrl } from "../plans/plan-paths";
import { admitProviderAttempt, type ProviderAttemptOutcome } from "../proxy/provider-attempt";
import { attemptedFailure, forwardTransparentProxy, type ProxyForwardOptions, type ProxyUpstreamCredentials } from "../proxy/adapter";
import type { TransportObservation } from "../proxy/observation";
import type { AuthenticatedUser } from "../auth/types";
import type { FreshAccessToken } from "../auth/token-records";
import type { AppDependencies, RequestContext } from "../types";
import { requireFallbackIdentityVersion } from "../plans/identity-version";

const CODEX_SESSION_ID_HEADER = "session-id";
const CODEX_THREAD_ID_HEADER = "thread-id";

function rememberCodexCaller(requestContext: RequestContext, request: Request): void {
  requestContext.sessionId = request.headers.get(CODEX_SESSION_ID_HEADER) ?? undefined;
  requestContext.threadId = request.headers.get(CODEX_THREAD_ID_HEADER) ?? undefined;
}

/** The connection's credential, and its ChatGPT account when it names one. */
export function codexCredentials(
  token: FreshAccessToken,
  upstreamClientIdentity: ExecutionPlan["upstreamClientIdentity"],
  fallbackIdentityVersion: string | null
): ProxyUpstreamCredentials {
  return {
    accessToken: token.access_token,
    upstreamClientIdentity,
    fallbackIdentityVersion,
    extraHeaders: token.upstream_account_id ? [["Chatgpt-Account-Id", token.upstream_account_id]] : []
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
    rememberCodexCaller(requestContext, request);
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
    if (plan.upgrade) {
      return await forwardCodexWebSocket(request, target, deps, requestContext, attempt, plan, codexCredentials(token, "none", null));
    }

    // The Responses observer also records the model the caller asked for.
    const observesResponses = plan.usageObserver === "responses";
    let requestedModel: string | null = null;
    const forwardedBody = observesResponses
      ? observeRequestedModel(request.headers, body, (model) => { requestedModel = model; })
      : body;
    const observed = (observation?: TransportObservation) =>
      observation && requestedModel ? { ...observation, requested_model: requestedModel } : observation;
    // A Codex attempt's request status is the provider's HTTP acceptance; observation describes the rest.
    const settle = (upstreamStatus: number, observation: TransportObservation, usage: ProviderAttemptOutcome["usage"] = null) =>
      attempt.complete({
        requestStatus: upstreamStatus >= 200 && upstreamStatus < 300 ? "ok" : "error",
        upstreamStatus,
        errorCode: null,
        usage,
        observation: observed(observation)
      });
    const options: ProxyForwardOptions = {
      context: requestContext,
      encodeBody: "manual",
      observeUsage: observesResponses,
      responseDiagnostic: observesResponses ? diagnoseMissingContentType : undefined,
      waitUntil: (promise) => ctx.waitUntil(promise)
    };
    if (plan.terminalAt === "headers") options.onResponseHeaders = (status, observation) => void settle(status, observation);
    else options.onResponseBodyDone = (outcome) => void settle(outcome.upstreamStatus, outcome.observation, outcome.usage);
    let response: Response;
    try {
      const credentials = codexCredentials(token, plan.upstreamClientIdentity, fallbackIdentityVersion);
      response = await forwardTransparentProxy(request, deps, target, credentials, forwardedBody, options);
    } catch (error) {
      const failure = attemptedFailure(error);
      if (failure) void attempt.complete({ ...failure, observation: observed(failure.observation) });
      throw error;
    }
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
