import { HttpError } from "../errors";
import { EGRESS_CONTROL_HEADERS, EgressConfigurationError, TRANSPORT_TRACE_HEADER } from "../egress/fetch";
import type { ProviderAttemptErrorCode, ProviderAttemptOutcome } from "./provider-attempt";
import {
  classifyResponse,
  createObservation,
  noteObservationParseFailure,
  noteObservedUsage,
  observeResponse,
  ResponseObservationTap,
  type TransportObservation
} from "./observation";
import type { AppDependencies, RequestContext } from "../types";
import type { CapturedResponseUsage } from "../usage/types";
import { projectRequiredUpstreamClientIdentity, type ClientIdentity } from "./identity-version";
import { cancelUnreadBody, clientDrivenStream, type ByteStreamEnd } from "./byte-stream";

/**
 * The one forwarder of every provider operation: Codex, Grok and xAI, HTTP and WebSocket.
 * It replaces the caller's credential, sends the request once without following redirects, and
 * returns the provider's status, headers and bytes. Observation never changes the client transport.
 * Executors choose options from the Execution Plan and map the forwarder's facts onto their
 * Provider Attempt.
 */

/** Relay-owned provider credentials for a transparent forward. */
export interface ProxyUpstreamCredentials {
  accessToken: string;
  /** The admitted attempt's Provider client identity; metadata, never authority. */
  clientIdentity: ClientIdentity;
  /** Relay-owned provider headers applied after the security denylist. */
  extraHeaders?: ReadonlyArray<readonly [string, string]>;
}

/** How a forwarded response body ended, with what its observation saw. */
export interface ProxyResponseBodyOutcome {
  kind: ByteStreamEnd;
  upstreamStatus: number;
  usage: CapturedResponseUsage | null;
  observation: TransportObservation;
  /** The plan's safety effect refused to close an upstream body that ended: the attempt fails with its code. */
  closeRejection?: ProxyUpstreamError;
}

export interface ProxyForwardOptions {
  /**
   * The request this forward serves. Its start is the zero of every observation timing, its trace
   * names the transport, and the forwarder records on it that the upstream fetch started.
   */
  context?: RequestContext;
  /** Called once the upstream response headers or WebSocket handshake are accepted. */
  onResponseHeaders?: (upstreamStatus: number, observation: TransportObservation) => void;
  /** Mandatory plan-owned safety effect, never optional accounting. It rejects with a
   * ProxyUpstreamError, which errors downstream closure and is the outcome's `closeRejection`. */
  beforeResponseClose?: (outcome: Pick<ProxyResponseBodyOutcome, "kind" | "upstreamStatus">) => Promise<void>;
  onResponseBodyDone?: (outcome: ProxyResponseBodyOutcome) => void | Promise<void>;
  /** Synchronous metadata observation on the client stream; must not retain chunks. */
  onResponseChunk?: (chunk: Uint8Array) => void;
  /** When true, non-interfering Responses usage observation runs. */
  observeUsage?: boolean;
  /** A wire diagnostic over the client body, given the classified observation. Must not change bytes. */
  responseDiagnostic?: (
    request: Request,
    upstream: Response,
    observation: TransportObservation
  ) => ReadableStream<Uint8Array> | null;
  /**
   * `manual` returns the upstream bytes to the client marked as already encoded (Codex HTTP);
   * otherwise the Workers runtime encodes the body for the forwarded Content-Encoding.
   */
  encodeBody?: "manual";
  waitUntil?: (promise: Promise<void>) => void;
}

interface ProxyWebSocketRuntime {
  createPair(): { 0: WebSocket; 1: WebSocket };
  createResponse(client: WebSocket, headers: Headers): Response;
}

export interface ProxyWebSocketForwardOptions extends ProxyForwardOptions {
  /** Test seam only; production uses the Workers WebSocketPair/101 response. */
  runtime?: ProxyWebSocketRuntime;
}

/**
 * A forward that failed after its upstream fetch started, so its Provider Attempt has a terminal
 * outcome; `observation` describes the failed exchange.
 */
export class ProxyUpstreamError extends HttpError {
  declare readonly code: ProviderAttemptErrorCode;
  readonly upstreamStatus: number | null;
  readonly observation?: TransportObservation;

  constructor(
    status: number,
    message: string,
    code: ProviderAttemptErrorCode,
    upstreamStatus: number | null = null,
    options: { type?: string; observation?: TransportObservation } = {}
  ) {
    super(status, message, options.type ?? "api_error", code);
    this.upstreamStatus = upstreamStatus;
    this.observation = options.observation;
  }
}

