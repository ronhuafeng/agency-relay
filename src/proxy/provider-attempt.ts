/**
 * Deep Module for Provider Attempt admission and terminal completion.
 * Callers receive one provider credential and report one terminal outcome;
 * this Module owns gate order, account identity, persistence order,
 * exactly-once scheduling, failure isolation, and credential stamps.
 */
import { admissionLookupHash } from "../usage/admission-receipts";
import { generateId } from "../crypto";
import { resolveCredentialSlot } from "../auth/slots";
import { commitProviderAttemptAccounting } from "../usage/accounting";
import type { ExecutionPlan } from "../plans/execution-plans";
import { consumeSurfaceCredits } from "../auth/credits";
import { enforceCodexDailyUsage } from "../codex/daily-usage";
import type { AuthenticatedUser } from "../auth/types";
import type { TransportObservation } from "./observation";
import type { CapturedResponseUsage } from "../usage/types";
import type { RequestContext } from "../types";
import { logProviderAttemptOutcome } from "./attempt-outcome-log";

export interface ProviderAttemptOutcome {
  requestStatus: "ok" | "error";
  upstreamStatus: number | null;
  errorCode: string | null;
  usage?: CapturedResponseUsage | null;
  observation?: TransportObservation;
}

export interface ProviderAttemptCommitResult {
  accountingCommitted: boolean;
}

export interface AdmittedProviderAttempt {
  readonly credential: {
    readonly accessToken: string;
    readonly upstreamAccountId?: string;
    /** Metadata identity only. Never send this Relay-owned id upstream. */
    readonly credentialId: string;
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
 * Credit charge, and bind the resulting credential to one terminal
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
  authorizeResource?: (credentialId: string) => Promise<void>;
}): Promise<AdmittedProviderAttempt> {
  const credentialStartedAt = input.now().getTime();
  const slot = await resolveCredentialSlot(input.env, input.plan.credentialSlot, {
    apiKeyId: input.auth.apiKey.id,
    personalOnly: input.plan.personalOnly,
    surfaceGrant: input.plan.surfaceGrant
  });
  const expected=input.requestContext.verification;
  if(expected && (expected.connection!==slot.credentialId || expected.generation!==slot.personalCredentialGeneration)) throw new Error("Connection changed");
  await input.authorizeResource?.(slot.credentialId);
  const admissionStartedAt = input.now();
  if (slot.dailyUsagePolicy && input.plan.creditCharge > 0) {
    await enforceCodexDailyUsage(input.env, input.fetch, slot.credentialId, slot.dailyUsagePolicy, {
      access_token: slot.accessToken, upstream_account_id: slot.upstreamAccountId
    }, admissionStartedAt, input.now, input.signal);
  }
  const attemptId = generateId("audit");
  const lookupHash = input.plan.admissionReceipt
    ? await admissionLookupHash(input.env, input.auth.user.id, input.auth.apiKey.id, input.requestContext.clientRequestId) : null;
  await consumeSurfaceCredits(input.env, {
    user_id: input.auth.user.id,
    surface_grant: input.plan.surfaceGrant,
    plan_id: input.plan.id,
    credit_charge: input.plan.creditCharge,
    attempt_id: attemptId,
    key_id: input.auth.apiKey.id,
    credential_id: slot.credentialId,
    lookup_hash: lookupHash,
    personal_credential_generation: slot.personalCredentialGeneration
  }, admissionStartedAt);
  const admittedAt = input.now().getTime();
  const timing: ProviderAttemptAdmissionTiming = {
    auth_ms: input.requestContext.authCompletedAt === undefined
      ? null
      : elapsedMs(input.requestContext.authCompletedAt, input.requestContext.startedAt),
    credential_slot_ms: elapsedMs(admissionStartedAt.getTime(), credentialStartedAt),
    credit_admission_ms: elapsedMs(admittedAt, admissionStartedAt.getTime()),
    request_to_admission_ms: elapsedMs(admittedAt, input.requestContext.startedAt)
  };

  const lifecycle = createProviderAttemptLifecycle({
    ...input,
    attemptId,
    credentialId: slot.credentialId,
    timing
  });
  return {
    credential: {
      accessToken: slot.accessToken,
      ...(slot.upstreamAccountId ? { upstreamAccountId: slot.upstreamAccountId } : {}),
      credentialId: slot.credentialId
    },
    timing,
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
  credentialId?: string | null;
  timing: ProviderAttemptAdmissionTiming;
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
    credentialId?: string | null;
    timing: ProviderAttemptAdmissionTiming;
  },
  outcome: ProviderAttemptOutcome
): Promise<ProviderAttemptCommitResult> {
  const completedAt = input.now();
  const accountingAt = new Date(input.requestContext.startedAt);
  const usage = input.plan.usageObserver === "responses"
    ? outcome.usage ?? null
    : null;

  const observation = input.plan.usageObserver === "responses" ? outcome.observation : undefined;
  let accountingCommitted = true;
  try {
    await commitProviderAttemptAccounting(input.env, {
      audit_id: input.attemptId,
      egress:input.requestContext.egress,
      probe:!!input.requestContext.verification,
      request_id: input.requestContext.requestId,
      plan_id: input.plan.id,
      user_id: input.auth.user.id,
      key_id: input.auth.apiKey.id,
      credential_id: input.credentialId ?? null,
      status: outcome.requestStatus,
      upstream_status: outcome.upstreamStatus,
      error_code: outcome.errorCode,
      latency_ms: Math.max(0, completedAt.getTime() - input.requestContext.startedAt),
      usage_observer: input.plan.usageObserver,
      usage_capture: usage,
      terminal_event: observation?.observation_status === "ok" && !observation.client_aborted
        ? observation.terminal_event : null
    }, accountingAt);
  } catch {
    accountingCommitted = false;
    console.error(JSON.stringify({
      event: "request_accounting_failed",
      plan_id: input.plan.id
    }));
  }

  logProviderAttemptOutcome({
    requestContext: input.requestContext,
    planId: input.plan.id,
    userId: input.auth.user.id,
    keyId: input.auth.apiKey.id,
    credentialId: input.credentialId ?? null,
    status: outcome.requestStatus,
    upstreamStatus: outcome.upstreamStatus,
    errorCode: outcome.errorCode,
    accountingCommitted,
    completedAt: completedAt.getTime(),
    timing: input.timing,
    observation: outcome.observation
  });
  return { accountingCommitted };
}
