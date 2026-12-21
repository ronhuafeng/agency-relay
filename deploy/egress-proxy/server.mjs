#!/usr/bin/env node

import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import https from "node:https";
import egressProtocol from "./egress-protocol.json" with { type: "json" };
import { attachDownstreamRuntime, attachRequestRuntime } from "./node-transport-adapter.mjs";
import { createTransportLifecycle } from "./transport-lifecycle.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */

// A forward proxy for the Worker. The Worker decides what is sent where: each request keeps its upstream
// path and query and names its upstream origin in a control header. This process only authenticates the
// Worker, forwards the manifest's headers to that origin and reports transport outcomes that name the origin and
// never the path. It
// holds no list of routes or upstreams, so neither a new operation nor a new upstream needs a release.
const CONTROL_HEADERS = [
  egressProtocol.secretHeader,
  egressProtocol.manifestHeader,
  egressProtocol.originHeader,
  egressProtocol.transportTrace.header
];
// Names this hop owns in both directions: never forwarded upstream from a manifest, never returned
// downstream. Credentials and session state in a response are the Worker's to remove.
const TRANSPORT_OWNED_NAMES = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  ...CONTROL_HEADERS
]);
const ERRORS = Object.freeze({
  invalidSecret: "invalid_egress_secret",
  invalidOrigin: "invalid_egress_origin",
  missingManifest: "missing_header_manifest",
  duplicateManifest: "duplicate_header_manifest",
  invalidManifest: "invalid_header_manifest",
  internalManifest: "internal_header_manifest",
  unsatisfiedManifest: "unsatisfied_header_manifest",
  invalidTrace: "invalid_transport_trace"
});
const TRANSPORT_TRACE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Upstreams are https. Tests reach a plain-HTTP loopback upstream only when this is set.
const ALLOW_LOOPBACK_UPSTREAM = process.env.EGRESS_PROXY_ALLOW_LOOPBACK_UPSTREAM === "1";

const bindHost = process.env.BIND_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PORT ?? "8789", 10);
const egressSecret = process.env.EGRESS_PROXY_SECRET ?? "";
const drainTimeoutMs = Number(process.env.EGRESS_PROXY_DRAIN_TIMEOUT_MS ?? 25_000);
let draining = false;

if (!egressSecret) {
  process.stderr.write("EGRESS_PROXY_SECRET is required\n");
  process.exit(1);
}
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  process.stderr.write("PORT must be a valid TCP port\n");
  process.exit(1);
}

if (!Number.isInteger(drainTimeoutMs) || drainTimeoutMs < 1 || drainTimeoutMs > 2_147_483_647) {
  process.stderr.write("EGRESS_PROXY_DRAIN_TIMEOUT_MS must be a positive timer interval in milliseconds\n");
  process.exit(1);
}

/**
 * @param {IncomingMessage} request
 * @param {string} name
 */
function singleHeader(request, name) {
  const values = request.headersDistinct[name] ?? [];
  return values.length === 1 ? values[0] : null;
}

/**
 * The upstream URL a request names, or null. The origin header alone names the authority.
 * @param {IncomingMessage} request
 */
function targetUrl(request) {
  const origin = singleHeader(request, egressProtocol.originHeader);
  if (origin === null || !URL.canParse(origin)) return null;
  const named = new URL(origin);
  // Exactly a serialized origin: no credentials, path, query or fragment.
  if (named.origin !== origin) return null;
  if (named.protocol !== "https:" && !(ALLOW_LOOPBACK_UPSTREAM && named.protocol === "http:" && named.hostname === "127.0.0.1")) {
    return null;
  }
  // Origin-form only: `//host/path` or an absolute request target would name another authority.
  const path = request.url ?? "";
  if (!/^\/(?!\/)/.test(path)) return null;
  const target = new URL(path, origin);
  return target.origin === origin ? target : null;
}

