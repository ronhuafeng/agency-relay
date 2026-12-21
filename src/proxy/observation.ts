import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { copyBytes } from "./byte-stream";
import { headerMediaType, isRecord, nonNegativeIntegerOrNull } from "../records";
import { SseDecoder, SseDecoderError, type SseEvent } from "./sse-decoder";
import type { CapturedProviderUsage, CapturedResponseUsage } from "../usage/types";

/** The decoded bytes a body classification may read: the observer and the wire diagnostic share it. */
export const PREFIX_BYTES = 4096;

/** What a body prefix looks like. Never sets headers or routes; only observation and diagnostics read it. */
export function bodyFormat(prefix: string): "sse" | "json" | "html" | "other" | "unknown" {
  if (!prefix) return "unknown";
  if (/^(?::|(?:data|event|id|retry):)/.test(prefix)) return "sse";
  if (prefix.startsWith("{") || prefix.startsWith("[")) return "json";
  if (/^<(?:!doctype\s+html\b|!--|(?:html|head|body|title|meta)\b)/i.test(prefix)) return "html";
  return "other";
}

type ObservationErrorCode =
  | "client_request_aborted"
  | "response_observation_parse_failed"
  | "response_observation_premature_eof"
  | "response_observation_limit"
  | "response_observation_decompression_failed"
  | "response_observation_read_failed"
  | "response_observation_skipped"
  | "response_observation_unsupported_encoding"
  | "upstream_transport_failed";

type ObservationStage =
  | "response_body"
  | "response_decompression"
  | "response_parse"
  | "upstream_fetch";

type ObservedContentEncoding =
  | "br"
  | "deflate"
  | "gzip"
  | "identity"
  | "multiple"
  | "unsupported";

export interface UpstreamErrorObservation {
  code: string | null;
  type: string | null;
  retry_after_ms: number | null;
}

/** What a forwarder observed of one upstream response. It describes the exchange and never changes it. */
export interface TransportObservation {
  transport_trace_id: string;
  upstream_headers_ms: number | null;
  first_sse_chunk_ms: number | null;
  first_sse_event_ms: number | null;
  stream_duration_ms: number | null;
  stream_bytes: number;
  stream_chunks: number;
  terminal_event: "response.completed" | "response.failed" | "response.incomplete" | "error" | null;
  upstream_error?: UpstreamErrorObservation;
  requested_model?: string | null;
  usage_captured: boolean;
  client_aborted: boolean;
  upstream_status: number | null;
  transport: "http_sse" | "http_json" | "http_other";
  observation_status: "ok" | "skipped" | "error";
  observation_error_code: ObservationErrorCode | null;
  observation_stage: ObservationStage;
  content_encoding: ObservedContentEncoding | null;
}

type JsonObject = Record<string, unknown>;

const MAX_UNARY_OBSERVATION_BYTES = 16 * 1024 * 1024;
export const MAX_RESPONSE_OBSERVATION_LAG_BYTES = 1024 * 1024;

const UPSTREAM_ERROR_CODES = new Set([
  "authentication_error", "billing_hard_limit_reached", "context_length_exceeded",
  "content_policy_violation", "flex_capacity_unavailable", "inference_hook_denied",
  "insufficient_quota", "invalid_api_key", "invalid_prompt", "invalid_request_error",
  "model_not_found", "policy_capacity_unavailable", "rate_limit_exceeded",
  "server_error", "server_is_overloaded", "slow_down", "usage_limit_reached"
]);
const UPSTREAM_ERROR_TYPES = new Set([
  "authentication_error", "insufficient_quota", "invalid_request_error", "permission_error",
  "rate_limit_error", "server_error", "service_unavailable_error", "upstream_error"
]);

export class ResponseObservationError extends Error {
  constructor(
    readonly code: ObservationErrorCode,
    readonly stage: TransportObservation["observation_stage"]
  ) {
    super(code ?? "response_observation_failed");
    this.name = "ResponseObservationError";
  }
}

