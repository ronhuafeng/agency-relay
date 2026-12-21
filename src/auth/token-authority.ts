import { PersonalGrantVault, type PersonalGrantRecord } from "./personal-grant-vault";
import { CREDENTIAL_CONNECTED_SQL, TOKEN_REFRESH_LEAD_MS, credentialDisconnected, sharedCredentialSql } from "./credential-policy";
import { DurableObject } from "cloudflare:workers";
import { decryptJson, encryptJson, nowIso, parseIsoMillis, secureJitterMillis } from "../crypto";
import { HttpError } from "../errors";
import { d1ChangeCount, nonNegativeIntegerOrNull } from "../records";
import { refreshCodexToken } from "../codex/oauth";
import { refreshGrokOidcToken } from "../grok/oauth";
import type { AppDependencies } from "../types";
import type { CredentialTokenInput, CredentialTokenRecord, FreshAccessToken } from "./token-records";
import type { TokenCiphertext } from "../crypto";
import type { CapabilitySource } from "./credential-policy";
import { tokenResultFromThrown, type TokenResult } from "./token-result";
import { notifyCredentialChange } from "./credential-notifications";
import { TokenRecordAdoption, type AdoptionStatus } from "./token-record-adoption";

/** The storage key of a shared credential's encrypted record. */
const RECORD_KEY = "credential";
const LIFECYCLE_GENERATION_KEY = "lifecycle_generation";
const MIN_ALARM_DELAY_MS = 60 * 1000;
const ALARM_JITTER_MS = 60 * 1000;

/** How a provider refreshes a record, and the typed refresh failures only a new sign-in resolves. */
interface Refresher {
  refresh(deps: AppDependencies, record: CredentialTokenRecord, now: Date): Promise<CredentialTokenRecord>;
  permanentFailures: ReadonlySet<string>;
}

const REFRESHERS: Record<CapabilitySource, Refresher> = {
  chatgpt: {
    refresh: (deps, record, now) => refreshCodexToken(deps, record, now),
    // A 401 or a terminal OAuth error code from the token endpoint.
    permanentFailures: new Set(["reauth_required"])
  },
  grok: {
    refresh: (deps, record, now) => refreshGrokOidcToken(deps, record, now),
    permanentFailures: new Set(["invalid_grant", "invalid_client", "missing_grok_oidc_metadata"])
  }
};

function refresher(source: CapabilitySource): Refresher {
  const found = Object.hasOwn(REFRESHERS, source) ? REFRESHERS[source] : undefined;
  if (!found) throw new Error("Unknown capability source");
  return found;
}

interface Snapshot {
  record: CredentialTokenRecord;
  generation: number;
}

/**
 * Holds one credential's encrypted tokens: a shared credential's object is named by its
 * credential id and keeps one record. Every write that follows a provider call is guarded
 * by the lifecycle generation, which a save or revoke advances. D1 is a separate store:
 * its row is projected after the record is committed, never in one transaction with it.
 */
