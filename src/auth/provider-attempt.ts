/**
 * Deep Module for Provider Attempt admission and terminal completion.
 * Callers receive one provider credential and report one terminal outcome;
 * this Module owns gate order, account identity, persistence order,
 * exactly-once scheduling, failure isolation, and Subscription Account stamps.
 */
import { admissionLookupHash } from "../usage/admission-receipts";
import { generateId } from "../crypto";
import { resolveCredentialSlot } from "./slots";
import { commitProviderAttemptAccounting } from "../usage/accounting";
import { isChatgptProductionSlot, publicExecutionPlanPath, type ExecutionPlan } from "../plans/execution-plans";
import { planAuditFields } from "../plans/audit";
import { stampSubscriptionProviderAttempt } from "./subscription-accounts";
import { consumeExecutionPlanCredits } from "./credits";
import { enforceCodexDailyUsage } from "../codex/daily-usage";
import type { AuthenticatedUser } from "./types";
import type { CodexTransportObservation } from "../codex/types";
import type { CapturedResponseUsage } from "../usage/types";
import type { RequestContext } from "../types";

export type ProviderResult = "accepted" | "rejected" | "transport_error";

export interface ProviderAttemptOutcome {
  requestStatus: "ok" | "error";
  providerResult: ProviderResult;
  upstreamStatus: number | null;
  errorCode: string | null;
  resolvedModel?: string | null;
  usage?: CapturedResponseUsage | null;
  observation?: Pick<CodexTransportObservation,
    "observation_status" | "observation_error_code" | "terminal_event" | "client_aborted">;
}

export interface ProviderAttemptCommitResult {
  accountingCommitted: boolean;
  subscriptionStamped: boolean | null;
}

export interface AdmittedProviderAttempt {
  readonly credential: {
    readonly accessToken: string;
    readonly accountId?: string;
    /** Metadata identity only. Never send this Relay-owned id upstream. */
    readonly physicalAccountId: string;
  };
  readonly timing: ProviderAttemptAdmissionTiming;
  complete(outcome: ProviderAttemptOutcome): Promise<ProviderAttemptCommitResult>;
}

export interface ProviderAttemptAdmissionTiming {
  readonly auth_ms: number | null;
  readonly credential_slot_ms: number;
  readonly credit_admission_ms: number;
  readonly request_to_admission_ms: number;
}

/**
 * Resolve the Execution Plan Credential Slot, atomically admit its Surface
 * Credit charge, and bind the resulting physical account to one terminal
 * Provider Attempt lifecycle. No provider request can precede this gate.
 */
export async function admitProviderAttempt(input: {
  env: Env;
  ctx: Pick<ExecutionContext, "waitUntil">;
  now: () => Date;
  /** The egress-wrapped fetch; the daily-usage gate reads the account's allowance through it. */
  fetch: typeof fetch;
  requestContext: RequestContext;
  auth: AuthenticatedUser;
  plan: ExecutionPlan;
  signal?: AbortSignal;
  authorizeResource?: (physicalAccountId: string) => Promise<void>;
}): Promise<AdmittedProviderAttempt> {
  const credentialStartedAt = input.now().getTime();
  const slot = await resolveCredentialSlot(input.env, input.plan.credentialSlot, {
    apiKeyId: input.auth.apiKey.id,
    personalOnly: input.plan.personalOnly,
    surfaceGrant: input.plan.surfaceGrant
  });
  await input.authorizeResource?.(slot.physicalAccountId);
  const admissionStartedAt = input.now();
  if (slot.dailyUsagePolicy && input.plan.creditCharge > 0) {
    await enforceCodexDailyUsage(input.env, input.fetch, slot.physicalAccountId, slot.dailyUsagePolicy, {
      access_token: slot.accessToken, account_id: slot.accountId
    }, admissionStartedAt, input.now, input.signal);
  }
  const attemptId = generateId("audit");
  const lookupHash = input.plan.admissionReceipt
    ? await admissionLookupHash(input.env, input.auth.user.id, input.auth.apiKey.id, input.requestContext.clientRequestId) : null;
  await consumeExecutionPlanCredits(
    input.env,
    input.auth.user.id,
    input.plan,
    admissionStartedAt,
    {
      attemptId, keyId: input.auth.apiKey.id, accountId: slot.physicalAccountId, lookupHash,
      personalCredentialGeneration: slot.personalCredentialGeneration
    }
  );
  const admittedAt = input.now().getTime();

  const lifecycle = createProviderAttemptLifecycle({
    ...input,
    attemptId,
    physicalAccountId: slot.physicalAccountId
  });
  return {
    credential: {
      accessToken: slot.accessToken,
      ...(slot.accountId ? { accountId: slot.accountId } : {}),
      physicalAccountId: slot.physicalAccountId
    },
    timing: {
      auth_ms: input.requestContext.authCompletedAt === undefined
        ? null
        : elapsedMs(input.requestContext.authCompletedAt, input.requestContext.startedAt),
      credential_slot_ms: elapsedMs(admissionStartedAt.getTime(), credentialStartedAt),
      credit_admission_ms: elapsedMs(admittedAt, admissionStartedAt.getTime()),
      request_to_admission_ms: elapsedMs(admittedAt, input.requestContext.startedAt)
    },
    complete: lifecycle.complete
  };
}

