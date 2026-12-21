// Node runtime events mapped onto the transport lifecycle of one proxied request.

/** @typedef {import("./transport-lifecycle.mjs").TransportLifecycle} TransportLifecycle */
/** @typedef {import("./transport-lifecycle.mjs").TransportTerminalSignal} TransportTerminalSignal */

/**
 * @param {{ request: import("node:http").IncomingMessage; lifecycle: TransportLifecycle; cancelUpstream: () => void }} options
 */
export function attachRequestRuntime({ request, lifecycle, cancelUpstream }) {
  const detachUploadObservers = () => {
    request.off("data", onData);
    request.off("end", onEnd);
    request.off("aborted", onAborted);
  };
  const detachAll = () => {
    detachUploadObservers();
    request.off("error", onError);
    request.off("close", onClose);
  };
  /** @param {TransportTerminalSignal} signal */
  const abortUpload = (signal) => {
    if (lifecycle.state !== "finished") {
      lifecycle.finish(signal);
      cancelUpstream();
    }
  };
  /** @param {Buffer} chunk */
  const onData = (chunk) => lifecycle.recordRequestUpload(chunk.length);
  const onEnd = () => lifecycle.recordRequestUploadComplete();
  const onAborted = () => {
    abortUpload("request_abort");
    detachUploadObservers();
  };
  const onError = () => {
    if (request.complete) lifecycle.recordRequestUploadComplete();
    abortUpload(request.complete ? "runtime_unknown" : "request_abort");
    detachUploadObservers();
  };
  const onClose = () => detachAll();
  request.on("data", onData);
  request.once("end", onEnd);
  request.once("aborted", onAborted);
  request.on("error", onError);
  request.once("close", onClose);
}

/**
 * @param {{ response: import("node:http").ServerResponse; lifecycle: TransportLifecycle; cancelUpstream: () => void }} options
 */
export function attachDownstreamRuntime({ response, lifecycle, cancelUpstream }) {
  response.once("close", () => {
    if (!response.writableFinished && lifecycle.state !== "finished") {
      lifecycle.finish("downstream_close");
      cancelUpstream();
    }
  });
  response.once("error", () => {
    if (lifecycle.state !== "finished") {
      lifecycle.finish("downstream_error");
      cancelUpstream();
    }
  });
}
