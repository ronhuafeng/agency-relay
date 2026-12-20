import { PersonalGrantVault, type PersonalGrantRecord } from "./personal-grant-vault";
import { CREDENTIAL_CONNECTED_SQL, credentialDisconnected, credentialKindSql } from "./credential-policy";
import { DurableObject } from "cloudflare:workers";
import { decryptJson, encryptJson, nowIso, parseIsoMillis, secureJitterMillis } from "../crypto";
import { HttpError } from "../errors";
import { d1ChangeCount, nonNegativeIntegerOrNull } from "../records";
import { refreshCodexToken } from "../codex/oauth";
import type { SubscriptionCredential } from "./subscription-accounts";
import { refreshGrokOidcToken } from "../grok/oauth";
import type { AppDependencies } from "../types";
import type { CodexToken, FreshAccessToken } from "../codex/types";
import type { TokenCiphertext } from "../crypto";
import type { CredentialKind } from "./credential-defaults";
import { tokenResultFromThrown, type TokenResult } from "./token-result";
import { notifyCredentialChange } from "../control/credential-notifications";

const LIFECYCLE_GENERATION_KEY = "lifecycle_generation";
const REFRESH_LEAD_MS = 10 * 60 * 1000;
const MIN_ALARM_DELAY_MS = 60 * 1000;
const ALARM_JITTER_MS = 60 * 1000;

/** The record each kind of connection stores, in the shape it has always been stored in. */
export interface TokenRecords {
  codex: CodexToken;
  grok: SubscriptionCredential;
}

type TokenRecord = TokenRecords[CredentialKind];

/** What the lifecycle reads from either record. */
interface LifecycleRecord {
  access_token: string;
  refresh_token?: string;
  expires_at?: string;
  status: string;
}

/** Columns of the connection's `credentials` row. Undefined keeps the stored value; null clears it. */
interface CredentialProjection {
  status?: string;
  upstream_email?: string | null;
  upstream_account_id?: string | null;
  expires_at?: string | null;
  last_refresh_at?: string | null;
}

const PROJECTED_COLUMNS = ["upstream_email", "upstream_account_id", "expires_at", "last_refresh_at"] as const;

/** How one kind of connection stores, refreshes and projects its record. */
interface RecordKind<R extends LifecycleRecord> {
  kind: CredentialKind;
  storageKey: string;
  missingCode: string;
  inactiveCode: string;
  id(record: R): string;
  /** Validates a record supplied to `save`. */
  normalize(record: R, now: Date): R;
  /** The revoked record: its identity and status, and no token material. */
  tombstone(record: R): R;
  fresh(record: R): FreshAccessToken;
  refresh(deps: AppDependencies, record: R, now: Date): Promise<R>;
  /** The typed refresh failures that only a new sign-in can resolve. */
  permanentFailures: ReadonlySet<string>;
  projection(record: R): CredentialProjection;
}

const CODEX: RecordKind<CodexToken> = {
  kind: "codex",
  storageKey: "token",
  missingCode: "missing_codex_auth",
  inactiveCode: "codex_auth_inactive",
  id: (token) => token.auth_id,
  normalize(token, now) {
    if (!token.auth_id) {
      throw new HttpError(400, "auth_id is required", "invalid_request_error", "missing_auth_id");
    }
    if (!token.access_token) throw missingAccessToken();
    return { ...token, last_refresh_at: token.last_refresh_at ?? nowIso(now) };
  },
  tombstone: (token) => ({ auth_id: token.auth_id, access_token: "", status: "revoked" }),
  fresh: (token) => ({ access_token: token.access_token, account_id: token.account_id }),
  refresh: (deps, token, now) => refreshCodexToken(deps, token, now),
  // A 401 or a terminal OAuth error code from the token endpoint.
  permanentFailures: new Set(["reauth_required"]),
  projection: (token) => ({
    status: token.status ?? undefined,
    upstream_email: token.email ?? undefined,
    upstream_account_id: token.account_id ?? undefined,
    expires_at: token.expires_at ?? undefined,
    last_refresh_at: token.last_refresh_at ?? undefined
  })
};

