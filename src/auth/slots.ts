/**
 * Current Credential Slot resolution.
 * Slot is a code-owned plan reference — not a D1 table or pool.
 * Model traffic never bootstraps from Worker Secrets.
 */
import { XAI_SURFACE, xaiAccessDenied, xaiGrantedSql } from "./xai-access";
import { credentialServes, sharedCredentialSql, type CapabilitySource } from "./credential-policy";
import { HttpError } from "../errors";
import { CREDENTIAL_COLUMNS, type CredentialRow } from "./credentials";
import { personalGrantVault, tokenAuthority } from "./token-authority-stub";
import { readTokenResult } from "./token-result";
import { personalCodexUsableSql } from "./personal-codex-eligibility";

interface SlotCredentialMetadata {
  status: string;
  admission_state?: "enabled" | "paused";
  capability_source?: string;
}

/** The same pre-token metadata boundary is used by admission and member reads. */
export function assertSlotCredentialMetadata(source: CapabilitySource, credential: SlotCredentialMetadata | null): asserts credential is SlotCredentialMetadata {
  // Bindings name an existing credential, so an absent row means it does not serve this source.
  if (!credential || (source !== "chatgpt" && credential.capability_source !== source)) {
    throw new HttpError(500, "The bound credential is incompatible", "server_error", "invalid_credential_binding");
  }
  if (source === "chatgpt" && credential.admission_state === "paused") throw new HttpError(503, "This ChatGPT credential is paused by an administrator. Ask an administrator to resume it.", "server_error", "credential_paused");
  if (credential.status === "reauth_required") throw new HttpError(401, "The credential requires reauthorization", "authentication_error", "reauth_required");
  if (!credentialServes(credential.status)) {
    throw new HttpError(401, "The credential is not active", "authentication_error", "credential_inactive");
  }
}

interface ResolvedSlotCredential {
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
  source: CapabilitySource,
  input: { apiKeyId: string; surfaceGrant: string; personalOnly?: boolean }
): Promise<ResolvedSlotCredential> {
  const facts = await readSlotFacts(env, source, input.apiKeyId, input.surfaceGrant);
  if (!facts.credentialId) {
    throw new HttpError(
      503,
      "API key has no credential binding for this Surface",
      "server_error",
      "missing_credential_binding"
    );
  }
  const credentialId = facts.credentialId;

  if (input.surfaceGrant === XAI_SURFACE && !facts.xaiGranted) throw xaiAccessDenied();

  if (source === "chatgpt") {
    const credential = facts.credential;
    if(!credential) {
      const owned = facts.personal;
      if(!owned) throw new HttpError(403,"Bound ChatGPT connection is unavailable","authentication_error","personal_connection_unavailable");
      const fresh=readTokenResult(await personalGrantVault(env,owned.vault_id).getPersonalAccessToken(input.apiKeyId,owned.credential_generation));
      return { accessToken: fresh.access_token, upstreamAccountId: fresh.upstream_account_id, credentialId, personalCredentialGeneration: owned.credential_generation };
    }
    if (input.personalOnly) {
      throw new HttpError(403, "This operation requires a personal ChatGPT connection", "invalid_request_error", "personal_connection_required");
    }
    assertSlotCredentialMetadata(source, credential);
    const fresh = readTokenResult(await tokenAuthority(env, credentialId).fresh());
    return {
      accessToken: fresh.access_token,
      ...(fresh.upstream_account_id ? { upstreamAccountId: fresh.upstream_account_id } : {}),
      credentialId,
      ...(credential.daily_usage_policy ? { dailyUsagePolicy: credential.daily_usage_policy } : {})
    };
  }

  const credential = facts.credential;
  assertSlotCredentialMetadata(source, credential);

  try {
    const fresh = readTokenResult(await tokenAuthority(env, credential.id).fresh());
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

interface SlotFacts {
  credentialId: string | null;
  credential: CredentialRow | null;
  /** The usable personal connection the binding names, for a ChatGPT slot. */
  personal: { vault_id: string; credential_generation: number } | null;
  xaiGranted: boolean;
}

/**
 * Every D1 fact the slot gate needs, read in one round trip. Each statement is keyed by the
 * key's binding itself, so all of them describe the same binding in one consistent read; the
 * caller still applies the gates in their order. Reads only: nothing here commits.
 */
async function readSlotFacts(env: Env, source: CapabilitySource, apiKeyId: string, surfaceGrant: string): Promise<SlotFacts> {
  const bound = "(SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = ?1 AND surface_grant = ?2)";
  const xai = surfaceGrant === XAI_SURFACE;
  const statements = [
    env.DB.prepare(`SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = ?1 AND surface_grant = ?2`)
      .bind(apiKeyId, surfaceGrant),
    env.DB.prepare(`SELECT ${CREDENTIAL_COLUMNS} FROM credentials WHERE id = ${bound} AND ${sharedCredentialSql(source)} LIMIT 1`)
      .bind(apiKeyId, surfaceGrant),
    xai ? env.DB.prepare(`SELECT 1 AS granted FROM api_keys k WHERE k.id = ?1 AND ${xaiGrantedSql("k.user_id", bound)}`)
      .bind(apiKeyId, surfaceGrant) : null,
    // The binding join pins the connection to the one this key's surface names.
    source === "chatgpt" ? env.DB.prepare(`SELECT c.vault_id, c.credential_generation FROM api_keys k
        JOIN api_key_surface_credentials b ON b.api_key_id=k.id JOIN personal_codex_connections c ON c.credential_id=b.credential_id
        WHERE k.id=?1 AND b.surface_grant=?2 AND ${personalCodexUsableSql("c.credential_id", "k.user_id")}`)
      .bind(apiKeyId, surfaceGrant) : null
  ];
  const present = statements.filter((statement): statement is D1PreparedStatement => statement !== null);
  const results = await env.DB.batch(present);
  const rows = statements.map(statement => statement ? results[present.indexOf(statement)]?.results?.[0] ?? null : null);
  const [binding, credential, grant, personal] = rows as [
    { credential_id: string } | null, CredentialRow | null, { granted: number } | null, SlotFacts["personal"]
  ];
  return { credentialId: binding?.credential_id ?? null, credential, personal, xaiGranted: grant !== null };
}
