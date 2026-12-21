import { decryptJson, encryptJson, type TokenCiphertext } from "../crypto";
import { HttpError } from "../errors";
import { personalCodexIdentity, personalCodexTokenExpiry, refreshCodexToken } from "../codex/oauth";
import { CODEX_OAUTH } from "./oauth";
import type { CredentialTokenRecord, FreshAccessToken } from "./token-records";
import type { AppDependencies } from "../types";

export interface PersonalGrantRecord {
  connection: string; vaultId: string; clientId: string; token: CredentialTokenRecord;
}
/** The pointer is the vault's identity; the secret holds only the grant. */
type Pointer = Pick<PersonalGrantRecord, "connection" | "vaultId">;
type Secret = Pick<PersonalGrantRecord, "clientId" | "token">;
const secretKey = "personal_grant", pointerKey = "personal_pointer";
const stale = () => new HttpError(409, "Credential changed during refresh", "authentication_error", "credential_lifecycle_changed");
const reauth = () => new HttpError(401, "Credential requires reauthorization", "authentication_error", "reauth_required");
const CLEANUP_CHECK_MS = 24 * 60 * 60_000;

export class PersonalGrantVault {
  private refreshing?: Promise<CredentialTokenRecord>;
  constructor(private readonly storage: DurableObjectStorage, private readonly env: Env, private readonly deps: AppDependencies) {}

  async stage(record: PersonalGrantRecord) {
    const cipher = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, { clientId: record.clientId, token: record.token } satisfies Secret);
    await this.storage.transaction(async tx => {
      if (await tx.get(pointerKey)) throw stale();
      await tx.put(pointerKey, { connection: record.connection, vaultId: record.vaultId });
      await tx.put(secretKey, cipher);
      // Resolve ambiguous D1 publication by reading the pointer before erasing anything.
      await tx.setAlarm(this.deps.now().getTime() + CLEANUP_CHECK_MS);
    });
  }

  /** A vault id is used once, so a discarded vault erases its whole object, alarm included. */
  async discard() {
    await this.storage.deleteAll();
  }

  async alarm(): Promise<boolean> {
    const p = await this.storage.get<Pointer>(pointerKey);
    if (!p) return false;
    const state = await this.env.DB.prepare(`SELECT vault_id FROM personal_codex_connections
      WHERE credential_id=?`).bind(p.connection).first<{ vault_id: string | null }>();
    if (state?.vault_id !== p.vaultId) await this.discard();
    else await this.storage.setAlarm(this.deps.now().getTime() + CLEANUP_CHECK_MS);
    return true;
  }

  private async hasAuthority(p: Pointer, keyId: string, generation: number) {
    return !!await this.env.DB.prepare(`SELECT 1 FROM usable_personal_codex_connections pc
      JOIN personal_codex_connections c USING(credential_id) JOIN api_keys k ON k.user_id=pc.owner_user_id
      JOIN api_key_surface_credentials b ON b.api_key_id=k.id AND b.credential_id=pc.credential_id
      WHERE k.id=? AND b.surface_grant='surface:codex' AND k.status='active'
        AND k.expires_at>?
        AND c.vault_id=? AND pc.credential_id=? AND pc.credential_generation=? AND pc.client_id=?`)
      .bind(keyId, this.deps.now().toISOString(), p.vaultId, p.connection, generation, CODEX_OAUTH.clientId).first();
  }

  private async current(): Promise<Secret> {
    const ciphertext = await this.storage.get<TokenCiphertext>(secretKey);
    if (!ciphertext) throw reauth();
    const record = await decryptJson<Secret>(this.env.TOKEN_ENCRYPTION_KEY_V1, ciphertext);
    if (record.clientId !== CODEX_OAUTH.clientId || !personalCodexIdentity(record.token)) throw stale();
    return record;
  }

  /** Serves the grant this vault was staged for, to a key D1 still binds to that vault generation. */
  async access(keyId: string, generation: number): Promise<FreshAccessToken> {
    // A discarded vault has no pointer: its connection moved to another generation or was disconnected.
    const p = await this.storage.get<Pointer>(pointerKey);
    if (!p || !await this.hasAuthority(p, keyId, generation)) throw stale();
    const { token } = await this.current();
    const expires = personalCodexTokenExpiry(token);
    if (Number.isFinite(expires) && expires > this.deps.now().getTime() + (token.refresh_token ? 30_000 : 0)) {
      if (!await this.hasAuthority(p, keyId, generation)) throw stale();
      // Network/SQL latency can consume an otherwise valid short-lived grant.
      if (expires > this.deps.now().getTime()) return { access_token: token.access_token, upstream_account_id: token.upstream_account_id };
    }
    if (!this.refreshing) {
      // Install the shared refresh operation before re-reading ciphertext. A
      // delayed reader of a replaced token must not refresh its stale snapshot.
      this.refreshing = this.refreshCurrent(p, keyId, generation).finally(() => { this.refreshing = undefined; });
    }
    const next = await this.refreshing;
    if (!await this.hasAuthority(p, keyId, generation)) throw stale();
    if (!(personalCodexTokenExpiry(next) > this.deps.now().getTime())) throw reauth();
    return { access_token: next.access_token, upstream_account_id: next.upstream_account_id };
  }

  private async refreshCurrent(p: Pointer, keyId: string, generation: number) {
    const record = await this.current();
    const expiry = personalCodexTokenExpiry(record.token);
    if (expiry > this.deps.now().getTime() + (record.token.refresh_token ? 30_000 : 0)) return record.token;
    // The one in-flight operation owns rotation, including storage commit and
    // any status update, so another reader cannot declare a spent predecessor invalid.
    if (!await this.hasAuthority(p, keyId, generation)) throw stale();
    try {
      if (!record.token.refresh_token) throw reauth();
      const previous = personalCodexIdentity(record.token);
      const next = await refreshCodexToken(
        this.deps, { ...record.token, expires_at: undefined }, this.deps.now(), "proactive_expiry"
      );
      const identity = personalCodexIdentity(next);
      if (!identity || identity.subject !== previous?.subject || identity.upstreamAccountId !== previous?.upstreamAccountId) throw reauth();
      const replacement = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, { ...record, token: next });
      await this.storage.transaction(async tx => {
        const actual = await tx.get<Pointer>(pointerKey);
        if (actual?.vaultId !== p.vaultId || actual.connection !== p.connection) throw stale();
        await tx.put(secretKey, replacement);
      });
      return next;
    } catch (error) {
      if (error instanceof HttpError && error.code === "reauth_required") {
        await this.env.DB.prepare(`UPDATE credentials SET status='reauth_required'
          WHERE id=? AND status='active' AND EXISTS(SELECT 1 FROM personal_codex_connections WHERE credential_id=? AND vault_id=? AND credential_generation=?)`)
          .bind(p.connection, p.connection, p.vaultId, generation).run();
        throw reauth();
      }
      throw error;
    }
  }
}