export function createObservation(transportTraceId: string = crypto.randomUUID()): TransportObservation {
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

/**
 * How an upstream response is observed, read from its headers and the caller's Accept.
 * - An event stream is `text/event-stream`, or a response without a Content-Type whose caller
 *   asked for exactly that; JSON is `application/json` or a `+json` media type; anything else
 *   is not observed. A missing or empty Content-Type is never taken for JSON.
 * - `detect`: a 200 response without a Content-Type that its caller did not declare is
 *   classified from its first bytes by `observeResponse`.
 */
export function classifyResponse(response: Response, accept: string | null): {
  transport: TransportObservation["transport"];
  content_encoding: TransportObservation["content_encoding"];
  detect: boolean;
} {
  // An empty Content-Type value says no more than an absent one.
  const contentType = response.headers.get("content-type")?.trim() || null;
  const transport = responseTransport(contentType, accept);
  return {
    transport,
    content_encoding: observedContentEncoding(response.headers.get("content-encoding")),
    detect: transport === "http_other" && response.status === 200 && contentType === null
  };
}

function responseTransport(contentType: string | null, accept: string | null): TransportObservation["transport"] {
  // openai/codex@9e552e9d15ba52bed7077d5357f3e18e330f8f38 sends this exact Accept value for
  // HTTP Responses streams; live responses may omit Content-Type.
  if (contentType === null && accept?.trim().toLowerCase() === "text/event-stream") return "http_sse";
  const mediaType = headerMediaType(contentType).toLowerCase();
  if (mediaType === "text/event-stream") return "http_sse";
  if (mediaType === "application/json" || mediaType.endsWith("+json")) return "http_json";
  return "http_other";
}

function observedContentEncoding(value: string | null): TransportObservation["content_encoding"] {
  if (value === null || value.trim() === "") return null;
  const codings = value.split(",").map((coding) => coding.trim().toLowerCase());
  if (codings.length !== 1) return "multiple";
  switch (codings[0]) {
    case "br":
    case "deflate":
    case "gzip":
    case "identity":
      return codings[0];
    default:
      return "unsupported";
  }
}

export function noteObservedUsage(observation: TransportObservation, usage: CapturedResponseUsage | null): void {
  observation.usage_captured = usage?.usage !== null && usage?.usage !== undefined;
  observation.observation_status = "ok";
  observation.observation_error_code = null;
}

export function noteObservationParseFailure(observation: TransportObservation, error: unknown): void {
  observation.observation_status = "error";
  if (error instanceof ResponseObservationError) {
    observation.observation_error_code = error.code;
    observation.observation_stage = error.stage;
  } else {
    observation.observation_error_code = "response_observation_parse_failed";
    observation.observation_stage = "response_parse";
  }
}

/** Copies response bytes for observation and closes when the queue cannot take the next chunk. */
export class ResponseObservationTap {
  readonly stream: ReadableStream<Uint8Array>;
  private controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  private stopped = false;

  constructor() {
    this.stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
      cancel: () => {
        this.stopped = true;
      }
    }, new ByteLengthQueuingStrategy({ highWaterMark: MAX_RESPONSE_OBSERVATION_LAG_BYTES }));
  }

  push(chunk: Uint8Array): void {
    if (this.stopped || !this.controller) return;
    if ((this.controller.desiredSize ?? 0) < chunk.byteLength) {
      this.fail(new ResponseObservationError("response_observation_limit", "response_body"));
      return;
    }
    this.controller.enqueue(chunk);
  }

  end(): void {
    if (this.stopped || !this.controller) return;
    this.stopped = true;
    this.controller.close();
  }

  stop(): void {
    if (this.stopped || !this.controller) return;
    this.stopped = true;
    this.controller.close();
  }

  fail(error: unknown): void {
    if (this.stopped || !this.controller) return;
    this.stopped = true;
    this.controller.error(error);
  }
}

type RecordTerminal = (
  terminal: NonNullable<TransportObservation["terminal_event"]>,
  event: JsonObject
) => void;

