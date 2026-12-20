import egressProtocol from "../../deploy/codex-egress-shim/egress-protocol.json";
import { HttpError } from "../errors";
import { connectionHeaderNames } from "../proxy/adapter";
import { cancelUnreadBody } from "../proxy/byte-stream";
import { headerMediaType } from "../records";
import { resolveCodexEgressTransport } from "./egress-transport";
import { observeRequestedModel } from "./requested-model";
import { diagnoseMissingContentType } from "./response-prefix-diagnostic";
import {
  noteObservationParseFailure,
  noteObservedUsage,
  observeCodexResponse,
  ResponseObservationTap
} from "../proxy/observation";
import type { UpstreamClientIdentity } from "../plans/execution-plans";
import type { ProviderResult } from "../auth/provider-attempt";
import type { AppDependencies, RequestContext } from "../types";
import type { CapturedResponseUsage } from "../usage/types";
import type { CodexTransportObservation, FreshAccessToken } from "./types";
import { projectRequiredUpstreamClientIdentity } from "../plans/identity-version";

interface ForwardOptions {
  onTerminal?: (outcome: CodexProviderTerminalOutcome) => void;
  upstreamClientIdentity?: UpstreamClientIdentity;
  /** Null when the bundle is native or the plan selects none. Chosen before credit admission. */
  fallbackIdentityVersion?: string | null;
  waitUntil?: (promise: Promise<void>) => void;
  /**
   * The plan's ChatGPT path template, such as `/backend-api/tbo/{dot}`. The egress shim matches the
   * path against it and logs only the template. Defaults to the path, which suits paths without
   * identifiers.
   */
  routeTemplate?: ChatGptUpstreamPath;
}

export interface CodexProviderTerminalOutcome {
  attempted: boolean;
  requestStatus: "ok" | "error";
  providerResult: ProviderResult;
  upstreamStatus: number | null;
  errorCode: string | null;
  usage: CapturedResponseUsage | null;
  observation: CodexTransportObservation;
}

/** ChatGPT account reads. They and every shim-egress plan path are the shim's allowlist. */
export const CODEX_ACCOUNT_READ_PATHS = [
  "/backend-api/wham/usage",
  "/backend-api/wham/profiles/me",
  "/backend-api/wham/rate-limit-reset-credits"
] as const;
export type CodexAccountEgressPath = typeof CODEX_ACCOUNT_READ_PATHS[number];

/** A ChatGPT path declared by a shim-egress Execution Plan, such as `/backend-api/transcribe`. */
export type ChatGptUpstreamPath = `/backend-api/${string}`;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const BACKEND_REQUEST_HEADER_DENYLIST = new Set([
  ...HOP_BY_HOP_HEADERS,
  "authorization",
  "x-agency-remote-token",
  "chatgpt-account-id",
  // Codex hosted-actor credential. Other X-OpenAI-* names are protocol metadata and remain forwarded.
  "x-openai-actor-authorization",
  "content-length",
  "cookie",
  "forwarded",
  "host",
  "true-client-ip",
  "via",
  egressProtocol.secretHeader,
  egressProtocol.manifestHeader,
  egressProtocol.routeTemplateHeader,
  egressProtocol.transportTrace.header,
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip"
]);

const BACKEND_RESPONSE_HEADER_DENYLIST = new Set([
  ...HOP_BY_HOP_HEADERS,
  "authorization",
  "x-agency-remote-token",
  "chatgpt-account-id",
  "content-length",
  "cookie",
  "set-cookie",
  egressProtocol.secretHeader,
  egressProtocol.manifestHeader,
  egressProtocol.routeTemplateHeader,
  egressProtocol.transportTrace.header
]);

function createTerminalReporter(
  observation: CodexTransportObservation,
  options: ForwardOptions,
  attempted: () => boolean
) {
  let terminalReported = false;
  return (usage: CapturedResponseUsage | null, errorCode: string | null = null) => {
    if (terminalReported) return;
    terminalReported = true;
    const providerResult = providerResultForStatus(observation.upstream_status);
    try {
      options.onTerminal?.({
        attempted: attempted(),
        requestStatus: providerResult === "accepted" ? "ok" : "error",
        providerResult,
        upstreamStatus: observation.upstream_status,
        errorCode,
        usage,
        observation: { ...observation }
      });
    } catch {
      // Provider Attempt persistence must never change client transport.
      console.error(JSON.stringify({ event: "provider_attempt_terminal_callback_failed" }));
    }
  };
}

