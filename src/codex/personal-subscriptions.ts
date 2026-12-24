import { consoleCookieToken } from "../auth/console-session";
import type { ConsolePrincipal } from "../auth/principal";
import { readTokenResult } from "../auth/token-result";
import { personalGrantVault } from "../auth/token-authority-stub";
import { decryptJson, encryptJson, generateId, hmacSha256Hex, nowIso } from "../crypto";
import { HttpError } from "../errors";
import { organizationDomainBinding, organizationHumanSql } from "../auth/actor";
import { changeStatement } from "../auth/changes";
import { d1ChangeCount } from "../records";
import { liveKeySql } from "../auth/key-state";
import type { AppDependencies } from "../types";
import { outcomeDayHours } from "../catalog/records";
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import { CODEX_OAUTH, createOAuthChallenge } from "../auth/oauth";
import { readCodexUsage, type CodexRateLimitWindow, type CodexUsage } from "./account";
import type { PersonalAllowance, PersonalAllowanceWindow } from "./personal-allowance";
import { exchangePersonalCodexOAuth, personalCodexIdentity, personalCodexTokenExpiry } from "./oauth";

/** Which ChatGPT account a personal connection is. The email is the one its last sign-in reported, or null; only its owner's reads return it. */
/** `name` tells the owner's connections apart, see `subscriptionNameSql`. */
export interface PersonalAccount { name: string; email: string | null }
/** What every page calls a member's own connection: the email its sign-in reported, with part of its ID where
 * another of theirs reports the same one; without an email, its stored label. Only its owner may read it.
 * `credential` is the alias of the connection's `credentials` row. */
export const subscriptionNameSql = (credential: string): string => `CASE WHEN ${credential}.upstream_email IS NULL THEN ${credential}.label
  ELSE ${credential}.upstream_email || CASE WHEN EXISTS (SELECT 1 FROM personal_codex_connections AS own_c
    JOIN personal_codex_connections AS twin_c ON twin_c.owner_user_id = own_c.owner_user_id AND twin_c.credential_id <> own_c.credential_id
    JOIN credentials AS twin_a ON twin_a.id = twin_c.credential_id
    WHERE own_c.credential_id = ${credential}.id AND twin_a.upstream_email = ${credential}.upstream_email)
    THEN ' · ' || substr(${credential}.id, -8) ELSE '' END END`;
interface PersonalConnectionView extends PersonalAccount {
  id: string; /** Advances with every authorization and disconnect. */ generation: number; status: "active" | "disconnected" | "reauth_required";
  /** For `reauth_required`: the member's Relay login changed since, or ChatGPT no longer accepts the grant. */
  cause: "relay_login" | "authorization" | null;
  /** `key_prefix` is null for a key that no longer uses this connection: it ended, or names another one. */
  keys: { id: string; name: string; key_prefix: string | null; requests: number | null }[];
}
/** Binds `login`'s five values: the caller's session is live and its person an organization human. */
const liveSession = `EXISTS(SELECT 1 FROM console_sessions s JOIN users u ON u.id=s.user_id
  WHERE s.token_hash=? AND s.user_id=? AND s.session_epoch=? AND s.expires_at>?
  AND s.session_epoch=u.console_session_epoch AND ${organizationHumanSql("u")})`;
