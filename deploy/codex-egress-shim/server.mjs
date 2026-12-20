#!/usr/bin/env node

import { timingSafeEqual } from "node:crypto";
import http from "node:http";
import https from "node:https";
import egressProtocol from "./egress-protocol.json" with { type: "json" };
import { attachDownstreamRuntime, attachRequestRuntime } from "./node-transport-adapter.mjs";
import { createTransportLifecycle } from "./transport-lifecycle.mjs";

// A forward proxy for the Worker. The Worker decides what is sent where: each request keeps its upstream
// path and query and names its upstream origin in a control header. This process only authenticates the
// Worker, forwards the manifest's headers to that origin and reports redacted transport outcomes. It
// holds no list of routes or upstreams, so neither a new operation nor a new upstream needs a release.
const CONTROL_HEADERS = [
  egressProtocol.secretHeader,
  egressProtocol.manifestHeader,
  egressProtocol.originHeader,
  egressProtocol.routeHeader,
  egressProtocol.transportTrace.header
];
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
const FORBIDDEN_MANIFEST_NAMES = new Set([
  ...HOP_BY_HOP_HEADERS,
  "host",
  "content-length",
  ...CONTROL_HEADERS
]);
const RESPONSE_HEADER_DENYLIST = new Set([
  ...HOP_BY_HOP_HEADERS,
  "authorization",
  "chatgpt-account-id",
  "content-length",
  "cookie",
  "set-cookie",
  ...CONTROL_HEADERS
]);
const TRANSPORT_TRACE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// Diagnostics never carry a path. The Worker may label a request with a path template such as
// `/backend-api/tbo/{dot}`; a request without a usable label is logged as UNLABELED_ROUTE.
const ROUTE_LABEL_PATTERN = /^\/[A-Za-z0-9_.~{}:\/-]{0,300}$/;
const UNLABELED_ROUTE = "-";
// Upstreams are https. Tests reach a plain-HTTP loopback upstream only when this is set.
const ALLOW_LOOPBACK_UPSTREAM = process.env.CODEX_ALLOW_INSECURE_LOCAL_UPSTREAM === "1";

const bindHost = process.env.BIND_HOST ?? "127.0.0.1";
const port = Number.parseInt(process.env.PORT ?? "8789", 10);
const egressSecret = process.env.CODEX_EGRESS_SECRET ?? "";
const drainTimeoutMs = Number(process.env.CODEX_EGRESS_DRAIN_TIMEOUT_MS ?? 25_000);
let draining = false;

if (!egressSecret) {
  process.stderr.write("CODEX_EGRESS_SECRET is required\n");
  process.exit(1);
}
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  process.stderr.write("PORT must be a valid TCP port\n");
  process.exit(1);
}

if (!Number.isInteger(drainTimeoutMs) || drainTimeoutMs < 1 || drainTimeoutMs > 2_147_483_647) {
  process.stderr.write("CODEX_EGRESS_DRAIN_TIMEOUT_MS must be a positive timer interval in milliseconds\n");
  process.exit(1);
}

function singleHeader(request, name) {
  const values = request.headersDistinct[name] ?? [];
  return values.length === 1 ? values[0] : null;
}

/** The upstream URL a request names, or null. The origin header alone names the authority. */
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
  if (!/^\/(?!\/)/.test(request.url ?? "")) return null;
  const target = new URL(request.url, origin);
  return target.origin === origin ? target : null;
}

