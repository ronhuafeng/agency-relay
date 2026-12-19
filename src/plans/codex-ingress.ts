/**
 * Exact legacy Codex path aliases.
 * One canonical Execution Plan stays the authority. This map does not
 * parse bodies, invent upstreams, or match prefixes.
 */
import { CODEX_API_HOSTNAME } from "./execution-plans";

const CODEX_LEGACY_PATH_ALIASES: ReadonlyMap<string, string> = new Map([
  ["/v1/memories/trace_summarize", "/backend-api/codex/memories/trace_summarize"],
  ["/codex/config/bundle", "/backend-api/codex/config/bundle"],
  ["/v1/alpha/search", "/backend-api/codex/alpha/search"],
  ["/backend-api/estuary/content/", "/backend-api/estuary/content"],
  ["/v1/realtime", "/backend-api/codex/realtime"],
  ["/v1/audio/speech", "/backend-api/codex/audio/speech"],
  ["/backend-api/codex/audio/transcriptions", "/backend-api/transcribe"],
  ["/v1/images/generations", "/backend-api/codex/images/generations"],
  ["/v1/images/edits", "/backend-api/codex/images/edits"],
  ["/v1/files", "/backend-api/files"],
  ["/v1/models", "/backend-api/codex/models"],
  ["/v1/responses", "/backend-api/codex/responses"],
  ["/v1/realtime/calls", "/backend-api/codex/realtime/calls"],
  ["/v1/live", "/backend-api/codex/live"],
  ["/v1/audio/transcriptions", "/backend-api/transcribe"]
]);

/**
 * On the Codex host only, rewrite an exact historical pathname onto its
 * canonical plan path. Method and Upgrade stay on the request so plan
 * matching still rejects the wrong combination. Other hosts are unchanged.
 */
export function codexIngressRequest(request: Request): Request {
  const url = new URL(request.url);
  if (url.hostname.toLowerCase() !== CODEX_API_HOSTNAME) {
    return request;
  }
  const canonical = CODEX_LEGACY_PATH_ALIASES.get(url.pathname)
    ?? (/^\/v1\/live\/[A-Za-z0-9_-]{1,200}$/.test(url.pathname)
      ? url.pathname.replace("/v1/", "/backend-api/codex/")
      : /^\/v1\/files\/[A-Za-z0-9_-]{1,200}\/uploaded$/.test(url.pathname)
        ? url.pathname.replace("/v1/", "/backend-api/")
        : null);
  if (!canonical) {
    return request;
  }
  url.pathname = canonical;
  return new Request(url, request);
}