const isoDay = (at: Date) => at.toISOString().slice(0, 10);
const conflict = () => new HttpError(409, "The subscription or login changed. Reopen personal subscriptions.", "invalid_request_error", "personal_connection_changed");
const accountConnected = () => new HttpError(409, "This ChatGPT account already has a personal connection.", "invalid_request_error", "personal_account_connected");
const accountMismatch = () => new HttpError(409, "The sign-in used another ChatGPT account.", "invalid_request_error", "personal_account_mismatch");
const missing = () => new HttpError(404, "Subscription not found.", "invalid_request_error", "not_found");
const unknown = () => new HttpError(502, "The subscription change has not been confirmed. Reopen personal subscriptions before retrying.", "upstream_error", "personal_change_unconfirmed");
type Target = PersonalAccount & {vault_id:string|null; credential_generation:number; subject:string;upstream_account_id:string};
async function login(env:Env, user:ConsolePrincipal, request:Request, now:Date) {
  const cookie=consoleCookieToken(request);
  if (!cookie) throw conflict();
  return [await hmacSha256Hex(env.API_KEY_HASH_PEPPER,cookie),user.id,user.sessionEpoch,nowIso(now),organizationDomainBinding(env)] as const;
}
function getTarget(env:Env,id:string,owner:string) {
  return env.DB.prepare(`SELECT c.vault_id, c.credential_generation, c.subject, c.upstream_account_id, ${subscriptionNameSql("a")} AS name, a.upstream_email AS email
    FROM personal_codex_connections c JOIN credentials a ON a.id=c.credential_id WHERE c.credential_id=? AND c.owner_user_id=?`).bind(id,owner).first<Target>();
}
/** The principal's own connections and their state, in creation order. */
const connectionsSql = `SELECT c.credential_id AS id, c.credential_generation AS generation, ${subscriptionNameSql("a")} AS name, a.upstream_email AS email, CASE
      WHEN c.vault_id IS NULL THEN 'disconnected'
      WHEN c.session_epoch<>u.console_session_epoch OR a.status<>'active' THEN 'reauth_required' ELSE 'active' END AS status, CASE
      WHEN c.vault_id IS NULL THEN NULL WHEN c.session_epoch<>u.console_session_epoch THEN 'relay_login'
      WHEN a.status<>'active' THEN 'authorization' END AS cause
      FROM personal_codex_connections c JOIN credentials a ON a.id=c.credential_id JOIN users u ON c.owner_user_id=u.id
      WHERE u.id=? AND u.status='active' AND u.console_session_epoch=? ORDER BY a.created_at, a.id`;

/** Only the active connections a new key can name: one statement. */
export async function readActivePersonalConnections(env:Env, principal:ConsolePrincipal): Promise<(PersonalAccount & {id:string})[]> {
  const rows=await env.DB.prepare(`SELECT id, name, email FROM (${connectionsSql}) WHERE status='active'`)
    .bind(principal.id,principal.sessionEpoch).all<PersonalAccount & {id:string}>();
  return rows.results ?? [];
}

/** What passed through the owner's personal connections in the last `REQUEST_RETENTION_DAYS` UTC days,
 * from the hourly ledger: a page never scans `request_audit` across a busy connection. */
async function readPersonalUsage(env:Env, ownerId:string, now:Date) {
  const to=isoDay(now), from=isoDay(new Date(now.getTime()-(REQUEST_RETENTION_DAYS-1)*86_400_000));
  const [requests,ledger]=await env.DB.batch([
    env.DB.prepare(`SELECT o.credential_id AS connection, o.key_id AS id, k.name, SUM(o.requests) AS requests
      FROM personal_codex_connections c CROSS JOIN request_outcomes_hourly o ON o.credential_id=c.credential_id
      JOIN api_keys k ON k.id=o.key_id AND k.user_id=c.owner_user_id
      WHERE c.owner_user_id=? AND o.hour>=? AND o.hour<? GROUP BY o.credential_id,o.key_id ORDER BY k.created_at,k.id`)
      .bind(ownerId,...outcomeDayHours(from,to)),
    env.DB.prepare("SELECT substr(MIN(hour),1,10) AS day FROM request_outcomes_hourly")
  ]);
  const first=(ledger!.results[0] as unknown as {day:string|null}).day;
  return {requests:requests!.results as unknown as {connection:string;id:string;name:string;requests:number}[],
    // Later than the period's first day while the ledger does not reach back that far.
    countedFrom:first && first>from ? first : null};
}

/** The owner's connections with the keys that use them. A key's `requests` is null when the
 * ledger could not be read, which leaves every recovery action on the page. `countedFrom` is the UTC day
 * request counts begin when that is later than the period's own first day. */
