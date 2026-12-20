import { consoleCookieToken } from "../auth/console-session";
import type { ConsolePrincipal } from "../auth/principal";
import { readTokenResult } from "../auth/token-result";
import { decryptJson, encryptJson, generateId, hmacSha256Hex, nowIso } from "../crypto";
import { HttpError } from "../errors";
import { OPERATOR_MUTATION_AUDIT_COLUMNS } from "../control/mutation-audit";
import { d1ChangeCount } from "../records";
import type { AppDependencies } from "../types";
import { CODEX_OAUTH_DEFAULT_REDIRECT_URI, createCodexOAuthChallenge, exchangePersonalCodexOAuth, personalCodexIdentity, personalCodexTokenExpiry } from "./oauth";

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
type Target = {vault_id:string|null; credential_generation:number; client_id:string;subject:string;upstream_account_id:string};
export const vault = (env:Env,id:string) => env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName("personal-codex:"+id));
async function login(env:Env, user:ConsolePrincipal, request:Request, now:Date) {
  const cookie=consoleCookieToken(request);
  if (!cookie) throw conflict();
  return [await hmacSha256Hex(env.API_KEY_HASH_PEPPER,cookie),user.id,user.sessionEpoch,nowIso(now)] as const;
}
function getTarget(env:Env,id:string,owner:string) {
  return env.DB.prepare("SELECT vault_id, credential_generation, client_id, subject, upstream_account_id FROM personal_codex_connections WHERE credential_id=? AND owner_user_id=?").bind(id,owner).first<Target>();
}
export async function readPersonalSubscriptions(env:Env, principal:ConsolePrincipal, now=new Date()) {
  // All projections observe one D1 snapshot, never another owner's key or usage.
  const [connections,keys,usage]=await env.DB.batch([
    env.DB.prepare(`SELECT c.credential_id AS id, a.label, CASE
      WHEN c.vault_id IS NULL THEN 'disconnected'
      WHEN c.session_epoch<>u.console_session_epoch OR a.status<>'active' OR c.client_id IS NOT ? THEN 'reauth_required' ELSE 'active' END AS status
      FROM personal_codex_connections c JOIN credentials a ON a.id=c.credential_id JOIN users u ON c.owner_user_id=u.id
      WHERE u.id=? AND u.status='active' AND u.console_session_epoch=? ORDER BY a.created_at, a.id`).bind(env.CODEX_CLIENT_ID,principal.id,principal.sessionEpoch),
    env.DB.prepare(`SELECT b.credential_id AS connection, k.id,k.name,k.key_prefix FROM api_key_surface_credentials b
      JOIN api_keys k ON b.api_key_id=k.id JOIN personal_codex_connections c ON c.credential_id=b.credential_id AND k.user_id=c.owner_user_id
      WHERE c.owner_user_id=? AND k.status='active' AND (k.expires_at IS NULL OR julianday(k.expires_at)>julianday(?)) ORDER BY k.created_at,k.id`).bind(principal.id,nowIso(now)),
    env.DB.prepare(`SELECT r.credential_id AS connection,r.key_id AS keyId,k.name AS keyName,count(*) AS requests,
      count(r.total_tokens) AS measured,sum(r.total_tokens) AS totalTokens FROM request_audit r
      JOIN personal_codex_connections c ON c.credential_id=r.credential_id AND c.owner_user_id=r.user_id
      LEFT JOIN api_keys k ON k.id=r.key_id AND k.user_id=r.user_id
      WHERE c.owner_user_id=? AND r.plan_id='codex.responses'
      GROUP BY r.credential_id,r.key_id,k.name ORDER BY r.key_id`).bind(principal.id)
  ]);
  return {configured:!!env.CODEX_CLIENT_ID,connections:(connections!.results as unknown as Omit<PersonalConnectionView,"activeKeys"|"usage">[]).map(c=>({...c,
    activeKeys:(keys!.results as unknown as ({connection:string}&PersonalConnectionView["activeKeys"][number])[]).filter(k=>k.connection===c.id).map(({connection:_,...key})=>key),
    usage:(usage!.results as unknown as ({connection:string}&PersonalConnectionView["usage"][number])[]).filter(r=>r.connection===c.id).map(({connection:_,...row})=>row)
  }))};
}
export async function startPersonalSignIn(env:Env, principal:ConsolePrincipal,request:Request,targetId:string|null,now:Date) {
  if (!env.CODEX_CLIENT_ID) throw new HttpError(503, "Codex OAuth is unavailable.", "server_error", "personal_plan_unavailable");
  const target=targetId?await getTarget(env,targetId,principal.id):null;
  if(targetId&&!target) throw missing();
  const pending = await createCodexOAuthChallenge(env, CODEX_OAUTH_DEFAULT_REDIRECT_URI, now);
  const challenge = JSON.stringify(await encryptJson(env.TOKEN_ENCRYPTION_KEY_V1, { codeVerifier: pending.code_verifier }));
  const session = await login(env, principal, request, now);
  const results=await env.DB.batch([env.DB.prepare("DELETE FROM personal_codex_transactions WHERE expires_at<=? OR session_hash=?").bind(nowIso(now), session[0]),
    env.DB.prepare(`INSERT INTO personal_codex_transactions(state_hash,session_hash,owner_user_id,session_epoch,target_id,target_generation,client_id,redirect_uri,challenge,expires_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${liveSession}`).bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER,pending.state), ...session.slice(0,3),targetId,target?.credential_generation??null,
      env.CODEX_CLIENT_ID, pending.redirect_uri, challenge, pending.expires_at, ...session)]);
  if(d1ChangeCount(results[1])!==1) throw conflict();
  return { authorizeUrl: pending.authorize_url, redirectUri: pending.redirect_uri, state: pending.state };
}
export async function cancelPersonalSignIn(
  env: Env, principal: ConsolePrincipal, request: Request, state: string, now: Date
) {
  const session = await login(env, principal, request, now);
  await env.DB.prepare(`DELETE FROM personal_codex_transactions
    WHERE state_hash=? AND session_hash=? AND owner_user_id=? AND session_epoch=? AND ${liveSession}`)
    .bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER, state), ...session.slice(0, 3), ...session).run();
}