/** The terminal outcome of a forward that failed after its upstream fetch started; null when none started. */
export function attemptedFailure(error: unknown): ProviderAttemptOutcome | null {
  if (!(error instanceof ProxyUpstreamError)) return null;
  return {
    requestStatus: "error",
    upstreamStatus: error.upstreamStatus,
    errorCode: error.code,
    ...(error.observation ? { observation: error.observation } : {})
  };
}

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const REQUEST_HEADER_DENYLIST = new Set([
  ...HOP_BY_HOP_HEADERS,
  "authorization",
  "x-agency-remote-token",
  "x-openai-actor-authorization",
  "x-openai-agent-assertion",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "x-subscription-token",
  "x-xai-token-auth",
  "x-authenticateresponse",
  "x-grok-client-version",
  "x-grok-client-mode",
  "x-grok-client-identifier",
  "x-grok-deployment-id",
  "x-grok-user-id",
  "cookie",
  "host",
  "content-length",
  "forwarded",
  "x-real-ip",
  "true-client-ip",
  "via",
  ...EGRESS_CONTROL_HEADERS,
  "chatgpt-account-id",
  "cf-access-client-id",
  "cf-access-client-secret"
]);

/**
 * The caller headers any forwarder may send upstream. Caller credentials, provider identity,
 * network identity and Agency Relay's own control headers never leave with a request, whatever
 * the upstream; the forwarder then attaches the credential it owns.
 */
export function forwardableRequestHeaders(incoming: Headers): Headers {
  return filteredHeaders(incoming, REQUEST_HEADER_DENYLIST, true);
}

const RESPONSE_HEADER_DENYLIST = new Set([
  ...HOP_BY_HOP_HEADERS,
  "authorization",
  "x-agency-remote-token",
  "cookie",
  "set-cookie",
  "content-length",
  ...EGRESS_CONTROL_HEADERS,
  "chatgpt-account-id",
  "cf-access-client-id",
  "cf-access-client-secret"
]);

/**
 * The upstream headers any forwarder returns to the caller. Provider headers are preserved; only
 * connection-owned headers, credentials and session state, and Agency Relay's own control headers
 * are removed.
 */
function forwardableResponseHeaders(upstream: Headers): Headers {
  return filteredHeaders(upstream, RESPONSE_HEADER_DENYLIST, false);
}

/**
 * The headers a forwarder returns for a response it observes as `transport`: the forwardable
 * upstream headers, with the Content-Type a successful event stream left out. Null: not observed.
 */
function observedResponseHeaders(
  upstream: Response,
  transport: TransportObservation["transport"] | null
): Headers {
  const headers = forwardableResponseHeaders(upstream.headers);
  if (upstream.status === 200 && transport === "http_sse" && !headers.has("content-type")) {
    headers.set("content-type", "text/event-stream");
  }
  return headers;
}

/** A plan's upstream URL with the query the identity projection settled on. */
function withSearch(target: URL, search: string): string {
  const url = new URL(target);
  url.search = search;
  return url.href;
}

const WEBSOCKET_REQUEST_HEADER_DENYLIST = new Set([
  ...REQUEST_HEADER_DENYLIST,
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  // May carry an xAI ephemeral credential. Agency Relay authenticates upstream with
  // its own slot bearer, so caller-provided subprotocol credentials are never
  // forwarded.
  "sec-websocket-protocol"
]);

const WEBSOCKET_RESPONSE_HEADER_DENYLIST = new Set([
  ...RESPONSE_HEADER_DENYLIST,
  // The Worker→provider and client→Worker handshakes have different keys and
  // negotiation state. Workers owns these fields on the returned 101.
  "sec-websocket-accept",
  "sec-websocket-extensions",
  "sec-websocket-protocol"
]);


/**
 * Opaque single-pass HTTP forward to the plan's upstream URL.
 */