export async function readPersonalSubscriptions(env:Env, principal:ConsolePrincipal, now=new Date(), degraded:(error:unknown)=>void=()=>{}) {
  const [[connections,keys],usage]=await Promise.all([env.DB.batch([
    env.DB.prepare(connectionsSql).bind(principal.id,principal.sessionEpoch),
    env.DB.prepare(`SELECT b.credential_id AS connection, k.id,k.name,k.key_prefix FROM api_key_surface_credentials b
      JOIN api_keys k ON b.api_key_id=k.id JOIN personal_codex_connections c ON c.credential_id=b.credential_id AND k.user_id=c.owner_user_id
      WHERE c.owner_user_id=? AND ${liveKeySql("k")} ORDER BY k.created_at,k.id`).bind(principal.id,nowIso(now))
  ]),readPersonalUsage(env,principal.id,now).catch((error:unknown)=>{ degraded(error); return null; })]);
  const live=keys!.results as unknown as {connection:string;id:string;name:string;key_prefix:string}[];
  return {retentionDays:REQUEST_RETENTION_DAYS, countedFrom:usage?.countedFrom ?? null, connections:(connections!.results as unknown as Omit<PersonalConnectionView,"keys">[]).map(connection=>{
    const own=live.filter(key=>key.connection===connection.id), used=usage?.requests.filter(row=>row.connection===connection.id) ?? [];
    // One row per key: the live ones, then keys that no longer use the connection but did in the period.
    return {...connection, keys:[
      ...own.map(({id,name,key_prefix})=>({id,name,key_prefix,requests:usage && (used.find(row=>row.id===id)?.requests ?? 0)})),
      ...used.filter(row=>!own.some(key=>key.id===row.id)).map(({id,name,requests})=>({id,name,key_prefix:null,requests}))
    ]} satisfies PersonalConnectionView;
  })};
}

export function personalAllowance(usage: CodexUsage, now: Date): PersonalAllowance {
  const at = Math.floor(now.getTime() / 1000);
  const view = (window: CodexRateLimitWindow | null | undefined, name: string | null): PersonalAllowanceWindow[] => {
    if (window?.usedPercent == null) return [];
    const resetsAt = window.resetsAt ?? (window.resetAfterSeconds === null ? null : at + window.resetAfterSeconds);
    return [{ name, seconds: window.windowSeconds, remainingPercent: Math.min(100, Math.max(0, 100 - window.usedPercent)),
      resetsAt, resetsInSeconds: resetsAt === null ? null : Math.max(0, resetsAt - at) }];
  };
  const both = (limit: CodexUsage["rateLimit"], name: string | null) => [...view(limit?.primaryWindow, name), ...view(limit?.secondaryWindow, name)];
  const limit = usage.rateLimit;
  return { plan: usage.planType, state: limit?.limitReached ? "limit_reached" : limit?.allowed === false ? "not_allowed" : null, windows: [
    ...both(limit, null), ...usage.additionalRateLimits.flatMap(extra => both(extra.rateLimit, extra.name))
  ] };
}

/** What ChatGPT reports is left of the owner's plan, read with their own grant; null when it could not be read.
 * A foreign connection answers as an unknown one, before any grant or provider is reached. */
export async function readPersonalAllowance(env:Env, deps:AppDependencies, principal:ConsolePrincipal, id:string, signal:AbortSignal, degraded:(error:unknown)=>void): Promise<PersonalAllowance|null> {
  const target=await getTarget(env,id,principal.id);
  if(!target) throw missing();
  if(!target.vault_id) return null;
  try {
    const token=readTokenResult(await personalGrantVault(env,target.vault_id).getOwnerAccessToken(principal.id,target.credential_generation));
    const usage=await readCodexUsage(deps.fetch,token,signal);
    return usage.status==="available" ? personalAllowance(usage.data,deps.now()) : null;
  } catch(error) { degraded(error); return null; }
}

export async function startPersonalSignIn(env:Env, principal:ConsolePrincipal,request:Request,targetId:string|null,now:Date) {
  const target=targetId?await getTarget(env,targetId,principal.id):null;
  if(targetId&&!target) throw missing();
  const pending = await createOAuthChallenge(CODEX_OAUTH, CODEX_OAUTH.redirectUri, now);
  const challenge = JSON.stringify(await encryptJson(env.TOKEN_ENCRYPTION_KEY_V1, { codeVerifier: pending.code_verifier }));
  const session = await login(env, principal, request, now);
  const results=await env.DB.batch([env.DB.prepare("DELETE FROM personal_codex_transactions WHERE expires_at<=? OR session_hash=?").bind(nowIso(now), session[0]),
    env.DB.prepare(`INSERT INTO personal_codex_transactions(state_hash,session_hash,owner_user_id,session_epoch,target_id,target_generation,challenge,expires_at)
      SELECT ?,?,?,?,?,?,?,? WHERE ${liveSession}`).bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER,pending.state), ...session.slice(0,3),targetId,target?.credential_generation??null,
      challenge, pending.expires_at, ...session)]);
  if(d1ChangeCount(results[1])!==1) throw conflict();
  return { authorizeUrl: pending.authorize_url, redirectUri: pending.redirect_uri, state: pending.state,
    /** The connection being restored: only the same account restores it. */
    reconnects: target ? { name: target.name } : null };
}
export async function cancelPersonalSignIn(
  env: Env, principal: ConsolePrincipal, request: Request, state: string, now: Date
) {
  const session = await login(env, principal, request, now);
  await env.DB.prepare(`DELETE FROM personal_codex_transactions
    WHERE state_hash=? AND session_hash=? AND owner_user_id=? AND session_epoch=? AND ${liveSession}`)
    .bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER, state), ...session.slice(0, 3), ...session).run();
}