export class TokenAuthority extends DurableObject<Env> {
  private readonly deps: AppDependencies;
  private readonly personalVault: PersonalGrantVault;
  private readonly adoption: TokenRecordAdoption;
  private refreshing?: { generation: number; promise: Promise<CredentialTokenRecord> };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.deps = {
      fetch: (input, init) => fetch(input, init),
      now: () => new Date()
    };
    this.personalVault = new PersonalGrantVault(ctx.storage,env,this.deps);
    this.adoption = new TokenRecordAdoption(ctx, env, RECORD_KEY);
  }
  async stagePersonalGrant(record:PersonalGrantRecord):Promise<TokenResult<null>> {
    await this.adoption.ready();
    return this.asResult(async()=>{await this.personalVault.stage(record); return null;});
  }
  async getPersonalAccessToken(connection:string,vaultId:string,keyId:string,generation:number) {
    await this.adoption.ready();
    return this.asResult(()=>this.personalVault.access({connection,vaultId},keyId,generation));
  }
  async discardPersonalGrant() { await this.personalVault.discard(); }

  async save(source: CapabilitySource, credentialId: string, input: CredentialTokenInput): Promise<TokenResult<null>> {
    return this.asResult(async () => {
      await this.adopt(source, credentialId);
      const record = normalize({ ...input, credential_id: credentialId, capability_source: source }, this.deps.now());
      const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, record);
      await this.ctx.storage.transaction(async (txn) => {
        await txn.put(RECORD_KEY, ciphertext);
        await bumpLifecycleGeneration(txn);
      });
      await projectCredential(this.env, record, this.deps.now(), false);
      this.notifyChange();
      await this.scheduleRefresh(record);
      return null;
    });
  }

  async fresh(source: CapabilitySource, credentialId: string): Promise<TokenResult<FreshAccessToken>> {
    return this.asResult(async () => {
      await this.adopt(source, credentialId);
      const snapshot = await this.load({ source, credentialId });
      assertUsable(snapshot.record);
      return freshToken(await this.ensureFresh(snapshot));
    });
  }

  async refreshNow(source: CapabilitySource, credentialId: string): Promise<TokenResult<{ refresh_available: boolean }>> {
    return this.asResult(async () => {
      await this.adopt(source, credentialId);
      const snapshot = await this.load({ source, credentialId });
      assertUsable(snapshot.record);
      const refreshed = await this.refreshShared(snapshot);
      return { refresh_available: Boolean(refreshed.refresh_token) };
    });
  }

  /**
   * Keeps no token material: a readable record becomes its tombstone, which still
   * answers "not active", and a record that cannot be read is deleted. A name that
   * never stored a record is left untouched, so revoking it creates no storage.
   */
  async revoke(source: CapabilitySource, credentialId: string): Promise<void> {
    await this.adopt(source, credentialId, true);
    if (await this.ctx.storage.get(RECORD_KEY) === undefined) return;
    const readable = await this.load({ source, credentialId }).then(() => true, () => false);
    const ciphertext = readable && await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, tombstone(source, credentialId));
    await this.ctx.storage.transaction(async (txn) => {
      if (ciphertext) await txn.put(RECORD_KEY, ciphertext);
      else await txn.delete(RECORD_KEY);
      await bumpLifecycleGeneration(txn);
    });
    await this.ctx.storage.deleteAlarm();
    this.notifyChange();
  }

  async alarm(): Promise<void> {
    if(await this.personalVault.alarm()) return;
    await this.adoption.ready();
    const snapshot = await this.load().catch(() => undefined);
    if (snapshot?.record.status === "active") {
      try {
        await this.ensureFresh(snapshot);
      } catch (error) {
        if (!isSettledRefresh(error)) throw error;
      }
      return;
    }
    await this.ctx.storage.deleteAlarm();
  }

  /** Converts or pulls a record stored in the previous layout, and reports it. One release only. */
  async adoptLegacyRecord(source?: CapabilitySource, credentialId?: string): Promise<AdoptionStatus> {
    if (source && credentialId) await this.adopt(source, credentialId, true);
    else await this.adoption.ready();
    return this.adoption.status();
  }

  /** Non-secret facts about this object's storage layout. One release only. */
  async adoptionStatus(): Promise<AdoptionStatus> {
    return this.adoption.status();
  }

  /** Called on a `subscription:<credential id>` object by the credential's own object. One release only. */
  async handOverLegacyRecord(): Promise<TokenCiphertext | null> {
    return this.adoption.handOver();
  }

  /** Called on a `subscription:<credential id>` object once its record is adopted. One release only. */
  async releaseLegacyRecord(): Promise<void> {
    await this.adoption.release();
  }

  private async adopt(source: CapabilitySource, credentialId: string, strict = false): Promise<void> {
    await this.adoption.ready();
    const adopted = await this.adoption.adopt(source, credentialId, strict);
    if (adopted) await this.scheduleRefresh(adopted);
  }

  private async asResult<T>(run: () => Promise<T>): Promise<TokenResult<T>> {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      const expected = tokenResultFromThrown(error);
      if (!expected) throw error;
      return { ok: false, error: expected };
    }
  }

  /** Expired or near expiry without refresh material: reconnect required, and a local failure. */
  private async ensureFresh(snapshot: Snapshot): Promise<CredentialTokenRecord> {
    if (!this.expiresWithinRefreshLead(snapshot.record.expires_at)) return snapshot.record;
    if (!snapshot.record.refresh_token) {
      if (!await this.commitReauth(snapshot)) throw lifecycleChanged();
      throw reauthRequired();
    }
    return this.refreshShared(snapshot);
  }

  /** One provider refresh per record generation; callers of the same generation share it. */
  private refreshShared(snapshot: Snapshot): Promise<CredentialTokenRecord> {
    const current = this.refreshing;
    if (current?.generation === snapshot.generation) return current.promise;
    const promise = this.refreshOnce(snapshot).finally(() => {
      if (this.refreshing?.promise === promise) this.refreshing = undefined;
    });
    this.refreshing = { generation: snapshot.generation, promise };
    return promise;
  }

  private async refreshOnce(snapshot: Snapshot): Promise<CredentialTokenRecord> {
    const { record } = snapshot;
    const provider = refresher(record.capability_source);
    try {
      const refreshed = await provider.refresh(this.deps, record, this.deps.now());
      if (!await this.commitCandidate(snapshot.generation, refreshed)) throw lifecycleChanged();
      return refreshed;
    } catch (error) {
      if (error instanceof HttpError && error.code === "credential_lifecycle_changed") throw error;
      const code = error instanceof HttpError ? error.code : undefined;
      const permanent = code !== undefined && provider.permanentFailures.has(code);
      const marked = permanent && await this.commitReauth(snapshot);
      console.error(JSON.stringify({
        event: "credential_refresh_failed",
        capability_source: record.capability_source,
        credential_id: record.credential_id,
        failure_code: permanent ? (marked ? "reauth_required" : "credential_lifecycle_changed") : code ?? "unclassified",
        permanent
      }));
      if (!permanent) throw error;
      if (!marked) throw lifecycleChanged();
      throw reauthRequired();
    }
  }

  private async commitCandidate(generation: number, refreshed: CredentialTokenRecord): Promise<boolean> {
    if (await this.currentGeneration() !== generation || await this.terminal(refreshed)) return false;
    const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, refreshed);
    if (!await this.storeIfCurrent(generation, ciphertext)) return false;
    let projected = false;
    try {
      projected = await projectCredential(this.env, refreshed, this.deps.now(), true);
    } catch {
      console.error(JSON.stringify({
        event: "credential_projection_failed", capability_source: refreshed.capability_source, credential_id: refreshed.credential_id
      }));
      projected = !await this.terminal(refreshed);
    }
    if (!projected || await this.currentGeneration() !== generation || await this.terminal(refreshed)) {
      await this.revokeIfCurrent(generation, refreshed);
      return false;
    }
    this.notifyChange();
    try {
      await this.scheduleRefresh(refreshed);
    } catch {
      // Alarm bookkeeping is best-effort after commit.
    }
    return true;
  }

  private async commitReauth(snapshot: Snapshot): Promise<boolean> {
    const { record } = snapshot;
    if (await this.currentGeneration() !== snapshot.generation || await this.terminal(record)) return false;
    const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, { ...record, status: "reauth_required" });
    if (!await this.storeIfCurrent(snapshot.generation, ciphertext)) return false;
    const marked = await markReauthRequired(this.env, record, this.deps.now());
    if (!marked || await this.terminal(record)) {
      await this.revokeIfCurrent(snapshot.generation, record);
      return false;
    }
    this.notifyChange();
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  private async revokeIfCurrent(generation: number, record: CredentialTokenRecord): Promise<void> {
    const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, tombstone(record.capability_source, record.credential_id));
    if (await this.storeIfCurrent(generation, ciphertext)) await this.ctx.storage.deleteAlarm();
  }

  /** The stored record. With `expected`, a record of another credential reads as no record. */
  private async load(expected?: { source: CapabilitySource; credentialId: string }): Promise<Snapshot> {
    let encrypted: TokenCiphertext | undefined;
    let generation = 0;
    await this.ctx.storage.transaction(async (txn) => {
      encrypted = await txn.get<TokenCiphertext>(RECORD_KEY);
      generation = generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY));
    });
    if (!encrypted) throw missingCredentialToken();
    if (encrypted.kid !== "v1") {
      throw new HttpError(500, "Unsupported token encryption key version", "server_error", "unsupported_token_kid");
    }
    const record = await decryptJson<CredentialTokenRecord>(this.env.TOKEN_ENCRYPTION_KEY_V1, encrypted);
    if (expected && (record.capability_source !== expected.source || record.credential_id !== expected.credentialId)) {
      throw missingCredentialToken();
    }
    return { record, generation };
  }

  private async storeIfCurrent(generation: number, ciphertext: TokenCiphertext): Promise<boolean> {
    let stored = false;
    await this.ctx.storage.transaction(async (txn) => {
      if (generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY)) !== generation) return;
      await txn.put(RECORD_KEY, ciphertext);
      stored = true;
    });
    return stored;
  }

  private async currentGeneration(): Promise<number> {
    return generationValue(await this.ctx.storage.get<number>(LIFECYCLE_GENERATION_KEY));
  }

  private async terminal(record: CredentialTokenRecord): Promise<boolean> {
    return credentialDisconnected(await readCredentialStatus(this.env, record));
  }

  private notifyChange(): void {
    if (this.env.CREDENTIAL_EVENTS) this.ctx.waitUntil(notifyCredentialChange(this.env));
  }

  private expiresWithinRefreshLead(expiresAt?: string | null): boolean {
    const expires = parseIsoMillis(expiresAt);
    return expires !== undefined && expires - this.deps.now().getTime() <= TOKEN_REFRESH_LEAD_MS;
  }

  private async scheduleRefresh(record: CredentialTokenRecord): Promise<void> {
    const expiresAt = parseIsoMillis(record.expires_at);
    if (!record.refresh_token || record.status !== "active" || expiresAt === undefined) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const alarmAt = Math.max(this.deps.now().getTime() + MIN_ALARM_DELAY_MS, expiresAt - TOKEN_REFRESH_LEAD_MS + secureJitterMillis(ALARM_JITTER_MS));
    await this.ctx.storage.setAlarm(alarmAt);
  }
}