export async function forwardTransparentProxy(
  request: Request,
  deps: AppDependencies,
  target: URL,
  credentials: ProxyUpstreamCredentials,
  body?: BodyInit | null,
  options: ProxyForwardOptions = {}
): Promise<Response> {
  requireCredential(credentials);
  const projected = requestProjection(request, credentials, REQUEST_HEADER_DENYLIST);
  const exchange = startExchange(request, deps, options.context);
  const upstream = await dispatch(exchange, withSearch(target, projected.search), projected.headers, body);
  reportHeaders(options, exchange);

  if (!upstream.body && options.beforeResponseClose) {
    try {
      await options.beforeResponseClose({ kind: "completed", upstreamStatus: upstream.status });
    } catch (error) {
      const closeRejection = closeRejectionOf(error);
      scheduleCompletion(options, {
        kind: closeRejection ? "completed" : "error", upstreamStatus: upstream.status, usage: null,
        observation: exchange.finish(false), closeRejection
      });
      throw error;
    }
  }

  return transparentResponse(upstream, exchange, options);
}

/**
 * A manual-redirect fetch of one upstream URL. A fetch that fails is classified once: a
 * misconfigured egress keeps its own error, a cancelled client is not an upstream failure.
 */
export async function fetchManualProvider(
  request: Request,
  deps: AppDependencies,
  upstreamUrl: string,
  headers: Headers,
  body?: BodyInit | null
): Promise<Response> {
  try {
    return await deps.fetch(upstreamUrl, {
      method: request.method,
      headers,
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
      signal: request.signal
    });
  } catch (error) {
    throw upstreamFetchError(request, error, headers.get(TRANSPORT_TRACE_HEADER));
  }
}

/** Every forwarder's redirect rule: never follow, never expose the Location, release the body. */
export async function rejectProviderRedirect(upstream: Response, observation?: TransportObservation): Promise<Response> {
  if (upstream.status < 300 || upstream.status >= 400) return upstream;
  await cancelUnreadBody(upstream);
  throw new ProxyUpstreamError(
    502,
    "Provider redirect was rejected",
    "upstream_redirect_rejected",
    upstream.status,
    { observation }
  );
}

/** One upstream exchange: the request it serves, its observation and the clock both use. */
interface Exchange {
  readonly request: Request;
  readonly deps: AppDependencies;
  readonly context?: RequestContext;
  readonly observation: TransportObservation;
  readonly startedAt: number;
  elapsed(): number;
  /** The observation's final copy; `aborted` says whether the client stream was cancelled. */
  finish(aborted: boolean): TransportObservation;
}

function startExchange(request: Request, deps: AppDependencies, context?: RequestContext): Exchange {
  const observation = createObservation(context?.traceId);
  const startedAt = context?.startedAt ?? deps.now().getTime();
  const elapsed = () => Math.max(0, deps.now().getTime() - startedAt);
  return {
    request,
    deps,
    context,
    observation,
    startedAt,
    elapsed,
    finish(aborted) {
      observation.client_aborted = aborted;
      observation.stream_duration_ms = elapsed();
      return { ...observation };
    }
  };
}

/**
 * Send the request once, marked with the exchange trace (egress keeps it off the upstream wire),
 * and accept only a non-redirect response. Every failure after the fetch starts is attempted.
 */
async function dispatch(
  exchange: Exchange,
  upstreamUrl: string,
  headers: Headers,
  body?: BodyInit | null
): Promise<Response> {
  const { request, observation, context } = exchange;
  headers.set(TRANSPORT_TRACE_HEADER, observation.transport_trace_id);
  if (context) {
    context.dispatched = true;
    if (context.traceId) {
      console.log(JSON.stringify({
        event: "plan_upstream_dispatch",
        transport_trace_id: observation.transport_trace_id,
        plan_id: context.planId ?? null,
        ingress_at_ms: context.startedAt
      }));
    }
  }
  let upstream: Response;
  try {
    upstream = await fetchManualProvider(request, exchange.deps, upstreamUrl, headers, body);
  } catch (error) {
    observation.observation_status = "error";
    observation.observation_error_code = request.signal.aborted ? "client_request_aborted" : "upstream_transport_failed";
    observation.observation_stage = "upstream_fetch";
    throw withObservation(error, exchange.finish(request.signal.aborted));
  }
  observation.upstream_headers_ms = exchange.elapsed();
  observation.upstream_status = upstream.status;
  if (upstream.status < 300 || upstream.status >= 400) return upstream;
  observation.observation_status = "skipped";
  observation.observation_error_code = "response_observation_skipped";
  observation.observation_stage = "upstream_fetch";
  return rejectProviderRedirect(upstream, exchange.finish(request.signal.aborted));
}

function withObservation(error: unknown, observation: TransportObservation): unknown {
  return error instanceof ProxyUpstreamError
    ? new ProxyUpstreamError(error.status, error.message, error.code, error.upstreamStatus, { type: error.type, observation })
    : error;
}

