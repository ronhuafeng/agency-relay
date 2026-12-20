import { clientDrivenStream, type ByteStreamEnd } from "../proxy/byte-stream";
import type { TransportObservation } from "../proxy/observation";

export const PREFIX_BYTES = 4096;
const ACCEPT_MEDIA_RANGES = new Set([
  "*/*", "application/*", "application/json", "application/octet-stream",
  "application/problem+json", "application/x-ndjson", "text/*",
  "text/event-stream", "text/html", "text/plain"
]);

function safeAccept(header: string | null): string[] | null {
  if (header === null) return null;
  return header.slice(0, 512).split(",", 8).map((range) => {
    const mediaRange = range.split(";", 1)[0].trim().toLowerCase();
    return ACCEPT_MEDIA_RANGES.has(mediaRange) ? mediaRange : "other";
  });
}

export function bodyFormat(prefix: string): "sse" | "json" | "html" | "other" | "unknown" {
  if (!prefix) return "unknown";
  if (/^(?::|(?:data|event|id|retry):)/.test(prefix)) return "sse";
  if (prefix.startsWith("{") || prefix.startsWith("[")) return "json";
  if (/^<(?:!doctype\s+html\b|!--|(?:html|head|body|title|meta)\b)/i.test(prefix)) return "html";
  return "other";
}

function limitHint(prefix: string): "rate_limit" | "usage_limit" | "overload" | "not_seen" | "unknown" {
  if (!prefix) return "unknown";
  if (/\b(?:rate_limit_exceeded|rate_limit_error|slow_down|too many requests|rate[- ]limit(?:ed| (?:exceeded|reached)))\b/i.test(prefix)) {
    return "rate_limit";
  }
  if (/\b(?:usage_limit_reached|insufficient_quota|billing_hard_limit_reached|usage limit (?:exceeded|reached))\b/i.test(prefix)) {
    return "usage_limit";
  }
  if (/\b(?:server_is_overloaded|model is at capacity|server is overloaded)\b/i.test(prefix)) return "overload";
  return "not_seen";
}

/** Inspect only bytes delivered to the client. The classification is diagnostic only. */
export function diagnoseMissingContentType(
  request: Request,
  upstream: Response,
  observation: TransportObservation
): ReadableStream<Uint8Array> | null {
  const body = upstream.body;
  if (upstream.status !== 200 || upstream.headers.has("content-type")) return body;

  const metadata = {
    event: "codex_responses_missing_content_type",
    transport_trace_id: observation.transport_trace_id,
    request_accept: safeAccept(request.headers.get("accept")),
    accept_exact_sse: observation.transport === "http_sse"
  };
  const emit = (prefix: string, sample: ByteStreamEnd | "prefix_limit" | "no_body" | "encoded") => {
    console.log(JSON.stringify({
      ...metadata,
      sample,
      format: bodyFormat(prefix),
      limit_hint: limitHint(prefix)
    }));
  };

  if (!body) {
    emit("", "no_body");
    return body;
  }
  const encoding = observation.content_encoding;
  if (encoding !== null && encoding !== "identity") {
    emit("", "encoded");
    return body;
  }

  let buffer: Uint8Array | null = new Uint8Array(PREFIX_BYTES);
  let length = 0;
  const finish = (sample: ByteStreamEnd | "prefix_limit") => {
    if (!buffer) return;
    const prefix = new TextDecoder().decode(buffer.subarray(0, length)).trimStart();
    buffer = null;
    emit(prefix, sample);
  };

  return clientDrivenStream(body, request.signal, {
    onChunk(chunk) {
      if (!buffer) return;
      const available = chunk.subarray(0, PREFIX_BYTES - length);
      buffer.set(available, length);
      length += available.byteLength;
      if (length === PREFIX_BYTES) finish("prefix_limit");
    },
    onEnd: finish
  });
}
