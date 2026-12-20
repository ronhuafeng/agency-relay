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
  /** Worker-generated trace shared by Codex Responses ingress, dispatch and outcome. */
  codexResponsesTraceId?: string;
  codexResponsesDispatched?: true;
  /** End-user authentication completion; request-local timing only. */
  authCompletedAt?: number;
  userId?: string;
  apiKeyId?: string;
  sessionId?: string;
  threadId?: string;
}
