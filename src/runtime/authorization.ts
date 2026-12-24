import {runtimeInstallations,runtimeResources,RUNTIME_SCOPE} from "./profiles";
import {base64UrlEncode,runtimeOAuthMaterialHash} from "../crypto";
import {runtimeBrowserSessionHash as browserSessionHash} from "./member";
import {assertConsoleBrowserWrite} from "../console/browser-write";
import {isConsoleNavigation} from "../console/request";
import {consoleDocument} from "../console/console-shell";
import {RuntimeConsent,RuntimeConsentFailure} from "../console/ui/pages/runtime-consent";
import {createElement,type ComponentProps} from "react";
import type {RuntimeAdmission} from "./oauth";
import {HttpError} from "../errors";
import {httpOnlyLaxCookie} from "../auth/console-session";
import {readBoundedText} from "./bounded-body";
import {headerMediaType,isRecord} from "../records";
import {larkUserAuthorizationResponse} from "./connectors/lark-doc/user-routes";
import {logRuntimeMcp,logRuntimeOAuth,mcpAuthorizationError,mcpDiscoveryMethod,mcpVersionSupported,type RuntimeOAuthStep} from "./mcp-logs";

const BINDING_COOKIE="__Host-runtime-transaction";
const CONSENT_PATH=/^\/runtime\/consent\/[a-f0-9-]{36}$/;
class OAuthInputError extends Error {}
type OAuthOutcome={status:number;body:Record<string,unknown>;reason?:Parameters<typeof logRuntimeOAuth>[0]["reason"];connector?:Parameters<typeof logRuntimeOAuth>[0]["connector"]};
function oauthStep(url:URL):RuntimeOAuthStep|null {
  if(url.pathname==="/runtime/register")return "register";
  if(url.pathname==="/runtime/authorize")return "authorize";
  if(url.pathname==="/runtime/token")return "token";
  return CONSENT_PATH.test(url.pathname)?"consent":null;
}
/** Each protocol step's outcome, success included, so a client-side failure can be placed. */
function logOAuth(step:RuntimeOAuthStep,reply:OAuthOutcome,grantType?:string|null) {
  const failed=reply.status>=400;
  logRuntimeOAuth({step,http_status:reply.status,connector:reply.connector,grant_type:grantType,
    ...(failed?{error:reply.body.error,reason:reply.reason}:{})});
}

