/**
 * Codex (openai/codex) Execution Plan handlers.
 */
import { bindCreatedCall, bindCreatedFile, requestedResource, requireMediaOwner } from "./media";
import { observeRequestedModel } from "./requested-model";
import { diagnoseMissingContentType } from "./response-prefix-diagnostic";
import { HttpError } from "../errors";
import { type ExecutionPlan } from "../plans/execution-plans";
import { upstreamUrl } from "../plans/plan-paths";
import { admitProviderAttempt } from "../proxy/provider-attempt";
import type { ProxyUpstreamCredentials } from "../proxy/adapter";
import {
  acceptControlResponse, forwardPlan, forwardProviderControl, rejectAcceptedControl, rejectedControlResponse
} from "../proxy/plan-forward";
import type { AuthenticatedUser } from "../auth/types";
import type { FreshAccessToken } from "../auth/token-records";
import type { AppDependencies, RequestContext } from "../types";
import type { ClientIdentity } from "../proxy/identity-version";

const CODEX_SESSION_ID_HEADER = "session-id";
const CODEX_THREAD_ID_HEADER = "thread-id";

function rememberCodexCaller(requestContext: RequestContext, request: Request): void {
  requestContext.sessionId = request.headers.get(CODEX_SESSION_ID_HEADER) ?? undefined;
  requestContext.threadId = request.headers.get(CODEX_THREAD_ID_HEADER) ?? undefined;
}

/** The connection's credential, and its ChatGPT account when it names one. */
export function codexCredentials(token: FreshAccessToken, clientIdentity: ClientIdentity): ProxyUpstreamCredentials {
  return {
    accessToken: token.access_token,
    clientIdentity,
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
  const url = new URL(request.url);
  let body = request.body;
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
    env, ctx, now: deps.now, fetch: deps.fetch, requestContext, auth, plan, request,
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
  // The Responses observer also records the model the caller asked for.
  let requestedModel: string | null = null;
  const forwardedBody = plan.usageObserver === "responses"
    ? observeRequestedModel(request.headers, body, (model) => { requestedModel = model; })
    : body;
  const credentials = codexCredentials(token, attempt.clientIdentity);
  if (plan.createdResource) {
    // The created file or call is bound to its caller before the response (a signed upload URL, a call ID) is released.
    const { upstream, bytes } = await forwardProviderControl(request, deps, requestContext, target, credentials, attempt, forwardedBody);
    const rejected = rejectedControlResponse(attempt, upstream, bytes);
    if (rejected) return rejected;
    const account = attempt.credential.credentialId;
    const bound = plan.createdResource === "file"
      ? bindCreatedFile(env, auth, account, bytes, deps.now())
      : bindCreatedCall(env, auth, account, upstream.headers, deps.now());
    if (!await bound.catch(() => false)) {
      rejectAcceptedControl(attempt, upstream, "invalid_media_metadata", "Invalid provider media metadata");
    }
    return acceptControlResponse(attempt, upstream, bytes);
  }
  const response = await forwardPlan(request, ctx, deps, requestContext, plan, target, credentials, forwardedBody, attempt, {
    annotate: (observation) => requestedModel ? { ...observation, requested_model: requestedModel } : observation,
    encodeBody: "manual",
    responseDiagnostic: plan.usageObserver === "responses" ? diagnoseMissingContentType : undefined
  });
  if (plan.personalOnly && response.status !== 101) response.headers.set("Cache-Control", "no-store");
  return response;
}
