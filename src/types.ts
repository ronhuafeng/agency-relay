import type { UpstreamEgress } from "./plans/upstreams";

export interface AppDependencies {
  fetch: typeof fetch;
  now: () => Date;
}

export interface RequestContext {
  /** Set by the egress wrapper to the egress the request's last upstream fetch used. */
  egress?: UpstreamEgress;
  /** Set when admission binds a credential: the connection and, for a personal one, its generation. */
  credential?: { id: string; generation?: number };
  /** A console verification attempt: its audit row is kept out of real-traffic totals. */
  probe?: true;
  requestId: string;
  startedAt: number;
  clientRequestId?: string;
  /**
   * Worker-generated trace of a request that matched an Execution Plan at ingress, shared by its
   * ingress, dispatch, egress and terminal events. Never the client-supplied request id.
   */
  traceId?: string;
  /** The Execution Plan the request matched at ingress. */
  planId?: string;
  /** Set when a forwarder starts the upstream fetch. */
  dispatched?: true;
  /** End-user authentication completion; request-local timing only. */
  authCompletedAt?: number;
  sessionId?: string;
  threadId?: string;
}