function elapsedMs(completedAt: number, startedAt: number): number {
  return Math.max(0, completedAt - startedAt);
}

function createProviderAttemptLifecycle(input: {
  attemptId: string;
  env: Env;
  ctx: Pick<ExecutionContext, "waitUntil">;
  now: () => Date;
  requestContext: RequestContext;
  auth: AuthenticatedUser;
  plan: ExecutionPlan;
  physicalAccountId?: string | null;
}): Pick<AdmittedProviderAttempt, "complete"> {
  let completion: Promise<ProviderAttemptCommitResult> | undefined;
  let terminalFingerprint: string | undefined;

  return {
    complete(outcome) {
      const fingerprint = JSON.stringify(outcome);
      if (completion) {
        if (fingerprint !== terminalFingerprint) {
          console.error(JSON.stringify({
            event: "provider_attempt_conflict",
            plan_id: input.plan.id
          }));
        }
        return completion;
      }

      terminalFingerprint = fingerprint;
      completion = commitTerminalOutcome(input, outcome);
      input.ctx.waitUntil(completion);
      return completion;
    }
  };
}

async function commitTerminalOutcome(
  input: {
    attemptId: string;
    env: Env;
    now: () => Date;
    requestContext: RequestContext;
    auth: AuthenticatedUser;
    plan: ExecutionPlan;
    physicalAccountId?: string | null;
  },
  outcome: ProviderAttemptOutcome
): Promise<ProviderAttemptCommitResult> {
  const completedAt = input.now();
  const accountingAt = new Date(input.requestContext.startedAt);
  const codexAuthId = isChatgptProductionSlot(input.plan.credentialSlot)
    ? input.physicalAccountId ?? null
    : null;
  const usage = input.plan.usageObserver === "responses"
    ? outcome.usage ?? null
    : null;

  const observation = input.plan.usageObserver === "responses" ? outcome.observation : undefined;
  let accountingCommitted = true;
  try {
    await commitProviderAttemptAccounting(input.env, {
      audit_id: input.attemptId,
      request_id: input.requestContext.requestId,
      route_profile_id: input.plan.id,
      route: publicExecutionPlanPath(input.plan),
      user_id: input.auth.user.id,
      key_id: input.auth.apiKey.id,
      codex_auth_id: codexAuthId,
      status: outcome.requestStatus,
      upstream_status: outcome.upstreamStatus,
      error_code: outcome.errorCode,
      session_id: input.requestContext.sessionId ?? null,
      thread_id: input.requestContext.threadId ?? null,
      latency_ms: Math.max(0, completedAt.getTime() - input.requestContext.startedAt),
      usage_observer: input.plan.usageObserver,
      usage_capture: usage,
      terminal_event: observation?.observation_status === "ok" && !observation.client_aborted
        ? observation.terminal_event : null,
      observation_error_code: observation?.observation_error_code ?? null,
      ...planAuditFields(input.plan, {
        physicalAccountId: input.physicalAccountId,
        resolvedModel: outcome.resolvedModel ?? usage?.model ?? null
      })
    }, accountingAt);
  } catch {
    accountingCommitted = false;
    console.error(JSON.stringify({
      event: "request_accounting_failed",
      plan_id: input.plan.id
    }));
  }

  const accountId = input.physicalAccountId;
  if (!accountId || isChatgptProductionSlot(input.plan.credentialSlot)) {
    return { accountingCommitted, subscriptionStamped: null };
  }

  let subscriptionStamped = true;
  try {
    await stampSubscriptionProviderAttempt(
      input.env,
      accountId,
      outcome.providerResult === "accepted" ? "success" : "failure",
      completedAt
    );
  } catch {
    subscriptionStamped = false;
    console.error(JSON.stringify({
      event: "subscription_attempt_metadata_failed",
      plan_id: input.plan.id
    }));
  }
  return { accountingCommitted, subscriptionStamped };
}