export async function observeResponse(
  body: ReadableStream<Uint8Array>,
  observation: TransportObservation,
  now: () => Date,
  startedAt: number,
  signal: AbortSignal,
  httpRetryAfter?: string | null,
  detect = false
): Promise<CapturedResponseUsage | null> {
  if (observation.transport === "http_other" && !detect) {
    return null;
  }

  if (observation.content_encoding === "multiple" || observation.content_encoding === "unsupported") {
    throw new ResponseObservationError("response_observation_unsupported_encoding", "response_decompression");
  }

  let chunks = decodedChunks(body, observation, now, startedAt, signal);
  if (detect) {
    const source = chunks;
    try {
      const detected = await detectResponseStream(source, signal);
      if (!detected) return null;
      observation.transport = detected.transport;
      chunks = detected.chunks;
    } catch (error) {
      await source.return(undefined);
      throw error;
    }
  }

  const recordTerminal: RecordTerminal = (terminal, event) => {
    observation.terminal_event = terminal;
    if (terminal !== "error" && terminal !== "response.failed") return;
    observation.upstream_error = observeUpstreamError(event, now(), httpRetryAfter);
  };

  return observation.transport === "http_sse"
    ? observeSseResponse(chunks, observation, now, startedAt, signal, recordTerminal)
    : observeUnaryResponse(chunks, signal, recordTerminal);
}

/** Read only the bounded observer copy. Replay the prefix once, including any
 * bytes beyond the sample in the last chunk. Never pull from the client stream. */
async function detectResponseStream(source: AsyncGenerator<Uint8Array>, signal: AbortSignal) {
  const prefix = new Uint8Array(PREFIX_BYTES);
  let length = 0;
  const decoder = new TextDecoder();
  let sample = "";
  while (length < prefix.length) {
    const next = await source.next();
    throwIfClientAborted(signal);
    if (next.done) break;
    const take = Math.min(next.value.length, prefix.length - length);
    prefix.set(next.value.subarray(0, take), length);
    length += take;
    sample = (sample + decoder.decode(next.value.subarray(0, take), {stream: true})).trimStart();
    const format = bodyFormat(sample);
    if (format === "sse" || format === "json") {
      const transport = format === "sse" ? "http_sse" : "http_json";
      const tail = next.value.subarray(take);
      async function* replay(): AsyncGenerator<Uint8Array> {
        try {
          yield prefix.subarray(0, length);
          if (tail.length) yield tail;
          yield* source;
        } finally {
          await source.return(undefined);
        }
      }
      return { transport, chunks: replay() } as const;
    }
    // Longest supported SSE field is "event:" or "retry:".
    if (sample.length >= 6) break;
  }
  await source.return(undefined);
  return null;
}

function observationParseFailed(): ResponseObservationError {
  return new ResponseObservationError("response_observation_parse_failed", "response_parse");
}

function throwIfClientAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ResponseObservationError("client_request_aborted", "response_body");
  }
}

function parseObservationRecord(text: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  if (!isRecord(parsed)) {
    throw observationParseFailed();
  }
  return parsed;
}

async function observeSseResponse(
  chunks: AsyncIterable<Uint8Array>,
  observation: TransportObservation,
  now: () => Date,
  startedAt: number,
  signal: AbortSignal,
  recordTerminal: RecordTerminal
): Promise<CapturedResponseUsage | null> {
  const decoder = new SseDecoder();
  let capture: CapturedResponseUsage | null = null;

  try {
    for await (const chunk of chunks) {
      for (const event of decoder.push(chunk)) {
        capture ??= observeSseEvent(event, observation, now, startedAt, recordTerminal);
      }
    }
    for (const event of decoder.finish()) {
      capture ??= observeSseEvent(event, observation, now, startedAt, recordTerminal);
    }
  } catch (error) {
    throwIfClientAborted(signal);
    if (error instanceof ResponseObservationError) {
      throw error;
    }
    if (error instanceof SseDecoderError) {
      throw new ResponseObservationError("response_observation_limit", "response_parse");
    }
    throw observationParseFailed();
  }

  throwIfClientAborted(signal);
  if (observation.terminal_event === null) {
    throw new ResponseObservationError("response_observation_premature_eof", "response_body");
  }
  return capture;
}