/** Validates a record supplied to `save`. */
function normalize(record: CredentialTokenRecord, now: Date): CredentialTokenRecord {
  refresher(record.capability_source);
  if (!record.credential_id) {
    throw new HttpError(400, "The credential id is required", "invalid_request_error", "missing_credential_id");
  }
  if (!record.access_token) {
    throw new HttpError(400, "Credential is missing an access token", "invalid_request_error", "missing_access_token");
  }
  return { ...record, status: record.status || "active", last_refresh_at: record.last_refresh_at ?? nowIso(now) };
}

/** The revoked record: its identity and status, and no token material. */
function tombstone(source: CapabilitySource, credentialId: string): CredentialTokenRecord {
  return { credential_id: credentialId, capability_source: source, access_token: "", status: "revoked" };
}

function freshToken(record: CredentialTokenRecord): FreshAccessToken {
  return {
    access_token: record.access_token,
    ...(record.upstream_account_id ? { upstream_account_id: record.upstream_account_id } : {})
  };
}

function assertUsable(record: CredentialTokenRecord): void {
  if (record.status === "reauth_required") throw reauthRequired();
  if (record.status !== "active") {
    throw new HttpError(401, "The credential is not active", "authentication_error", "credential_inactive");
  }
  if (!record.access_token) {
    throw new HttpError(401, "Credential is missing an access token", "authentication_error", "missing_access_token");
  }
}