/** @param {IncomingMessage} request */
function hasValidSecret(request) {
  const values = request.headersDistinct[egressProtocol.secretHeader] ?? [];
  if (values.length !== 1) {
    return false;
  }
  const provided = values[0];
  const actual = Buffer.from(provided);
  const expected = Buffer.from(egressSecret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

class ManifestError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/** @param {IncomingMessage} request */
function parseManifest(request) {
  const values = request.headersDistinct[egressProtocol.manifestHeader] ?? [];
  if (values.length === 0) {
    throw new ManifestError(ERRORS.missingManifest);
  }
  if (values.length !== 1) {
    throw new ManifestError(ERRORS.duplicateManifest);
  }

  let names;
  try {
    names = JSON.parse(values[0]);
  } catch {
    throw new ManifestError(ERRORS.invalidManifest);
  }
  if (!Array.isArray(names) || names.length === 0) {
    throw new ManifestError(ERRORS.invalidManifest);
  }
  const headerName = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
  if (!names.every((name) => typeof name === "string" && headerName.test(name))) {
    throw new ManifestError(ERRORS.invalidManifest);
  }
  const normalized = [...new Set(names)].sort();
  if (normalized.length !== names.length || normalized.some((name, index) => name !== names[index])) {
    throw new ManifestError(ERRORS.invalidManifest);
  }
  const connectionOwnedNames = connectionHeaderNames(request.headers.connection);
  if (names.some((name) => TRANSPORT_OWNED_NAMES.has(name) || connectionOwnedNames.has(name))) {
    throw new ManifestError(ERRORS.internalManifest);
  }
  if (names.some((name) => request.headers[name] === undefined)) {
    throw new ManifestError(ERRORS.unsatisfiedManifest);
  }
  return names;
}

/**
 * @param {IncomingMessage} request
 * @param {string[]} manifestNames
 */
function selectedRequestHeaders(request, manifestNames) {
  return Object.fromEntries(manifestNames.map((name) => [name, request.headers[name]]));
}

/**
 * The one valid transport trace the Worker sends with every request, or null.
 * @param {IncomingMessage} request
 */
function transportTraceId(request) {
  const values = request.headersDistinct[egressProtocol.transportTrace.header] ?? [];
  return values.length === 1 && TRANSPORT_TRACE_ID_PATTERN.test(values[0]) ? values[0] : null;
}

/**
 * One metadata-only transport event: names, origin, status and measurements, never a path or value.
 * @param {string} event
 * @param {Readonly<Record<string, unknown>>} fields
 */
function emitTransportEvent(event, fields) {
  try {
    process.stderr.write(`${JSON.stringify({ event, schema_version: egressProtocol.transportTrace.schemaVersion, ...fields })}\n`);
  } catch {
    // A failed log write must never change the proxied transport.
  }
}

/** @param {string | string[] | undefined} value */
function connectionHeaderNames(value) {
  return new Set(String(value ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean));
}

/**
 * The upstream response headers except those this hop owns.
 * @param {import("node:http").IncomingHttpHeaders} headers
 */
function responseHeaders(headers) {
  /** @type {Record<string, string | string[]>} */
  const selected = {};
  const connectionOwnedNames = connectionHeaderNames(headers.connection);
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || TRANSPORT_OWNED_NAMES.has(lower) || connectionOwnedNames.has(lower)) {
      continue;
    }
    selected[name] = value;
  }
  return selected;
}

/**
 * @param {ServerResponse} response
 * @param {number} status
 */
function sendEmpty(response, status) {
  response.writeHead(status, { "Content-Length": "0" });
  response.end();
}

/**
 * @param {ServerResponse} response
 * @param {number} status
 * @param {string} code
 */
function sendError(response, status, code) {
  const body = Buffer.from(JSON.stringify({
    error: {
      message: code,
      type: "invalid_request_error",
      code
    }
  }));
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": String(body.length)
  });
  response.end(body);
}

/** @param {ServerResponse} response */
function waitForDrain(response) {
  return /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("downstream closed"));
    };
    const onError = () => {
      cleanup();
      reject(new Error("downstream write failed"));
    };
    const cleanup = () => {
      response.off("drain", onDrain);
      response.off("close", onClose);
      response.off("error", onError);
    };
    response.once("drain", onDrain);
    response.once("close", onClose);
    response.once("error", onError);
  }));
}

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 * @param {URL} target
 * @param {string[]} manifestNames
 * @param {string} traceId
 */