async function observeUnaryResponse(
  body: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  recordTerminal: RecordTerminal
): Promise<CapturedResponseUsage | null> {
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of body) {
      totalBytes += chunk.byteLength;
      if (totalBytes > MAX_UNARY_OBSERVATION_BYTES) {
        throw new ResponseObservationError("response_observation_limit", "response_parse");
      }
      chunks.push(chunk);
    }
  } catch (error) {
    throwIfClientAborted(signal);
    if (error instanceof ResponseObservationError) {
      throw error;
    }
    throw observationParseFailed();
  }
  throwIfClientAborted(signal);
  if (totalBytes === 0) {
    throw new ResponseObservationError("response_observation_premature_eof", "response_body");
  }

  const parsed = parseObservationRecord(new TextDecoder().decode(concatBytes(chunks, totalBytes)));
  const terminal = unaryTerminalEvent(parsed);
  if (terminal === null) {
    throw new ResponseObservationError("response_observation_premature_eof", "response_parse");
  }
  recordTerminal(terminal, parsed);
  return captureResponseUsage(parsed);
}

async function* decodedChunks(
  body: ReadableStream<Uint8Array>,
  observation: TransportObservation,
  now: () => Date,
  startedAt: number,
  signal: AbortSignal
): AsyncGenerator<Uint8Array> {
  const raw = rawChunks(body, observation, now, startedAt, signal);
  if (observation.content_encoding === null || observation.content_encoding === "identity") {
    yield* raw;
    return;
  }

  const decompressor = observation.content_encoding === "gzip"
    ? createGunzip()
    : observation.content_encoding === "deflate"
      ? createInflate()
      : createBrotliDecompress();
  const decoded = Readable.from(raw, { signal }).pipe(decompressor);
  try {
    for await (const chunk of decoded as AsyncIterable<unknown>) {
      if (!(chunk instanceof Uint8Array)) {
        throw new Error("Unexpected decompressor output");
      }
      yield chunk;
    }
  } catch (error) {
    if (error instanceof ResponseObservationError) {
      throw error;
    }
    throwIfClientAborted(signal);
    throw new ResponseObservationError("response_observation_decompression_failed", "response_decompression");
  }
}

async function* rawChunks(
  body: ReadableStream<Uint8Array>,
  observation: TransportObservation,
  now: () => Date,
  startedAt: number,
  signal: AbortSignal
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  let completed = false;
  const cancel = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        completed = true;
        return;
      }
      observeChunk(observation, result.value, now, startedAt);
      yield result.value;
    }
  } catch (error) {
    throwIfClientAborted(signal);
    if (error instanceof ResponseObservationError) {
      throw error;
    }
    throw new ResponseObservationError("response_observation_read_failed", "response_body");
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!completed) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}

function observeChunk(
  observation: TransportObservation,
  chunk: Uint8Array,
  now: () => Date,
  startedAt: number
): void {
  if (observation.transport === "http_sse" && observation.first_sse_chunk_ms === null) {
    observation.first_sse_chunk_ms = elapsedMs(now, startedAt);
  }
  observation.stream_bytes += chunk.byteLength;
  observation.stream_chunks += 1;
}

function unaryTerminalEvent(response: JsonObject): TransportObservation["terminal_event"] {
  const terminal = terminalEventType(response);
  if (terminal !== null) {
    return terminal;
  }
  if (response.status === "failed") {
    return "response.failed";
  }
  if (response.status === "incomplete") {
    return "response.incomplete";
  }
  if (response.status === "completed" || (response.status === undefined && response.object === "response")) {
    return "response.completed";
  }
  return null;
}

function observeSseEvent(
  event: SseEvent,
  observation: TransportObservation,
  now: () => Date,
  startedAt: number,
  recordTerminal: RecordTerminal
): CapturedResponseUsage | null {
  const data = event.data.trim();
  if (!data || data === "[DONE]") {
    return null;
  }
  if (observation.first_sse_event_ms === null) {
    observation.first_sse_event_ms = elapsedMs(now, startedAt);
  }
  const namedTerminal = namedSseTerminalEvent(event.event);
  if (event.event !== undefined && namedTerminal === null) {
    return null;
  }
  const parsed = parseObservationRecord(data);
  const terminal = namedTerminal ?? terminalEventType(parsed);
  if (terminal === null || observation.terminal_event !== null) {
    return null;
  }
  recordTerminal(terminal, parsed);
  return captureResponseUsage(parsed);
}

