import type { ExecutionPlan } from "../plans/execution-plans";
import type { AppDependencies, RequestContext } from "../types";
import {
  attemptedFailure,
  forwardTransparentProxy,
  forwardTransparentWebSocket,
  ProxyUpstreamError,
  type ProxyForwardOptions,
  type ProxyResponseBodyOutcome,
  type ProxyUpstreamCredentials
} from "./adapter";
import { copyBytes } from "./byte-stream";
import type { TransportObservation } from "./observation";
import type { AdmittedProviderAttempt, ProviderAttemptErrorCode, ProviderAttemptOutcome } from "./provider-attempt";

/** A plan-owned observer of a response body: media metering and output ownership. It never rejects. */
export interface ResponseObserver {
  onChunk(chunk: Uint8Array): void;
  /**
   * Mandatory safety effect before the client body closes. It rejects with a ProxyUpstreamError,
   * whose code the attempt records; the rejection fails the client body.
   */
  beforeClose?(outcome: Pick<ProxyResponseBodyOutcome, "kind" | "upstreamStatus">): Promise<void>;
  onDone(outcome: ProxyResponseBodyOutcome): Promise<void>;
}

/** What an executor adds to a plan forward. None of it changes how the attempt settles. */
export interface PlanForwardExtras {
  observer?: ResponseObserver;
  /** Executor-owned facts added to the observation the attempt records. */
  annotate?: (observation: TransportObservation) => TransportObservation;
  encodeBody?: ProxyForwardOptions["encodeBody"];
  responseDiagnostic?: ProxyForwardOptions["responseDiagnostic"];
}

/** Forward one plan's request and settle its Provider Attempt by the rule in docs/develop/responses.md ("Every plan also declares when its Provider Attempt settles"). */
export async function forwardPlan(
  request: Request,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies,
  requestContext: RequestContext,
  plan: ExecutionPlan,
  target: URL,
  credentials: ProxyUpstreamCredentials,
  body: BodyInit | null | undefined,
  attempt: AdmittedProviderAttempt,
  extras: PlanForwardExtras = {}
): Promise<Response> {
  const socket = plan.upgrade === "websocket";
  const accepted = (status: number) => socket ? status === 101 : status >= 200 && status < 300;
  const annotate = (observation?: TransportObservation) =>
    observation && extras.annotate ? extras.annotate(observation) : observation;
  const settle = (outcome: ProviderAttemptOutcome) =>
    void attempt.complete({ ...outcome, observation: annotate(outcome.observation) });
  const { observer } = extras;
  const options: ProxyForwardOptions = {
    context: requestContext,
    encodeBody: extras.encodeBody,
    responseDiagnostic: extras.responseDiagnostic,
    waitUntil: (promise) => ctx.waitUntil(promise)
  };
  if (plan.terminalAt === "headers") {
    options.onResponseHeaders = (status, observation) => settle({
      requestStatus: accepted(status) ? "ok" : "error",
      upstreamStatus: status,
      errorCode: null,
      observation
    });
  } else {
    options.observeUsage = plan.usageObserver === "responses";
    options.onResponseChunk = observer?.onChunk;
    options.beforeResponseClose = observer?.beforeClose?.bind(observer);
    options.onResponseBodyDone = async (outcome) => {
      try {
        await observer?.onDone(outcome);
      } finally {
        const errorCode = outcome.closeRejection?.code
          ?? (outcome.kind === "cancelled" ? "client_request_aborted"
            : outcome.kind === "error" ? "provider_response_read_failed"
              : null);
        settle({
          requestStatus: errorCode === null && accepted(outcome.upstreamStatus) ? "ok" : "error",
          upstreamStatus: outcome.upstreamStatus,
          errorCode,
          usage: outcome.usage,
          observation: outcome.observation
        });
      }
    };
  }
  try {
    return socket
      ? await forwardTransparentWebSocket(request, deps, target, credentials, options)
      : await forwardTransparentProxy(request, deps, target, credentials, body, options);
  } catch (error) {
    const failure = attemptedFailure(error);
    if (failure) settle(failure);
    throw error;
  }
}

export const MAX_PROVIDER_CONTROL_RESPONSE_BYTES = 64 * 1024;

export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/**
 * A bounded owner-bound control exchange: forward once, then read the whole response before the
 * executor binds what it names and replays it. A failed forward or read settles the attempt.
 */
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
    return { upstream, bytes: await readProviderControlResponse(upstream, request.signal) };
  } catch (error) {
    void attempt.complete({
      requestStatus: "error",
      upstreamStatus: upstream.status,
      errorCode: error instanceof ProxyUpstreamError ? error.code : "provider_control_response_read_failed"
    });
    throw error;
  }
}

async function readProviderControlResponse(response: Response, requestSignal: AbortSignal): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_PROVIDER_CONTROL_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new ProxyUpstreamError(502, "Provider control response exceeded the supported bound",
          "provider_control_response_too_large", response.status);
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof ProxyUpstreamError) throw error;
    if (requestSignal.aborted) {
      throw new ProxyUpstreamError(499, "Client aborted request", "client_request_aborted", response.status);
    }
    throw new ProxyUpstreamError(502, "Provider control response could not be read",
      "provider_control_response_read_failed", response.status);
  } finally {
    reader.releaseLock();
  }
  return copyBytes(chunks, total);
}

/** The provider's control response, its status, headers and bytes unchanged. */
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

/** A provider refusal passes through as an error attempt; null when the provider accepted. */
export function rejectedControlResponse(attempt: AdmittedProviderAttempt, upstream: Response, bytes: Uint8Array): Response | null {
  if (isSuccess(upstream.status)) return null;
  void attempt.complete({ requestStatus: "error", upstreamStatus: upstream.status, errorCode: null });
  return replayProviderControlResponse(upstream, bytes);
}

/** An accepted response whose resource could not be bound to the caller: the attempt fails with `code`. */
export function rejectAcceptedControl(
  attempt: AdmittedProviderAttempt, upstream: Response, code: ProviderAttemptErrorCode, message: string
): never {
  void attempt.complete({ requestStatus: "error", upstreamStatus: upstream.status, errorCode: code });
  throw new ProxyUpstreamError(502, message, code, upstream.status);
}

export function acceptControlResponse(attempt: AdmittedProviderAttempt, upstream: Response, bytes: Uint8Array): Response {
  void attempt.complete({ requestStatus: "ok", upstreamStatus: upstream.status, errorCode: null });
  return replayProviderControlResponse(upstream, bytes);
}