const GROK: RecordKind<SubscriptionCredential> = {
  kind: "grok",
  storageKey: "subscription_credential",
  missingCode: "missing_subscription_credential",
  inactiveCode: "subscription_inactive",
  id: (credential) => credential.account_id,
  normalize(credential, now) {
    if (!credential.account_id) {
      throw new HttpError(400, "account_id is required", "invalid_request_error", "missing_account_id");
    }
    if (!credential.access_token) throw missingAccessToken();
    if (credential.capability_source !== "chatgpt" && credential.capability_source !== "grok") {
      throw new HttpError(400, "capability_source is invalid", "invalid_request_error", "invalid_capability_source");
    }
    return {
      ...credential,
      status: credential.status || "active",
      last_refresh_at: credential.last_refresh_at ?? nowIso(now)
    };
  },
  tombstone: (credential) => ({
    account_id: credential.account_id,
    capability_source: credential.capability_source,
    access_token: "",
    status: "revoked"
  }),
  fresh: (credential) => ({
    access_token: credential.access_token,
    ...(credential.account_ref ? { account_id: credential.account_ref } : {})
  }),
  refresh: (deps, credential, now) => refreshGrokOidcToken(deps, credential, now),
  permanentFailures: new Set(["invalid_grant", "invalid_client", "missing_grok_oidc_metadata"]),
  projection: (credential) => ({
    status: credential.status,
    upstream_account_id: credential.account_ref ?? null,
    expires_at: credential.expires_at ?? null,
    last_refresh_at: credential.last_refresh_at ?? null
  })
};

const KINDS = { codex: CODEX, grok: GROK };

function recordKind(kind: CredentialKind): RecordKind<LifecycleRecord> {
  const described = Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
  if (!described) throw new Error("Unknown credential kind");
  return described as unknown as RecordKind<LifecycleRecord>;
}

interface Snapshot<R> {
  record: R;
  generation: number;
}

/**
 * Holds one connection's encrypted tokens. Every write that follows a provider call is
 * guarded by the lifecycle generation, which a save, revoke or purge advances. D1 is a
 * separate store: its row is projected after the record is committed, never in one
 * transaction with it.
 */
export class TokenAuthority extends DurableObject<Env> {
  private readonly deps: AppDependencies;
  private readonly personalVault: PersonalGrantVault;
  private readonly refreshes = new Map<string, { generation: number; promise: Promise<LifecycleRecord> }>();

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
  async getPersonalAccessToken(connection:string,vaultId:string,keyId:string,generation:number) {
    return this.asResult(()=>this.personalVault.access({connection,vaultId},keyId,generation));
  }
  async discardPersonalGrant() { await this.personalVault.discard(); }