function forward(request, response, target, manifestNames, traceId) {
  const transport = target.protocol === "https:" ? https : http;
  let responseStarted = false;
  const lifecycle = createTransportLifecycle({
    traceId,
    // A server request always has a method; the type leaves it optional.
    method: request.method ?? "",
    origin: target.origin,
    onFinish: (outcome) => emitTransportEvent("egress_transport_outcome", outcome)
  });

  const upstreamRequest = transport.request(target, {
    method: request.method,
    headers: selectedRequestHeaders(request, manifestNames)
  });

  attachRequestRuntime({
    request,
    lifecycle,
    cancelUpstream: () => upstreamRequest.destroy()
  });
  attachDownstreamRuntime({
    response,
    lifecycle,
    cancelUpstream: () => upstreamRequest.destroy()
  });

  upstreamRequest.once("response", async (upstreamResponse) => {
    responseStarted = true;
    const status = upstreamResponse.statusCode ?? 502;
    lifecycle.recordUpstreamHeaders(status);
    const selectedResponseHeaders = responseHeaders(upstreamResponse.headers);
    try {
      response.writeHead(
        status,
        upstreamResponse.statusMessage,
        selectedResponseHeaders
      );
    } catch {
      lifecycle.finish("downstream_error");
      upstreamResponse.destroy();
      response.destroy();
      return;
    }
    try {
      for await (const chunk of upstreamResponse) {
        lifecycle.recordUpstreamRead(chunk.length);
        try {
          const needsDrain = !response.write(chunk, (error) => {
            if (error) {
              lifecycle.finish("downstream_error");
              upstreamResponse.destroy();
            }
          });
          lifecycle.recordDownstreamSubmit(chunk.length);
          if (needsDrain) {
            await waitForDrain(response);
          }
        } catch {
          lifecycle.finish("downstream_error");
          upstreamResponse.destroy();
          response.destroy();
          return;
        }
      }
      try {
        response.end(() => lifecycle.finish("completed"));
      } catch {
        lifecycle.finish("downstream_error");
        response.destroy();
      }
    } catch {
      lifecycle.finish("upstream_error");
      upstreamResponse.destroy();
      if (!response.writableEnded) {
        response.destroy();
      }
    }
  });

  upstreamRequest.once("error", () => {
    const outcome = lifecycle.finish("upstream_error");
    if (outcome.transport_outcome === "upstream_request_failed") {
      if (!responseStarted && !response.headersSent && !response.destroyed) {
        sendEmpty(response, 502);
      }
    }
  });

  if (request.method === "GET") {
    request.resume();
    upstreamRequest.end();
  } else {
    request.pipe(upstreamRequest);
  }
}

/**
 * @param {IncomingMessage} request
 * @param {ServerResponse} response
 */
function handleRequest(request, response) {
  // A connection with an admitted response can still receive pipelined requests.
  if (draining) {
    response.setHeader("Connection", "close");
    sendEmpty(response, 503);
    return;
  }
  response.once("finish", () => {
    if (draining) setImmediate(() => server.closeIdleConnections());
  });
  if (request.method === "GET" && request.url === "/healthz" && request.headers[egressProtocol.originHeader] === undefined) {
    const body = Buffer.from("ok\n");
    response.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": String(body.length)
    });
    response.end(body);
    return;
  }
  if (!hasValidSecret(request)) {
    sendError(response, 401, ERRORS.invalidSecret);
    return;
  }
  const target = targetUrl(request);
  if (!target) {
    sendError(response, 403, ERRORS.invalidOrigin);
    return;
  }
  let manifestNames;
  try {
    manifestNames = parseManifest(request);
  } catch (error) {
    const code = error instanceof ManifestError ? error.code : ERRORS.invalidManifest;
    sendError(response, 400, code);
    return;
  }
  const traceId = transportTraceId(request);
  if (!traceId) {
    sendError(response, 400, ERRORS.invalidTrace);
    return;
  }
  emitTransportEvent("egress_request_accepted", { transport_trace_id: traceId, method: request.method, origin: target.origin });
  forward(request, response, target, manifestNames, traceId);
}

const server = http.createServer(handleRequest);

function startDrain() {
  if (draining) return;
  draining = true;
  const deadline = setTimeout(() => {
    process.stderr.write('{"event":"egress_drain_timeout"}\n');
    server.closeAllConnections();
    http.globalAgent.destroy();
    https.globalAgent.destroy();
    process.exit(1);
  }, drainTimeoutMs);
  server.close(() => clearTimeout(deadline));
  process.stderr.write('{"event":"egress_drain_started"}\n');
}

process.on("SIGTERM", startDrain);
process.on("SIGINT", startDrain);

server.listen(port, bindHost, () => {
  process.stderr.write(`egress-proxy listening on ${bindHost}:${port}\n`);
});
