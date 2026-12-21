// The transport lifecycle of one proxied request: what it observed, and its one terminal outcome.

/** @typedef {"pending" | "streaming" | "finished"} TransportLifecycleState */
/**
 * @typedef {"completed" | "upstream_error" | "request_abort" | "downstream_close" | "downstream_error" | "runtime_unknown"} TransportTerminalSignal
 */
/**
 * @typedef {Readonly<{
 *   transport_trace_id: string;
 *   method: string;
 *   origin: string;
 *   status: number | null;
 *   transport_outcome: string;
 *   transport_stage: string;
 *   duration_ms: number;
 *   first_request_upload_byte_ms: number | null;
 *   request_upload_complete_ms: number | null;
 *   request_upload_bytes: number;
 *   request_upload_chunks: number;
 *   request_upload_complete: boolean;
 *   upstream_headers_ms: number | null;
 *   first_upstream_byte_ms: number | null;
 *   first_downstream_submit_ms: number | null;
 *   upstream_read_bytes: number;
 *   upstream_read_chunks: number;
 *   downstream_submit_bytes: number;
 *   downstream_submit_chunks: number;
 * }>} TransportOutcome
 */
/**
 * @typedef {object} TransportLifecycle
 * @property {TransportLifecycleState} state
 * @property {(byteLength: number) => void} recordRequestUpload
 * @property {() => void} recordRequestUploadComplete
 * @property {(upstreamStatus: number) => void} recordUpstreamHeaders
 * @property {(byteLength: number) => void} recordUpstreamRead
 * @property {(byteLength: number) => void} recordDownstreamSubmit
 * @property {(signal: TransportTerminalSignal) => TransportOutcome} finish
 */
/**
 * @typedef {object} CreateTransportLifecycleOptions
 * @property {string} traceId
 * @property {string} method
 * @property {string} origin
 * @property {() => number} [now]
 * @property {(outcome: TransportOutcome) => void} [onFinish]
 */

/** @typedef {{ state: TransportLifecycleState; requestUploadComplete: boolean }} LifecycleSnapshot */
/** @typedef {{ outcome: string; stage: string }} TerminalClassification */

/** @type {Readonly<Record<TransportTerminalSignal, (snapshot: LifecycleSnapshot) => TerminalClassification>>} */
const TERMINAL_SIGNALS = Object.freeze({
  completed: () => ({ outcome: "completed", stage: "response_write" }),
  upstream_error: ({ state }) => state === "pending"
    ? { outcome: "upstream_request_failed", stage: "upstream_connect" }
    : { outcome: "upstream_read_failed", stage: "response_read" },
  request_abort: ({ requestUploadComplete }) => requestUploadComplete
    ? { outcome: "indeterminate", stage: "unknown" }
    : { outcome: "request_upload_aborted", stage: "request_upload" },
  downstream_close: ({ requestUploadComplete }) => requestUploadComplete
    ? { outcome: "downstream_closed", stage: "response_write" }
    : { outcome: "request_upload_aborted", stage: "request_upload" },
  downstream_error: ({ requestUploadComplete }) => requestUploadComplete
    ? { outcome: "downstream_write_failed", stage: "response_write" }
    : { outcome: "indeterminate", stage: "unknown" },
  runtime_unknown: () => ({ outcome: "indeterminate", stage: "unknown" })
});

/**
 * @param {CreateTransportLifecycleOptions} options
 * @returns {TransportLifecycle}
 */
export function createTransportLifecycle({
  traceId,
  method,
  origin,
  now = () => performance.now(),
  onFinish
}) {
  const startedAt = now();
  /** @type {TransportLifecycleState} */
  let lifecycleState = "pending";
  /** @type {TransportOutcome | null} */
  let finalOutcome = null;
  /** @type {number | null} */
  let status = null;
  /** @type {number | null} */
  let firstRequestUploadByteMs = null;
  /** @type {number | null} */
  let requestUploadCompleteMs = null;
  let requestUploadBytes = 0;
  let requestUploadChunks = 0;
  let requestUploadComplete = false;
  /** @type {number | null} */
  let upstreamHeadersMs = null;
  /** @type {number | null} */
  let firstUpstreamByteMs = null;
  /** @type {number | null} */
  let firstDownstreamSubmitMs = null;
  let upstreamReadBytes = 0;
  let upstreamReadChunks = 0;
  let downstreamSubmitBytes = 0;
  let downstreamSubmitChunks = 0;

  const elapsed = () => Math.max(0, Math.trunc(now() - startedAt));
  const startStreaming = () => {
    if (lifecycleState === "pending") lifecycleState = "streaming";
  };

  return {
    get state() {
      return lifecycleState;
    },

    recordRequestUpload(byteLength) {
      if (lifecycleState === "finished" || requestUploadComplete) return;
      firstRequestUploadByteMs ??= elapsed();
      requestUploadBytes += byteLength;
      requestUploadChunks += 1;
    },

    recordRequestUploadComplete() {
      if (lifecycleState === "finished" || requestUploadComplete) return;
      requestUploadComplete = true;
      requestUploadCompleteMs = elapsed();
    },

    recordUpstreamHeaders(upstreamStatus) {
      if (lifecycleState === "finished") return;
      startStreaming();
      status ??= upstreamStatus;
      upstreamHeadersMs ??= elapsed();
    },

    recordUpstreamRead(byteLength) {
      if (lifecycleState === "finished") return;
      startStreaming();
      firstUpstreamByteMs ??= elapsed();
      upstreamReadBytes += byteLength;
      upstreamReadChunks += 1;
    },

    recordDownstreamSubmit(byteLength) {
      if (lifecycleState === "finished") return;
      startStreaming();
      firstDownstreamSubmitMs ??= elapsed();
      downstreamSubmitBytes += byteLength;
      downstreamSubmitChunks += 1;
    },

    finish(signal) {
      if (finalOutcome) return finalOutcome;
      const classify = TERMINAL_SIGNALS[signal];
      if (!classify) {
        throw new TypeError(`Unknown transport terminal signal: ${String(signal)}`);
      }
      const terminal = classify({ state: lifecycleState, requestUploadComplete });
      lifecycleState = "finished";
      finalOutcome = Object.freeze({
        transport_trace_id: traceId,
        method,
        origin,
        status,
        transport_outcome: terminal.outcome,
        transport_stage: terminal.stage,
        duration_ms: elapsed(),
        first_request_upload_byte_ms: firstRequestUploadByteMs,
        request_upload_complete_ms: requestUploadCompleteMs,
        request_upload_bytes: requestUploadBytes,
        request_upload_chunks: requestUploadChunks,
        request_upload_complete: requestUploadComplete,
        upstream_headers_ms: upstreamHeadersMs,
        first_upstream_byte_ms: firstUpstreamByteMs,
        first_downstream_submit_ms: firstDownstreamSubmitMs,
        upstream_read_bytes: upstreamReadBytes,
        upstream_read_chunks: upstreamReadChunks,
        downstream_submit_bytes: downstreamSubmitBytes,
        downstream_submit_chunks: downstreamSubmitChunks
      });
      try {
        onFinish?.(finalOutcome);
      } catch {
        // Outcome sinks are outside the transport lifecycle contract.
      }
      return finalOutcome;
    }
  };
}