function observeUpstreamError(
  event: JsonObject,
  observedAt: Date,
  httpRetryAfter?: string | null
): UpstreamErrorObservation {
  const response = isRecord(event.response) ? event.response : event;
  const nested = isRecord(response.error) ? response.error : isRecord(event.error) ? event.error : null;
  return {
    code: loggableErrorToken(nested?.code ?? event.code, UPSTREAM_ERROR_CODES),
    type: loggableErrorToken(nested?.type, UPSTREAM_ERROR_TYPES),
    retry_after_ms: retryAfterMs(retryAfterHeader(nested?.headers), observedAt)
      ?? retryAfterMs(retryAfterHeader(event.headers), observedAt)
      ?? retryAfterMs(httpRetryAfter, observedAt)
  };
}

function loggableErrorToken(value: unknown, allowed: ReadonlySet<string>): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  return allowed.has(value) ? value : "other";
}

function retryAfterHeader(headers: unknown): unknown {
  if (!isRecord(headers)) return null;
  return Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
}

function retryAfterMs(value: unknown, observedAt: Date): number | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (/^[0-9]+$/.test(text)) {
    const delay = Number(text) * 1000;
    return Number.isSafeInteger(delay) ? delay : null;
  }
  const date = new Date(text);
  const timestamp = date.getTime();
  return Number.isFinite(timestamp) && date.toUTCString() === text
    ? Math.max(0, timestamp - observedAt.getTime())
    : null;
}

function namedSseTerminalEvent(event: string | undefined): TransportObservation["terminal_event"] {
  return event === "response.completed"
    || event === "response.failed"
    || event === "response.incomplete"
    || event === "error"
    ? event
    : null;
}

function terminalEventType(event: JsonObject): TransportObservation["terminal_event"] {
  const type = event.type;
  return type === "response.completed" || type === "response.failed" || type === "response.incomplete" || type === "error"
    ? type
    : event.error
      ? "error"
      : null;
}

function captureResponseUsage(value: JsonObject): CapturedResponseUsage | null {
  const response = isRecord(value.response) ? value.response : value;
  const usageObject = isRecord(response.usage)
    ? response.usage
    : isRecord(value.usage)
      ? value.usage
      : null;
  const model = stringOrNull(response.model);
  if (model === null && usageObject === null) {
    return null;
  }
  return {
    model,
    usage: usageObject ? normalizeUsage(usageObject) : null
  };
}

function normalizeUsage(usage: JsonObject): CapturedProviderUsage {
  const inputDetails = isRecord(usage.input_tokens_details) ? usage.input_tokens_details : undefined;
  const outputDetails = isRecord(usage.output_tokens_details) ? usage.output_tokens_details : undefined;
  const cacheWrites = nonNegativeIntegerOrNull(inputDetails?.cache_write_tokens);
  return {
    input_tokens: nonNegativeIntegerOrNull(usage.input_tokens),
    cached_input_tokens: nonNegativeIntegerOrNull(inputDetails?.cached_tokens ?? usage.cached_input_tokens),
    ...(cacheWrites !== null ? { cache_write_input_tokens: cacheWrites } : {}),
    output_tokens: nonNegativeIntegerOrNull(usage.output_tokens),
    reasoning_tokens: nonNegativeIntegerOrNull(outputDetails?.reasoning_tokens ?? usage.reasoning_tokens),
    total_tokens: nonNegativeIntegerOrNull(usage.total_tokens),
    provider_cost_usd_ticks: nonNegativeIntegerOrNull(usage.cost_in_usd_ticks)
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function concatBytes(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  if (chunks.length === 1) return chunks[0];
  return copyBytes(chunks, totalBytes);
}

function elapsedMs(now: () => Date, startedAt: number): number {
  return Math.max(0, now().getTime() - startedAt);
}
