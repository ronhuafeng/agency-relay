import type { ExecutionPlan } from "../plans/execution-plans";
import type { AppDependencies, RequestContext } from "../types";
import {
  attemptedFailure,
  forwardTransparentProxy,
  forwardTransparentWebSocket,
  type ProxyForwardOptions,
  type ProxyResponseBodyOutcome,
  type ProxyUpstreamCredentials
} from "./adapter";
import type { TransportObservation } from "./observation";
import type { AdmittedProviderAttempt, ProviderAttemptOutcome } from "./provider-attempt";

/** A plan-owned observer of a response body: media metering and output ownership. It never rejects. */
export interface ResponseObserver {
  onChunk(chunk: Uint8Array): void;
  /** Mandatory safety effect before the client body closes; a rejection fails the response. */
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

/**
 * Forward one plan's request and settle its Provider Attempt by the one outcome rule shared by
 * every provider and transport. The attempt settles where the plan declares:
 *
 * - `headers`: ok when the upstream accepted the request (HTTP 2xx, WebSocket 101). The body stays opaque.
 * - `body`: ok when the upstream accepted it and the body reached the client to its end. A client
 *   cancel records `client_request_aborted`, a failed upstream read `provider_response_read_failed`
 *   and a rejected output binding `xai_file_binding_failed`.
 *
 * A provider rejection records its upstream status and no error code. A failure after the upstream
 * fetch started records the forwarder's code; a failure before it records no attempt outcome.
 */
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
  let closeRejected = false;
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
    if (observer?.beforeClose) {
      const beforeClose = observer.beforeClose;
      options.beforeResponseClose = async (outcome) => {
        try {
          await beforeClose(outcome);
        } catch (error) {
          closeRejected = true;
          throw error;
        }
      };
    }
    options.onResponseBodyDone = async (outcome) => {
      try {
        await observer?.onDone(outcome);
      } finally {
        const errorCode = closeRejected ? "xai_file_binding_failed"
          : outcome.kind === "cancelled" ? "client_request_aborted"
            : outcome.kind === "error" ? "provider_response_read_failed"
              : null;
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