export async function forwardModels(
  request: Request,
  env: Env,
  freshToken: FreshAccessToken,
  path: ChatGptUpstreamPath,
  options: ForwardOptions = {}
): Promise<Response> {
  const projected = projectRequiredUpstreamClientIdentity(
    options.upstreamClientIdentity ?? "none",
    request,
    backendRequestHeaders(request.headers, freshToken),
    options.fallbackIdentityVersion ?? null
  );
  // Resolve the only allowed egress transport before any credential material is attached.
  const egress = resolveCodexEgressTransport(env);
  const target = codexEgressTarget(path, projected.search);
  const observation = createTransportObservation();
  const headers = egressRequestHeaders(projected.headers, env, options.routeTemplate ?? path, observation.transport_trace_id);
  const reportTerminal = createTerminalReporter(observation, options, () => true);

  let upstream: Response;
  try {
    upstream = await egress.fetch(target, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: request.signal
    });
  } catch (error) {
    const projected = upstreamTransportError(request, error, observation.transport_trace_id);
    reportTerminal(null, projected.code ?? null);
    throw projected;
  }
  observation.upstream_status = upstream.status;
  observation.transport = responseTransport(
    upstream.headers.get("content-type"),
    request.headers.get("accept")
  );
  observation.content_encoding = observedContentEncoding(
    upstream.headers.get("content-encoding")
  );
  try {
    upstream = await rejectCodexRedirect(upstream);
  } catch (error) {
    reportTerminal(null, error instanceof HttpError ? error.code ?? null : null);
    throw error;
  }

  reportTerminal(null);
  return transparentUpstream(upstream);
}

export async function fetchCodexAccountResource(
  env: Env,
  freshToken: FreshAccessToken,
  path: CodexAccountEgressPath,
  signal?: AbortSignal
): Promise<Response> {
  const egress = resolveCodexEgressTransport(env);
  const target = codexEgressTarget(path);
  const headers = egressRequestHeaders(
    backendRequestHeaders(new Headers({ Accept: "application/json" }), freshToken),
    env,
    path
  );
  return rejectCodexRedirect(await egress.fetch(target, {
    method: "GET",
    headers,
    redirect: "manual",
    signal
  }));
}

export async function forwardResponses(
  request: Request,
  env: Env,
  deps: AppDependencies,
  requestContext: RequestContext,
  freshToken: FreshAccessToken,
  path: ChatGptUpstreamPath,
  body: ReadableStream<Uint8Array> | null,
  options: ForwardOptions = {}
): Promise<Response> {
  return forwardResponseRoute(request, env, deps, requestContext, freshToken, path, body, options);
}

async function forwardResponseRoute(
  request: Request,
  env: Env,
  deps: AppDependencies,
  requestContext: RequestContext,
  freshToken: FreshAccessToken,
  path: ChatGptUpstreamPath,
  body: ReadableStream<Uint8Array> | null,
  options: ForwardOptions
): Promise<Response> {
  const observation = createTransportObservation(requestContext.codexResponsesTraceId);
  let providerAttempted = false;
  const observedBody = observeRequestedModel(request.headers, body, (model) => {
    observation.requested_model = model;
  });
  const reportTerminal = createTerminalReporter(observation, options, () => providerAttempted);
  const upstream = await withFailedObservation(
    () => fetchCodex(
      request,
      env,
      deps,
      requestContext,
      freshToken,
      path,
      options.routeTemplate ?? path,
      observedBody,
      observation,
      options.upstreamClientIdentity ?? "none",
      options.fallbackIdentityVersion ?? null,
      () => {
        providerAttempted = true;
        if (requestContext.codexResponsesTraceId) {
          requestContext.codexResponsesDispatched = true;
          console.log(JSON.stringify({
            event: "codex_responses_upstream_dispatch",
            transport_trace_id: observation.transport_trace_id,
            ingress_at_ms: requestContext.startedAt
          }));
        }
      }
    ),
    request,
    deps,
    requestContext,
    observation,
    reportTerminal
  );
  const responseBody = diagnoseMissingContentType(request, upstream, observation);
  // Only the original header decision may change client-facing headers.
  const wireTransport = observation.transport;
  const detectMissingType = wireTransport === "http_other" && upstream.status === 200
    && !upstream.headers.has("content-type");
  if (wireTransport === "http_other" && !detectMissingType) {
    reportTerminal(null);
    return transparentUpstream(upstream, responseBody);
  }
  if (!responseBody) {
    observation.observation_status = "error";
    observation.observation_error_code = "response_observation_premature_eof";
    reportTerminal(null);
    return transparentUpstream(upstream);
  }

  const observerController = new AbortController();
  const observationTap = new ResponseObservationTap();
  const task = finishResponseObservation(
    observationTap.stream,
    observation,
    deps,
    requestContext,
    observerController.signal,
    reportTerminal,
    upstream.headers.get("Retry-After"),
    detectMissingType
  );
  return transparentUpstream(upstream, observedClientBody(
    responseBody,
    observerController,
    observationTap,
    () => options.waitUntil?.(task)
  ), wireTransport);
}

