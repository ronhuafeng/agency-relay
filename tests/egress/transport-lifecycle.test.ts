import { EventEmitter, once } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { attachDownstreamRuntime, attachRequestRuntime } from "../../deploy/egress-proxy/node-transport-adapter";
import {
  createTransportLifecycle,
  type TransportOutcome,
  type TransportTerminalSignal
} from "../../deploy/egress-proxy/transport-lifecycle";

const ORIGIN = "https://upstream.example";

/** A request double with only what the adapter reads: its events and `complete`. */
function requestEmitter(): EventEmitter & { complete: boolean } {
  return Object.assign(new EventEmitter(), { complete: false });
}

function listenerCount(emitter: EventEmitter): number {
  return emitter.eventNames().reduce((count, name) => count + emitter.listenerCount(name), 0);
}

describe("egress transport lifecycle", () => {
  it("observes an upload without breaking pipe backpressure or changing its bytes", async () => {
    const request = Object.assign(new PassThrough({ highWaterMark: 1 }), { complete: false });
    let releaseFirstWrite: (() => void) | undefined;
    let destinationBytes = 0;
    const destination = new Writable({
      highWaterMark: 1,
      write(chunk: Buffer, _encoding, callback) {
        destinationBytes += chunk.length;
        if (!releaseFirstWrite) releaseFirstWrite = callback;
        else callback();
      }
    });
    const lifecycle = createTransportLifecycle({ traceMetadata: {}, method: "POST", origin: ORIGIN, now: () => 10 });
    attachRequestRuntime({ request: request as unknown as IncomingMessage, lifecycle, cancelUpstream: () => {} });
    request.pipe(destination);
    request.write(Buffer.alloc(7));
    await new Promise((resolve) => setImmediate(resolve));

    expect(releaseFirstWrite).toBeDefined();
    expect(request.isPaused()).toBe(true);
    releaseFirstWrite!();
    request.complete = true;
    request.end(Buffer.alloc(5));
    await once(destination, "finish");
    const outcome = lifecycle.finish("completed");
    request.emit("close");

    expect(destinationBytes).toBe(12);
    expect(outcome).toMatchObject({
      request_upload_bytes: 12,
      request_upload_chunks: 2,
      request_upload_complete: true
    });
  });

  it("lets the first of a downstream error and close decide the outcome and cancel once", () => {
    const response = Object.assign(new EventEmitter(), { writableFinished: false });
    let cancelCount = 0;
    const emitted: TransportOutcome[] = [];
    const lifecycle = createTransportLifecycle({
      traceMetadata: {}, method: "POST", origin: ORIGIN, onFinish: (outcome) => emitted.push(outcome)
    });
    lifecycle.recordRequestUploadComplete();
    lifecycle.recordUpstreamHeaders(200);
    attachDownstreamRuntime({
      response: response as unknown as ServerResponse,
      lifecycle,
      cancelUpstream: () => { cancelCount += 1; }
    });
    response.emit("error", new Error("write failed"));
    response.emit("close");

    expect(emitted.map((outcome) => outcome.transport_outcome)).toEqual(["downstream_write_failed"]);
    expect(cancelCount).toBe(1);
  });

  it("records a close after end() but before the socket flushed as a downstream close", () => {
    const response = Object.assign(new EventEmitter(), { writableEnded: true, writableFinished: false });
    let cancelCount = 0;
    const emitted: TransportOutcome[] = [];
    const lifecycle = createTransportLifecycle({
      traceMetadata: {}, method: "GET", origin: ORIGIN, onFinish: (outcome) => emitted.push(outcome)
    });
    lifecycle.recordRequestUploadComplete();
    lifecycle.recordUpstreamHeaders(200);
    attachDownstreamRuntime({
      response: response as unknown as ServerResponse,
      lifecycle,
      cancelUpstream: () => { cancelCount += 1; }
    });
    response.emit("close");
    response.emit("error", new Error("induced after close"));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ transport_outcome: "downstream_closed", transport_stage: "response_write" });
    expect(cancelCount).toBe(1);
  });

  it("freezes progress at the first terminal outcome and emits it once", () => {
    let now = 100;
    const emitted: TransportOutcome[] = [];
    const lifecycle = createTransportLifecycle({
      traceMetadata: { transport_trace_id: "trace", transport_trace_status: "ok" },
      method: "POST",
      origin: ORIGIN,
      now: () => now,
      onFinish: (outcome) => emitted.push(outcome)
    });
    now = 102;
    lifecycle.recordRequestUpload(4);
    now = 104;
    lifecycle.recordRequestUploadComplete();
    now = 105;
    lifecycle.recordUpstreamHeaders(200);
    now = 107;
    lifecycle.recordUpstreamRead(11);
    now = 109;
    lifecycle.recordDownstreamSubmit(7);
    now = 120;
    const first = lifecycle.finish("upstream_error");
    lifecycle.recordUpstreamRead(99);
    lifecycle.recordDownstreamSubmit(99);
    const repeated = lifecycle.finish("downstream_close");

    expect(lifecycle.state).toBe("finished");
    expect(Object.isFrozen(first)).toBe(true);
    expect(repeated).toBe(first);
    expect(emitted).toHaveLength(1);
    expect(first).toEqual({
      transport_trace_id: "trace",
      transport_trace_status: "ok",
      method: "POST",
      origin: ORIGIN,
      status: 200,
      transport_outcome: "upstream_read_failed",
      transport_stage: "response_read",
      duration_ms: 20,
      first_request_upload_byte_ms: 2,
      request_upload_complete_ms: 4,
      request_upload_bytes: 4,
      request_upload_chunks: 1,
      request_upload_complete: true,
      upstream_headers_ms: 5,
      first_upstream_byte_ms: 7,
      first_downstream_submit_ms: 9,
      upstream_read_bytes: 11,
      upstream_read_chunks: 1,
      downstream_submit_bytes: 7,
      downstream_submit_chunks: 1
    });
  });

  it.each([
    ["completed", false, true, "pending", "completed", "response_write", null],
    ["upstream_error", false, true, "pending", "upstream_request_failed", "upstream_connect", null],
    ["upstream_error", true, true, "streaming", "upstream_read_failed", "response_read", 200],
    ["downstream_close", false, true, "pending", "downstream_closed", "response_write", null],
    ["downstream_error", false, true, "pending", "downstream_write_failed", "response_write", null],
    ["request_abort", false, false, "pending", "request_upload_aborted", "request_upload", null],
    ["request_abort", false, true, "pending", "indeterminate", "unknown", null],
    ["downstream_error", false, false, "pending", "indeterminate", "unknown", null],
    ["runtime_unknown", false, false, "pending", "indeterminate", "unknown", null]
  ] as const)(
    "maps %s (streaming %s, upload complete %s) from the lifecycle state",
    (signal, streaming, uploadComplete, initialState, outcome, stage, status) => {
      const lifecycle = createTransportLifecycle({ traceMetadata: {}, method: "GET", origin: ORIGIN, now: () => 10 });
      if (uploadComplete) lifecycle.recordRequestUploadComplete();
      if (streaming) lifecycle.recordUpstreamHeaders(200);
      expect(lifecycle.state).toBe(initialState);

      const final = lifecycle.finish(signal satisfies TransportTerminalSignal);

      expect(lifecycle.state).toBe("finished");
      expect(final).toMatchObject({
        transport_outcome: outcome,
        transport_stage: stage,
        status,
        upstream_read_bytes: 0,
        downstream_submit_bytes: 0
      });
    }
  );

  it("contains a failing outcome sink and keeps the first signal in either race order", () => {
    function race(first: TransportTerminalSignal, second: TransportTerminalSignal) {
      let emissions = 0;
      const lifecycle = createTransportLifecycle({
        traceMetadata: {},
        method: "POST",
        origin: ORIGIN,
        now: () => 50,
        onFinish: () => {
          emissions += 1;
          throw new Error("sink unavailable");
        }
      });
      lifecycle.recordRequestUploadComplete();
      lifecycle.recordUpstreamHeaders(200);
      const firstOutcome = lifecycle.finish(first);
      const secondOutcome = lifecycle.finish(second);
      return { emissions, same: firstOutcome === secondOutcome, outcome: secondOutcome.transport_outcome };
    }
    function incompleteUploadRace(first: TransportTerminalSignal, second: TransportTerminalSignal) {
      const lifecycle = createTransportLifecycle({ traceMetadata: {}, method: "POST", origin: ORIGIN, now: () => 50 });
      const firstOutcome = lifecycle.finish(first);
      const secondOutcome = lifecycle.finish(second);
      return { same: firstOutcome === secondOutcome, outcome: secondOutcome.transport_outcome };
    }

    expect(race("upstream_error", "downstream_close")).toEqual({ emissions: 1, same: true, outcome: "upstream_read_failed" });
    expect(race("downstream_close", "upstream_error")).toEqual({ emissions: 1, same: true, outcome: "downstream_closed" });
    expect(incompleteUploadRace("request_abort", "upstream_error")).toEqual({ same: true, outcome: "request_upload_aborted" });
    expect(incompleteUploadRace("upstream_error", "request_abort")).toEqual({ same: true, outcome: "upstream_request_failed" });
  });

  it("counts upload bytes until an abort, contains abort races and detaches every listener", () => {
    const emitted: TransportOutcome[] = [];
    let abortCleanup = 0;
    const aborted = requestEmitter();
    attachRequestRuntime({
      request: aborted as unknown as IncomingMessage,
      lifecycle: createTransportLifecycle({
        traceMetadata: {}, method: "POST", origin: ORIGIN, now: () => 10, onFinish: (outcome) => emitted.push(outcome)
      }),
      cancelUpstream: () => { abortCleanup += 1; }
    });
    aborted.emit("data", Buffer.alloc(7));
    aborted.emit("data", Buffer.alloc(5));
    aborted.emit("aborted");
    aborted.emit("error", new Error("induced reset"));
    aborted.emit("data", Buffer.alloc(99));
    aborted.emit("close");

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      transport_outcome: "request_upload_aborted",
      transport_stage: "request_upload",
      request_upload_bytes: 12,
      request_upload_chunks: 2,
      request_upload_complete: false
    });
    expect(abortCleanup).toBe(1);
    expect(listenerCount(aborted)).toBe(0);

    const completedEmitted: TransportOutcome[] = [];
    let unknownCleanup = 0;
    const completed = requestEmitter();
    attachRequestRuntime({
      request: completed as unknown as IncomingMessage,
      lifecycle: createTransportLifecycle({
        traceMetadata: {}, method: "POST", origin: ORIGIN, now: () => 20, onFinish: (outcome) => completedEmitted.push(outcome)
      }),
      cancelUpstream: () => { unknownCleanup += 1; }
    });
    completed.emit("data", Buffer.alloc(3));
    completed.complete = true;
    completed.emit("error", new Error("complete before end callback"));
    completed.emit("close");

    expect(completedEmitted).toHaveLength(1);
    expect(completedEmitted[0]).toMatchObject({
      transport_outcome: "indeterminate",
      transport_stage: "unknown",
      request_upload_complete: true
    });
    expect(unknownCleanup).toBe(1);
    expect(listenerCount(completed)).toBe(0);
  });
});