function routeLabel(request) {
  const label = singleHeader(request, egressProtocol.routeHeader);
  return label !== null && ROUTE_LABEL_PATTERN.test(label) ? label : UNLABELED_ROUTE;
}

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
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function parseManifest(request) {
  const values = request.headersDistinct[egressProtocol.manifestHeader] ?? [];
  if (values.length === 0) {
    throw new ManifestError(egressProtocol.errors.missingManifest);
  }
  if (values.length !== 1) {
    throw new ManifestError(egressProtocol.errors.duplicateManifest);
  }

  let names;
  try {
    names = JSON.parse(values[0]);
  } catch {
    throw new ManifestError(egressProtocol.errors.invalidManifest);
  }
  if (!Array.isArray(names) || names.length === 0) {
    throw new ManifestError(egressProtocol.errors.invalidManifest);
  }
  const headerName = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
  if (!names.every((name) => typeof name === "string" && headerName.test(name))) {
    throw new ManifestError(egressProtocol.errors.invalidManifest);
  }
  const normalized = [...new Set(names)].sort();
  if (normalized.length !== names.length || normalized.some((name, index) => name !== names[index])) {
    throw new ManifestError(egressProtocol.errors.invalidManifest);
  }
  const connectionOwnedNames = new Set(
    String(request.headers.connection ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
  if (names.some((name) => FORBIDDEN_MANIFEST_NAMES.has(name) || connectionOwnedNames.has(name))) {
    throw new ManifestError(egressProtocol.errors.internalManifest);
  }
  if (names.some((name) => request.headers[name] === undefined)) {
    throw new ManifestError(egressProtocol.errors.unsatisfiedManifest);
  }
  return names;
}

function selectedRequestHeaders(request, manifestNames) {
  return Object.fromEntries(manifestNames.map((name) => [name, request.headers[name]]));
}

function transportTraceMetadata(request) {
  const values = request.headersDistinct[egressProtocol.transportTrace.header] ?? [];
  if (values.length === 0) {
    return {
      transport_trace_id: null,
      transport_trace_status: egressProtocol.transportTrace.traceStatuses.missing
    };
  }
  if (values.length !== 1 || !TRANSPORT_TRACE_ID_PATTERN.test(values[0])) {
    return {
      transport_trace_id: null,
      transport_trace_status: egressProtocol.transportTrace.traceStatuses.invalid
    };
  }
  return {
    transport_trace_id: values[0],
    transport_trace_status: egressProtocol.transportTrace.traceStatuses.ok
  };
}

function createJsonLineOutcomeSink(writeLine) {
  return {
    emit(event) {
      writeLine(`${JSON.stringify(event)}\n`);
    }
  };
}

const transportOutcomeSink = createJsonLineOutcomeSink((line) => process.stderr.write(line));

function emitTransportEvent(outcomeSink, eventKind, event) {
  const allowlist = egressProtocol.transportTrace.eventFields[eventKind];
  const allowlistedEvent = Object.fromEntries(
    allowlist
      .filter((field) => Object.hasOwn(event, field))
      .map((field) => [field, event[field]])
  );
  try {
    outcomeSink.emit(allowlistedEvent);
  } catch {
    // A replacement or production sink must never change the proxied transport.
  }
}

function headerNameIsolationEvidence(receivedNames, selectedNames) {
  receivedNames = receivedNames.map((name) => name.toLowerCase()).sort();
  selectedNames = selectedNames.map((name) => name.toLowerCase()).sort();
  const selectedNameSet = new Set(selectedNames);
  return {
    received_names: receivedNames,
    selected_names: selectedNames,
    removed_names: receivedNames.filter((name) => !selectedNameSet.has(name))
  };
}

function headerIsolationEvidence(request, manifestNames) {
  return {
    manifest_names: [...manifestNames],
    ...headerNameIsolationEvidence(Object.keys(request.headers), manifestNames)
  };
}

function responseHeaders(headers) {
  const selected = {};
  const connectionOwnedNames = new Set(
    String(headers.connection ?? "")
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean)
  );
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || RESPONSE_HEADER_DENYLIST.has(lower) || connectionOwnedNames.has(lower)) {
      continue;
    }
    selected[name] = value;
  }
  return selected;
}

function responseHeaderIsolationEvidence(headers, selectedHeaders) {
  return {
    ...headerNameIsolationEvidence(Object.keys(headers), Object.keys(selectedHeaders)),
    received_media_type: responseMediaType(headers["content-type"]),
    selected_media_type: responseMediaType(selectedHeaders["content-type"])
  };
}

function responseMediaType(value) {
  if (value === undefined) {
    return "missing";
  }
  if (Array.isArray(value)) {
    return "http_other";
  }
  const mediaType = value.split(";", 1)[0].trim().toLowerCase();
  if (mediaType === "text/event-stream") {
    return "http_sse";
  }
  if (mediaType === "application/json" || mediaType.endsWith("+json")) {
    return "http_json";
  }
  return "http_other";
}

function sendEmpty(response, status) {
  response.writeHead(status, { "Content-Length": "0" });
  response.end();
}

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

function waitForDrain(response) {
  return new Promise((resolve, reject) => {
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
  });
}

function forward(request, response, target, auditPath, manifestNames, traceMetadata, outcomeSink) {
  const transport = target.protocol === "https:" ? https : http;
  let responseStarted = false;
  const lifecycle = createTransportLifecycle({
    traceMetadata,
    method: request.method,
    path: auditPath,
    onFinish: (outcome) => {
      emitTransportEvent(outcomeSink, "egressOutcome", {
        event: egressProtocol.transportTrace.events.egressOutcome,
        schema_version: egressProtocol.transportTrace.schemaVersion,
        ...outcome
      });
    }
  });
  process.stderr.write(`${JSON.stringify({
    event: "header_isolation",
    method: request.method,
    path: auditPath,
    ...headerIsolationEvidence(request, manifestNames)
  })}\n`);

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
    process.stderr.write(`${JSON.stringify({
      event: "response_header_isolation",
      method: request.method,
      path: auditPath,
      status,
      ...responseHeaderIsolationEvidence(upstreamResponse.headers, selectedResponseHeaders)
    })}\n`);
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
    if (outcome.transport_outcome === egressProtocol.transportTrace.outcomes.upstreamRequestFailed) {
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

function createRequestHandler(outcomeSink) {
  return (request, response) => {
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
      sendError(response, 401, egressProtocol.errors.invalidSecret);
      return;
    }
    const target = targetUrl(request);
    if (!target) {
      sendError(response, 403, egressProtocol.errors.invalidOrigin);
      return;
    }
    const route = routeLabel(request);
    let manifestNames;
    try {
      manifestNames = parseManifest(request);
    } catch (error) {
      const code = error instanceof ManifestError ? error.code : egressProtocol.errors.invalidManifest;
      sendError(response, 400, code);
      return;
    }
    const traceMetadata = transportTraceMetadata(request);
    emitTransportEvent(outcomeSink, "egressAccepted", {
      event: egressProtocol.transportTrace.events.egressAccepted,
      schema_version: egressProtocol.transportTrace.schemaVersion,
      ...traceMetadata,
      method: request.method,
      path: route
    });
    forward(request, response, target, route, manifestNames, traceMetadata, outcomeSink);
  };
}

const server = http.createServer(createRequestHandler(transportOutcomeSink));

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
  process.stderr.write(`codex-egress-shim listening on ${bindHost}:${port}\n`);
});
