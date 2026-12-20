import { vault } from "../codex/personal-subscriptions";
/**
 * Current Credential Slot resolution.
 * Slot is a code-owned plan reference — not a D1 table or pool.
 * Model traffic never bootstraps from Worker Secrets.
 */
import { XAI_SURFACE, xaiAccessDenied } from "./xai-access";
import { getApiKeySurfaceCredential } from "./bindings";
import { credentialServes } from "./credential-policy";
import { CODEX_OAUTH } from "./oauth";
import { HttpError } from "../errors";
import { getCredential } from "./credentials";
import { tokenAuthority } from "./token-authority-stub";
import { readTokenResult } from "./token-result";
import {
  type CredentialSlotId
} from "../plans/execution-plans";

export interface SlotCredentialMetadata {
  status: string;
  admission_state?: "enabled" | "paused";
  capability_source?: string;
}

/** The same pre-token metadata boundary is used by admission and member reads. */
export function assertSlotCredentialMetadata(slot: CredentialSlotId, credential: SlotCredentialMetadata | null): asserts credential is SlotCredentialMetadata {
  const source = slot;
  if (!credential) throw new HttpError(503, "The bound credential does not exist", "server_error", "missing_credential");
  if (source !== "chatgpt" && credential.capability_source !== source) {
    throw new HttpError(500, "The bound credential is incompatible", "server_error", "invalid_credential_binding");
  }
  if (source === "chatgpt" && credential.admission_state === "paused") throw new HttpError(503, "This ChatGPT credential is paused by an administrator. Ask an administrator to resume it.", "server_error", "credential_paused");
  if (credential.status === "reauth_required") throw new HttpError(401, "The credential requires reauthorization", "authentication_error", "reauth_required");
  if (!credentialServes(credential.status)) {
    throw new HttpError(401, "The credential is not active", "authentication_error", "credential_inactive");
  }
}

export interface ResolvedSlotCredential {
  accessToken: string;
  personalCredentialGeneration?: number;
  /** The provider's account id the token belongs to. */
  upstreamAccountId?: string;
  /** The bound credential's id. */
  credentialId: string;
  dailyUsagePolicy?: string;
}

export async function resolveCredentialSlot(
  env: Env,
  slot: CredentialSlotId,
  input: { apiKeyId: string; surfaceGrant: string; personalOnly?: boolean }
): Promise<ResolvedSlotCredential> {
  const source = slot;
  const binding = await getApiKeySurfaceCredential(env, input.apiKeyId, input.surfaceGrant);
  if (!binding) {
    throw new HttpError(
      503,
      "API key has no credential binding for this Surface",
      "server_error",
      "missing_credential_binding"
    );
  }
  const credentialId = binding.credential_id;

  if (input.surfaceGrant === XAI_SURFACE) {
    const grant = await env.DB.prepare(`SELECT 1 FROM xai_connection_access g JOIN api_keys k ON k.user_id = g.user_id
      WHERE k.id = ? AND g.granted = 1 AND g.credential_id = ?`).bind(input.apiKeyId, credentialId).first();
    if (!grant) throw xaiAccessDenied();
  }

  if (source === "chatgpt") {
    const credential = await getCredential(env, "chatgpt", credentialId);
    if(!credential) {
      const owned = await env.DB.prepare(`SELECT c.vault_id, p.credential_generation FROM usable_personal_codex_connections p
        JOIN personal_codex_connections c USING(credential_id) JOIN api_keys k ON k.user_id=p.owner_user_id
        JOIN api_key_surface_credentials b ON b.api_key_id=k.id AND b.credential_id=p.credential_id
        WHERE p.credential_id=? AND k.id=? AND b.surface_grant=? AND p.client_id=?`)
        .bind(credentialId,input.apiKeyId,input.surfaceGrant,CODEX_OAUTH.clientId).first<{vault_id:string;credential_generation:number}>();
      if(!owned) throw new HttpError(403,"Bound ChatGPT connection is unavailable","authentication_error","personal_connection_unavailable");
      const fresh=readTokenResult(await vault(env,owned.vault_id).getPersonalAccessToken(credentialId,owned.vault_id,input.apiKeyId,owned.credential_generation));
      return { accessToken: fresh.access_token, upstreamAccountId: fresh.upstream_account_id, credentialId, personalCredentialGeneration: owned.credential_generation };
    }
    if (input.personalOnly) {
      throw new HttpError(403, "This operation requires a personal ChatGPT connection", "invalid_request_error", "personal_connection_required");
    }
    assertSlotCredentialMetadata(slot, credential);
    const fresh = readTokenResult(await tokenAuthority(env, "chatgpt", credentialId).fresh());
    return {
      accessToken: fresh.access_token,
      ...(fresh.upstream_account_id ? { upstreamAccountId: fresh.upstream_account_id } : {}),
      credentialId,
      ...(credential.daily_usage_policy ? { dailyUsagePolicy: credential.daily_usage_policy } : {})
    };
  }

  const credential = await getCredential(env, "grok", credentialId);
  assertSlotCredentialMetadata(slot, credential);

  try {
    const fresh = readTokenResult(await tokenAuthority(env, "grok", credential.id).fresh());
    return {
      accessToken: fresh.access_token,
      credentialId,
      ...(fresh.upstream_account_id ? { upstreamAccountId: fresh.upstream_account_id } : {})
    };
  } catch (error) {
    if (error instanceof HttpError && error.code === "missing_credential_token") {
      throw new HttpError(
        503,
        "Credential Slot has no encrypted token; import via admin",
        "server_error",
        "missing_credential_token"
      );
    }
    throw error;
  }
}