/** Stores the sign-in and returns the connection it created or restored. */
export async function completePersonalSignIn(
  env: Env, deps: AppDependencies, principal: ConsolePrincipal, request: Request, callbackUrl: string, requestId: string
): Promise<string> {
  const callback = URL.canParse(callbackUrl) ? new URL(callbackUrl) : null;
  const params = callback?.searchParams;
  const state = params?.get("state"), code = params?.get("code");
  if (!callback || !params || callback.origin + callback.pathname !== CODEX_OAUTH.redirectUri ||
      callback.username || callback.password || callback.hash || params.has("error") ||
      params.getAll("state").length !== 1 || !state || params.getAll("code").length !== 1 || !code) throw conflict();
  const session=await login(env,principal,request,deps.now());
  // DELETE ... RETURNING owns the one time code across workers; a different
  // session cannot consume the rightful owner's pending flow.
  const pending=await env.DB.prepare(`DELETE FROM personal_codex_transactions WHERE state_hash=? AND session_hash=? AND owner_user_id=?
    AND session_epoch=? AND expires_at>? AND ${liveSession}
    RETURNING challenge,target_id,target_generation,expires_at`).bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER,state),...session.slice(0,4),...session)
    .first<{challenge:string;target_id:string|null;target_generation:number|null;expires_at:string}>();
  if (!pending) throw conflict();
  const challenge = await decryptJson<{ codeVerifier: string }>(env.TOKEN_ENCRYPTION_KEY_V1, JSON.parse(pending.challenge));
  const id = pending.target_id ?? generateId("personal");
  const token = await exchangePersonalCodexOAuth(deps,
    { code, code_verifier: challenge.codeVerifier, redirect_uri: CODEX_OAUTH.redirectUri }, id, deps.now());
  const identity = personalCodexIdentity(token);
  if (!identity) throw new HttpError(403, "The Codex grant does not identify a ChatGPT account.",
    "authentication_error", "personal_codex_identity_required");
  const target = pending.target_id ? await getTarget(env, pending.target_id, principal.id) : null;
  if (pending.target_id && (!target || target.credential_generation !== pending.target_generation)) throw conflict();
  if (target && (target.subject !== identity.subject || target.upstream_account_id !== identity.upstreamAccountId)) throw accountMismatch();
  const vaultId = generateId("generation");
  const candidate=personalGrantVault(env,vaultId);
  // Stage separately: D1 can publish only this new vault generation. A lost
  // acknowledgement does not authorize deleting a potentially published token.
  readTokenResult(await candidate.stagePersonalGrant({connection:id,vaultId,token}));
  const at=nowIso(deps.now()), email=token.upstream_email ?? null;
  if (pending.expires_at<=at || !(personalCodexTokenExpiry(token)>Date.parse(at))) {
    await candidate.discardPersonalGrant().catch(()=>{});
    throw conflict();
  }
  const currentSession=[...session.slice(0,3),at,session[4]] as const;
  const write=target?[
    env.DB.prepare(`UPDATE personal_codex_connections SET session_epoch=?,credential_generation=credential_generation+1,vault_id=?
      WHERE credential_id=? AND owner_user_id=? AND credential_generation=? AND ${liveSession}`)
      .bind(principal.sessionEpoch,vaultId,id,principal.id,pending.target_generation,...currentSession),
    env.DB.prepare("UPDATE credentials SET status='active',upstream_email=?,updated_at=? WHERE id=? AND changes()=1").bind(email,at,id)
  ]:[
    env.DB.prepare(`INSERT INTO credentials (id,capability_source,kind,label,upstream_email,status,created_at,updated_at)
      SELECT ?,'chatgpt','personal',?,?,'active',?,? WHERE ${liveSession}
        AND NOT EXISTS(SELECT 1 FROM personal_codex_connections WHERE subject=? AND upstream_account_id=?)`)
      .bind(id,"ChatGPT · "+id.slice(-8),email,at,at,...currentSession,identity.subject,identity.upstreamAccountId),
    env.DB.prepare(`INSERT INTO personal_codex_connections(credential_id,owner_user_id,session_epoch,subject,upstream_account_id,credential_generation,vault_id)
      SELECT ?,?,?,?,?,1,? WHERE EXISTS(SELECT 1 FROM credentials WHERE id=?)`)
      .bind(id,principal.id,principal.sessionEpoch,identity.subject,identity.upstreamAccountId,vaultId,id)
  ];
  const action = target ? "personal_codex.reconnect" : "personal_codex.connect";
  const result = await env.DB.batch([
    ...write, auditPersonalConnection(env, principal, action, id, requestId, at)
  ]).catch(()=>undefined);
  if (!result) {
    const observed=await getTarget(env,id,principal.id).catch(()=>null);
    if (observed?.vault_id!==vaultId) throw unknown(); // alarm reconciles the candidate
  } else if (d1ChangeCount(result[0])!==1) {
    await candidate.discardPersonalGrant().catch(()=>{});
    // A new connection is refused by its account being connected, or by the login having ended.
    const connected=!target && await env.DB.prepare("SELECT 1 FROM personal_codex_connections WHERE subject=? AND upstream_account_id=?")
      .bind(identity.subject,identity.upstreamAccountId).first();
    throw connected ? accountConnected() : conflict();
  }
  // Reauthorization is not revocation. Clearing a superseded local generation
  // must not send a provider request against the successor's authorization.
  if (target?.vault_id) await personalGrantVault(env,target.vault_id).discardPersonalGrant().catch(()=>{});
  return id;
}