export async function completePersonalSignIn(
  env: Env, deps: AppDependencies, principal: ConsolePrincipal, request: Request, callbackUrl: string, requestId: string
) {
  const callback = URL.canParse(callbackUrl) ? new URL(callbackUrl) : null;
  const params = callback?.searchParams;
  const state = params?.get("state"), code = params?.get("code");
  if (!callback || !params || callback.origin + callback.pathname !== CODEX_OAUTH_DEFAULT_REDIRECT_URI ||
      callback.username || callback.password || callback.hash || params.has("error") ||
      params.getAll("state").length !== 1 || !state || params.getAll("code").length !== 1 || !code) throw conflict();
  const session=await login(env,principal,request,deps.now());
  // DELETE ... RETURNING owns the one time code across workers; a different
  // session cannot consume the rightful owner's pending flow.
  const pending=await env.DB.prepare(`DELETE FROM personal_codex_transactions WHERE state_hash=? AND session_hash=? AND owner_user_id=?
    AND session_epoch=? AND expires_at>? AND client_id=? AND redirect_uri=? AND ${liveSession}
    RETURNING challenge,target_id,target_generation,expires_at`).bind(await hmacSha256Hex(env.API_KEY_HASH_PEPPER,state),...session,env.CODEX_CLIENT_ID,CODEX_OAUTH_DEFAULT_REDIRECT_URI,...session)
    .first<{challenge:string;target_id:string|null;target_generation:number|null;expires_at:string}>();
  if (!pending) throw conflict();
  const challenge = await decryptJson<{ codeVerifier: string }>(env.TOKEN_ENCRYPTION_KEY_V1, JSON.parse(pending.challenge));
  const id = pending.target_id ?? generateId("personal");
  const token = await exchangePersonalCodexOAuth(env, deps,
    { code, code_verifier: challenge.codeVerifier, redirect_uri: CODEX_OAUTH_DEFAULT_REDIRECT_URI }, id, deps.now());
  const identity = personalCodexIdentity(token);
  if (!identity) throw new HttpError(403, "The Codex grant does not identify a ChatGPT account.",
    "authentication_error", "personal_codex_identity_required");
  const target = pending.target_id ? await getTarget(env, pending.target_id, principal.id) : null;
  if (pending.target_id && (!target || target.credential_generation !== pending.target_generation ||
      target.client_id !== env.CODEX_CLIENT_ID || target.subject !== identity.subject ||
      target.upstream_account_id !== identity.accountId)) throw conflict();
  const vaultId = generateId("generation");
  const candidate=vault(env,vaultId);
  // Stage separately: D1 can publish only this new vault generation. A lost
  // acknowledgement does not authorize deleting a potentially published token.
  readTokenResult(await candidate.stagePersonalGrant({connection:id,vaultId,clientId:env.CODEX_CLIENT_ID,token}));
  const at=nowIso(deps.now());
  if (pending.expires_at<=at || !(personalCodexTokenExpiry(token)>Date.parse(at))) {
    await candidate.discardPersonalGrant().catch(()=>{});
    throw conflict();
  }
  const currentSession=[session[0],principal.id,principal.sessionEpoch,at] as const;
  const write=target?[
    env.DB.prepare(`UPDATE personal_codex_connections SET session_epoch=?,credential_generation=credential_generation+1,vault_id=?
      WHERE credential_id=? AND owner_user_id=? AND credential_generation=? AND ${liveSession}`)
      .bind(principal.sessionEpoch,vaultId,id,principal.id,pending.target_generation,...currentSession),
    env.DB.prepare("UPDATE credentials SET status='active',updated_at=? WHERE id=? AND changes()=1").bind(at,id)
  ]:[
    env.DB.prepare(`INSERT INTO credentials (id,capability_source,kind,label,status,environment,created_at,updated_at)
      SELECT ?,'chatgpt','personal',?,'active','production',?,? WHERE ${liveSession}
        AND NOT EXISTS(SELECT 1 FROM personal_codex_connections WHERE client_id=? AND subject=? AND upstream_account_id=?)`)
      .bind(id,"ChatGPT · "+id.slice(-8),at,at,...currentSession,env.CODEX_CLIENT_ID,identity.subject,identity.accountId),
    env.DB.prepare(`INSERT INTO personal_codex_connections(credential_id,owner_user_id,session_epoch,client_id,subject,upstream_account_id,credential_generation,vault_id)
      SELECT ?,?,?,?,?,?,1,? WHERE EXISTS(SELECT 1 FROM credentials WHERE id=?)`)
      .bind(id,principal.id,principal.sessionEpoch,env.CODEX_CLIENT_ID,identity.subject,identity.accountId,vaultId,id)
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
      WHERE credential_id=? AND owner_user_id=? AND credential_generation=? AND vault_id=? AND ${liveSession}`)
      .bind(id, principal.id, target.credential_generation, target.vault_id, ...session),
    env.DB.prepare("UPDATE credentials SET status='revoked',updated_at=? WHERE id=? AND changes()=1").bind(at, id),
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