  async save(kind: CredentialKind, record: TokenRecord): Promise<TokenResult<null>> {
    return this.asResult(async () => {
      const k = recordKind(kind);
      const normalized = k.normalize(record, this.deps.now());
      const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, normalized);
      await this.ctx.storage.transaction(async (txn) => {
        await txn.put(k.storageKey, ciphertext);
        await bumpLifecycleGeneration(txn);
      });
      await projectCredential(this.env, k.kind, k.id(normalized), k.projection(normalized), this.deps.now(), false);
      this.notifyChange();
      await this.scheduleRefresh(normalized);
      return null;
    });
  }

  async fresh(kind: CredentialKind): Promise<TokenResult<FreshAccessToken>> {
    return this.asResult(async () => {
      const k = recordKind(kind);
      const snapshot = await this.load(k);
      assertUsable(k, snapshot.record);
      return k.fresh(await this.ensureFresh(k, snapshot));
    });
  }

  async refreshNow(kind: CredentialKind): Promise<TokenResult<{ refresh_available: boolean }>> {
    return this.asResult(async () => {
      const k = recordKind(kind);
      const snapshot = await this.load(k);
      assertUsable(k, snapshot.record);
      const refreshed = await this.refreshShared(k, snapshot);
      return { refresh_available: Boolean(refreshed.refresh_token) };
    });
  }

  /**
   * Keeps no token material: a readable record becomes its tombstone, which still
   * answers "not active", and a record that cannot be read is deleted.
   */
  async revoke(kind: CredentialKind): Promise<void> {
    const k = recordKind(kind);
    const stored = await this.load(k).catch(() => undefined);
    const ciphertext = stored && await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, k.tombstone(stored.record));
    await this.ctx.storage.transaction(async (txn) => {
      if (ciphertext) await txn.put(k.storageKey, ciphertext);
      else await txn.delete(k.storageKey);
      await bumpLifecycleGeneration(txn);
    });
    await this.ctx.storage.deleteAlarm();
    this.notifyChange();
  }

  /**
   * Deletes the record of a connection whose D1 row no longer exists, with its lifecycle
   * state and alarm, leaving nothing behind. Idempotent. Resetting the generation is safe
   * only here: a refresh that started earlier commits only through a connected D1 row of
   * this id, and nothing saves to an id that has no row.
   */
  async purge(kind: CredentialKind): Promise<{ cleared: boolean }> {
    const k = recordKind(kind);
    let cleared = false;
    await this.ctx.storage.transaction(async (txn) => {
      cleared = (await txn.get(k.storageKey)) !== undefined;
      await txn.delete(k.storageKey);
      await txn.delete(LIFECYCLE_GENERATION_KEY);
    });
    this.refreshes.delete(k.storageKey);
    await this.ctx.storage.deleteAlarm();
    this.notifyChange();
    return { cleared };
  }

  async alarm(): Promise<void> {
    if(await this.personalVault.alarm()) return;
    for (const k of [recordKind("grok"), recordKind("codex")]) {
      const snapshot = await this.load(k).catch(() => undefined);
      if (!snapshot) continue;
      if (snapshot.record.status !== "active") break;
      try {
        await this.ensureFresh(k, snapshot);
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
  private async ensureFresh(k: RecordKind<LifecycleRecord>, snapshot: Snapshot<LifecycleRecord>): Promise<LifecycleRecord> {
    if (!this.expiresWithinRefreshLead(snapshot.record.expires_at)) return snapshot.record;
    if (!snapshot.record.refresh_token) {
      if (!await this.commitReauth(k, snapshot)) throw lifecycleChanged();
      throw reauthRequired();
    }
    return this.refreshShared(k, snapshot);
  }

  /** One provider refresh per record generation; callers of the same generation share it. */
  private refreshShared(k: RecordKind<LifecycleRecord>, snapshot: Snapshot<LifecycleRecord>): Promise<LifecycleRecord> {
    const current = this.refreshes.get(k.storageKey);
    if (current?.generation === snapshot.generation) return current.promise;
    const promise = this.refreshOnce(k, snapshot).finally(() => {
      if (this.refreshes.get(k.storageKey)?.promise === promise) this.refreshes.delete(k.storageKey);
    });
    this.refreshes.set(k.storageKey, { generation: snapshot.generation, promise });
    return promise;
  }

  private async refreshOnce(k: RecordKind<LifecycleRecord>, snapshot: Snapshot<LifecycleRecord>): Promise<LifecycleRecord> {
    try {
      const refreshed = await k.refresh(this.deps, snapshot.record, this.deps.now());
      if (!await this.commitCandidate(k, snapshot.generation, refreshed)) throw lifecycleChanged();
      return refreshed;
    } catch (error) {
      if (error instanceof HttpError && error.code === "credential_lifecycle_changed") throw error;
      const code = error instanceof HttpError ? error.code : undefined;
      const permanent = code !== undefined && k.permanentFailures.has(code);
      const marked = permanent && await this.commitReauth(k, snapshot);
      console.error(JSON.stringify({
        event: "credential_refresh_failed",
        kind: k.kind,
        credential_id: k.id(snapshot.record),
        failure_code: permanent ? (marked ? "reauth_required" : "credential_lifecycle_changed") : code ?? "unclassified",
        permanent
      }));
      if (!permanent) throw error;
      if (!marked) throw lifecycleChanged();
      throw reauthRequired();
    }
  }

  private async commitCandidate(k: RecordKind<LifecycleRecord>, generation: number, refreshed: LifecycleRecord): Promise<boolean> {
    const id = k.id(refreshed);
    if (await this.currentGeneration() !== generation || await this.terminal(k, id)) return false;
    const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, refreshed);
    if (!await this.storeIfCurrent(k.storageKey, generation, ciphertext)) return false;
    let projected = false;
    try {
      projected = await projectCredential(this.env, k.kind, id, k.projection(refreshed), this.deps.now(), true);
    } catch {
      console.error(JSON.stringify({ event: "credential_projection_failed", kind: k.kind, credential_id: id }));
      projected = !await this.terminal(k, id);
    }
    if (!projected || await this.currentGeneration() !== generation || await this.terminal(k, id)) {
      await this.revokeIfCurrent(k, generation, refreshed);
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

  private async commitReauth(k: RecordKind<LifecycleRecord>, snapshot: Snapshot<LifecycleRecord>): Promise<boolean> {
    const id = k.id(snapshot.record);
    if (await this.currentGeneration() !== snapshot.generation || await this.terminal(k, id)) return false;
    const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, { ...snapshot.record, status: "reauth_required" });
    if (!await this.storeIfCurrent(k.storageKey, snapshot.generation, ciphertext)) return false;
    const marked = await markReauthRequired(this.env, k.kind, id, this.deps.now());
    if (!marked || await this.terminal(k, id)) {
      await this.revokeIfCurrent(k, snapshot.generation, snapshot.record);
      return false;
    }
    this.notifyChange();
    await this.ctx.storage.deleteAlarm();
    return true;
  }

  private async revokeIfCurrent(k: RecordKind<LifecycleRecord>, generation: number, record: LifecycleRecord): Promise<void> {
    const ciphertext = await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, k.tombstone(record));
    if (await this.storeIfCurrent(k.storageKey, generation, ciphertext)) await this.ctx.storage.deleteAlarm();
  }

  private async load(k: RecordKind<LifecycleRecord>): Promise<Snapshot<LifecycleRecord>> {
    let encrypted: TokenCiphertext | undefined;
    let generation = 0;
    await this.ctx.storage.transaction(async (txn) => {
      encrypted = await txn.get<TokenCiphertext>(k.storageKey);
      generation = generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY));
    });
    if (!encrypted) throw new HttpError(401, "Credential is not configured", "authentication_error", k.missingCode);
    if (encrypted.kid !== "v1") {
      throw new HttpError(500, "Unsupported token encryption key version", "server_error", "unsupported_token_kid");
    }
    return { record: await decryptJson<LifecycleRecord>(this.env.TOKEN_ENCRYPTION_KEY_V1, encrypted), generation };
  }

  private async storeIfCurrent(key: string, generation: number, ciphertext: TokenCiphertext): Promise<boolean> {
    let stored = false;
    await this.ctx.storage.transaction(async (txn) => {
      if (generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY)) !== generation) return;
      await txn.put(key, ciphertext);
      stored = true;
    });
    return stored;
  }

  private async currentGeneration(): Promise<number> {
    return generationValue(await this.ctx.storage.get<number>(LIFECYCLE_GENERATION_KEY));
  }

  private async terminal(k: RecordKind<LifecycleRecord>, id: string): Promise<boolean> {
    return credentialDisconnected(await readCredentialStatus(this.env, k.kind, id));
  }

  private notifyChange(): void {
    if (this.env.CREDENTIAL_EVENTS) this.ctx.waitUntil(notifyCredentialChange(this.env));
  }

  private expiresWithinRefreshLead(expiresAt?: string | null): boolean {
    const expires = parseIsoMillis(expiresAt);
    return expires !== undefined && expires - this.deps.now().getTime() <= REFRESH_LEAD_MS;
  }

  private async scheduleRefresh(record: LifecycleRecord): Promise<void> {
    const expiresAt = parseIsoMillis(record.expires_at);
    if (!record.refresh_token || record.status !== "active" || expiresAt === undefined) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const alarmAt = Math.max(this.deps.now().getTime() + MIN_ALARM_DELAY_MS, expiresAt - REFRESH_LEAD_MS + secureJitterMillis(ALARM_JITTER_MS));
    await this.ctx.storage.setAlarm(alarmAt);
  }
}