/** Exact issuer/resource role dispatch, independent of Provider bearer auth. */
export async function runtimeAuthorizationResponse(request:Request,env:Env):Promise<Response|null> {
  const url=new URL(request.url);
  const issuer=`https://${env.CONSOLE_HOST}`;
  try {
    const installations=runtimeInstallations(env);
    if(url.origin===issuer&&url.pathname==="/runtime/integrations"&&request.method==="GET"&&!url.search) {
      const reply=await env.RUNTIME_OAUTH.getByName("organization").memberData(await browserSessionHash(env,request));
      return Response.json(reply.body,{status:reply.status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
    }
    if(!installations.length)return null;
    if(request.method==="GET"&&url.pathname.startsWith("/.well-known/oauth-protected-resource/")
      &&installations.some(item=>new URL(item.resource).origin===url.origin)) {
      const resources=await runtimeResources(env,installations);
      const resource=resources.find(item=>resourceMetadataUrl(item.resource)===url.href);
      if(resource)return protocolResponse({resource:resource.resource,authorization_servers:[issuer],bearer_methods_supported:["header"],scopes_supported:[RUNTIME_SCOPE]});
    }
    if(url.origin!==issuer)return null;
    const larkAuthorization=await larkUserAuthorizationResponse(request,env,url);
    if(larkAuthorization)return larkAuthorization;
    if(request.method==="OPTIONS"&&!url.search&&["/runtime/register","/runtime/token"].includes(url.pathname)) {
      if(request.headers.get("Access-Control-Request-Method")!=="POST")return protocolResponse({error:"invalid_request"},405);
      return new Response(null,{status:204,headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST","Access-Control-Allow-Headers":"Content-Type","Cache-Control":"no-store"}});
    }
    if(url.pathname==="/.well-known/oauth-authorization-server"&&request.method==="GET"&&!url.search)
      return protocolResponse({issuer,authorization_endpoint:`${issuer}/runtime/authorize`,token_endpoint:`${issuer}/runtime/token`,
        registration_endpoint:`${issuer}/runtime/register`,response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],
        code_challenge_methods_supported:["S256"],token_endpoint_auth_methods_supported:["none"],scopes_supported:[RUNTIME_SCOPE]});
    if(url.pathname==="/runtime/register"&&request.method==="POST"&&!url.search) {
      const reply:OAuthOutcome=await (async()=>{
        if(!env.RUNTIME_OAUTH)return {status:503,body:{error:"temporarily_unavailable"},reason:"unavailable"};
        if(!await env.RUNTIME_OAUTH.getByName("organization").protocolAttempt("registration"))return {status:429,body:{error:"invalid_request"},reason:"rate_limited"};
        if(headerMediaType(request.headers.get("Content-Type"))!=="application/json")return {status:400,body:{error:"invalid_request"},reason:"request_invalid"};
        const input:unknown=JSON.parse(await readOAuthBody(request));
        if(!isRecord(input))return {status:400,body:{error:"invalid_request"},reason:"request_invalid"};
        return env.RUNTIME_OAUTH.getByName("organization").register(input as Record<string,unknown>);
      })();
      logOAuth("register",reply);
      return protocolResponse(reply.body,reply.status);
    }
    if(url.pathname==="/runtime/authorize"&&request.method==="GET") {
      // RFC 6749 §3.1 permits clients to send authorization extensions we do not use.
      const query=uniqueFields(url.searchParams,["response_type","client_id","redirect_uri","resource","scope","state","code_challenge","code_challenge_method"],{ignoreUnknown:true});
      const binding=base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
      const reply=await env.RUNTIME_OAUTH.getByName("organization").begin(query,await oauthHash(env,binding),await browserSessionHash(env,request));
      logOAuth("authorize",reply);
      if(!reply.location)return refusedStart(request,env,reply);
      return new Response(null,{status:303,headers:{Location:reply.location,"Set-Cookie":httpOnlyLaxCookie(BINDING_COOKIE, binding, 600),"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
    }
    if(CONSENT_PATH.test(url.pathname)&&!url.search&&(request.method==="GET"||request.method==="POST")) {
      if(request.method==="POST")assertConsoleBrowserWrite(request,env,url);
      const binding=cookie(request,BINDING_COOKIE);
      if(!binding) {
        logOAuth("consent",{status:403,body:{error:"access_denied"},reason:"browser_binding_mismatch"});
        return consentFailure(403);
      }
      let decision:"allow"|"deny"|undefined;
      let reviewedService:string|undefined;
      if(request.method==="POST") {
        if(headerMediaType(request.headers.get("Content-Type"))!=="application/x-www-form-urlencoded")throw new OAuthInputError();
        const form=uniqueFields(new URLSearchParams(await readOAuthBody(request)),["decision","feishu_service"]);
        if(form.decision!=="allow"&&form.decision!=="deny")throw new OAuthInputError();
        decision=form.decision;
        reviewedService=form.feishu_service;
      }
      const reply=await env.RUNTIME_OAUTH.getByName("organization").consent(url.pathname.split("/").at(-1)!,await oauthHash(env,binding),await browserSessionHash(env,request),decision,reviewedService);
      logOAuth("consent",reply);
      if(reply.location)return new Response(null,{status:303,headers:{Location:reply.location,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
      if(reply.status!==200) {
        if(reply.body.error==="client_consent_limit") {
          const {client_id,client_name,label,resource,email}=reply.body;
          if(typeof client_id==="string"&&typeof client_name==="string"&&typeof label==="string"&&typeof resource==="string"&&typeof email==="string")
            return consentFailure(reply.status,{retryPath:url.pathname,review:{client_id,client_name,label,resource,email}});
        }
        return consentFailure(reply.status);
      }
      const data=reply.body as {id:string;client_id:string;client_name:string;label:string;resource:string;scope:string;email:string;redirect_uri:string;reconnect?:number;
        feishu_installation?:string;feishu_tools?:string[];feishu_service_tag?:string};
      return new Response(consoleDocument({title:"授权客户端 · Agency Relay",layout:"gate",
        main:createElement(RuntimeConsent,{...data,callbackOrigin:new URL(data.redirect_uri).origin,action:url.pathname})}),{headers:{
        // Native same-origin form POST needs a non-null Origin. No referrer is
        // sent to the external client callback under this same-origin policy.
        "Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"same-origin",
        // Only the validated callback origin may receive the form's 303 return.
        "Content-Security-Policy":`default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self' ${new URL(data.redirect_uri).origin}; frame-ancestors 'none'`,
        "X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"
      }});
    }
    if(url.pathname==="/runtime/token"&&request.method==="POST"&&!url.search) {
      if(!await env.RUNTIME_OAUTH.getByName("organization").protocolAttempt("token")) {
        logOAuth("token",{status:429,body:{error:"invalid_request"},reason:"rate_limited"});
        return protocolResponse({error:"invalid_request"},429);
      }
      const encoded=await readOAuthBody(request);
      const reply=await env.RUNTIME_OAUTH.getByName("organization").token(encoded,request.headers.get("Content-Type"),request.headers.has("Authorization"));
      logOAuth("token",reply,new URLSearchParams(encoded).get("grant_type"));
      return protocolResponse(reply.body,reply.status);
    }
    if(!url.search&&(url.pathname==="/runtime/clients"&&request.method==="GET"
      || /^\/runtime\/clients\/[a-f0-9-]{36}$/.test(url.pathname)&&request.method==="DELETE")) {
      assertConsoleBrowserWrite(request,env,url);
      const reply=await env.RUNTIME_OAUTH.getByName("organization").clientConsents(await browserSessionHash(env,request),request.method==="DELETE"?url.pathname.split("/").at(-1):undefined);
      return Response.json(reply.body,{status:reply.status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
    }
    if(url.pathname.startsWith("/runtime/"))return protocolResponse({error:"invalid_request"},404);
    return null;
  } catch(error) {
    const reply:OAuthOutcome=error instanceof HttpError
      ?{status:error.status,body:{error:error.status===403?"access_denied":"temporarily_unavailable"},reason:error.status===403?"browser_write_rejected":"unavailable"}
      :error instanceof OAuthInputError||error instanceof SyntaxError
        ?{status:400,body:{error:"invalid_request"},reason:"request_invalid"}:{status:503,body:{error:"temporarily_unavailable"},reason:"unavailable"};
    const step=oauthStep(url);
    if(step)logOAuth(step,reply);
    return step==="authorize"?refusedStart(request,env,reply):protocolResponse(reply.body,reply.status);
  }
}

/** A person's browser opens the authorization start, so its refusal is a page; any other request keeps the protocol answer. */
function refusedStart(request:Request,env:Env,reply:OAuthOutcome):Response {
  return isConsoleNavigation(request,env)?consentFailure(reply.status,{reason:reply.reason}):protocolResponse(reply.body,reply.status);
}

function consentFailure(status:number,failure:Omit<ComponentProps<typeof RuntimeConsentFailure>,"status">={}):Response {
  return new Response(consoleDocument({title:"授权未完成 · Agency Relay",layout:"gate",main:createElement(RuntimeConsentFailure,{status,...failure})}),{
    status,headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer",
      "Content-Security-Policy":"default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Frame-Options":"DENY","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow"}
  });
}

/** Transport consumes this exact immutable admission. Never reads request body. */
export async function admitRuntimeRequest(request:Request,env:Env):Promise<RuntimeAdmission|Response|null> {
  const url=new URL(request.url);
  if(url.origin===`https://${env.CONSOLE_HOST}`)return null;
  try {
    const declarations=runtimeInstallations(env);
    if(!declarations.some(item=>new URL(item.resource).origin===url.origin))return null;
    const installations=await runtimeResources(env,declarations);
    const installation=installations.find(item=>item.resource===url.href);
    if(!installation) {
      if(installations.some(item=>resourceMetadataUrl(item.resource)===url.href))return null;
      return protocolResponse({error:"invalid_request"},404);
    }
    if(request.method!=="POST")return protocolResponse({error:"invalid_request"},405);
    const version=request.headers.get("Mcp-Protocol-Version");
    const method=mcpDiscoveryMethod(request.headers.get("Mcp-Method"));
    // Absent during legacy initialize is forwarded, not invented by the relay.
    const unsupported=version!==null&&!mcpVersionSupported(version,installation.profile);
    if(unsupported||request.headers.has("Upgrade")||request.headers.has("Mcp-Session-Id")||request.headers.has("Last-Event-ID")) {
      logRuntimeMcp({connector:installation.profile,stage:"protocol",method,protocol_version:version,http_status:400,error:"runtime_transport_unsupported"});
      return protocolResponse({error:"runtime_transport_unsupported"},400);
    }
    if(request.headers.has("Origin")&&request.headers.get("Origin")!==url.origin) {
      logRuntimeMcp({connector:installation.profile,stage:"authorization",method,protocol_version:version,http_status:403,error:"access_denied"});
      return protocolResponse({error:"access_denied"},403);
    }
    const header=request.headers.get("Authorization")??"";
    const token=/^Bearer ([A-Za-z0-9_-]{20,256})$/i.exec(header)?.[1];
    const admitted=token?await env.RUNTIME_OAUTH.getByName("organization").admit(token,installation.resource):null;
    if(admitted&&"installation_id" in admitted)return admitted;
    const response=protocolResponse(admitted?.body??{error:"invalid_token"},admitted?.status??401);
    // An anonymous OAuth discovery challenge is normal traffic.
    if(header)logRuntimeMcp({connector:installation.profile,stage:"authorization",method,protocol_version:version,
      http_status:response.status,error:mcpAuthorizationError(admitted?.body.error??"invalid_token"),reason:admitted?.reason??"token_unknown"});
    if(response.status===401)response.headers.set("WWW-Authenticate",`Bearer resource_metadata="${resourceMetadataUrl(installation.resource)}", error="invalid_token"`);
    if(admitted?.body.error==="insufficient_scope")response.headers.set("WWW-Authenticate",`Bearer error="insufficient_scope", scope="${RUNTIME_SCOPE}"`);
    return response;
  } catch {return protocolResponse({error:"temporarily_unavailable"},503);}
}

/** RFC 9728 inserts the well-known suffix before the exact resource path. */
function resourceMetadataUrl(resource:string):string {
  const url=new URL(resource);
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
}

function protocolResponse(body:unknown,status=200):Response {
  return Response.json(body,{status,headers:{"Cache-Control":"no-store","Pragma":"no-cache","Referrer-Policy":"no-referrer","Access-Control-Allow-Origin":"*"}});
}
function readOAuthBody(request:Request):Promise<string> {
  return readBoundedText(request,{maxBytes:8192,timeoutMs:5000,reject:()=>new OAuthInputError()});
}

function uniqueFields(params:URLSearchParams,allowed:string[],{ignoreUnknown=false}={}):Record<string,string> {
  const fields:Record<string,string>={};
  for(const [key,value] of params) {
    if(!allowed.includes(key)) {
      if(ignoreUnknown)continue;
      throw new OAuthInputError();
    }
    if(Object.hasOwn(fields,key)||value.length>2048)throw new OAuthInputError();
    fields[key]=value;
  }
  return fields;
}
function cookie(request:Request,name:string):string|null {
  const values=(request.headers.get("Cookie")??"").split(";").map(part=>part.trim()).filter(part=>part.startsWith(`${name}=`));
  return values.length===1?values[0]!.slice(name.length+1):null;
}
function oauthHash(env:Env,value:string):Promise<string> {return runtimeOAuthMaterialHash(env.API_KEY_HASH_PEPPER,value);}
