import { personalCodexOperation } from "./personal-interface";
import { HttpError } from "../errors";
import type { AdmittedProviderAttempt, ProviderAttemptOutcome } from "../auth/provider-attempt";
import { forwardTransparentProxy, ProxyUpstreamError, type ProxyResponseBodyOutcome } from "../proxy/adapter";
import type { ExecutionDependencies } from "../types";

/** Hosted Sign in with ChatGPT uses the public resource, never the Codex backend/VPC. */
const API_ORIGIN = "https://api.openai.com";

export interface PersonalCodexRequest {
  request: Request;
  body: ReadableStream<Uint8Array> | null;
  inference: boolean;
  callerAcceptsSse: boolean;
}

export function preparePersonalCodexRequest(caller: Request, planId: string): PersonalCodexRequest {
  const operation = personalCodexOperation(planId);
  if (!operation) {
    throw new HttpError(400, "Personal ChatGPT plans support only model discovery and HTTP Responses.",
      "invalid_request_error", "personal_codex_unsupported_route");
  }
  const inference = operation === "responses";
  // Construct the entire request envelope; caller query, credentials, workspace selector,
  // proxy headers and backend-only Codex identity are never copied. The access token
  // identifies the exact authorized account. Only the client supplies its message history.
  const headers = new Headers({ Accept: inference ? "text/event-stream" : "application/json" });
  if (inference) {
    headers.set("Content-Type", "application/json");
    const encoding = caller.headers.get("content-encoding")?.trim().toLowerCase();
    if (encoding && encoding !== "identity") {
      // The public Responses API accepts zstd (not an arbitrary caller header value).
      if (encoding !== "zstd") throw new HttpError(415, "Unsupported request encoding.",
        "invalid_request_error", "unsupported_content_encoding");
      headers.set("Content-Encoding", "zstd");
    }
  }
  return {
    request: new Request(inference ? API_ORIGIN + "/v1/responses" : API_ORIGIN + "/v1/models", {
      method: inference ? "POST" : "GET", headers, signal: caller.signal
    }),
    body: inference ? caller.body : null,
    inference,
    callerAcceptsSse: caller.headers.get("accept")?.trim().toLowerCase() === "text/event-stream"
  };
}

export async function forwardPersonalCodex(
  input: PersonalCodexRequest,
  attempt: AdmittedProviderAttempt,
  deps: ExecutionDependencies,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> {
  try {
    // No body reconstruction, retries or retention. The SIWC provider enforces the
    // stream:true/store:false contract; an invalid provider payload is an attempted request.
    const upstream = await forwardTransparentProxy(input.request, deps, {
      baseUrl: API_ORIGIN, accessToken: attempt.credential.accessToken,
      upstreamClientIdentity: "none", fallbackIdentityVersion: null
    }, input.body, {
      observeUsage: input.inference,
      completeMissingSseContentType: input.inference && input.callerAcceptsSse,
      waitUntil: (promise) => ctx.waitUntil(promise),
      onResponseBodyDone: (outcome) => {
        void attempt.complete(personalOutcome(input.inference, outcome));
      }
    });
    // The common proxy already filters cookies, hop headers and credentials.
    // Suppress public API account selectors and upstream auth challenges too.
    const headers = new Headers(upstream.headers);
    for (const name of ["www-authenticate", "openai-organization", "openai-project"]) headers.delete(name);
    headers.set("Cache-Control", "private, no-store");
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
  } catch (error) {
    if (error instanceof ProxyUpstreamError && error.attempted) {
      void attempt.complete({
        requestStatus: "error", providerResult: error.upstreamStatus === null ? "transport_error" : "rejected",
        upstreamStatus: error.upstreamStatus, errorCode: error.code ?? null
      });
    }
    throw error;
  }
}

function personalOutcome(inference: boolean, outcome: ProxyResponseBodyOutcome): ProviderAttemptOutcome {
  const httpAccepted = outcome.upstreamStatus >= 200 && outcome.upstreamStatus < 300;
  const sse = outcome.observation?.transport === "http_sse";
  const terminal = sse && outcome.observation?.observation_status === "ok" ? outcome.observation.terminal_event : null;
  const confirmed = outcome.kind === "completed" && (!inference || terminal === "response.completed");
  return {
    requestStatus: httpAccepted && confirmed ? "ok" : "error",
    providerResult: httpAccepted ? "accepted" : "rejected",
    upstreamStatus: outcome.upstreamStatus,
    errorCode: !httpAccepted || confirmed ? null
      : terminal === "response.failed" || terminal === "error" ? "personal_codex_result_failed"
      : terminal === "response.incomplete" ? "personal_codex_result_incomplete"
      : "personal_codex_result_unconfirmed",
    // A provider may report usage on a failed/incomplete SSE terminal. Use the
    // observation as received, including genuine zero. Never infer usage from HTTP 200.
    usage: outcome.usage ?? null
  };
}
