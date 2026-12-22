import {DurableObject} from "cloudflare:workers";
import OAuth2Server from "@node-oauth/oauth2-server";
import {runtimeOAuthMaterialHash,timingSafeEqualHex} from "../crypto";
import {headerMediaType} from "../records";
import {readConsoleSessionPrincipalByHash} from "../auth/console-session";
import type {ConsolePrincipal} from "../auth/principal";
import {larkUserAuthority,readRuntimeAuthority,readRuntimeAuthorityRevision,readRuntimeMemberInstallations,type RuntimeAuthority,type RuntimeMemberInstallation} from "./installations";
import {runtimeResources,RUNTIME_PROFILES,RUNTIME_SCOPE} from "./profiles";
import type {LarkPermissionNotice} from "./connectors/lark-doc/permissions";
import type {RuntimeOAuthReason} from "./mcp-logs";
import type {RuntimeProfileId} from "./profiles";

type ClientConsentView={id:string;client_id:string;client_name:string;resource:string;scope:string;created_at:string;expires_at:string};
export interface RuntimeMemberModel {
  installations:RuntimeMemberInstallation[];
  consents:Array<ClientConsentView&{installation:string;authority_revision:number;access_revision:number}>;
  activity:Array<RuntimeTransportFacts&{installation:string;authority_revision:number;client_authorization_id:string;started_at:string;finished_at:string}>;
  /** The latest request Relay refused for a client since that client last authorized or was admitted. */
  rejections:Array<{installation:string;client_name:string|null;rejected_at:string;reason:RuntimeRejection}>;
}
export type RuntimeRejection="family_ended"|"authority_changed"|"authority_missing"|"capacity_reached";
type RuntimeMemberReply={status:number;body:RuntimeMemberModel|{error:string}};
/** `reason` and `connector` are diagnostics for the Worker log; only `body` reaches the client. */
interface OAuthReply {status:number;body:Record<string,string|number|string[]|ClientConsentView[]>;location?:string;reason?:RuntimeOAuthReason;connector?:RuntimeProfileId}
export type RuntimeAdmission=RuntimeAuthority&{client_authorization_id:string;lease_id:string;lease_expires_at:number};
export type RuntimeTransportError="runtime_profile_unavailable"|"upstream_credential_unavailable"|"upstream_redirect_rejected"|"upstream_transport_failed"|"client_request_aborted"|"runtime_transport_unsupported"|"request_too_large"|"stream_idle_timeout"|"lease_expired"|"lark_user_authorization_required"|"lark_mcp_invalid_request"|"lark_mcp_tool_unavailable";
interface RuntimeTransportFacts {
  attempted:boolean;upstream_status:number|null;terminal:"completed"|"cancelled"|"error";
  error:RuntimeTransportError|null;duration_ms:number;headers_ms:number|null;
  request_bytes_observed:number;response_bytes_observed:number;
  feishu_permissions?:readonly LarkPermissionNotice[];
}
type RegisteredClient = {id:string;name:string;redirect:string;expires:number};
interface Pending {
  query:Record<string,string>;installation:string;authorityRevision:number;binding:string;
  principal:ConsolePrincipal|null;accessRevision:number|null;expires:number;
  /** The client presented an identifier Relay no longer holds; allowing registers it again. */
  reconnect?:true;
}
type Consent = {
  id:string;subject:string;client:string;installation:string;resource:string;
  access_revision:number;authority_revision:number;deadline:number;revoked:number;created:number;
  scope:string;feishu_tools:string|null;
}
type Code = {hash:string;consent:string;redirect:string;challenge:string;expires:number;used:number};
type Refresh = {hash:string;consent:string;expires:number;spent:number};
const MINUTE=60000;
const FAMILY_MS=30*86400000;
/** A registration outlives every token family it issues: a client that registered
 * once (ChatGPT never registers again) can start a fresh authorization after its
 * family ends. Each issued code or token renews this horizon. */
const REGISTRATION_MS=90*86400000;
const CLIENT_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UNNAMED_CLIENT="MCP client";
const unavailable=():OAuthReply=>({status:503,body:{error:"temporarily_unavailable"},reason:"unavailable"});
const invalid=(status=400,error="invalid_request",reason:RuntimeOAuthReason="request_invalid"):OAuthReply=>({status,body:{error},reason});