function reportHeaders(options: ProxyForwardOptions, exchange: Exchange): void {
  try {
    options.onResponseHeaders?.(exchange.observation.upstream_status ?? 0, { ...exchange.observation });
  } catch {
    // Provider Attempt persistence must never change client transport.
    console.error(JSON.stringify({ event: "provider_response_headers_callback_failed" }));
  }
}

function invalidWebSocketHandshake(status: number): ProxyUpstreamError {
  return new ProxyUpstreamError(502, "Provider returned an invalid WebSocket handshake", "provider_websocket_handshake_invalid", status);
}

/**
 * Opaque WebSocket proxy: authenticate the upstream handshake with the
 * Relay-owned bearer, then relay frames without inspecting their contents.
 */
export async function forwardTransparentWebSocket(
  request: Request,
  deps: AppDependencies,
  target: URL,
  credentials: ProxyUpstreamCredentials,
  options: ProxyWebSocketForwardOptions = {}
): Promise<Response> {
  requireCredential(credentials);
  const projected = requestProjection(request, credentials, WEBSOCKET_REQUEST_HEADER_DENYLIST);
  projected.headers.set("Upgrade", "websocket");
  const exchange = startExchange(request, deps, options.context);
  const upstream = await dispatch(exchange, withSearch(target, projected.search), projected.headers);

  if (!upstream.webSocket) {
    if (upstream.status === 101) throw invalidWebSocketHandshake(upstream.status);
    reportHeaders(options, exchange);
    return transparentResponse(upstream, exchange, options);
  }
  if (upstream.status !== 101) {
    upstream.webSocket.close(1011, "Invalid upstream handshake");
    throw invalidWebSocketHandshake(upstream.status);
  }

  const runtime = options.runtime ?? workersWebSocketRuntime();
  const pair = runtime.createPair();
  const client = pair[0];
  const server = pair[1];
  connectWebSockets(server, upstream.webSocket, request.signal);
  reportHeaders(options, exchange);
  scheduleCompletion(options, {
    kind: "completed",
    upstreamStatus: upstream.status,
    usage: null,
    observation: exchange.finish(false)
  });
  return runtime.createResponse(
    client,
    filteredHeaders(upstream.headers, WEBSOCKET_RESPONSE_HEADER_DENYLIST, false)
  );
}

function requireCredential(credentials: ProxyUpstreamCredentials): void {
  if (!credentials.accessToken) {
    throw new HttpError(500, "Provider credential is required", "api_error", "missing_provider_credential");
  }
}

function requestProjection(
  request: Request,
  credentials: ProxyUpstreamCredentials,
  denylist: ReadonlySet<string>
): { headers: Headers; search: string } {
  const sanitized = filteredHeaders(request.headers, denylist, true);
  const projected = projectRequiredUpstreamClientIdentity(credentials.clientIdentity, request, sanitized);
  const headers = projected.headers;
  headers.set("Authorization", `Bearer ${credentials.accessToken}`);
  for (const [name, value] of credentials.extraHeaders ?? []) {
    headers.set(name, value);
  }
  return { headers, search: projected.search };
}

