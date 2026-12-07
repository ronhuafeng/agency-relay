import { personalCodexOperation } from "../codex/personal-interface";
import { hostedConfig, vault } from "../codex/personal-subscriptions";
/**
 * Current Credential Slot resolution.
 * Slot is a code-owned plan reference — not a D1 table or pool.
 * Model traffic never bootstraps from Worker Secrets.
 */
import { XAI_SURFACE, xaiAccessDenied } from "./xai-access";
import { credentialAccountId, getApiKeySurfaceCredential } from "./bindings";
import { getCodexAuth } from "../codex/credential-store";
import { HttpError } from "../errors";
import {
  getSubscriptionAccount,
  type CapabilitySource
} from "./subscription-accounts";
import type { TokenAuthority } from "./token-authority";
import { readTokenResult } from "./token-result";
import {
  slotSourceEnvironment,
  type CredentialSlotId
} from "../plans/execution-plans";

export interface SlotAccountMetadata {
  status: string;
  admission_state?: "enabled" | "paused";
  capability_source?: string;
  environment?: string;
}

/** The same pre-token metadata boundary is used by admission and member reads. */
export function assertSlotAccountMetadata(slot: CredentialSlotId, account: SlotAccountMetadata | null): asserts account is SlotAccountMetadata {
  const { source, environment } = slotSourceEnvironment(slot);
  if (!account) throw new HttpError(503, source === "chatgpt" ? "Bound ChatGPT Credential Account does not exist" : "Bound Subscription Account does not exist", "server_error", "missing_credential_account");
  if (source !== "chatgpt" && (account.capability_source !== source || account.environment !== environment)) {
    throw new HttpError(500, "Bound Subscription Account is incompatible", "server_error", "invalid_credential_binding");
  }
  if (source === "chatgpt" && account.admission_state === "paused") throw new HttpError(503, "This ChatGPT account is paused by an administrator. Ask an administrator to resume it.", "server_error", "credential_paused");
  if (account.status === "reauth_required") throw new HttpError(401, source === "chatgpt" ? "ChatGPT credential requires reauthorization" : "Subscription requires reauthorization", "authentication_error", "reauth_required");
  if (source === "chatgpt" ? account.status !== "active" && account.status !== "retiring" : ["revoked", "disabled", "pending_credential"].includes(account.status)) {
    throw new HttpError(401, source === "chatgpt" ? "ChatGPT Credential Account is not active" : "Subscription account is not active", "authentication_error", source === "chatgpt" ? "credential_inactive" : "subscription_inactive");
  }
}

export interface ResolvedSlotCredential {
  accessToken: string;
  personalPlan?: true;
  personalCredentialGeneration?: number;
  accountId?: string;
  /** Bound physical ChatGPT or Grok Credential Account id. */
  physicalAccountId: string;
  credentialSlot: CredentialSlotId;
  source: CapabilitySource;
  environment: "staging" | "production";
  dailyUsagePolicy?: string;
}

export async function resolveCredentialSlot(
  env: Env,
  slot: CredentialSlotId,
  input: { apiKeyId: string; surfaceGrant: string; planId?:string; beforeCredential?:(personalPlan:boolean)=>Promise<void> }
): Promise<ResolvedSlotCredential> {
  const { source, environment } = slotSourceEnvironment(slot);
  const binding = await getApiKeySurfaceCredential(env, input.apiKeyId, input.surfaceGrant);
  if (!binding) {
    throw new HttpError(
      503,
      "API key has no Credential Account binding for this Surface",
      "server_error",
      "missing_credential_binding"
    );
  }
  const physicalAccountId = credentialAccountId(binding, slot);

  if (input.surfaceGrant === XAI_SURFACE) {
    const grant = await env.DB.prepare(`SELECT 1 FROM xai_connection_access g JOIN api_keys k ON k.user_id = g.user_id
      WHERE k.id = ? AND g.granted = 1 AND g.account_id = ?`).bind(input.apiKeyId, physicalAccountId).first();
    if (!grant) throw xaiAccessDenied();
  }

  if (source === "chatgpt") {
    const account = await getCodexAuth(env, physicalAccountId);
    if(!account) {
      const cfg = hostedConfig(env);
      // A missing or misconfigured personal connection is never reinterpreted as shared.
      if(!cfg) assertSlotAccountMetadata(slot,account);
      const owned = await env.DB.prepare(`SELECT c.vault_id, p.credential_generation FROM usable_personal_codex_connections p
        JOIN personal_codex_connections c USING(codex_auth_id) JOIN api_keys k ON k.user_id=p.owner_user_id
        JOIN api_key_surface_credentials b ON b.api_key_id=k.id AND b.codex_auth_id=p.codex_auth_id
        WHERE p.codex_auth_id=? AND k.id=? AND b.surface_grant=? AND p.client_id=?`)
        .bind(physicalAccountId,input.apiKeyId,input.surfaceGrant,cfg!.clientId).first<{vault_id:string;credential_generation:number}>();
      if(!owned) throw new HttpError(403,"Bound ChatGPT connection is unavailable","authentication_error","personal_connection_unavailable");
      if(!personalCodexOperation(input.planId))
        throw new HttpError(403,"This operation is not supported by the personal ChatGPT plan.","invalid_request_error","personal_plan_unsupported");
      await input.beforeCredential?.(true);
      const fresh=readTokenResult(await vault(env,owned.vault_id).getPersonalAccessToken(physicalAccountId,owned.vault_id,input.apiKeyId,owned.credential_generation));
      return {accessToken:fresh.access_token,physicalAccountId,credentialSlot:slot,source,environment,personalPlan:true,personalCredentialGeneration:owned.credential_generation};
    }
    await input.beforeCredential?.(false);
    assertSlotAccountMetadata(slot, account);
    const fresh = readTokenResult(await env.TOKEN_AUTHORITY
      .get(env.TOKEN_AUTHORITY.idFromName(physicalAccountId))
      .getFreshAccessToken());
    return {
      accessToken: fresh.access_token,
      ...(fresh.account_id ? { accountId: fresh.account_id } : {}),
      physicalAccountId,
      credentialSlot: slot,
      source,
      environment,
      ...(account.daily_usage_policy ? { dailyUsagePolicy: account.daily_usage_policy } : {})
    };
  }

  const account = await getSubscriptionAccount(env, physicalAccountId).catch(() => null);
  assertSlotAccountMetadata(slot, account);

  try {
    const fresh = readTokenResult(await subscriptionTokenAuthority(env, account.id).getFreshSubscriptionCredential());
    return {
      accessToken: fresh.access_token,
      physicalAccountId,
      credentialSlot: slot,
      source,
      environment,
      ...(fresh.account_ref ? { accountId: fresh.account_ref } : {})
    };
  } catch (error) {
    if (error instanceof HttpError && error.code === "missing_subscription_credential") {
      throw new HttpError(
        503,
        "Credential Slot has no encrypted token; import via admin",
        "server_error",
        "missing_subscription_credential"
      );
    }
    throw error;
  }
}

function subscriptionTokenAuthority(env: Env, accountId: string): DurableObjectStub<TokenAuthority> {
  return env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(`subscription:${accountId}`));
}
