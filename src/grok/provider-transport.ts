import { asRecord } from "../records";
import type { ExecutionPlan } from "../plans/execution-plans";
import { upstreamUrl } from "../plans/plan-paths";
import { copyBytes } from "../proxy/byte-stream";
import { attemptedFailure, forwardTransparentProxy, ProxyUpstreamError, type ProxyUpstreamCredentials } from "../proxy/adapter";
import { admitProviderAttempt, type AdmittedProviderAttempt, type ProviderAttemptErrorCode } from "../proxy/provider-attempt";
import { type AuthenticatedUser } from "../auth/types";
import { type AppDependencies, type RequestContext } from "../types";

export const MAX_PROVIDER_CONTROL_RESPONSE_BYTES = 64 * 1024;

/** A bounded owner-bound control exchange: forward once, then read the whole response before replay. */
export async function forwardProviderControl(
  request: Request,
  deps: AppDependencies,
  requestContext: RequestContext,
  target: URL,
  credentials: ProxyUpstreamCredentials,
  attempt: AdmittedProviderAttempt,
  body?: BodyInit | null
): Promise<{ upstream: Response; bytes: Uint8Array }> {
  let upstream: Response;
  try {
    upstream = await forwardTransparentProxy(request, deps, target, credentials, body, { context: requestContext });
  } catch (error) {
    const failure = attemptedFailure(error);
    if (failure) void attempt.complete(failure);
    throw error;
  }
  try {
    return {
      upstream,
      bytes: await readProviderControlResponse(upstream, request.signal)
    };
  } catch (error) {
    attempt.complete({
      requestStatus: "error",
      upstreamStatus: upstream.status,
      errorCode: error instanceof ProxyUpstreamError ? error.code : "provider_control_response_read_failed"
    });
    throw error;
  }
}

async function readProviderControlResponse(
  response: Response,
  requestSignal: AbortSignal
): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      total += next.value.byteLength;
      if (total > MAX_PROVIDER_CONTROL_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new ProxyUpstreamError(
          502,
          "Provider control response exceeded the supported bound",
          "provider_control_response_too_large",
          response.status
        );
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof ProxyUpstreamError) {
      throw error;
    }
    if (requestSignal.aborted) {
      throw new ProxyUpstreamError(
        499,
        "Client aborted request",
        "client_request_aborted",
        response.status
      );
    }
    throw new ProxyUpstreamError(
      502,
      "Provider control response could not be read",
      "provider_control_response_read_failed",
      response.status
    );
  } finally {
    reader.releaseLock();
  }
  return copyBytes(chunks, total);
}

export function replayProviderControlResponse(upstream: Response, bytes: Uint8Array): Response {
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers,
    encodeBody: "manual"
  });
}

export function rejectAcceptedControl(
  attempt: AdmittedProviderAttempt, upstream: Response, code: ProviderAttemptErrorCode, message: string
): never {
  attempt.complete({
    requestStatus: "error",
    upstreamStatus: upstream.status,
    errorCode: code
  });
  throw new ProxyUpstreamError(502, message, code, upstream.status);
}

export function acceptControlResponse(attempt: AdmittedProviderAttempt, upstream: Response, bytes: Uint8Array): Response {
  attempt.complete({
    requestStatus: "ok",
    upstreamStatus: upstream.status,
    errorCode: null
  });
  return replayProviderControlResponse(upstream, bytes);
}

export function rejectedControlResponse(
  attempt: { complete(outcome: {
    requestStatus: "error";
    upstreamStatus: number;
    errorCode: null;
  }): void },
  upstream: Response,
  bytes: Uint8Array
): Response | null {
  if (isSuccess(upstream.status)) return null;
  attempt.complete({
    requestStatus: "error",
    upstreamStatus: upstream.status,
    errorCode: null
  });
  return replayProviderControlResponse(upstream, bytes);
}

export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

export function parseJsonObject(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return asRecord(value);
  } catch {
    return null;
  }
}

export function unixSecondsToIso(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Admit the attempt, then name where it goes and the credential it carries. */
export async function beginGrokProviderAttempt(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan,
  fallbackIdentityVersion: string | null
): Promise<{ attempt: AdmittedProviderAttempt; target: URL; credentials: ProxyUpstreamCredentials }> {
  const attempt = await admitProviderAttempt({
    env, ctx, now: deps.now, fetch: deps.fetch, requestContext, auth, plan
  });
  return {
    attempt,
    target: upstreamUrl(plan, new URL(request.url)),
    credentials: grokCredentials(plan, attempt.credential.accessToken, fallbackIdentityVersion)
  };
}

function grokCredentials(
  plan: ExecutionPlan,
  accessToken: string,
  fallbackIdentityVersion: string | null
): ProxyUpstreamCredentials {
  const credentials: ProxyUpstreamCredentials = {
    accessToken,
    upstreamClientIdentity: plan.upstreamClientIdentity,
    fallbackIdentityVersion
  };
  if (plan.upstreamClientIdentity === "grok_build") {
    credentials.extraHeaders = [
      ["x-xai-token-auth", "xai-grok-cli"],
      ["x-authenticateresponse", "authenticate-response"]
    ];
  } else if (
    plan.usageObserver === "image"
    || plan.usageObserver === "video"
    || plan.mode === "file_upload"
  ) {
    // Control responses must stay bounded and directly JSON-observable while
    // the original bytes are replayed unchanged to the caller.
    credentials.extraHeaders = [["Accept-Encoding", "identity"]];
  }
  return credentials;
}