function upstreamFetchError(request: Request, error: unknown, traceId: string | null): ProxyUpstreamError {
  // A misconfigured egress is this deployment's fault, not an upstream transport failure.
  if (error instanceof EgressConfigurationError) {
    return new ProxyUpstreamError(error.status, error.message, error.code, null, { type: error.type });
  }
  if (request.signal.aborted) {
    return new ProxyUpstreamError(499, "Client aborted request", "client_request_aborted");
  }
  console.error(JSON.stringify({
    event: "provider_upstream_transport_error",
    stage: "upstream_fetch",
    transport_trace_id: traceId,
    vpc_error: vpcFailureCode(error)
  }));
  return new ProxyUpstreamError(502, "Provider upstream request failed", "provider_upstream_transport_error");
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

function workersWebSocketRuntime(): ProxyWebSocketRuntime {
  return {
    createPair: () => new WebSocketPair(),
    createResponse: (client, headers) => new Response(null, {
      status: 101,
      headers,
      webSocket: client
    })
  };
}

function connectWebSockets(
  downstream: WebSocket,
  upstream: WebSocket,
  signal: AbortSignal
): void {
  downstream.binaryType = "arraybuffer";
  upstream.binaryType = "arraybuffer";
  downstream.accept({ allowHalfOpen: true });
  upstream.accept({ allowHalfOpen: true });

  let downstreamClosed = false;
  let upstreamClosed = false;
  const cleanupAbort = () => {
    if (downstreamClosed && upstreamClosed) {
      signal.removeEventListener("abort", abortBoth);
    }
  };
  const closeOpen = (socket: WebSocket, code: number, reason: string) => {
    if (socket.readyState === 1) {
      socket.close(closeCode(code), reason.slice(0, 123));
    }
  };
  const abortBoth = () => {
    closeOpen(downstream, 1001, "Client request aborted");
    closeOpen(upstream, 1001, "Client request aborted");
  };
  const failBoth = () => {
    closeOpen(downstream, 1011, "WebSocket relay failed");
    closeOpen(upstream, 1011, "WebSocket relay failed");
  };
  const relay = (source: WebSocket, target: WebSocket) => {
    source.addEventListener("message", (event: MessageEvent<ArrayBuffer | ArrayBufferView | string>) => {
      if (target.readyState === 1) {
        try {
          target.send(event.data);
        } catch {
          failBoth();
        }
      }
    });
  };

  relay(downstream, upstream);
  relay(upstream, downstream);
  downstream.addEventListener("close", (event: CloseEvent) => {
    downstreamClosed = true;
    closeOpen(upstream, event.code, event.reason);
    cleanupAbort();
  });
  upstream.addEventListener("close", (event: CloseEvent) => {
    upstreamClosed = true;
    closeOpen(downstream, event.code, event.reason);
    cleanupAbort();
  });
  downstream.addEventListener("error", failBoth);
  upstream.addEventListener("error", failBoth);
  signal.addEventListener("abort", abortBoth, { once: true });
  if (signal.aborted) {
    abortBoth();
  }
}

function closeCode(code: number): number {
  return code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 && code !== 1015
    ? code
    : 1000;
}

function transparentResponse(
  upstream: Response,
  exchange: Exchange,
  options: ProxyForwardOptions
): Response {
  const { request, observation } = exchange;
  let detect = false;
  if (options.observeUsage) {
    const classified = classifyResponse(upstream, request.headers.get("accept"));
    detect = classified.detect;
    observation.transport = classified.transport;
    observation.content_encoding = classified.content_encoding;
  }
  const body = options.responseDiagnostic
    ? options.responseDiagnostic(request, upstream, { ...observation })
    : upstream.body;
  return new Response(observeResponseBody(body, upstream, exchange, options, detect), {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: observedResponseHeaders(upstream, options.observeUsage ? observation.transport : null),
    ...(options.encodeBody ? { encodeBody: options.encodeBody } : {})
  });
}

/**
 * The client body: the upstream bytes, pulled only by the client. Observers read a bounded copy;
 * the body outcome is reported once when the client stream ends, fails or is cancelled.
 */
function observeResponseBody(
  body: ReadableStream<Uint8Array> | null,
  upstream: Response,
  exchange: Exchange,
  options: ProxyForwardOptions,
  detect: boolean
): ReadableStream<Uint8Array> | null {
  const { observation } = exchange;
  if (!options.onResponseBodyDone && !options.onResponseChunk && !options.observeUsage && !options.beforeResponseClose) {
    return body;
  }
  if (!body) {
    if (options.observeUsage) {
      observation.observation_status = "error";
      observation.observation_error_code = "response_observation_premature_eof";
    }
    scheduleCompletion(options, {
      kind: "completed",
      upstreamStatus: upstream.status,
      usage: null,
      observation: exchange.finish(false)
    });
    return null;
  }

  if (!options.observeUsage || (observation.transport === "http_other" && !detect)) {
    return teeCompletionOnly(body, exchange, upstream.status, options);
  }

  const requestSignal = exchange.request.signal;
  const observerController = new AbortController();
  const tap = new ResponseObservationTap();
  const task = observeUsageTap(tap.stream, exchange, detect, observerController.signal, upstream.headers.get("Retry-After"));
  const reader = body.getReader();
  let finalized = false;
  let closeRejection: ProxyUpstreamError | undefined;
  const finish = (kind: ByteStreamEnd, error?: unknown) => {
    if (finalized) return;
    finalized = true;
    if (kind === "completed") tap.end();
    else if (kind === "error") tap.fail(error);
    else {
      observerController.abort();
      tap.stop();
    }
    const completion = task.then((usage) => options.onResponseBodyDone?.({
      kind,
      upstreamStatus: upstream.status,
      usage,
      observation: exchange.finish(observerController.signal.aborted),
      closeRejection
    }));
    registerCompletion(options, completion);
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          try {
            await options.beforeResponseClose?.({ kind: "completed", upstreamStatus: upstream.status });
          } catch (error) {
            closeRejection = closeRejectionOf(error);
            finish(closeRejection ? "completed" : "error", error);
            controller.error(error);
            return;
          }
          finish("completed");
          controller.close();
          return;
        }
        tap.push(next.value);
        safelyObserveChunk(options, next.value);
        controller.enqueue(next.value);
      } catch (error) {
        finish(requestSignal.aborted ? "cancelled" : "error", error);
        controller.error(error);
      }
    },
    async cancel(reason) {
      finish("cancelled");
      await reader.cancel(reason);
    }
  }, { highWaterMark: 0 });
}