function assertUsable(k: RecordKind<LifecycleRecord>, record: LifecycleRecord): void {
  if (record.status === "reauth_required") throw reauthRequired();
  if (record.status !== "active") {
    throw new HttpError(401, "Credential is not active", "authentication_error", k.inactiveCode);
  }
  if (!record.access_token) {
    throw new HttpError(401, "Credential is missing an access token", "authentication_error", "missing_access_token");
  }
}

/**
 * Writes the record's projection to its `credentials` row. A retiring row keeps its status.
 * With `ifConnected`, a disconnected row is authoritative and is not rewritten.
 */
async function projectCredential(
  env: Env, kind: CredentialKind, id: string, projection: CredentialProjection, now: Date, ifConnected: boolean
): Promise<boolean> {
  const columns = PROJECTED_COLUMNS.filter((column) => projection[column] !== undefined);
  const assignments = [
    "status = CASE WHEN status = 'retiring' THEN status ELSE COALESCE(?, status) END",
    ...columns.map((column) => `${column} = ?`),
    "updated_at = ?"
  ];
  const result = await env.DB.prepare(
    `UPDATE credentials SET ${assignments.join(", ")}
     WHERE id = ? AND ${credentialKindSql(kind)}${ifConnected ? ` AND ${CREDENTIAL_CONNECTED_SQL}` : ""}`
  ).bind(projection.status ?? null, ...columns.map((column) => projection[column]), nowIso(now), id).run();
  return d1ChangeCount(result) > 0;
}

async function markReauthRequired(env: Env, kind: CredentialKind, id: string, now: Date): Promise<boolean> {
  const result = await env.DB.prepare(
    `UPDATE credentials SET status = CASE WHEN status = 'retiring' THEN status ELSE 'reauth_required' END, updated_at = ?
     WHERE id = ? AND ${credentialKindSql(kind)} AND ${CREDENTIAL_CONNECTED_SQL}`
  ).bind(nowIso(now), id).run();
  return d1ChangeCount(result) > 0;
}

async function readCredentialStatus(env: Env, kind: CredentialKind, id: string): Promise<string | null> {
  const row = await env.DB.prepare(`SELECT status FROM credentials WHERE id = ? AND ${credentialKindSql(kind)}`)
    .bind(id).first<{ status: string }>();
  return row?.status ?? null;
}

async function bumpLifecycleGeneration(txn: { get<T>(key: string): Promise<T | undefined>; put(key: string, value: number): Promise<void> }): Promise<void> {
  await txn.put(LIFECYCLE_GENERATION_KEY, generationValue(await txn.get<number>(LIFECYCLE_GENERATION_KEY)) + 1);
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

function missingAccessToken(): HttpError {
  return new HttpError(400, "access_token is required", "invalid_request_error", "missing_access_token");
}