/** Organization-scoped OAuth coordination. Provider TokenAuthority is separate. */
export class RuntimeOAuth extends DurableObject<Env> {
  constructor(ctx:DurableObjectState,env:Env) {
    super(ctx,env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,name TEXT NOT NULL,redirect TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS rate_windows (
      bucket TEXT PRIMARY KEY,attempts INTEGER NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pending (id TEXT PRIMARY KEY,data TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS consents (id TEXT PRIMARY KEY,subject TEXT NOT NULL,client TEXT NOT NULL,
        installation TEXT NOT NULL,resource TEXT NOT NULL,access_revision INTEGER NOT NULL,
        authority_revision INTEGER NOT NULL,deadline INTEGER NOT NULL,revoked INTEGER NOT NULL,created INTEGER NOT NULL,scope TEXT NOT NULL,
        feishu_tools TEXT);
      CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY,consent TEXT NOT NULL,redirect TEXT NOT NULL,
        challenge TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS refresh_tokens (hash TEXT PRIMARY KEY,consent TEXT NOT NULL,expires INTEGER NOT NULL,spent INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS access_tokens (hash TEXT PRIMARY KEY,consent TEXT NOT NULL,expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS consents_deadline ON consents(deadline);
      CREATE INDEX IF NOT EXISTS codes_consent ON codes(consent);
      CREATE INDEX IF NOT EXISTS refresh_consent ON refresh_tokens(consent);
      CREATE INDEX IF NOT EXISTS access_consent ON access_tokens(consent);
      CREATE INDEX IF NOT EXISTS access_expires ON access_tokens(expires);`);
    // Objects created before feishu_tools became a consents column keep it in a side table; move it in place.
    ctx.storage.transactionSync(()=>{
      const has=(table:string,column="id")=>ctx.storage.sql.exec<{name:string}>(`PRAGMA table_info(${table})`).toArray().some(row=>row.name===column);
      if(has("consents","feishu_tools"))return;
      ctx.storage.sql.exec("ALTER TABLE consents ADD COLUMN feishu_tools TEXT");
      if(has("lark_tool_consents"))ctx.storage.sql.exec(`UPDATE consents SET feishu_tools=(SELECT tools FROM lark_tool_consents WHERE id=consents.id);
        DROP TRIGGER IF EXISTS lark_tool_consent_cleanup;DROP TABLE lark_tool_consents;`);
    });
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS relay_leases (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,subject TEXT NOT NULL,
      installation TEXT NOT NULL,consent TEXT NOT NULL,authority_revision INTEGER NOT NULL,
      profile TEXT NOT NULL,profile_revision INTEGER NOT NULL,started INTEGER NOT NULL,expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS relay_lease_capacity ON relay_leases(installation,subject);
      CREATE INDEX IF NOT EXISTS relay_lease_expiry ON relay_leases(expires);
      CREATE TABLE IF NOT EXISTS relay_activity (
        subject TEXT NOT NULL,installation TEXT NOT NULL,sequence INTEGER NOT NULL,
        finished INTEGER NOT NULL,facts TEXT NOT NULL,PRIMARY KEY(subject,installation));
      CREATE TABLE IF NOT EXISTS relay_rejections (
        subject TEXT NOT NULL,installation TEXT NOT NULL,client TEXT NOT NULL,
        rejected INTEGER NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(subject,installation,client));`);
  }

  async register(body:Record<string,unknown>):Promise<OAuthReply> {
    const result=this.ctx.storage.transactionSync<OAuthReply>(():OAuthReply=>{
      const now=Date.now();
      // RFC 7591 §2: ignore unrecognized self-asserted metadata, never fetch it.
      // Recognized credential-based registration mechanisms are not supported.
      if(["client_secret","jwks","jwks_uri"].some(key=>Object.hasOwn(body,key)) || body.token_endpoint_auth_method!=="none"
        || !Array.isArray(body.redirect_uris) || body.redirect_uris.length!==1
        || typeof body.redirect_uris[0]!=="string"
        || !validRedirect(body.redirect_uris[0])
        || (body.grant_types!==undefined && !sameSet(body.grant_types,["authorization_code","refresh_token"]))
        || (body.response_types!==undefined && !sameSet(body.response_types,["code"]))
        || (body.scope!==undefined&&body.scope!==""&&body.scope!==RUNTIME_SCOPE)
        || (body.client_name!==undefined && (typeof body.client_name!=="string" || !body.client_name.trim()
          || body.client_name.length>100 || /[\u0000-\u001f\u007f]/.test(body.client_name)))) {
        return invalid(400,"invalid_client_metadata","metadata_invalid");
      }
      this.ctx.storage.sql.exec("DELETE FROM clients WHERE expires<=?",now);
      if(this.ctx.storage.sql.exec<{count:number}>("SELECT count(*) AS count FROM clients").one().count>=100)
        return invalid(429,"invalid_request","capacity_reached");
      const client:RegisteredClient={id:crypto.randomUUID(),name:typeof body.client_name==="string"?body.client_name.trim():UNNAMED_CLIENT,redirect:body.redirect_uris[0],expires:now+86400000};
      this.ctx.storage.sql.exec("INSERT INTO clients VALUES (?,?,?,?)",client.id,client.name,client.redirect,client.expires);
      return {status:201,body:{client_id:client.id,client_name:client.name,redirect_uris:[client.redirect],
        token_endpoint_auth_method:"none",grant_types:["authorization_code","refresh_token"],response_types:["code"],scope:RUNTIME_SCOPE,client_id_issued_at:Math.floor(now/1000)}};
    });
    await this.scheduleCleanup();
    return result;
  }

  /** Counts public requests before parsing, including malformed/unknown clients. */
  async protocolAttempt(kind:"registration"|"token"):Promise<boolean> {
    const admitted=this.attempt(kind==="registration"?"registration":"token:organization",kind==="registration"?100:300,kind==="registration"?3600000:MINUTE);
    await this.scheduleCleanup();return admitted;
  }

  async begin(query:Record<string,string>,binding:string,session:string|null):Promise<OAuthReply> {
    return this.gate(async(deadline)=>{
      if(!this.attempt("authorization:organization",300,MINUTE))return invalid(429,"invalid_request","rate_limited");
      // A client that registered once (ChatGPT) presents the same identifier
      // after its registration lapsed. Consent re-registers it, so a member
      // reconnects instead of deleting and re-adding the connector.
      const reconnect=!this.client(query.client_id??"")&&CLIENT_ID.test(query.client_id??"")&&validRedirect(query.redirect_uri??"");
      const client=reconnect?{id:query.client_id!,name:UNNAMED_CLIENT,redirect:query.redirect_uri!,expires:0}:this.client(query.client_id??"");
      const installations=await this.bounded(runtimeResources(this.env),deadline);
      const installation=installations.find(item=>item.resource===query.resource);
      if(!client)return invalid(400,"invalid_request","client_unknown");
      if(!installation)return invalid(400,"invalid_request","resource_unknown");
      const connector=installation.profile;
      if(query.response_type!=="code"||!redirectMatches(client.redirect,query.redirect_uri??"")
        ||query.scope!==RUNTIME_SCOPE||query.code_challenge_method!=="S256"||! /^[A-Za-z0-9_-]{43}$/.test(query.code_challenge??"")
        ||!query.state||query.state.length>512||/[^\x21-\x7e]/.test(query.state))return {...invalid(),connector};
      if(!this.attempt(`authorization:${client.id}`,30,MINUTE))return {...invalid(429,"invalid_request","rate_limited"),connector};
      const principal=await this.consolePrincipal(session,deadline);
      const authority=principal?await this.bounded(readRuntimeAuthority(this.env,principal.id,installation.id,new Date(),{hash:session!,email:principal.email,epoch:principal.sessionEpoch}),deadline):null;
      const revision=principal?(authority?.resource===installation.resource?authority.authority_revision:null)
        :await this.bounded(readRuntimeAuthorityRevision(this.env,installation.id,installation.resource),deadline);
      if(revision==null)return {...invalid(403,"access_denied","authority_missing"),connector};
      this.ctx.storage.sql.exec("DELETE FROM pending WHERE expires<=?",Date.now());
      if(this.ctx.storage.sql.exec<{count:number}>("SELECT count(*) AS count FROM pending").one().count>=300)return {...invalid(429,"invalid_request","capacity_reached"),connector};
      const id=crypto.randomUUID();
      const pending:Pending={query,installation:installation.id,authorityRevision:revision,binding,principal,accessRevision:authority?.access_revision??null,expires:Date.now()+10*MINUTE,...(reconnect?{reconnect:true as const}:{})};
      this.ctx.storage.sql.exec("INSERT INTO pending VALUES (?,?,?)",id,JSON.stringify(pending),pending.expires);
      return {status:303,body:{id},location:`/runtime/consent/${id}`,connector};
    },unavailable());
  }

  async consent(id:string,binding:string,session:string|null,decision?:"allow"|"deny",reviewedService?:string):Promise<OAuthReply> {
    return this.gate(async(deadline)=>{
      const stored=this.ctx.storage.sql.exec<{data:string}>("SELECT data FROM pending WHERE id=? AND expires>?",id,Date.now()).toArray()[0];
      if(!stored)return invalid(400,"invalid_request","transaction_unknown");
      const pending=JSON.parse(stored.data) as Pending;
      if(!timingSafeEqualHex(pending.binding,binding))return invalid(403,"access_denied","browser_binding_mismatch");
      const principal=await this.consolePrincipal(session,deadline);
      if(!principal)return {status:303,body:{},location:`/login?return=${encodeURIComponent(`/runtime/consent/${id}`)}`};
      if(pending.principal&&(principal.id!==pending.principal.id||principal.email!==pending.principal.email||principal.sessionEpoch!==pending.principal.sessionEpoch))return invalid(403,"access_denied","principal_changed");
      const authority=await this.bounded(readRuntimeAuthority(this.env,principal.id,pending.installation,new Date(),{hash:session!,email:principal.email,epoch:principal.sessionEpoch}),deadline);
      if(!authority||authority.resource!==pending.query.resource||authority.authority_revision!==pending.authorityRevision||(pending.accessRevision!==null&&authority.access_revision!==pending.accessRevision))
        return invalid(403,"access_denied",authority?"authority_changed":"authority_missing");
      const connector=Object.hasOwn(RUNTIME_PROFILES,authority.profile)?authority.profile as RuntimeProfileId:undefined;
      const registered=this.client(pending.query.client_id!);
      const client=pending.reconnect&&!registered?{id:pending.query.client_id!,name:UNNAMED_CLIENT,redirect:pending.query.redirect_uri!,expires:0}:registered;
      if(!client||!redirectMatches(client.redirect,pending.query.redirect_uri!))return {...invalid(400,"invalid_request","client_unknown"),connector};
      const reconnect=pending.reconnect&&!registered;
      if(!pending.principal) {
        pending.principal=principal;pending.accessRevision=authority.access_revision;
        this.ctx.storage.sql.exec("UPDATE pending SET data=? WHERE id=?",JSON.stringify(pending),id);
      }
      const serviceTag=authority.feishu_tools&&decision!=="deny"
        ?await this.hash(`feishu-service-consent:${id}`):undefined;
      const review={client_id:client.id,client_name:client.name,resource:authority.resource,email:principal.email};
      if(!decision)return {status:200,body:{id,...review,scope:RUNTIME_SCOPE,redirect_uri:pending.query.redirect_uri!,...(reconnect?{reconnect:1}:{}),
        ...(authority.feishu_tools&&serviceTag?{feishu_installation:authority.installation_id,feishu_tools:authority.feishu_tools,feishu_service_tag:serviceTag}:{})},connector};
      if(decision==="allow"&&authority.feishu_tools&&(!authority.feishu_tools.length||
        reviewedService!==serviceTag))return {...invalid(403,"access_denied","feishu_service_unreviewed"),connector};
      return this.ctx.storage.transaction(async()=>{
        const consent:Consent={id:crypto.randomUUID(),subject:principal.id,client:client.id,installation:pending.installation,
          resource:authority.resource,access_revision:authority.access_revision,authority_revision:authority.authority_revision,
          deadline:Date.now()+FAMILY_MS,revoked:0,created:Date.now(),scope:RUNTIME_SCOPE,
          // Retain the snapshot as the existing Feishu grant marker and for code rollback.
          feishu_tools:authority.feishu_tools?JSON.stringify(authority.feishu_tools):null};
        const count=this.ctx.storage.sql.exec<{count:number}>(`SELECT count(*) AS count FROM consents
          WHERE subject=? AND installation=? AND client<>? AND revoked=0 AND deadline>?
            AND access_revision=? AND authority_revision=?`,principal.id,pending.installation,client.id,Date.now(),authority.access_revision,authority.authority_revision).one().count;
        if(decision!=="deny"&&count>=5)return {status:429,body:{error:"client_consent_limit",...review},reason:"consent_limit",connector};
        if(reconnect&&decision!=="deny") {
          // Same bounds as dynamic registration. A denial registers nothing.
          this.ctx.storage.sql.exec("DELETE FROM clients WHERE expires<=?",Date.now());
          if(!this.attempt("registration",100,3600000))return {...invalid(429,"invalid_request","rate_limited"),connector};
          if(this.ctx.storage.sql.exec<{count:number}>("SELECT count(*) AS count FROM clients").one().count>=100)
            return {...invalid(429,"invalid_request","capacity_reached"),connector};
          client.expires=Date.now()+86400000;
          this.ctx.storage.sql.exec("INSERT INTO clients VALUES (?,?,?,?)",client.id,client.name,client.redirect,client.expires);
        }
        this.ctx.storage.sql.exec("DELETE FROM pending WHERE id=?",id);
        this.ctx.storage.sql.exec(`UPDATE consents SET revoked=1 WHERE subject=? AND installation=?
          AND (access_revision<>? OR authority_revision<>?)`,principal.id,pending.installation,authority.access_revision,authority.authority_revision);
        const model=this.model(client,consent,deadline);
        const server=new OAuth2Server({model,authorizationCodeLifetime:120,authenticateHandler:{handle:async()=>({id:principal.id})}});
        const response=new OAuth2Server.Response();
        try {
          await server.authorize(new OAuth2Server.Request({method:"GET",headers:{},query:{...pending.query,allowed:decision==="deny"?"false":"true"},body:{}}),response);
        } catch(error) {
          if(!(error instanceof OAuth2Server.OAuthError)||error.code>=500)throw error;
          // Redirect only a fixed protocol error, never the library's description.
          const target=new URL(pending.query.redirect_uri!);target.searchParams.set("error",error.name);target.searchParams.set("state",pending.query.state!);
          return {status:303,body:{},location:target.href,connector};
        }
        return {status:303,body:{},location:response.headers?.location,connector};
      });
    },unavailable());
  }

  async token(encoded:string,contentType:string|null,hasAuthorization:boolean):Promise<OAuthReply> {
    return this.gate(async(deadline)=>{
      const form=new URLSearchParams(encoded);
      const client=this.client(form.getAll("client_id").length===1?form.get("client_id")!:"");
      if(client&&!this.attempt(`token:${client.id}`,30,MINUTE))return invalid(429,"invalid_request","rate_limited");
      if(hasAuthorization||headerMediaType(contentType)!=="application/x-www-form-urlencoded")return invalid();
      const allowed=["grant_type","client_id","code","redirect_uri","code_verifier","refresh_token","resource","scope"];
      if([...form].some(([key,value])=>!allowed.includes(key)||form.getAll(key).length!==1||value.length>2048))return invalid();
      const body=Object.fromEntries(form);
      if(!client)return invalid(400,"invalid_client","client_unknown");
      if(body.grant_type!=="authorization_code"&&body.grant_type!=="refresh_token")return invalid(400,"unsupported_grant_type");
      if(body.grant_type==="authorization_code"&&! /^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier??""))return invalid();
      const hash=await this.hash(body.grant_type==="authorization_code"?body.code??"":body.refresh_token??"");
      const row=body.grant_type==="authorization_code"
        ?this.ctx.storage.sql.exec<Code>("SELECT * FROM codes WHERE hash=?",hash).toArray()[0]
        :this.ctx.storage.sql.exec<Refresh>("SELECT * FROM refresh_tokens WHERE hash=?",hash).toArray()[0];
      if(!row)return invalid(400,"invalid_grant","grant_unknown");
      const consent=this.currentConsent(row.consent);
      if(!consent) {
        const ended=this.ctx.storage.sql.exec<Consent>("SELECT * FROM consents WHERE id=?",row.consent).toArray()[0];
        if(ended&&!ended.revoked&&ended.client===client.id)this.reject(ended,"family_ended");
        return invalid(400,"invalid_grant",ended&&!ended.revoked?"family_ended":"grant_revoked");
      }
      if(consent.client!==client.id||consent.resource!==body.resource)return invalid(400,"invalid_grant","grant_mismatch");
      if(consent.scope!==RUNTIME_SCOPE)return invalid(400,"invalid_scope","scope_mismatch");
      return this.ctx.storage.transaction(async()=>{
        const outcome:{reason?:RuntimeOAuthReason}={};
        const server=new OAuth2Server({model:this.model(client,consent,deadline,hash,row,outcome),accessTokenLifetime:600,refreshTokenLifetime:FAMILY_MS/1000,
          requireClientAuthentication:{authorization_code:false,refresh_token:false},alwaysIssueNewRefreshToken:true});
        const response=new OAuth2Server.Response();
        try {
          await server.token(new OAuth2Server.Request({method:"POST",headers:{"content-type":"application/x-www-form-urlencoded","content-length":String(new TextEncoder().encode(encoded).byteLength)},query:{},body}),response);
          return {status:200,body:response.body as OAuthReply["body"]};
        } catch(error) {
          // Expected rejection commits spent credentials/replay invalidation.
          if(!(error instanceof OAuth2Server.OAuthError)||error.code>=500)throw error;
          if(outcome.reason==="authority_changed")this.reject(consent,"authority_changed");
          return invalid(error.code,error.name,outcome.reason??"grant_rejected");
        }
      });
    },unavailable());
  }

  async admit(token:string,resource:string):Promise<RuntimeAdmission|OAuthReply> {
    return this.gate(async(deadline)=>{
      const row=this.ctx.storage.sql.exec<{consent:string;expires:number}>("SELECT consent,expires FROM access_tokens WHERE hash=?",await this.hash(token)).toArray()[0];
      const consent=row&&row.expires>Date.now()?this.currentConsent(row.consent):null;
      if(!consent||consent.resource!==resource)return invalid(401,"invalid_token","token_unknown");
      if(!consent.scope.split(" ").includes(RUNTIME_SCOPE))return invalid(403,"insufficient_scope","scope_mismatch");
      const authority=await this.bounded(readRuntimeAuthority(this.env,consent.subject,consent.installation),deadline);
      // The grant no longer matches current authority. It stays dead, but the
      // client may still be eligible: answer as an invalid token so the
      // challenge starts a new authorization, which re-checks eligibility.
      if(!matchesAuthority(consent,authority)) {
        const reason=authority?"authority_changed":"authority_missing";
        this.reject(consent,reason);
        return invalid(401,"invalid_token",reason);
      }
      return this.ctx.storage.transactionSync<RuntimeAdmission|OAuthReply>(()=>{
        const now=Date.now();
        // At most 16 declarations x 16 leases. Expiry is checked at admission;
        // a delayed alarm or lost release never creates unbounded capacity.
        this.ctx.storage.sql.exec("DELETE FROM relay_leases WHERE expires<=?",now);
        const count=this.ctx.storage.sql.exec<{installation:number;member:number}>(`SELECT count(*) AS installation,
          coalesce(sum(subject=?),0) AS member FROM relay_leases WHERE installation=?`,authority.subject,authority.installation_id).one();
        if(count.installation>=16||count.member>=4) {
          this.reject(consent,"capacity_reached");
          return invalid(429,"runtime_capacity_exceeded","capacity_reached");
        }
        this.clearRejection(consent);
        const lease={id:crypto.randomUUID(),expires:now+10*MINUTE};
        this.ctx.storage.sql.exec("INSERT INTO relay_leases(id,subject,installation,consent,authority_revision,profile,profile_revision,started,expires) VALUES(?,?,?,?,?,?,?,?,?)",
          lease.id,authority.subject,authority.installation_id,consent.id,authority.authority_revision,authority.profile,authority.profile_revision,now,lease.expires);
        return {...authority,client_authorization_id:consent.id,lease_id:lease.id,lease_expires_at:lease.expires};
      });
    },unavailable());
  }

  /** No upstream I/O. Terminal recording/release cannot hold a response stream.
   * A lost result is safe: the unique lease is deleted at most once. */
  async completeLease(id:string,facts:RuntimeTransportFacts):Promise<void> {
    this.ctx.storage.transactionSync(()=>{
      const lease=this.ctx.storage.sql.exec<{subject:string;installation:string;consent:string;sequence:number;profile:string;profile_revision:number;authority_revision:number;started:number}>("SELECT * FROM relay_leases WHERE id=?",id).toArray()[0];
      if(!lease)return;
      const record={subject:lease.subject,installation:lease.installation,client_authorization_id:lease.consent,
        profile:lease.profile,profile_revision:lease.profile_revision,authority_revision:lease.authority_revision,
        started_at:new Date(lease.started).toISOString(),finished_at:new Date().toISOString(),
        attempted:facts.attempted,upstream_status:facts.upstream_status,terminal:facts.terminal,error:facts.error,
        duration_ms:facts.duration_ms,headers_ms:facts.headers_ms,request_bytes_observed:facts.request_bytes_observed,response_bytes_observed:facts.response_bytes_observed,
        ...(lease.profile==="lark.doc"&&facts.feishu_permissions?.length?{feishu_permissions:facts.feishu_permissions}:{})};
      this.ctx.storage.sql.exec("DELETE FROM relay_leases WHERE id=?",id);
      // A delayed completion cannot replace a newer admitted request's facts.
      this.ctx.storage.sql.exec(`INSERT INTO relay_activity VALUES(?,?,?,?,?) ON CONFLICT(subject,installation)
        DO UPDATE SET sequence=excluded.sequence,finished=excluded.finished,facts=excluded.facts
        WHERE excluded.sequence>relay_activity.sequence`,lease.subject,lease.installation,lease.sequence,Date.now(),JSON.stringify(record));
    });
  }

  async clientConsents(session:string|null,revokeId?:string):Promise<OAuthReply> {
    return this.gate(async(deadline)=>{
      const principal=await this.consolePrincipal(session,deadline);
      if(!principal)return invalid(401,"access_denied");
      if(revokeId!==undefined) {
        const row=this.ctx.storage.sql.exec<{id:string}>("SELECT id FROM consents WHERE id=? AND subject=?",revokeId,principal.id).toArray()[0];
        if(!row)return invalid(404,"not_found");
        this.ctx.storage.sql.exec("UPDATE consents SET revoked=1 WHERE id=? AND subject=?",revokeId,principal.id);
        return {status:200,body:{revoked:revokeId}};
      }
      // Recorded consent is not a cached entitlement. Admission checks D1 again.
      const rows=this.ctx.storage.sql.exec<{id:string;client_id:string;client_name:string;resource:string;scope:string;created:number;deadline:number}>(`SELECT c.id,c.client AS client_id,r.name AS client_name,c.resource,c.scope,c.created,c.deadline
        FROM consents c JOIN clients r ON r.id=c.client WHERE c.subject=? AND c.revoked=0 AND c.deadline>?
        ORDER BY c.created,c.id LIMIT 81`,principal.id,Date.now()).toArray();
      if(rows.length>80)return unavailable();
      return {status:200,body:{consents:rows.map(({created,deadline,...row})=>({...row,created_at:new Date(created).toISOString(),expires_at:new Date(deadline).toISOString()}))}};
    },unavailable());
  }

  async memberData(session:string|null):Promise<RuntimeMemberReply> {
    return this.gate<RuntimeMemberReply>(async(deadline)=>{
      const principal=await this.consolePrincipal(session,deadline);
      if(!principal)return {status:401,body:{error:"access_denied"}};
      const installations=await this.bounded(readRuntimeMemberInstallations(this.env,principal.id),deadline);
      await Promise.all(installations.filter(item=>item.personal_feishu&&item.state==="enabled"&&item.credential_ready).map(async item=>{
        const authority=await this.bounded(readRuntimeAuthority(this.env,principal.id,item.id,new Date(),{hash:session!,email:principal.email,epoch:principal.sessionEpoch}),deadline);
        if(authority?.profile==="lark.doc")item.personal_feishu=await this.bounded(
          this.env.RUNTIME_CREDENTIALS.getByName(item.id).larkUserStatus(larkUserAuthority(authority)),deadline);
      }));
      const rows=this.ctx.storage.sql.exec<{id:string;client_id:string;client_name:string;installation:string;resource:string;scope:string;authority_revision:number;access_revision:number;created:number;deadline:number}>(`
        SELECT c.id,c.client AS client_id,r.name AS client_name,c.installation,c.resource,c.scope,c.authority_revision,c.access_revision,c.created,c.deadline
        FROM consents c JOIN clients r ON r.id=c.client
        WHERE c.subject=? AND c.revoked=0 AND c.deadline>? ORDER BY c.created,c.id LIMIT 81`,principal.id,Date.now()).toArray();
      if(rows.length>80)return {status:503,body:{error:"temporarily_unavailable"}};
      const activity:RuntimeMemberModel["activity"]=[];
      if(installations.length)for(const row of this.ctx.storage.sql.exec<{installation:string;facts:string}>(`
        SELECT installation,facts FROM relay_activity WHERE subject=? AND installation IN (${installations.map(()=>"?").join(",")})
        ORDER BY installation LIMIT 17`,principal.id,...installations.map(item=>item.id)).toArray()) {
        const fact=JSON.parse(row.facts) as RuntimeTransportFacts&{authority_revision:number;client_authorization_id:string;started_at:string;finished_at:string};
        activity.push({installation:row.installation,authority_revision:fact.authority_revision,client_authorization_id:fact.client_authorization_id,
          started_at:fact.started_at,finished_at:fact.finished_at,attempted:fact.attempted,upstream_status:fact.upstream_status,
          terminal:fact.terminal,error:fact.error,duration_ms:fact.duration_ms,headers_ms:fact.headers_ms,
          request_bytes_observed:fact.request_bytes_observed,response_bytes_observed:fact.response_bytes_observed,
          ...(fact.feishu_permissions?.length?{feishu_permissions:fact.feishu_permissions}:{})});
      }
      const rejections:RuntimeMemberModel["rejections"]=installations.length?this.ctx.storage.sql.exec<{installation:string;client_name:string|null;rejected:number;reason:RuntimeRejection}>(`
        SELECT x.installation,r.name AS client_name,x.rejected,x.reason FROM relay_rejections x LEFT JOIN clients r ON r.id=x.client
        WHERE x.subject=? AND x.installation IN (${installations.map(()=>"?").join(",")}) AND x.rejected>?
        ORDER BY x.rejected DESC LIMIT 32`,principal.id,...installations.map(item=>item.id),Date.now()-FAMILY_MS).toArray()
        .map(({rejected,...row})=>({...row,rejected_at:new Date(rejected).toISOString()})):[];
      const current=await this.bounded(readConsoleSessionPrincipalByHash(this.env,session!),deadline);
      if(!current||current.id!==principal.id||current.email!==principal.email||current.role!==principal.role||current.sessionEpoch!==principal.sessionEpoch)
        return {status:401,body:{error:"access_denied"}};
      return {status:200,body:{installations,consents:rows.map(({created,deadline,...row})=>({...row,
        created_at:new Date(created).toISOString(),expires_at:new Date(deadline).toISOString()})),activity,rejections}};
    },{status:503,body:{error:"temporarily_unavailable"}});
  }

  private model(client:RegisteredClient,consent:Consent,deadline:number,hash?:string,row?:Code|Refresh,outcome:{reason?:RuntimeOAuthReason}={}):OAuth2Server.AuthorizationCodeModel&OAuth2Server.RefreshTokenModel {
    const wire:OAuth2Server.Client={id:client.id,redirectUris:[client.redirect],grants:["authorization_code","refresh_token"]};
    const user={id:consent.subject};
    const hasCurrentAuthority=async()=>{
      const current=matchesAuthority(consent,await this.bounded(readRuntimeAuthority(this.env,consent.subject,consent.installation),deadline));
      if(!current)outcome.reason="authority_changed";
      return current;
    };
    const renewRegistration=()=>this.ctx.storage.sql.exec("UPDATE clients SET expires=max(expires,?) WHERE id=?",Date.now()+REGISTRATION_MS,client.id);
    return {
      getClient:async(id,secret)=>id===client.id&&!secret?wire:false,
      validateRedirectUri:async(uri)=>redirectMatches(client.redirect,uri),
      validateScope:async(_user,_client,scope)=>!scope||scope.length===0||sameSet(scope,[RUNTIME_SCOPE])?[RUNTIME_SCOPE]:false,
      getAccessToken:async()=>false,
      saveAuthorizationCode:async(code)=>{
        const codeHash=await this.hash(code.authorizationCode);
        if(performance.now()>=deadline)throw new Error();
        this.ctx.storage.sql.exec("UPDATE consents SET revoked=1 WHERE subject=? AND installation=? AND client=?",consent.subject,consent.installation,client.id);
        this.ctx.storage.sql.exec(`INSERT INTO consents(id,subject,client,installation,resource,access_revision,authority_revision,deadline,revoked,created,scope,feishu_tools)
          VALUES (?,?,?,?,?,?,?,?,0,?,?,?)`,consent.id,consent.subject,consent.client,consent.installation,consent.resource,consent.access_revision,consent.authority_revision,consent.deadline,consent.created,(code.scope??[]).join(" "),consent.feishu_tools);
        renewRegistration();
        this.clearRejection(consent);
        this.ctx.storage.sql.exec("INSERT INTO codes VALUES (?,?,?,?,?,0)",codeHash,consent.id,code.redirectUri,code.codeChallenge!,code.expiresAt.getTime());
        return {...code,client:wire,user};
      },
      getAuthorizationCode:async(code)=>{
        if(!row||!("used" in row)||await this.hash(code)!==hash)return false;
        if(row.used){this.ctx.storage.sql.exec("UPDATE consents SET revoked=1 WHERE id=?",consent.id);outcome.reason="grant_replayed";return false;}
        if(!await hasCurrentAuthority())return false;
        return {authorizationCode:code,expiresAt:new Date(row.expires),redirectUri:row.redirect,codeChallenge:row.challenge,codeChallengeMethod:"S256",scope:[RUNTIME_SCOPE],client:wire,user};
      },
      revokeAuthorizationCode:async()=>{this.ctx.storage.sql.exec("UPDATE codes SET used=1 WHERE hash=?",hash!);return true;},
      getRefreshToken:async(refresh)=>{
        if(!row||!("spent" in row)||await this.hash(refresh)!==hash)return false;
        if(row.spent){this.ctx.storage.sql.exec("UPDATE consents SET revoked=1 WHERE id=?",consent.id);outcome.reason="grant_replayed";return false;}
        if(!await hasCurrentAuthority())return false;
        return {refreshToken:refresh,refreshTokenExpiresAt:new Date(row.expires),scope:[RUNTIME_SCOPE],client:wire,user};
      },
      revokeToken:async()=>{this.ctx.storage.sql.exec("UPDATE refresh_tokens SET spent=1 WHERE hash=?",hash!);return true;},
      saveToken:async(token)=>{
        if(!token.accessTokenExpiresAt||!token.refreshToken||!token.refreshTokenExpiresAt)throw new Error();
        token.accessTokenExpiresAt=new Date(Math.min(token.accessTokenExpiresAt.getTime(),consent.deadline));
        token.refreshTokenExpiresAt=new Date(consent.deadline);
        const accessHash=await this.hash(token.accessToken),refreshHash=await this.hash(token.refreshToken);
        if(performance.now()>=deadline)throw new Error();
        this.ctx.storage.sql.exec("INSERT INTO access_tokens VALUES (?,?,?)",accessHash,consent.id,token.accessTokenExpiresAt.getTime());
        this.ctx.storage.sql.exec("INSERT INTO refresh_tokens VALUES (?,?,?,0)",refreshHash,consent.id,consent.deadline);
        renewRegistration();
        // The library omits client/user from its input type; keep the required token field explicit.
        return {...token,accessToken:token.accessToken,client:wire,user};
      }
    };
  }

  /** Keeps only the latest refusal per client; a new authorization or admission clears it. */
  private reject(consent:Consent,reason:RuntimeRejection):void {
    this.ctx.storage.sql.exec(`INSERT INTO relay_rejections VALUES (?,?,?,?,?) ON CONFLICT(subject,installation,client)
      DO UPDATE SET rejected=excluded.rejected,reason=excluded.reason`,consent.subject,consent.installation,consent.client,Date.now(),reason);
  }
  private clearRejection(consent:Consent):void {
    this.ctx.storage.sql.exec("DELETE FROM relay_rejections WHERE subject=? AND installation=? AND client=?",consent.subject,consent.installation,consent.client);
  }
  private client(id:string):RegisteredClient|null {return this.ctx.storage.sql.exec<RegisteredClient>("SELECT * FROM clients WHERE id=? AND expires>?",id,Date.now()).toArray()[0]??null;}
  private currentConsent(id:string):Consent|null {
    return this.ctx.storage.sql.exec<Consent>("SELECT * FROM consents WHERE id=? AND revoked=0 AND deadline>?",id,Date.now()).toArray()[0]??null;
  }
  private hash(value:string):Promise<string> {return runtimeOAuthMaterialHash(this.env.API_KEY_HASH_PEPPER,value);}
  private attempt(bucket:string,limit:number,window:number):boolean {
    this.ctx.storage.sql.exec("DELETE FROM rate_windows WHERE bucket IN (SELECT bucket FROM rate_windows WHERE expires<=? LIMIT 256)",Date.now());
    const period=Math.floor(Date.now()/window);
    return this.ctx.storage.sql.exec<{attempts:number}>(`INSERT INTO rate_windows VALUES (?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts`,`${bucket}:${period}`,(period+1)*window).one().attempts<=limit;
  }
  private async gate<T>(work:(deadline:number)=>Promise<T>,failure:T):Promise<T> {
    return this.ctx.blockConcurrencyWhile(async()=>{try {
      const deadline=performance.now()+5000;
      const result=await work(deadline);return performance.now()<deadline?result:failure;
    }catch{
      console.error(JSON.stringify({event:"runtime_oauth_authority_unavailable"}));return failure;
    }});
  }
  private consolePrincipal(session:string|null,deadline:number):Promise<ConsolePrincipal|null> {
    return session?this.bounded(readConsoleSessionPrincipalByHash(this.env,session),deadline):Promise.resolve(null);
  }

  private async bounded<T>(work:Promise<T>,deadline:number):Promise<T> {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const result=await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error()),Math.max(0,deadline-performance.now()));})]);
      if(performance.now()>=deadline)throw new Error();return result;
    }
    finally {if(timer!==undefined)clearTimeout(timer);}
  }
  private async scheduleCleanup():Promise<void> {
    if(await this.ctx.storage.getAlarm()===null)await this.ctx.storage.setAlarm(Date.now()+10*MINUTE);
  }

  async alarm():Promise<void> {
    const now=Date.now();
    this.ctx.storage.transactionSync(()=>{
      // An ended family keeps its last unspent refresh hash for FAMILY_MS, so a
      // later refresh is attributed to the member and shown as needing a reconnect.
      const ended=this.ctx.storage.sql.exec<{id:string}>(`SELECT id FROM consents c WHERE deadline<=?
        AND (EXISTS(SELECT 1 FROM codes WHERE consent=c.id) OR EXISTS(SELECT 1 FROM access_tokens WHERE consent=c.id)
          OR EXISTS(SELECT 1 FROM refresh_tokens WHERE consent=c.id AND (spent=1 OR c.revoked=1)))
        LIMIT 128`,now-10*MINUTE).toArray().map(row=>row.id);
      if(ended.length) {
        const ids=JSON.stringify(ended);
        for(const table of ["codes","access_tokens"])this.ctx.storage.sql.exec(`DELETE FROM ${table}
          WHERE hash IN (SELECT hash FROM ${table} WHERE consent IN (SELECT value FROM json_each(?)) LIMIT 256)`,ids);
        this.ctx.storage.sql.exec(`DELETE FROM refresh_tokens WHERE hash IN (SELECT t.hash FROM refresh_tokens t JOIN consents c ON c.id=t.consent
          WHERE t.consent IN (SELECT value FROM json_each(?)) AND (t.spent=1 OR c.revoked=1) LIMIT 256)`,ids);
      }
      // One pass deletes at most one batch per table: retained families wait for the ended residue.
      const expired=ended.length?[]:this.ctx.storage.sql.exec<{id:string}>("SELECT id FROM consents WHERE deadline<=? LIMIT 128",now-FAMILY_MS).toArray().map(row=>row.id);
      if(expired.length) {
        const ids=JSON.stringify(expired);
        for(const table of ["codes","refresh_tokens","access_tokens"])this.ctx.storage.sql.exec(`DELETE FROM ${table}
          WHERE hash IN (SELECT hash FROM ${table} WHERE consent IN (SELECT value FROM json_each(?)) LIMIT 256)`,ids);
        // Partial cleanup retains the family identity; later alarms continue.
        this.ctx.storage.sql.exec(`DELETE FROM consents WHERE id IN (SELECT value FROM json_each(?))
          AND NOT EXISTS(SELECT 1 FROM codes WHERE consent=consents.id)
          AND NOT EXISTS(SELECT 1 FROM refresh_tokens WHERE consent=consents.id)
          AND NOT EXISTS(SELECT 1 FROM access_tokens WHERE consent=consents.id)`,ids);
      }
      this.ctx.storage.sql.exec("DELETE FROM pending WHERE id IN (SELECT id FROM pending WHERE expires<=? LIMIT 300)",now);
      this.ctx.storage.sql.exec("DELETE FROM access_tokens WHERE hash IN (SELECT hash FROM access_tokens WHERE expires<=? LIMIT 256)",now-10*MINUTE);
      this.ctx.storage.sql.exec("DELETE FROM rate_windows WHERE bucket IN (SELECT bucket FROM rate_windows WHERE expires<=? LIMIT 256)",now);
      this.ctx.storage.sql.exec("DELETE FROM clients WHERE id IN (SELECT id FROM clients WHERE expires<=? LIMIT 100)",now);
      this.ctx.storage.sql.exec("DELETE FROM relay_leases WHERE expires<=?",now);
      this.ctx.storage.sql.exec("DELETE FROM relay_activity WHERE rowid IN (SELECT rowid FROM relay_activity WHERE finished<=? LIMIT 256)",now-FAMILY_MS);
      this.ctx.storage.sql.exec("DELETE FROM relay_rejections WHERE rowid IN (SELECT rowid FROM relay_rejections WHERE rejected<=? LIMIT 256)",now-FAMILY_MS);
    });
    const retained=this.ctx.storage.sql.exec<{count:number}>(`SELECT (SELECT count(*) FROM clients)
      +(SELECT count(*) FROM pending)+(SELECT count(*) FROM consents)+(SELECT count(*) FROM rate_windows)
      +(SELECT count(*) FROM relay_leases)+(SELECT count(*) FROM relay_activity)+(SELECT count(*) FROM relay_rejections) AS count`).one().count;
    if(retained)await this.ctx.storage.setAlarm(now+10*MINUTE);
  }
}

function matchesAuthority(consent:Consent,authority:RuntimeAuthority|null):authority is RuntimeAuthority {
  return !!authority&&authority.resource===consent.resource&&authority.access_revision===consent.access_revision&&
    authority.authority_revision===consent.authority_revision&&(authority.profile!=="lark.doc"||consent.feishu_tools!==null);
}
function redirectMatches(registered:string,requested:string):boolean {
  if(registered===requested)return true;
  try {
    const expected=new URL(registered),actual=new URL(requested);
    if(expected.protocol!=="http:"||!["localhost","127.0.0.1","[::1]"].includes(expected.hostname))return false;
    actual.port=expected.port;return actual.href===expected.href;
  } catch {return false;}
}

function sameSet(value:unknown,expected:string[]):boolean {
  return Array.isArray(value)&&value.length===expected.length&&expected.every(item=>value.includes(item));
}
function validRedirect(value:string):boolean {
  if(value.length>2048)return false;
  try {
    const uri=new URL(value);
    return uri.href===value&&!uri.username&&!uri.password&&!uri.hash
      &&(uri.protocol==="https:" || uri.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(uri.hostname));
  } catch {return false;}
}
