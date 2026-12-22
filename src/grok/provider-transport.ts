import { asRecord } from "../records";
import type { ExecutionPlan } from "../plans/execution-plans";
import { upstreamUrl } from "../plans/plan-paths";
import { type ProxyUpstreamCredentials } from "../proxy/adapter";
import { admitProviderAttempt, type AdmittedProviderAttempt } from "../proxy/provider-attempt";
import { type AuthenticatedUser } from "../auth/types";
import { type AppDependencies, type RequestContext } from "../types";

export function parseJsonObject(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return asRecord(value);
  } catch {
    return null;
  }
}

export function unixSecondsToIso(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return null;
  }
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Admit the attempt, then name where it goes and the credential it carries. */
export async function beginGrokProviderAttempt(
  request: Request,
  env: Env,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: AppDependencies,
  requestContext: RequestContext,
  auth: AuthenticatedUser,
  plan: ExecutionPlan
): Promise<{ attempt: AdmittedProviderAttempt; target: URL; credentials: ProxyUpstreamCredentials }> {
  const attempt = await admitProviderAttempt({
    env, ctx, now: deps.now, fetch: deps.fetch, requestContext, auth, plan, request
  });
  return {
    attempt,
    target: upstreamUrl(plan, new URL(request.url)),
    credentials: grokCredentials(plan, attempt)
  };
}

function grokCredentials(plan: ExecutionPlan, attempt: AdmittedProviderAttempt): ProxyUpstreamCredentials {
  const credentials: ProxyUpstreamCredentials = {
    accessToken: attempt.credential.accessToken,
    clientIdentity: attempt.clientIdentity
  };
  if (
    plan.usageObserver === "image"
    || plan.usageObserver === "video"
    || plan.mode === "file_upload"
  ) {
    // Control responses must stay bounded and directly JSON-observable while
    // the original bytes are replayed unchanged to the caller.
    credentials.extraHeaders = [["Accept-Encoding", "identity"]];
  }
  return credentials;
}
