import egressProtocol from "../../deploy/egress-proxy/egress-protocol.json";
import type { TransportObservation } from "./observation";
import type { RequestContext } from "../types";

/** Observation fields the terminal event carries; null when the attempt was not observed. */
const OBSERVATION_FIELDS = [
  "upstream_headers_ms",
  "first_sse_chunk_ms",
  "first_sse_event_ms",
  "stream_duration_ms",
  "stream_bytes",
  "stream_chunks",
  "terminal_event",
  "client_aborted",
  "transport",
  "usage_captured",
  "observation_status",
  "observation_error_code",
  "observation_stage",
  "content_encoding"
] as const satisfies readonly (keyof TransportObservation)[];

export interface ProviderAttemptOutcomeRecord {
  requestContext: RequestContext;
  planId: string;
  userId: string;
  keyId: string;
  credentialId: string | null;
  status: "ok" | "error";
  upstreamStatus: number | null;
  errorCode: string | null;
  accountingCommitted: boolean;
  completedAt: number;
  timing: {
    readonly auth_ms: number | null;
    readonly credential_slot_ms: number;
    readonly credit_admission_ms: number;
    readonly request_to_admission_ms: number;
  };
  observation?: TransportObservation;
}

/**
 * The one metadata-only terminal event of a Provider Attempt, whatever its provider or transport.
 * Every duration counts from the Worker receiving the request. It never carries content, raw
 * headers, credentials or the client-supplied request id as a trace.
 */
export function logProviderAttemptOutcome(record: ProviderAttemptOutcomeRecord): void {
  const { requestContext: context, observation } = record;
  const observed = Object.fromEntries(OBSERVATION_FIELDS.map(field => [field, observation?.[field] ?? null]));
  console.log(JSON.stringify({
    event: "provider_attempt_outcome",
    // Joins the egress events of the same transport trace, so it shares their schema version.
    schema_version: egressProtocol.transportTrace.schemaVersion,
    transport_trace_id: observation?.transport_trace_id ?? context.traceId ?? null,
    request_id: context.requestId,
    plan_id: record.planId,
    user_id: record.userId,
    key_id: record.keyId,
    credential_id: record.credentialId,
    egress: context.egress ?? null,
    status: record.status,
    upstream_status: record.upstreamStatus,
    error_code: record.errorCode,
    accounting_committed: record.accountingCommitted,
    session_id: context.sessionId ?? null,
    thread_id: context.threadId ?? null,
    ingress_at_ms: context.startedAt,
    latency_ms: Math.max(0, record.completedAt - context.startedAt),
    ...record.timing,
    ...observed,
    upstream_error: observation?.upstream_error ?? null,
    requested_model: observation?.requested_model ?? null
  }));
}