/**
 * Writes the record to its `credentials` row: the row's columns follow the record, and a
 * value the record lacks clears its column. A retiring row keeps its status. With
 * `ifConnected`, a disconnected row is authoritative and is not rewritten.
 */
async function projectCredential(env: Env, record: CredentialTokenRecord, now: Date, ifConnected: boolean): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE credentials SET status = CASE WHEN status = 'retiring' THEN status ELSE ? END,
       upstream_email = ?, upstream_account_id = ?, expires_at = ?, last_refresh_at = ?, updated_at = ?
     WHERE id = ? AND ${sharedCredentialSql(record.capability_source)}${ifConnected ? ` AND ${CREDENTIAL_CONNECTED_SQL}` : ""}`
  ).bind(
    record.status,
    record.upstream_email ?? null,
    record.upstream_account_id ?? null,
    record.expires_at ?? null,
    record.last_refresh_at ?? null,
    nowIso(now),
    record.credential_id
  ).run();
  return d1ChangeCount(result) > 0;
}

async function markReauthRequired(env: Env, record: CredentialTokenRecord, now: Date): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE credentials SET status = CASE WHEN status = 'retiring' THEN status ELSE 'reauth_required' END, updated_at = ?
     WHERE id = ? AND ${sharedCredentialSql(record.capability_source)} AND ${CREDENTIAL_CONNECTED_SQL}`
  ).bind(nowIso(now), record.credential_id).run();
  return d1ChangeCount(result) > 0;
}

async function readCredentialStatus(env: Env, record: CredentialTokenRecord): Promise<string | null> {
  const row = await env.DB.prepare(`SELECT status FROM credentials WHERE id = ? AND ${sharedCredentialSql(record.capability_source)}`)
    .bind(record.credential_id).first<{ status: string }>();
  return row?.status ?? null;
}

async function bumpLifecycleGeneration(txn: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: number): Promise<void> }): Promise<void> {
  await txn.put(LIFECYCLE_GENERATION_KEY, generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY)) + 1);
}

function missingCredentialToken(): HttpError {
  return new HttpError(401, "The credential has no stored token", "authentication_error", "missing_credential_token");
}

function reauthRequired(): HttpError {
  return new HttpError(401, "Credential requires reauthorization", "authentication_error", "reauth_required");
}

function generationValue(value: unknown): number {
  return nonNegativeIntegerOrNull(value) ?? 0;
}

function lifecycleChanged(): HttpError {
  return new HttpError(409, "Credential changed during refresh", "authentication_error", "credential_lifecycle_changed");
}

function isSettledRefresh(error: unknown): boolean {
  return error instanceof HttpError
    && (error.code === "reauth_required" || error.code === "credential_lifecycle_changed");
}