/** Responses usage from the bounded observer copy. Never fails; a failure is recorded on the observation. */
async function observeUsageTap(
  stream: ReadableStream<Uint8Array>,
  exchange: Exchange,
  detect: boolean,
  signal: AbortSignal,
  retryAfter: string | null
): Promise<CapturedResponseUsage | null> {
  const { observation, deps, startedAt } = exchange;
  let usage: CapturedResponseUsage | null = null;
  try {
    usage = await observeResponse(stream, observation, deps.now, startedAt, signal, retryAfter, detect);
    if (observation.transport !== "http_other") noteObservedUsage(observation, usage);
  } catch (error) {
    noteObservationParseFailure(observation, error);
  } finally {
    await stream.cancel().catch(() => undefined);
  }
  return usage;
}

function teeCompletionOnly(
  body: ReadableStream<Uint8Array>,
  exchange: Exchange,
  upstreamStatus: number,
  options: ProxyForwardOptions
): ReadableStream<Uint8Array> {
  let closeRejection: ProxyUpstreamError | undefined;
  return clientDrivenStream(body, exchange.request.signal, {
    onChunk: (chunk) => safelyObserveChunk(options, chunk),
    beforeClose: options.beforeResponseClose ? async () => {
      try {
        await options.beforeResponseClose?.({ kind: "completed", upstreamStatus });
      } catch (error) {
        closeRejection = closeRejectionOf(error);
        throw error;
      }
    } : undefined,
    onEnd: (kind) => scheduleCompletion(options, {
      kind: closeRejection ? "completed" : kind,
      upstreamStatus,
      usage: null,
      observation: exchange.finish(kind === "cancelled"),
      closeRejection
    })
  });
}

/** A safety effect's refusal; any other failure while closing is a failed body. */
function closeRejectionOf(error: unknown): ProxyUpstreamError | undefined {
  return error instanceof ProxyUpstreamError ? error : undefined;
}

function scheduleCompletion(options: ProxyForwardOptions, outcome: ProxyResponseBodyOutcome): void {
  registerCompletion(options, Promise.resolve().then(() => options.onResponseBodyDone?.(outcome)));
}

/** Accounting may fail or be rejected; neither can change client transport. */
function registerCompletion(options: ProxyForwardOptions, completion: Promise<unknown>): void {
  const settled = completion.then(() => undefined).catch(() => {
    console.error(JSON.stringify({ event: "provider_response_completion_failed" }));
  });
  try {
    options.waitUntil?.(settled);
  } catch {
    // Accounting registration must not change client transport.
  }
}

function safelyObserveChunk(options: ProxyForwardOptions, chunk: Uint8Array): void {
  try {
    options.onResponseChunk?.(chunk);
  } catch {
    console.error(JSON.stringify({ event: "provider_response_chunk_observation_failed" }));
  }
}


function filteredHeaders(incoming: Headers, denylist: ReadonlySet<string>, requestSide: boolean): Headers {
  const headers = new Headers();
  const connectionOwnedNames = connectionHeaderNames(incoming.get("connection"));
  incoming.forEach((value, name) => {
    const lowerName = name.toLowerCase();
    // `cf-` and `x-forwarded-` describe the caller's network on a request; on a response they
    // are the provider's own diagnostics.
    const prefixDenied = lowerName.startsWith("x-agency-")
      || (requestSide && (lowerName.startsWith("cf-") || lowerName.startsWith("x-forwarded-")));
    if (!denylist.has(lowerName) && !connectionOwnedNames.has(lowerName) && !prefixDenied) {
      headers.set(name, value);
    }
  });
  return headers;
}

export function connectionHeaderNames(value: string | null): Set<string> {
  return new Set(
    (value ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
}