async function finishResponseObservation(
  body: ReadableStream<Uint8Array>,
  observation: CodexTransportObservation,
  deps: AppDependencies,
  requestContext: RequestContext,
  signal: AbortSignal,
  reportTerminal: (usage: CapturedResponseUsage | null, errorCode?: string | null) => void,
  httpRetryAfter: string | null,
  detectMissingType: boolean
): Promise<void> {
  let usageCapture: CapturedResponseUsage | null = null;
  try {
    usageCapture = await observeCodexResponse(body, observation, deps.now, requestContext.startedAt, signal, httpRetryAfter, detectMissingType);
    if (observation.transport !== "http_other") noteObservedUsage(observation, usageCapture);
  } catch (error) {
    noteObservationParseFailure(observation, error);
  } finally {
    await body.cancel().catch(() => undefined);
    observation.client_aborted = signal.aborted;
    observation.stream_duration_ms = elapsedMs(deps, requestContext);
    reportTerminal(usageCapture);
  }
}

export async function forwardCodexChatGptBackend(
  request: Request,
  env: Env,
  deps: AppDependencies,
  requestContext: RequestContext,
  freshToken: FreshAccessToken,
  path: ChatGptUpstreamPath,
  body: ReadableStream<Uint8Array> | null,
  options: ForwardOptions = {}
): Promise<Response> {
  const observation = createTransportObservation();
  let providerAttempted = false;
  const reportTerminal = createTerminalReporter(observation, options, () => providerAttempted);
  try {
    const upstream = await fetchCodex(
      request,
      env,
      deps,
      requestContext,
      freshToken,
      path,
      options.routeTemplate ?? path,
      body,
      observation,
      options.upstreamClientIdentity ?? "none",
      options.fallbackIdentityVersion ?? null,
      () => {
        providerAttempted = true;
      }
    );
    reportTerminal(null);
    return transparentUpstream(upstream);
  } catch (error) {
    reportTerminal(null, error instanceof HttpError ? error.code ?? null : null);
    throw error;
  }
}

async function fetchCodex(
  request: Request,
  env: Env,
  deps: AppDependencies,
  requestContext: RequestContext,
  freshToken: FreshAccessToken,
  path: ChatGptUpstreamPath,
  routeTemplate: ChatGptUpstreamPath,
  body: ReadableStream<Uint8Array> | null,
  observation: CodexTransportObservation,
  upstreamClientIdentity: UpstreamClientIdentity,
  fallbackIdentityVersion: string | null,
  onUpstreamAttempt?: () => void
): Promise<Response> {
  const projected = projectRequiredUpstreamClientIdentity(
    upstreamClientIdentity,
    request,
    backendRequestHeaders(request.headers, freshToken),
    fallbackIdentityVersion
  );
  const egress = resolveCodexEgressTransport(env);
  const target = codexEgressTarget(path, projected.search);
  const headers = egressRequestHeaders(projected.headers, env, routeTemplate, observation.transport_trace_id);

  let response: Response;
  try {
    onUpstreamAttempt?.();
    response = await egress.fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
      signal: request.signal
    });
  } catch (error) {
    throw upstreamTransportError(request, error, observation.transport_trace_id);
  }

  observation.upstream_headers_ms = elapsedMs(deps, requestContext);
  observation.upstream_status = response.status;
  observation.transport = responseTransport(
    response.headers.get("content-type"),
    request.headers.get("accept")
  );
  observation.content_encoding = observedContentEncoding(response.headers.get("content-encoding"));
  return rejectCodexRedirect(response);
}

