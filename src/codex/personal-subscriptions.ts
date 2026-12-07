import { consoleCookieToken } from "../auth/console-session";
import type { ConsolePrincipal } from "../auth/principal";
import { readTokenResult } from "../auth/token-result";
import { decryptJson, encryptJson, generateId, hmacSha256Hex, nowIso } from "../crypto";
import { HttpError } from "../errors";
import { OPERATOR_MUTATION_AUDIT_COLUMNS } from "../control/mutation-audit";
import { d1ChangeCount } from "../records";
import type { AppDependencies } from "../types";
import { beginHostedSignIn, exchangeHostedSignIn, readHostedSignInConfig } from "./hosted-sign-in";

export interface PersonalConnectionView {
  id: string; label: string; status: "active" | "disconnected" | "reauth_required";
  activeKeys: { id: string; name: string | null; key_prefix: string }[];
  usage: { keyId: string; keyName: string | null; requests: number; measured: number; totalTokens: number | null }[];
}
const liveSession = `EXISTS(SELECT 1 FROM console_sessions s JOIN users u ON u.id=s.user_id
  WHERE s.token_hash=? AND s.user_id=? AND s.session_epoch=? AND s.expires_at>?
  AND s.session_epoch=u.console_session_epoch AND u.status='active' AND u.login_capable=1 AND u.account_kind='human')`;
