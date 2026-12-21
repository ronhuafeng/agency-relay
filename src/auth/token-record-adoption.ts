/**
 * One-release adoption of TokenAuthority records stored in the previous layout. The next
 * release deletes this module whole, with every name below.
 *
 * Previous layout:
 * - A ChatGPT credential's object, named by its credential id, kept `{auth_id, account_id, email}`
 *   under the key "token". A personal Codex vault kept the same token shape in its grant.
 * - A Grok credential's object was named `subscription:<credential id>` and kept
 *   `{account_id, account_ref}` under the key "subscription_credential".
 *
 * A ChatGPT record and a vault grant are rewritten in place before their object serves. A Grok
 * record is pulled by the credential's own object: the old object hands over its ciphertext and
 * marks itself moved, the new object writes the record only if it has none and notes a pending
 * release, then the old object erases itself and the note is cleared. A crash between any two
 * steps repeats the remaining steps on the next call and loses nothing; only the new object
 * ever serves or refreshes the record.
 */
import { decryptJson, encryptJson, type TokenCiphertext } from "../crypto";
import { PERSONAL_GRANT_KEY, type PersonalGrantRecord } from "./personal-grant-vault";
import type { CapabilitySource } from "./credential-policy";
import type { CredentialTokenRecord } from "./token-records";
import type { TokenAuthority } from "./token-authority";

const LEGACY_CHATGPT_KEY = "token";
const LEGACY_GROK_KEY = "subscription_credential";
const LEGACY_GROK_PREFIX = "subscription:";
/** On a `subscription:` object: its record was handed over and is no longer its own. */
const MOVED_KEY = "adoption_moved";
/** On a credential's object: the adopted record's old object has not yet erased itself. */
const RELEASE_PENDING_KEY = "adoption_release_pending";

interface LegacyChatGptRecord {
  auth_id: string;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_at?: string;
  account_id?: string;
  email?: string;
  status: CredentialTokenRecord["status"];
  last_refresh_at?: string;
}

interface LegacyGrokRecord {
  account_id: string;
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  oidc_client_id?: string;
  expires_at?: string;
  account_ref?: string;
  status: CredentialTokenRecord["status"];
  last_refresh_at?: string;
}

/** Facts about one object's storage layout. Carries no token material. */
export interface AdoptionStatus {
  record: { credential_id: string; capability_source: string; status: string } | "unreadable" | null;
  legacy_chatgpt_record: boolean;
  legacy_grok_record: boolean;
  moved: boolean;
  release_pending: boolean;
  personal_grant: "current" | "legacy" | "unreadable" | null;
}

export class TokenRecordAdoption {
  private local?: Promise<void>;
  private readonly settled = new Set<string>();

  constructor(private readonly ctx: DurableObjectState, private readonly env: Env, private readonly recordKey: string) {}

  /** Rewrites a record of the previous shape in place, once per instance, before anything is served. */
  ready(): Promise<void> {
    this.local ??= this.ctx.blockConcurrencyWhile(() => this.convertInPlace());
    return this.local;
  }

