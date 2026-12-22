
import type {OperatorMutationContext} from "../control/operator-mutations";
import {HttpError,jsonResponse} from "../errors";
import {readBoundedText} from "./bounded-body";
import {headerMediaType,isRecord} from "../records";
import {changeRuntimeInstallation,configureRuntimeInstallation,invalidRuntimeOperation,readRuntimeAccess,readRuntimeInstallation,readRuntimeOperation,setRuntimeAccess,type InstallationChange} from "./installations";
import type {Actor} from "../auth/actor";
import {runtimeInstallations} from "./profiles";

const PREFIX="/admin/runtime-installations";
export function isRuntimeControlPath(path:string):boolean {
  return path===PREFIX || /^\/admin\/runtime-installations\/[a-z][a-z0-9-]{0,63}(?:\/access\/[^/]{1,200}|\/operations\/[A-Za-z0-9_-]{1,96})?$/.test(path);
}

/** One Runtime installation command, decoded by `runtimeChange` from the JSON API or a native form. */
export type RuntimeChange =
  | {action:"configure";path?:string}
  | {action:"access";subject:string;state:"granted"|"revoked";expectedRevision:number;expiresAt:string|null}
  | InstallationChange;

/** The exact field grammar of every Runtime command. Value rules stay with the lifecycle that commits them. */
export function runtimeChange(fields:Record<string,unknown>):RuntimeChange {
  const only=(...allowed:string[])=>{if(Object.keys(fields).some(key=>key!=="action"&&!allowed.includes(key)))throw invalidRuntimeOperation();};
  const common={expectedRevision:fields.expectedRevision as number,operationId:fields.operationId as string};
  const revisioned=["expectedRevision","operationId"];
  switch(fields.action) {
    case "configure":
      only("path");
      return {action:"configure",path:fields.path as string|undefined};
    case "access": {
      only("subject","state","expectedRevision","expiresAt");
      const {subject,state,expiresAt}=fields;
      if(typeof subject!=="string"||!subject||(state!=="granted"&&state!=="revoked")||(expiresAt!==null&&typeof expiresAt!=="string"))throw invalidRuntimeOperation();
      return {action:"access",subject,state,expectedRevision:fields.expectedRevision as number,expiresAt};
    }
    case "supply":
      only(...revisioned,"material","appId","appSecret","authority","credentialHeader");
      return {...common,action:"supply",material:fields.material as string|undefined,appId:fields.appId as string|undefined,
        appSecret:fields.appSecret as string|undefined,authority:fields.authority as "same"|"rebind",credentialHeader:fields.credentialHeader as string|undefined};
    case "path":
      only(...revisioned,"path");
      return {...common,action:"path",path:fields.path as string};
    case "rename":
      only(...revisioned,"label");
      return {...common,action:"rename",label:fields.label as string};
    case "tools":
      only(...revisioned,"names");
      return {...common,action:"tools",names:fields.names};
    case "enable": case "disable": case "retire": case "recover":
      only(...revisioned);
      return {...common,action:fields.action};
    default:
      throw invalidRuntimeOperation();
  }
}

export function commitRuntimeChange(env:Env,actor:Actor,id:string,change:RuntimeChange,now:Date) {
  if(change.action==="configure")return configureRuntimeInstallation(env,actor,id,now,change.path);
  if(change.action==="access") {
    const {subject,state,expectedRevision,expiresAt}=change;
    return setRuntimeAccess(env,actor,id,subject,{state,expectedRevision,expiresAt},now);
  }
  return changeRuntimeInstallation(env,actor,id,change,now);
}

/** Shared operator/browser API. The router owns authentication and Origin checks;
 * the lifecycle owns current-actor checks in each committing SQL operation. */
export async function runtimeControlResponse(request:Request,env:Env,url:URL,operator:OperatorMutationContext):Promise<Response|null> {
  if(!isRuntimeControlPath(url.pathname))return null;
  const actor=operator.actor;
  const respond=(value:unknown)=>jsonResponse(value,{headers:{"Cache-Control":"no-store"}});
  try {
    if(url.pathname===PREFIX) {
      if(request.method!=="GET")throw method();
      const installations=[];
      for(const item of runtimeInstallations(env)) installations.push(await readRuntimeInstallation(env,actor,item.id));
      return respond({installations});
    }
    const operation=/^\/admin\/runtime-installations\/([^/]+)\/operations\/([^/]+)$/.exec(url.pathname);
    if(operation){if(request.method!=="GET")throw method();return respond({stages:await readRuntimeOperation(env,actor,operation[1]!,operation[2]!)});}
    const [,id,subject]=/^\/admin\/runtime-installations\/([^/]+)(?:\/access\/([^/]+))?$/.exec(url.pathname)!;
    if(request.method==="GET")return respond(subject
      ?await readRuntimeAccess(env,actor,id!,decodeURIComponent(subject))
      :await readRuntimeInstallation(env,actor,id!));
    if(request.method!==(subject?"PUT":"POST"))throw method();
    const body=await readBody(request);
    // The address names the access subject; its body carries only the change.
    if(subject&&("action" in body||"subject" in body))throw invalidRuntimeOperation();
    const change=runtimeChange(subject?{...body,action:"access",subject:decodeURIComponent(subject)}:body);
    return respond(await commitRuntimeChange(env,actor,id!,change,operator.now));
  } catch(error) {
    if(error instanceof HttpError)throw error;
    // Never pass storage, crypto, RPC or JSON exception text to the global logger.
    throw new HttpError(503,"Runtime operation could not be confirmed. Read its current state.","server_error","runtime_state_unavailable");
  }
}

function method(){return new HttpError(405,"Method not allowed.","invalid_request_error","method_not_allowed");}
async function readBody(request:Request):Promise<Record<string,unknown>> {
  if(headerMediaType(request.headers.get("Content-Type"))!=="application/json")throw invalidRuntimeOperation();
  try {
    const parsed:unknown=JSON.parse(await readBoundedText(request,{maxBytes:8192,reject:invalidRuntimeOperation}));
    if(!isRecord(parsed))throw invalidRuntimeOperation();
    return parsed as Record<string,unknown>;
  } catch {throw invalidRuntimeOperation();}
}