const conflict = () => new HttpError(409, "The subscription or login changed. Reopen My subscriptions.", "invalid_request_error", "personal_connection_changed");
const missing = () => new HttpError(404, "Subscription not found.", "invalid_request_error", "not_found");
const unknown = () => new HttpError(502, "The subscription change has not been confirmed. Reopen My subscriptions before retrying.", "upstream_error", "personal_change_unconfirmed");
type Target = {vault_id:string|null; credential_generation:number; issuer:string;client_id:string;subject:string};
export const vault = (env:Env,id:string) => env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName("personal-codex:"+id));
export function hostedConfig(env:Env) {
  const config = readHostedSignInConfig(env);
  return config?.planApproved && config.redirectUri === `https://${env.ADMIN_DASHBOARD_HOST}/me/subscriptions/callback` ? config : null;
}
async function login(env:Env, user:ConsolePrincipal, request:Request, now:Date) {
  const cookie=consoleCookieToken(request);
  if (!cookie) throw conflict();
  return [await hmacSha256Hex(env.API_KEY_HASH_PEPPER,cookie),user.id,user.sessionEpoch,nowIso(now)] as const;
}
function getTarget(env:Env,id:string,owner:string) {
  return env.DB.prepare("SELECT vault_id, credential_generation, issuer, client_id, subject FROM personal_codex_connections WHERE codex_auth_id=? AND owner_user_id=?").bind(id,owner).first<Target>();
}
export async function readPersonalSubscriptions(env:Env, principal:ConsolePrincipal, now=new Date()) {
  const config=hostedConfig(env);
  // All projections observe one D1 snapshot, never another owner's key or usage.
  const [connections,keys,usage]=await env.DB.batch([
    env.DB.prepare(`SELECT c.codex_auth_id AS id, a.label, CASE
      WHEN c.vault_id IS NULL THEN 'disconnected'
      WHEN c.session_epoch<>u.console_session_epoch OR a.status<>'active' OR c.client_id IS NOT ? THEN 'reauth_required' ELSE 'active' END AS status
      FROM personal_codex_connections c JOIN codex_auths a ON a.id=c.codex_auth_id JOIN users u ON c.owner_user_id=u.id
      WHERE u.id=? AND u.status='active' AND u.console_session_epoch=? ORDER BY a.created_at, a.id`).bind(config?.clientId??null,principal.id,principal.sessionEpoch),
    env.DB.prepare(`SELECT b.codex_auth_id AS connection, k.id,k.name,k.key_prefix FROM api_key_surface_credentials b
      JOIN api_keys k ON b.api_key_id=k.id JOIN personal_codex_connections c ON c.codex_auth_id=b.codex_auth_id AND k.user_id=c.owner_user_id
      WHERE c.owner_user_id=? AND k.status='active' AND (k.expires_at IS NULL OR julianday(k.expires_at)>julianday(?)) ORDER BY k.created_at,k.id`).bind(principal.id,nowIso(now)),
    env.DB.prepare(`SELECT r.codex_auth_id AS connection,r.key_id AS keyId,k.name AS keyName,count(*) AS requests,
      count(r.total_tokens) AS measured,sum(r.total_tokens) AS totalTokens FROM request_audit r
      JOIN personal_codex_connections c ON c.codex_auth_id=r.codex_auth_id AND c.owner_user_id=r.user_id
      LEFT JOIN api_keys k ON k.id=r.key_id AND k.user_id=r.user_id
      WHERE c.owner_user_id=? AND r.route_profile_id='codex.responses'
      GROUP BY r.codex_auth_id,r.key_id,k.name ORDER BY r.key_id`).bind(principal.id)
  ]);
  return {configured:!!config,connections:(connections!.results as unknown as Omit<PersonalConnectionView,"activeKeys"|"usage">[]).map(c=>({...c,
    activeKeys:(keys!.results as unknown as ({connection:string}&PersonalConnectionView["activeKeys"][number])[]).filter(k=>k.connection===c.id).map(({connection:_,...key})=>key),
    usage:(usage!.results as unknown as ({connection:string}&PersonalConnectionView["usage"][number])[]).filter(r=>r.connection===c.id).map(({connection:_,...row})=>row)
  }))};
}
export async function startPersonalSignIn(env:Env,deps:AppDependencies, principal:ConsolePrincipal,request:Request,targetId:string|null) {
  const config=hostedConfig(env);
  if (!config) throw new HttpError(503,"Hosted ChatGPT plan usage is not configured.","server_error","personal_plan_unavailable");
  const target=targetId?await getTarget(env,targetId,principal.id):null;
  if(targetId&&!target) throw missing();
  const {authorizeUrl,state,nonce,codeVerifier}=await beginHostedSignIn(config,deps);
  const challenge=JSON.stringify(await encryptJson(env.TOKEN_ENCRYPTION_KEY_V1,{nonce,codeVerifier}));
  const now=deps.now(), session=await login(env,principal,request,now);
  const results=await env.DB.batch([env.DB.prepare("DELETE FROM personal_codex_transactions WHERE expires_at<=?").bind(nowIso(now)),
    env.DB.prepare(`INSERT INTO personal_codex_transactions(state_hash,session_hash,owner_user_id,session_epoch,target_id,target_generation,client_id,redirect_uri,challenge,expires_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${liveSession}`).bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER,state), ...session.slice(0,3),targetId,target?.credential_generation??null,
      config.clientId, config.redirectUri, challenge, nowIso(new Date(now.getTime()+10*60_000)), ...session)]);
  if(d1ChangeCount(results[1])!==1) throw conflict();
  return String(authorizeUrl);
}
export async function completePersonalSignIn(env:Env,deps:AppDependencies,principal:ConsolePrincipal,request:Request,requestId:string) {
  const config=hostedConfig(env), params=new URL(request.url).searchParams;
  if (!config||params.getAll("state").length!==1||
    (params.has("client_id")&&(params.getAll("client_id").length!==1||params.get("client_id")!==config.clientId))) throw conflict();
  const session=await login(env,principal,request,deps.now());
  // DELETE ... RETURNING owns the one time code across workers; a different
  // session cannot consume the rightful owner's pending flow.
  const pending=await env.DB.prepare(`DELETE FROM personal_codex_transactions WHERE state_hash=? AND session_hash=? AND owner_user_id=?
    AND session_epoch=? AND expires_at>? AND client_id=? AND redirect_uri=? AND ${liveSession}
    RETURNING challenge,target_id,target_generation,expires_at`).bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER,params.get("state")!),...session,config.clientId,config.redirectUri,...session)
    .first<{challenge:string;target_id:string|null;target_generation:number|null;expires_at:string}>();
  if (!pending||params.has("error")||params.getAll("code").length!==1||!params.get("code")) throw conflict();
  const challenge=await decryptJson<{nonce:string;codeVerifier:string}>(env.TOKEN_ENCRYPTION_KEY_V1,JSON.parse(pending.challenge));
  const {identity,grant}=await exchangeHostedSignIn(config,deps,{...challenge,code:params.get("code")!},deps.now());
  if (!grant||identity.workspace!==null) throw new HttpError(403,"This grant does not authorize the account-scoped ChatGPT plan.","authentication_error","personal_plan_not_granted");
  const target=pending.target_id?await getTarget(env,pending.target_id,principal.id):null;
  if (pending.target_id && (!target || target.credential_generation!==pending.target_generation ||
      target.issuer!==identity.issuer || target.client_id!==identity.clientId || target.subject!==identity.subject)) throw conflict();
  const id=pending.target_id??generateId("personal"), vaultId=generateId("generation");
  const candidate=vault(env,vaultId);
  // Stage separately: D1 can publish only this new vault generation. A lost
  // acknowledgement does not authorize deleting a potentially published token.
  readTokenResult(await candidate.stagePersonalGrant({connection:id,vaultId,identity,grant}));
  const at=nowIso(deps.now());
  if (pending.expires_at<=at || !(Date.parse(grant.expiresAt)>Date.parse(at))) {
    await candidate.discardPersonalGrant().catch(()=>{});
    throw conflict();
  }
  const currentSession=[session[0],principal.id,principal.sessionEpoch,at] as const;
  const write=target?[
    env.DB.prepare(`UPDATE personal_codex_connections SET session_epoch=?,credential_generation=credential_generation+1,vault_id=?
      WHERE codex_auth_id=? AND owner_user_id=? AND credential_generation=? AND ${liveSession}`)
      .bind(principal.sessionEpoch,vaultId,id,principal.id,pending.target_generation,...currentSession),
    env.DB.prepare("UPDATE codex_auths SET status='active',updated_at=? WHERE id=? AND changes()=1").bind(at,id)
  ]:[
    env.DB.prepare(`INSERT INTO codex_auths (id,kind,label,status,environment,created_at,updated_at)
      SELECT ?,'personal',?,'active','production',?,? WHERE ${liveSession}
        AND NOT EXISTS(SELECT 1 FROM personal_codex_connections WHERE issuer=? AND client_id=? AND subject=?)`)
      .bind(id,"ChatGPT · "+id.slice(-8),at,at,...currentSession,identity.issuer,identity.clientId,identity.subject),
    env.DB.prepare(`INSERT INTO personal_codex_connections(codex_auth_id,owner_user_id,session_epoch,issuer,client_id,subject,credential_generation,vault_id)
      SELECT ?,?,?,?,?,?,1,? WHERE EXISTS(SELECT 1 FROM codex_auths WHERE id=?)`)
      .bind(id,principal.id,principal.sessionEpoch,identity.issuer,identity.clientId,identity.subject,vaultId,id)
  ];
  const action = target ? "personal_codex.reconnect" : "personal_codex.connect";
  const result = await env.DB.batch([
    ...write, auditPersonalConnection(env, principal.id, action, id, requestId, at)
  ]).catch(()=>undefined);
  if (!result) {
    const observed=await getTarget(env,id,principal.id).catch(()=>null);
    if (observed?.vault_id!==vaultId) throw unknown(); // alarm reconciles the candidate
  } else if (d1ChangeCount(result[0])!==1) {
    await candidate.discardPersonalGrant().catch(()=>{});
    throw conflict();
  }
  // Reauthorization is not revocation. Clearing a superseded local generation
  // must not send a provider request against the successor's authorization.
  if (target?.vault_id) await vault(env,target.vault_id).discardPersonalGrant().catch(()=>{});
}