function createTransportObservation(transportTraceId: string = crypto.randomUUID()): CodexTransportObservation {
  return {
    transport_trace_id: transportTraceId,
    upstream_headers_ms: null,
    first_sse_chunk_ms: null,
    first_sse_event_ms: null,
    stream_duration_ms: null,
    stream_bytes: 0,
    stream_chunks: 0,
    terminal_event: null,
    usage_captured: false,
    client_aborted: false,
    upstream_status: null,
    transport: "http_other",
    observation_status: "skipped",
    observation_error_code: "response_observation_skipped",
    observation_stage: "response_body",
    content_encoding: null
  };
}

function responseTransport(
  contentType: string | null,
  accept: string | null
): CodexTransportObservation["transport"] {
  // openai/codex@9e552e9d15ba52bed7077d5357f3e18e330f8f38 sends this exact
  // Accept value for HTTP Responses streams; live Backend responses may omit Content-Type.
  if (contentType === null && accept?.trim().toLowerCase() === "text/event-stream") {
    return "http_sse";
  }
  const mediaType = headerMediaType(contentType).toLowerCase();
  if (mediaType === "text/event-stream") {
    return "http_sse";
  }
  if (mediaType === "application/json" || mediaType?.endsWith("+json")) {
    return "http_json";
  }
  return "http_other";
}

function providerResultForStatus(status: number | null): ProviderResult {
  if (status === null) {
    return "transport_error";
  }
  return status >= 200 && status < 300 ? "accepted" : "rejected";
}

function observedContentEncoding(value: string | null): CodexTransportObservation["content_encoding"] {
  if (value === null || value.trim() === "") {
    return null;
  }
  const encodings = value.split(",").map((encoding) => encoding.trim().toLowerCase());
  if (encodings.length !== 1) {
    return "multiple";
  }
  switch (encodings[0]) {
    case "br":
    case "deflate":
    case "gzip":
    case "identity":
      return encodings[0];
    default:
      return "unsupported";
  }
}

function finishFailedObservation(
  request: Request,
  deps: AppDependencies,
  requestContext: RequestContext,
  observation: CodexTransportObservation,
  error: unknown,
  reportTerminal: (usage: CapturedResponseUsage | null, errorCode?: string | null) => void
): void {
  observation.client_aborted = request.signal.aborted;
  observation.stream_duration_ms = elapsedMs(deps, requestContext);
  const redirectRejected = observation.upstream_status !== null
    && observation.upstream_status >= 300
    && observation.upstream_status < 400;
  observation.observation_status = redirectRejected ? "skipped" : "error";
  observation.observation_error_code = request.signal.aborted
    ? "client_request_aborted"
    : redirectRejected
      ? "response_observation_skipped"
      : "upstream_transport_failed";
  observation.observation_stage = "upstream_fetch";
  reportTerminal(null, error instanceof HttpError ? error.code : "codex_upstream_transport_error");
}

async function withFailedObservation<T>(
  operation: () => Promise<T>,
  request: Request,
  deps: AppDependencies,
  requestContext: RequestContext,
  observation: CodexTransportObservation,
  reportTerminal: (usage: CapturedResponseUsage | null, errorCode?: string | null) => void
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    finishFailedObservation(request, deps, requestContext, observation, error, reportTerminal);
    throw error;
  }
}

function transparentUpstream(
  upstream: Response,
  body: ReadableStream<Uint8Array> | null = upstream.body,
  transport: CodexTransportObservation["transport"] | null = null
): Response {
  const headers = backendResponseHeaders(upstream.headers);
  if (upstream.status === 200 && transport === "http_sse" && !headers.has("content-type")) {
    headers.set("content-type", "text/event-stream");
  }
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
    encodeBody: "manual"
  });
}