  /**
   * For a Grok credential whose object has no record, pulls it from `subscription:<id>`.
   * Returns the record it wrote, if any. A release that fails is retried on the next call;
   * with `strict` it fails the call instead, so a revoke is not reported done while the
   * old object still holds tokens.
   */
  async adopt(source: CapabilitySource, credentialId: string, strict: boolean): Promise<CredentialTokenRecord | undefined> {
    if (source !== "grok" || this.settled.has(credentialId)) return undefined;
    const legacyId = this.env.TOKEN_AUTHORITY.idFromName(`${LEGACY_GROK_PREFIX}${credentialId}`);
    // Called on the old object itself: it has nothing to pull, and a call to itself would never return.
    if (this.ctx.id.equals(legacyId)) return undefined;
    const outcome = await this.ctx.blockConcurrencyWhile(async () => {
      try {
        return { adopted: await this.pull(this.env.TOKEN_AUTHORITY.get(legacyId), credentialId, strict) };
      } catch (error) {
        return { error };
      }
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.adopted;
  }

  /** On a `subscription:` object: its ciphertext, after marking it moved. Nothing when it holds no record. */
  async handOver(): Promise<TokenCiphertext | null> {
    let ciphertext: TokenCiphertext | undefined;
    await this.ctx.storage.transaction(async (txn) => {
      ciphertext = await txn.get<TokenCiphertext>(LEGACY_GROK_KEY);
      if (ciphertext && await txn.get(MOVED_KEY) === undefined) await txn.put(MOVED_KEY, true);
    });
    return ciphertext ?? null;
  }

  /** On a `subscription:` object: erases a record that was handed over, alarm included. */
  async release(): Promise<void> {
    if (await this.ctx.storage.get(MOVED_KEY) === undefined) return;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  async status(): Promise<AdoptionStatus> {
    const storage = this.ctx.storage;
    const stored = await storage.get([this.recordKey, LEGACY_CHATGPT_KEY, LEGACY_GROK_KEY, MOVED_KEY, RELEASE_PENDING_KEY, PERSONAL_GRANT_KEY]);
    const record = stored.get(this.recordKey) as TokenCiphertext | undefined;
    const grant = stored.get(PERSONAL_GRANT_KEY) as TokenCiphertext | undefined;
    return {
      record: record ? await this.decrypt<CredentialTokenRecord>(record).then(
        (value) => ({ credential_id: value.credential_id, capability_source: value.capability_source, status: value.status }),
        () => "unreadable" as const
      ) : null,
      legacy_chatgpt_record: stored.has(LEGACY_CHATGPT_KEY),
      legacy_grok_record: stored.has(LEGACY_GROK_KEY),
      moved: stored.has(MOVED_KEY),
      release_pending: stored.has(RELEASE_PENDING_KEY),
      personal_grant: grant ? await this.decrypt<PersonalGrantRecord>(grant).then(
        (value) => "auth_id" in value.token ? "legacy" as const : "current" as const,
        () => "unreadable" as const
      ) : null
    };
  }

  /** A record that cannot be read stays where it is, reported by `status`, rather than reset the object. */
  private async convertInPlace(): Promise<void> {
    const storage = this.ctx.storage;
    const legacy = await storage.get<TokenCiphertext>(LEGACY_CHATGPT_KEY);
    if (legacy) {
      try {
        const ciphertext = await this.encrypt(fromLegacyChatGpt(await this.decrypt<LegacyChatGptRecord>(legacy)));
        await storage.transaction(async (txn) => {
          if (await txn.get(this.recordKey) === undefined) await txn.put(this.recordKey, ciphertext);
          await txn.delete(LEGACY_CHATGPT_KEY);
        });
      } catch {
        console.error(JSON.stringify({ event: "token_record_adoption_failed", stage: "convert_credential" }));
      }
    }
    const grant = await storage.get<TokenCiphertext>(PERSONAL_GRANT_KEY);
    if (grant) {
      try {
        const record = await this.decrypt<PersonalGrantRecord>(grant);
        if ("auth_id" in record.token) {
          const token = fromLegacyChatGpt(record.token as unknown as LegacyChatGptRecord);
          await storage.put(PERSONAL_GRANT_KEY, await this.encrypt({ ...record, token }));
        }
      } catch {
        console.error(JSON.stringify({ event: "token_record_adoption_failed", stage: "convert_personal_grant" }));
      }
    }
  }

  private async pull(
    legacyObject: DurableObjectStub<TokenAuthority>, credentialId: string, strict: boolean
  ): Promise<CredentialTokenRecord | undefined> {
    const storage = this.ctx.storage;
    let adopted: CredentialTokenRecord | undefined;
    if (await storage.get(RELEASE_PENDING_KEY) === undefined && await storage.get(this.recordKey) === undefined) {
      const handed = await legacyObject.handOverLegacyRecord();
      if (handed) {
        const record = fromLegacyGrok(await this.decrypt<LegacyGrokRecord>(handed));
        if (record.credential_id !== credentialId) throw new Error("The handed-over record belongs to another credential");
        const ciphertext = await this.encrypt(record);
        await storage.transaction(async (txn) => {
          if (await txn.get(this.recordKey) === undefined) {
            await txn.put(this.recordKey, ciphertext);
            adopted = record;
          }
          await txn.put(RELEASE_PENDING_KEY, true);
        });
      }
    }
    if (await storage.get(RELEASE_PENDING_KEY) !== undefined) {
      try {
        await legacyObject.releaseLegacyRecord();
        await storage.delete(RELEASE_PENDING_KEY);
      } catch (error) {
        console.error(JSON.stringify({ event: "token_record_adoption_failed", stage: "release", credential_id: credentialId }));
        if (strict) throw error;
        return adopted;
      }
    }
    this.settled.add(credentialId);
    return adopted;
  }

  private async decrypt<T>(ciphertext: TokenCiphertext): Promise<T> {
    if (ciphertext.kid !== "v1") throw new Error("Unsupported token encryption key version");
    return decryptJson<T>(this.env.TOKEN_ENCRYPTION_KEY_V1, ciphertext);
  }

  private encrypt(value: unknown): Promise<TokenCiphertext> {
    return encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, value);
  }
}

function fromLegacyChatGpt(legacy: LegacyChatGptRecord): CredentialTokenRecord {
  return withoutUndefined({
    credential_id: legacy.auth_id,
    capability_source: "chatgpt",
    access_token: legacy.access_token,
    refresh_token: legacy.refresh_token,
    id_token: legacy.id_token,
    expires_at: legacy.expires_at,
    upstream_account_id: legacy.account_id,
    upstream_email: legacy.email,
    status: legacy.status,
    last_refresh_at: legacy.last_refresh_at
  });
}

/** A Grok record's `capability_source` and `email`, which earlier writers stored, were never read. */
function fromLegacyGrok(legacy: LegacyGrokRecord): CredentialTokenRecord {
  return withoutUndefined({
    credential_id: legacy.account_id,
    capability_source: "grok",
    access_token: legacy.access_token,
    refresh_token: legacy.refresh_token,
    id_token: legacy.id_token,
    oidc_client_id: legacy.oidc_client_id,
    expires_at: legacy.expires_at,
    upstream_account_id: legacy.account_ref,
    status: legacy.status,
    last_refresh_at: legacy.last_refresh_at
  });
}

function withoutUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}