type PersonalConnectionAction = "personal_codex.connect" | "personal_codex.reconnect" | "personal_codex.disconnect";

function auditPersonalConnection(
  env: Env, ownerId: string, action: PersonalConnectionAction, id: string, requestId: string, at: string
) {
  return env.DB.prepare(`INSERT INTO operator_mutation_audit (${OPERATOR_MUTATION_AUDIT_COLUMNS})
    SELECT ?, ?, 'access', u.canonical_email, NULL, u.id, u.role,
      ?, 'personal_codex_connection', ?, 'ok', ?, NULL, ?
    FROM users u WHERE u.id = ? AND changes() = 1`)
    .bind(generateId("oma"), at, action, id, requestId, at, ownerId);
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
  const at = nowIso(now);
  const result = await env.DB.batch([
    env.DB.prepare(`UPDATE personal_codex_connections
      SET vault_id=NULL, credential_generation=credential_generation+1
      WHERE codex_auth_id=? AND owner_user_id=? AND credential_generation=? AND vault_id=? AND ${liveSession}`)
      .bind(id, principal.id, target.credential_generation, target.vault_id, ...session),
    env.DB.prepare("UPDATE codex_auths SET status='revoked',updated_at=? WHERE id=? AND changes()=1").bind(at, id),
    auditPersonalConnection(env, principal.id, "personal_codex.disconnect", id, requestId, at)
  ]).catch(()=>undefined);
  if (!result) {
    const observed = await getTarget(env, id, principal.id).catch(()=>null);
    if (observed?.vault_id !== null || observed.credential_generation !== target.credential_generation + 1) throw unknown();
  } else if (d1ChangeCount(result[0]) !== 1) {
    throw conflict();
  }
  // The retired vault's alarm also clears it if this RPC cannot complete.
  await vault(env, target.vault_id).discardPersonalGrant().catch(()=>{});
}