type PersonalConnectionAction = "personal_codex.connect" | "personal_codex.reconnect" | "personal_codex.disconnect";

/** Gated on the connection write before it, which only a live session of the owner commits. */
function auditPersonalConnection(
  env: Env, owner: ConsolePrincipal, action: PersonalConnectionAction, id: string, requestId: string, at: string
) {
  return changeStatement(env, {
    actorKind: "console", email: owner.email, userId: owner.id, role: owner.role, requestId
  }, { action, subjects: [["credential", id], ["user", owner.id]] }, at, { whenChanged: 1, currentRole: true });
}

export async function disconnectPersonal(
  env: Env, principal: ConsolePrincipal, request: Request, id: string, now: Date, requestId: string
) {
  const session = await login(env, principal, request, now);
  const target = await getTarget(env, id, principal.id);
  if (!target) throw missing();
  if (!target.vault_id) {
    const live = await env.DB.prepare(`SELECT 1 WHERE ${liveSession}`).bind(...session).first();
    if (!live) throw conflict();
    return;
  }

  // Withdraw the selected local generation before clearing it. ChatGPT owns
  // remote revocation, so a provider failure never blocks local recovery.
  // The vault id alone records the disconnect: the credential row keeps only
  // whether the grant needs reauthorization.
  const at = nowIso(now);
  const result = await env.DB.batch([
    env.DB.prepare(`UPDATE personal_codex_connections
      SET vault_id=NULL, credential_generation=credential_generation+1
      WHERE credential_id=? AND owner_user_id=? AND credential_generation=? AND vault_id=? AND ${liveSession}`)
      .bind(id, principal.id, target.credential_generation, target.vault_id, ...session),
    auditPersonalConnection(env, principal, "personal_codex.disconnect", id, requestId, at)
  ]).catch(()=>undefined);
  if (!result) {
    const observed = await getTarget(env, id, principal.id).catch(()=>null);
    if (observed?.vault_id !== null || observed.credential_generation !== target.credential_generation + 1) throw unknown();
  } else if (d1ChangeCount(result[0]) !== 1) {
    throw conflict();
  }
  // The retired vault's alarm also clears it if this RPC cannot complete.
  await personalGrantVault(env, target.vault_id).discardPersonalGrant().catch(()=>{});
}
