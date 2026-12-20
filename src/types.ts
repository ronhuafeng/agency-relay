export interface AppDependencies {
  fetch: typeof fetch;
  now: () => Date;
}

export interface RequestContext {
  egress?: "proxy" | "direct";
  verification?: { connection:string; generation?:number };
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