function observedClientBody(
  body: ReadableStream<Uint8Array>,
  observerController: AbortController,
  observationTap: ResponseObservationTap,
  registerObservationWaitUntil: () => void
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let observationWaitRegistered = false;
  const registerWaitUntilOnce = () => {
    if (observationWaitRegistered) {
      return;
    }
    observationWaitRegistered = true;
    try {
      registerObservationWaitUntil();
    } catch {
      // Observation lifecycle failures must never change client transport.
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await reader.read();
        if (result.done) {
          observationTap.end();
          registerWaitUntilOnce();
          controller.close();
        } else {
          observationTap.push(result.value);
          controller.enqueue(result.value);
        }
      } catch (error) {
        observationTap.fail(error);
        registerWaitUntilOnce();
        controller.error(error);
      }
    },
    async cancel(reason) {
      observerController.abort(reason);
      observationTap.stop();
      registerWaitUntilOnce();
      await reader.cancel(reason);
    }
  }, { highWaterMark: 0 });
}

function upstreamTransportError(request: Request, error: unknown, traceId: string): HttpError {
  if (request.signal.aborted) {
    return new HttpError(499, "Client aborted request", "invalid_request_error", "client_request_aborted");
  }
  console.error(JSON.stringify({
    event: "codex_upstream_transport_error", stage: "upstream_fetch", transport_trace_id: traceId,
    vpc_error: vpcFailureCode(error)
  }));
  return new HttpError(
    502,
    "Codex upstream request failed",
    "upstream_error",
    "codex_upstream_transport_error"
  );
}

// Workers VPC can identify a transport failure with a finite service error code.
function vpcFailureCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  for (const candidate of [error, error.cause]) {
    if (!(candidate instanceof Error)) continue;
    if (typeof candidate.message !== "string") continue;
    const prefix = candidate.name === "ProxyError" ? "ProxyError: " : "";
    const message = prefix + candidate.message.slice(0, 80);
    const code = /^ProxyError: (connection_refused|destination_unavailable|dns_error|connection_read_timeout)(?=\s|$)/.exec(message)?.[1];
    if (code) return code;
  }
  return null;
}

async function rejectCodexRedirect(response: Response): Promise<Response> {
  if (response.status < 300 || response.status >= 400) {
    return response;
  }
  await cancelUnreadBody(response);
  throw new HttpError(
    502,
    "Codex upstream redirect was rejected",
    "upstream_error",
    "upstream_redirect_rejected"
  );
}

function elapsedMs(deps: AppDependencies, requestContext: RequestContext): number {
  return Math.max(0, deps.now().getTime() - requestContext.startedAt);
}

function codexEgressTarget(path: string, search = ""): string {
  return `${path}${search}`;
}

function backendRequestHeaders(incoming: Headers, freshToken: FreshAccessToken): Headers {
  const headers = copyUnownedHeaders(incoming, BACKEND_REQUEST_HEADER_DENYLIST, "cf-");
  headers.set("Authorization", `Bearer ${freshToken.access_token}`);
  if (freshToken.account_id) {
    headers.set("Chatgpt-Account-Id", freshToken.account_id);
  }
  return headers;
}

function egressRequestHeaders(
  projected: Headers,
  env: Env,
  routeTemplate: ChatGptUpstreamPath,
  transportTraceId: string = crypto.randomUUID()
): Headers {
  if (!env.CODEX_EGRESS_SECRET) {
    throw new HttpError(500, "CODEX_EGRESS_SECRET is required", "server_error", "missing_codex_egress_secret");
  }
  const headers = new Headers(projected);
  const manifest = [...headers.keys()].map((name) => name.toLowerCase()).sort();
  headers.set(egressProtocol.manifestHeader, JSON.stringify(manifest));
  headers.set(egressProtocol.secretHeader, env.CODEX_EGRESS_SECRET);
  headers.set(egressProtocol.routeTemplateHeader, routeTemplate);
  headers.set(egressProtocol.transportTrace.header, transportTraceId);
  return headers;
}

function backendResponseHeaders(upstream: Headers): Headers {
  return copyUnownedHeaders(upstream, BACKEND_RESPONSE_HEADER_DENYLIST);
}

function copyUnownedHeaders(source: Headers, deny: ReadonlySet<string>, denyPrefix?: string): Headers {
  const headers = new Headers();
  const connectionOwnedNames = connectionHeaderNames(source.get("connection"));
  source.forEach((value, name) => {
    const lowerName = name.toLowerCase();
    if (!deny.has(lowerName) && !connectionOwnedNames.has(lowerName) && !(denyPrefix && lowerName.startsWith(denyPrefix))) {
      headers.set(name, value);
    }
  });
  return headers;
}

