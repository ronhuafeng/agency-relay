import { asRecord } from "../records";
import type { ExecutionPlan } from "../plans/execution-plans";
import { upstreamUrl } from "../plans/plan-paths";
import { copyBytes } from "../proxy/byte-stream";
import { attemptedFailure, forwardTransparentProxy, forwardTransparentWebSocket, ProxyUpstreamError, type ProxyForwardOptions, type ProxyResponseBodyOutcome, type ProxyUpstreamCredentials } from "../proxy/adapter";
import { admitProviderAttempt, type AdmittedProviderAttempt } from "../proxy/provider-attempt";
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
    failAttemptedProxy(attempt, error);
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
      errorCode: error instanceof ProxyUpstreamError
        ? error.code ?? null
        : "provider_control_response_read_failed"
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

export function rejectAcceptedControl(attempt: AdmittedProviderAttempt, upstream: Response, code: string, message: string): never {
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

export function failAttemptedProxy(attempt: AdmittedProviderAttempt, error: unknown): void {
  const failure = attemptedFailure(error);
  if (failure) void attempt.complete(failure);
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

/** A plan-owned observer of a transparent response body: media metering and output ownership. */
export interface ResponseObserver {
  onChunk(chunk: Uint8Array): void;
  beforeClose?(outcome: Pick<ProxyResponseBodyOutcome, "kind" | "upstreamStatus">): Promise<void>;
  onDone(outcome: ProxyResponseBodyOutcome): Promise<void>;
}

/**
 * A transparent Grok or xAI plan, HTTP or WebSocket. The plan declares when its attempt settles:
 * at response headers with an opaque body, or when the body ends after its observers.
 */
export async function forwardTransparentPlan(
  request: Request,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies,
  requestContext: RequestContext,
  plan: ExecutionPlan,
  target: URL,
  credentials: ProxyUpstreamCredentials,
  body: BodyInit | null | undefined,
  attempt: AdmittedProviderAttempt,
  responseObserver?: ResponseObserver
): Promise<Response> {
  const socket = plan.upgrade === "websocket";
  const accepted = (status: number) => socket ? status === 101 : isSuccess(status);
  let closeRejected = false;
  const options: ProxyForwardOptions = plan.terminalAt === "headers" ? {
    context: requestContext,
    onResponseHeaders: (status, observation) => {
      void attempt.complete({
        requestStatus: accepted(status) ? "ok" : "error",
        upstreamStatus: status,
        errorCode: null,
        observation
      });
    }
  } : {
    context: requestContext,
    observeUsage: plan.usageObserver === "responses",
    onResponseChunk: responseObserver?.onChunk,
    waitUntil: (p) => ctx.waitUntil(p),
    beforeResponseClose: responseObserver?.beforeClose ? async (outcome) => {
      try {
        await responseObserver.beforeClose?.(outcome);
      } catch (error) {
        closeRejected = true;
        throw error;
      }
    } : undefined,
    onResponseBodyDone: async (outcome) => {
      try {
        await responseObserver?.onDone(outcome);
      } catch (error) {
        void attempt.complete({
          requestStatus: "error",
          upstreamStatus: outcome.upstreamStatus,
          errorCode: "xai_file_binding_failed",
          usage: outcome.usage,
          observation: outcome.observation
        });
        throw error;
      }
      const cancelled = outcome.kind === "cancelled";
      const readFailed = outcome.kind === "error";
      const failed = closeRejected || cancelled || readFailed || !accepted(outcome.upstreamStatus);
      void attempt.complete({
        requestStatus: failed ? "error" : "ok",
        upstreamStatus: outcome.upstreamStatus,
        errorCode: closeRejected ? "xai_file_binding_failed" : cancelled
          ? "client_request_aborted"
          : readFailed
            ? "provider_response_read_failed"
            : null,
        usage: outcome.usage,
        observation: outcome.observation
      });
    }
  };
  try {
    return socket
      ? await forwardTransparentWebSocket(request, deps, target, credentials, options)
      : await forwardTransparentProxy(request, deps, target, credentials, body, options);
  } catch (error) {
    failAttemptedProxy(attempt, error);
    throw error;
  }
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
