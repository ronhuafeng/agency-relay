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
import { systemChangeStatement } from "./changes";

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
 * credential id and keeps one record, which carries that id and provider for the alarm and
 * the D1 projection. Every write that follows a provider call is guarded by the lifecycle
 * generation, which a save or revoke advances. D1 is a separate store and owns the
 * credential's lifecycle: its row is projected after the record is committed, never in one
 * transaction with it, and a disconnected row is read before any token is used.
 */
export class TokenAuthority extends DurableObject<Env> {
  private readonly deps: AppDependencies;
  private readonly personalVault: PersonalGrantVault;
  private refreshing?: { generation: number; promise: Promise<CredentialTokenRecord> };

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.deps = {
      fetch: (input, init) => fetch(input, init),
      now: () => new Date()
    };
    this.personalVault = new PersonalGrantVault(ctx.storage,env,this.deps);
  }
  async stagePersonalGrant(record:PersonalGrantRecord):Promise<TokenResult<null>> {
    return this.asResult(async()=>{await this.personalVault.stage(record); return null;});
  }
  async getPersonalAccessToken(keyId:string,generation:number) {
    return this.asResult(()=>this.personalVault.access(keyId,generation));
  }
  async discardPersonalGrant() { await this.personalVault.discard(); }

  /** The caller names the credential: the object does not read its own name. */
  async save(source: CapabilitySource, credentialId: string, input: CredentialTokenInput): Promise<TokenResult<null>> {
    return this.asResult(async () => {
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

  async fresh(): Promise<TokenResult<FreshAccessToken>> {
    return this.asResult(async () => {
      const snapshot = await this.load();
      assertUsable(snapshot.record);
      return freshToken(await this.ensureFresh(snapshot));
    });
  }

  async refreshNow(): Promise<TokenResult<{ refresh_available: boolean }>> {
    return this.asResult(async () => {
      const snapshot = await this.load();
      assertUsable(snapshot.record);
      const refreshed = await this.refreshShared(snapshot);
      return { refresh_available: Boolean(refreshed.refresh_token) };
    });
  }

  /**
   * Deletes the record and fences every refresh already in flight. A name that never
   * stored a record is left untouched, so revoking it creates no storage.
   */
  async revoke(): Promise<void> {
    if (await this.ctx.storage.get(RECORD_KEY) === undefined) return;
    await this.ctx.storage.transaction(async (txn) => {
      await txn.delete(RECORD_KEY);
      await bumpLifecycleGeneration(txn);
    });
    await this.ctx.storage.deleteAlarm();
    this.notifyChange();
  }

  async alarm(): Promise<void> {
    if(await this.personalVault.alarm()) return;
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
      if (!permanent) await recordRefreshFailure(this.env, record, code ?? "unclassified", this.deps.now()).catch(() => undefined);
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
      projected = await projectCredential(this.env, refreshed, this.deps.now(), true, true);
    } catch {
      console.error(JSON.stringify({
        event: "credential_projection_failed", capability_source: refreshed.capability_source, credential_id: refreshed.credential_id
      }));
      projected = !await this.terminal(refreshed);
    }
    if (!projected || await this.currentGeneration() !== generation || await this.terminal(refreshed)) {
      await this.deleteIfCurrent(generation);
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
      await this.deleteIfCurrent(snapshot.generation);
      return false;
    }
    this.notifyChange();
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  /** A disconnected credential's record goes, unless a later save already replaced it. */
  private async deleteIfCurrent(generation: number): Promise<void> {
    let deleted = false;
    await this.ctx.storage.transaction(async (txn) => {
      if (generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY)) !== generation) return;
      await txn.delete(RECORD_KEY);
      await bumpLifecycleGeneration(txn);
      deleted = true;
    });
    if (deleted) await this.ctx.storage.deleteAlarm();
  }

  private async load(): Promise<Snapshot> {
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
  if (!record.access_token) {
    throw new HttpError(400, "Credential is missing an access token", "invalid_request_error", "missing_access_token");
  }
  return { ...record, status: record.status || "active", last_refresh_at: record.last_refresh_at ?? nowIso(now) };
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
async function projectCredential(env: Env, record: CredentialTokenRecord, now: Date, ifConnected: boolean, refreshed = false): Promise<boolean> {
  const update = env.DB.prepare(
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
  );
  if (!refreshed) return d1ChangeCount(await update.run()) > 0;
  // A refresh that succeeds after a recorded failure closes it, in the same commit.
  const [result] = await env.DB.batch([update, refreshEvent(env, record, "credential.refresh_recovered", {}, now, "credential.refresh_failed")]);
  return d1ChangeCount(result) > 0;
}

/**
 * A connection's refresh state is the latest of its refresh events: a failure is recorded once
 * until the next success, and a success only closes a recorded failure. `after` is the event the
 * latest one must be (or, for a failure, must not be) for this one to be recorded.
 */
function refreshEvent(env: Env, record: CredentialTokenRecord, action: "credential.refresh_failed" | "credential.refresh_recovered",
  meta: Record<string, string>, now: Date, latest: string): D1PreparedStatement {
  const condition = action === "credential.refresh_failed" ? "IS NOT" : "IS";
  return systemChangeStatement(env, {
    action, subjects: [["credential", record.credential_id]], meta: { capability_source: record.capability_source, ...meta }
  }, nowIso(now), { whenChanged: action === "credential.refresh_recovered" ? "any" : undefined, onlyIf: {
    sql: `(SELECT c.action FROM control_change_subjects s JOIN control_changes c ON c.id = s.change_id
      WHERE s.subject_type = 'credential' AND s.subject_id = ? AND c.action IN ('credential.refresh_failed', 'credential.refresh_recovered')
      ORDER BY s.at DESC, c.rowid DESC LIMIT 1) ${condition} ?`,
    values: [record.credential_id, latest]
  } });
}

async function recordRefreshFailure(env: Env, record: CredentialTokenRecord, failure: string, now: Date): Promise<void> {
  await refreshEvent(env, record, "credential.refresh_failed", { failure_code: failure }, now, "credential.refresh_failed").run();
}

/** Marks a connected credential for reauthorization; the transition, not a repeat, is an event. */
async function markReauthRequired(env: Env, record: CredentialTokenRecord, now: Date): Promise<boolean> {
  const where = `id = ? AND ${sharedCredentialSql(record.capability_source)} AND ${CREDENTIAL_CONNECTED_SQL}`;
  const at = nowIso(now);
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE credentials SET status = 'reauth_required', updated_at = ?
      WHERE ${where} AND status NOT IN ('reauth_required', 'retiring')`).bind(at, record.credential_id),
    systemChangeStatement(env, {
      action: "credential.reauth_required", subjects: [["credential", record.credential_id]],
      meta: { capability_source: record.capability_source }
    }, at, { whenChanged: 1 }),
    env.DB.prepare(`UPDATE credentials SET updated_at = ? WHERE ${where}`).bind(at, record.credential_id)
  ]);
  return d1ChangeCount(results[2]) > 0;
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
