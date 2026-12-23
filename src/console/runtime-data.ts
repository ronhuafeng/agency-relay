import type {RuntimeSection} from "./runtime-location";
import {HttpError} from "../errors";
import {headerMediaType} from "../records";
import {isOrganizationLoginUser} from "../auth/principal";
import {organizationDomainBinding,organizationHumanSql,type Actor} from "../auth/actor";
import {readBoundedText} from "../runtime/bounded-body";
import {runtimeChange,type RuntimeChange} from "../runtime/control";
import {runtimeInstallations} from "../runtime/profiles";
import {readRuntimeInstallation,runtimeAccessState} from "../runtime/installations";
import {readRuntimeMember,runtimeBrowserSessionHash} from "../runtime/member";
import {readLarkOpenApiDomains} from "../runtime/connectors/lark-doc/openapi";
import {isLarkToolSelection} from "../runtime/connectors/lark-doc/profile";

const invalid=()=>new HttpError(400,"Reopen the Runtime form and check its fields.","invalid_request_error","runtime_invalid_operation");

/** A native Runtime form: one bounded read, each field once. Neither form contents nor storage exceptions are logged. */
export async function readRuntimeForm(request:Request,maxBytes=16_384):Promise<Record<string,string>> {
  if(headerMediaType(request.headers.get("Content-Type"))!=="application/x-www-form-urlencoded")throw invalid();
  // A valid 4096-byte header value can occupy 12288 bytes after percent
  // encoding. Keep the native form bounded without reducing the API's limit.
  const params=new URLSearchParams(await readBoundedText(request,{maxBytes,timeoutMs:5000,reject:invalid}));
  const body:Record<string,string>={};
  for(const [key,value] of params){if(Object.hasOwn(body,key)||key==="__proto__"||key==="constructor"||key==="prototype")throw invalid();body[key]=value;}
  return body;
}

/** A confirmed native form as the Runtime command it submits: the API's grammar, with the form's
 * string revision, empty expiry and one `tool.<name>=1` field per selected tool. */
export function runtimeFormChange(body:Record<string,string>):RuntimeChange {
  const {confirm,...fields}:Record<string,unknown>=body;
  if(confirm!=="1")throw invalid();
  if(body.action!=="configure") {
    const revision=Number(body.expectedRevision);
    if(!/^\d+$/.test(body.expectedRevision??"")||!Number.isSafeInteger(revision))throw invalid();
    fields.expectedRevision=revision;
  }
  if(body.action==="access")fields.expiresAt=body.expiresAt||null;
  if(body.action==="tools") {
    const choices=Object.keys(body).filter(key=>key.startsWith("tool."));
    const names=choices.map(key=>key.slice(5));
    if(choices.some(key=>body[key]!=="1")||!isLarkToolSelection(names)||"names" in body)throw invalid();
    for(const key of choices)delete fields[key];
    fields.names=names;
  }
  return runtimeChange(fields);
}

export async function revokeRuntimeClient(request:Request,env:Env,id:string) {
  const body=await readRuntimeForm(request);
  if(body.confirm!=="1"||Object.keys(body).some(key=>key!=="installation"&&key!=="confirm"&&key!=="return"))throw invalid();
  const model=await readRuntimeMember(env,request);
  const client=model.consents.find(row=>row.id===id);
  if(!client||client.installation!==body.installation)throw new HttpError(404,"Client authorization not found.","invalid_request_error","not_found");
  const result=await env.RUNTIME_OAUTH.getByName("organization").clientConsents(await runtimeBrowserSessionHash(env,request),id);
  if(result.status!==200)throw new HttpError(result.status,"Client authorization could not be revoked.","invalid_request_error","runtime_revoke_rejected");
  // A lost entitlement does not prevent revocation. Return to the own list when
  // its former installation is no longer visible, rather than selecting another.
  return model.installations.some(row=>row.id===client.installation)?client.installation:undefined;
}

export interface RuntimeAdminModel {
  installations:Awaited<ReturnType<typeof readRuntimeInstallation>>[];
  selectedId:string|null;
  section:RuntimeSection;
  members:Array<{id:string;email:string;status:string;state:"granted"|"revoked"|"expired"|null;revision:number;expires_at:string|null;canGrant:boolean}>|null;
  search:string;
  page:number;
  more:boolean;
  openApiDomains?:Awaited<ReturnType<typeof readLarkOpenApiDomains>>;
}
export async function readRuntimeAdmin(env:Env,actor:Actor,selectedId:string|null,requestedSection:RuntimeSection|null,search:string,page:number,now:Date):Promise<RuntimeAdminModel> {
  // Each read keeps its own authority checks; declared installations are independent of one another.
  const installations=await Promise.all(runtimeInstallations(env).map(declared=>readRuntimeInstallation(env,actor,declared.id)));
  // An unknown selection is a missing object, not a failed read: the page keeps the
  // declared services and names the absence without selecting a substitute.
  const selectedIndex=installations.findIndex(row=>row.id===selectedId);
  const selected=installations[selectedIndex];
  const configured=selected&&selected.state!=="unconfigured";
  const hasTools=configured&&selected.profile==="lark.doc"&&selected.phase==="ready"&&selected.state!=="retired";
  const section:RuntimeSection=requestedSection==="tools"&&hasTools?"tools":requestedSection==="timeline"&&selected?"timeline":
    configured&&(requestedSection==="members"||(!requestedSection&&(search||page>1)))?"members":"settings";
  let members:RuntimeAdminModel["members"]=[];
  let more=false;
  if(selected&&section==="members") {
    const escaped=search.replace(/[\\%_]/g,value=>`\\${value}`);
    type MemberRow = Omit<NonNullable<RuntimeAdminModel["members"]>[number],"canGrant"|"state"> & {account_kind:string;state:"granted"|"revoked"|null};
    try {
      const result=await env.DB.prepare(`SELECT u.id,u.email,u.status,u.account_kind,
        a.state,
        COALESCE(a.revision,0) AS revision,a.expires_at
        FROM users u LEFT JOIN runtime_installation_access a ON a.user_id=u.id AND a.installation_id=?
        WHERE (${organizationHumanSql("u")} OR a.state='granted') AND (u.email LIKE ? ESCAPE '\\' OR u.id LIKE ? ESCAPE '\\')
        ORDER BY (a.state IS 'granted') DESC,u.email,u.id LIMIT 21 OFFSET ?`)
        .bind(selected.id,organizationDomainBinding(env),`%${escaped}%`,`%${escaped}%`,(page-1)*20).all<MemberRow>();
      more=result.results.length>20;
      members=result.results.slice(0,20).map(row=>({
        id:row.id,email:row.email,status:row.status,state:row.state&&runtimeAccessState({state:row.state,expires_at:row.expires_at},now),revision:row.revision,expires_at:row.expires_at,
        canGrant:row.status==="active" && isOrganizationLoginUser(env,row),
      }));
    } catch {
      members=null;
    }
    // Recheck administrator authority and use the current service state even if the member list failed.
    installations[selectedIndex]=await readRuntimeInstallation(env,actor,selected.id);
  }
  const openApiDomains=section==="tools"
    ?await readLarkOpenApiDomains():undefined;
  return {installations,selectedId,section,members,search,page,more,openApiDomains};
}

