import { decryptJson, encryptJson, type TokenCiphertext } from "../crypto";
import { HttpError } from "../errors";
import { readHostedSignInConfig, refreshHostedSignIn, revokeHostedSignIn, type HostedIdentity, type HostedPlanGrant, type HostedSignInConfig } from "../codex/hosted-sign-in";
import type { AppDependencies } from "../types";

export interface PersonalGrantRecord {
  connection: string; vaultId: string; identity: HostedIdentity; grant: HostedPlanGrant;
}
const secretKey = "personal_grant", pointerKey = "personal_pointer", refreshPendingKey = "personal_refresh_pending";
const stale = () => new HttpError(409, "Credential changed during refresh", "authentication_error", "credential_lifecycle_changed");
const reauth = () => new HttpError(401, "Reconnect this personal subscription", "authentication_error", "reauth_required");
const CLEANUP_CHECK_MS = 24 * 60 * 60_000;
type Pointer = Pick<PersonalGrantRecord, "connection" | "vaultId">;

export class PersonalGrantVault {
  private refreshing?: Promise<HostedPlanGrant>;
  private revoking?: Promise<void>;
  constructor(private readonly storage: DurableObjectStorage, private readonly env: Env, private readonly deps: AppDependencies) {}

  async stage(record: PersonalGrantRecord) {
    const cipher = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, record);
    await this.storage.transaction(async tx => {
      if (await tx.get(pointerKey)) throw stale();
      await tx.put(pointerKey, { connection: record.connection, vaultId: record.vaultId });
      await tx.put(secretKey, cipher);
      // Resolve ambiguous D1 publication by reading the pointer before erasing anything.
      await tx.setAlarm(this.deps.now().getTime() + CLEANUP_CHECK_MS);
    });
  }

  async discard() {
    await this.storage.transaction(async tx => {
      await tx.delete(secretKey);
      await tx.delete(pointerKey);
      await tx.delete(refreshPendingKey);
      await tx.deleteAlarm();
    });
  }

  async alarm(): Promise<boolean> {
    const p = await this.storage.get<Pointer>(pointerKey);
    if (!p) return false;
    const state = await this.env.DB.prepare(`SELECT vault_id, cleanup_vault_id FROM personal_codex_connections
      WHERE codex_auth_id=?`).bind(p.connection).first<{ vault_id: string | null; cleanup_vault_id: string | null }>();
    if (state?.cleanup_vault_id === p.vaultId) await this.revoke(p);
    else if (state?.vault_id !== p.vaultId) await this.discard();
    else await this.storage.setAlarm(this.deps.now().getTime() + CLEANUP_CHECK_MS);
    return true;
  }

  private async hasAuthority(p: Pointer, keyId: string, generation: number) {
    const cfg = readHostedSignInConfig(this.env);
    return !!cfg?.planApproved && !!await this.env.DB.prepare(`SELECT 1 FROM usable_personal_codex_connections pc
      JOIN personal_codex_connections c USING(codex_auth_id) JOIN api_keys k ON k.user_id=pc.owner_user_id
      JOIN api_key_surface_credentials b ON b.api_key_id=k.id AND b.codex_auth_id=pc.codex_auth_id
      WHERE k.id=? AND b.surface_grant='surface:codex:production' AND k.status='active'
        AND (k.expires_at IS NULL OR julianday(k.expires_at)>julianday(?))
        AND c.vault_id=? AND pc.codex_auth_id=? AND pc.credential_generation=? AND pc.client_id=?`)
      .bind(keyId, this.deps.now().toISOString(), p.vaultId, p.connection, generation, cfg.clientId).first();
  }

  private async read(p: Pointer): Promise<PersonalGrantRecord | null> {
    const ciphertext = await this.storage.get<TokenCiphertext>(secretKey);
    if (!ciphertext) return null;
    const record = await decryptJson<PersonalGrantRecord>(this.env.TOKEN_ENCRYPTION_KEY_V1, ciphertext);
    if (record.connection !== p.connection || record.vaultId !== p.vaultId) throw stale();
    return record;
  }

  private async current(p: Pointer, config: HostedSignInConfig): Promise<PersonalGrantRecord> {
    const record = await this.read(p);
    if (!record) throw reauth();
    if (record.identity.clientId !== config.clientId || record.identity.workspace !== null) throw stale();
    return record;
  }

  /** D1 must withdraw the selected generation before any remote revoke. Disconnection never
   * revokes a replacement generation. Wait for a rotating refresh and revoke its replacement. */
  async revoke(p: Pointer): Promise<void> {
    if (!this.revoking) {
      this.revoking = this.revokeRetired(p).finally(() => { this.revoking = undefined; });
    }
    return this.revoking;
  }

  private async revokeRetired(p: Pointer) {
    const pending = await this.env.DB.prepare(`SELECT 1 FROM personal_codex_connections
      WHERE codex_auth_id=? AND vault_id IS NULL AND cleanup_vault_id=?`).bind(p.connection, p.vaultId).first();
    if (!pending) return;
    // Reconnect cannot publish while the cleanup pointer is present. Nothing can
    // start a refresh after revoking is set; an earlier one can finish its rotation.
    await this.refreshing?.catch(() => {});
    const record = await this.read(p);
    let acknowledged = false;
    const refreshUnconfirmed = !!await this.storage.get(refreshPendingKey);
    const config = readHostedSignInConfig(this.env);
    if (config && record?.grant.refreshToken) {
      try {
        await revokeHostedSignIn(config, this.deps, record.identity, record.grant.refreshToken);
        acknowledged = true;
      } catch { /* Unknown provider result; retain the isolated token for retry. */ }
    }
    // An ACK for the older token cannot confirm revocation of an unseen
    // replacement from a lost refresh. Repeating that revoke wouldn't help.
    const outcome = acknowledged && !refreshUnconfirmed ? "confirmed" : "unconfirmed";
    const canRetry = !acknowledged && !!record?.grant.refreshToken;
    // If this acknowledgement itself is lost, the next alarm reads D1 again
    // before deciding whether to retry the exact old token or to discard.
    await this.storage.setAlarm(this.deps.now().getTime() + CLEANUP_CHECK_MS);
    await this.env.DB.prepare(`UPDATE personal_codex_connections SET upstream_cleanup=?, cleanup_vault_id=?
      WHERE codex_auth_id=? AND vault_id IS NULL AND cleanup_vault_id=?`)
      .bind(outcome, canRetry ? p.vaultId : null, p.connection, p.vaultId).run();
    if (!canRetry) await this.discard();
  }

  async access(p: Pointer, keyId: string, generation: number): Promise<{ access_token: string }> {
    const config = readHostedSignInConfig(this.env);
    if (!config?.planApproved || !await this.hasAuthority(p, keyId, generation)) throw stale();
    const { grant } = await this.current(p, config);
    const expires = Date.parse(grant.expiresAt);
    if (Number.isFinite(expires) && expires > this.deps.now().getTime() + (grant.refreshToken ? 30_000 : 0)) {
      if (!await this.hasAuthority(p, keyId, generation)) throw stale();
      // Network/SQL latency can consume an otherwise valid short-lived grant.
      if (expires > this.deps.now().getTime()) return { access_token: grant.accessToken };
    }
    if (this.revoking) throw stale();
    if (!this.refreshing) {
      // Install the shared refresh operation before re-reading ciphertext. A
      // delayed reader of a replaced token must not refresh its stale snapshot.
      this.refreshing = this.refreshCurrent(p, config, keyId, generation).finally(() => { this.refreshing = undefined; });
    }
    const next = await this.refreshing;
    if (!await this.hasAuthority(p, keyId, generation)) throw stale();
    if (!(Date.parse(next.expiresAt) > this.deps.now().getTime())) throw reauth();
    return { access_token: next.accessToken };
  }

  private async refreshCurrent(p: Pointer, config: HostedSignInConfig, keyId: string, generation: number) {
    const record = await this.current(p, config);
    const expiry = Date.parse(record.grant.expiresAt);
    if (expiry > this.deps.now().getTime() + (record.grant.refreshToken ? 30_000 : 0)) return record.grant;
    // The one in-flight operation owns rotation, including storage commit and
    // any status update, so another reader cannot declare a spent predecessor invalid.
    if (!await this.hasAuthority(p, keyId, generation)) throw stale();
    const hadUnconfirmedRefresh = !!await this.storage.get(refreshPendingKey);
    try {
      if (!record.grant.refreshToken) throw reauth();
      await this.storage.transaction(async tx => {
        const actual = await tx.get<Pointer>(pointerKey);
        if (actual?.vaultId !== p.vaultId || actual.connection !== p.connection) throw stale();
        await tx.put(refreshPendingKey, true);
      });
      const next = await refreshHostedSignIn(config, this.deps, record.identity, record.grant.refreshToken, this.deps.now());
      const replacement = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, { ...record, grant: next });
      await this.storage.transaction(async tx => {
        const actual = await tx.get<Pointer>(pointerKey);
        if (actual?.vaultId !== p.vaultId || actual.connection !== p.connection) throw stale();
        await tx.put(secretKey, replacement);
        await tx.delete(refreshPendingKey);
      });
      return next;
    } catch (error) {
      if (error instanceof HttpError && error.code === "reauth_required") {
        if (!hadUnconfirmedRefresh) await this.storage.delete(refreshPendingKey);
        await this.env.DB.prepare(`UPDATE codex_auths SET status='reauth_required'
          WHERE id=? AND status='active' AND EXISTS(SELECT 1 FROM personal_codex_connections WHERE codex_auth_id=? AND vault_id=? AND credential_generation=?)`)
          .bind(p.connection, p.connection, p.vaultId, generation).run();
      }
      throw error;
    }
  }
}
