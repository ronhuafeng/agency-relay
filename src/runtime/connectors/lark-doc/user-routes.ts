import {createElement as h} from "react";
import {readConsoleSessionPrincipalByHash} from "../../../auth/console-session";
import {assertConsoleBrowserWrite} from "../../../console/browser-write";
import {consoleDocument} from "../../../console/console-shell";
import {Button} from "../../../console/ui/components/button";
import {consoleLoginHref} from "../../../console/return-target";
import type {LarkConnectionResult} from "./user-grants";
import {memberHref} from "../../../console/member-href";
import {larkUserAuthority,readRuntimeAuthority} from "../../installations";
import {runtimeBrowserSessionHash} from "../../member";
import {runtimeInstallations} from "../../profiles";
import {LARK_USER_CALLBACK,logLarkUserFailure} from "./user-oauth";
import {larkTools} from "./profile";

const ROOT="/runtime/feishu-user";
const ACTION=/^\/runtime\/feishu-user\/([a-z][a-z0-9-]{0,63})\/(connect|disconnect|failed)$/;
const STATE=/^([a-z][a-z0-9-]{0,63})\.[A-Za-z0-9_-]{43}$/;
const PRIVATE={"Cache-Control":"no-store","Referrer-Policy":"no-referrer"};

/** Called only on the console origin. The callback never accepts a return URL. */
export async function larkUserAuthorizationResponse(request:Request,env:Env,url:URL):Promise<Response|null> {
  const isCallback=url.pathname===LARK_USER_CALLBACK&&request.method==="GET";
  const action=ACTION.exec(url.pathname);
  if(!isCallback&&!action)return null;
  const state=url.searchParams.getAll("state");
  const installation=isCallback?STATE.exec(state.length===1?state[0]!:"")?.[1]:action?.[1];
  const member=memberHref("integrations");
  if(!installation||!runtimeInstallations(env).some(item=>item.id===installation&&item.profile==="lark.doc"))
    return isCallback?redirect(member):null;
  const returnTo=`${member}&installation=${installation}`;
  const failed=`${ROOT}/${installation}/failed`;
  const failure=(reason:Recovery)=>redirect(failed+"?"+new URLSearchParams({recovery:reason}));
  if(action?.[2]==="failed") {
    if(request.method!=="GET"||[...url.searchParams.keys()].some(key=>key!=="recovery"))return null;
    const reasons=url.searchParams.getAll("recovery");
    return recoveryPage(reasons.length===1?reasons[0]:undefined,returnTo,member);
  }
  if(!isCallback) {
    if(request.method!=="POST"||url.search)return null;
    assertConsoleBrowserWrite(request,env,url);
  }
  const sessionHash=await runtimeBrowserSessionHash(env,request);
  const principal=sessionHash?await readConsoleSessionPrincipalByHash(env,sessionHash).catch(()=>undefined):null;
  if(principal===undefined)return failure("unknown");
  if(!principal||!sessionHash){if(isCallback)logLarkUserFailure("session");return failure("session");}
  const secrets=env.RUNTIME_CREDENTIALS.getByName(installation);
  if(action?.[2]==="disconnect") {
    return secrets.disconnectLarkUser(installation,principal.id).then(()=>redirect(returnTo),()=>failure("unknown"));
  }
  const current=await readRuntimeAuthority(env,principal.id,installation,new Date(),{hash:sessionHash,email:principal.email,epoch:principal.sessionEpoch}).catch(()=>undefined);
  if(current===undefined)return failure("unknown");
  if(!current||current.profile!=="lark.doc"){if(isCallback)logLarkUserFailure("authority");return failure("authority");}
  const authority=larkUserAuthority(current);
  const callback=`${url.origin}${LARK_USER_CALLBACK}`;
  const browser={sessionHash,email:principal.email};
  if(isCallback) {
    const codes=url.searchParams.getAll("code");
    if(codes.length!==1||! /^[\x21-\x7e]{1,2048}$/.test(codes[0]!)||url.searchParams.has("error")){logLarkUserFailure("callback_input");return failure("restart");}
    const result=await secrets.finishLarkUserResult(authority,browser,callback,state[0]!,codes[0]!).catch(()=>"unknown" as const);
    return result==="connected"?redirect(returnTo):failure(result);
  }
  const scopes=larkTools.filter(tool=>tool.identity!=="tat"&&current.feishu_tools?.includes(tool.name))
    .flatMap(tool=>[...(tool.alternatives?tool.scopes.slice(0,1):tool.scopes),...(tool.supplementalScopes??[])]);
  const destination=await secrets.beginLarkUser(authority,browser,callback,scopes).catch(()=>null);
  // A link works under the console's same-origin form policy, including after
  // in-place navigation from a console page that shares that policy.
  return destination?page("连接我的飞书账号","请用与组织邮箱匹配的飞书账号授权。Relay 可用你的成员身份调用已开放的工具。应用、成员和具体文档各有自己的权限。",destination,"继续到飞书",200,{label:current.label,resource:current.resource,email:principal.email,returnTo}):failure("unknown");
}

type Recovery=Exclude<LarkConnectionResult,"connected">|"session";

function recoveryPage(reason:string|undefined,returnTo:string,member:string):Response {
  switch(reason){
    case "session":return page("请重新登录 Agency Relay","当前浏览器会话已失效。登录后回到工具配置，再发起飞书授权。",consoleLoginHref(returnTo),"重新登录",401);
    case "authority":return page("当前服务或使用资格已变化","请联系组织管理员，核对工具服务状态和你的使用资格。",member,"查看工具",403);
    case "account":return page("请核对飞书账号","飞书返回的邮箱与你的 Relay 组织邮箱不符。请核对组织邮箱后，用匹配的飞书账号重新授权。",returnTo,"核对飞书账号",403);
    case "exchange":return page("飞书授权交换未完成","请返回配置重新发起授权，在飞书完成新的确认。",returnTo,"返回配置",503);
    case "restart":return page("本次飞书授权已失效","请返回工具配置，从当前浏览器重新发起授权。",returnTo,"返回配置",403);
    default:return page("飞书授权结果尚未确认","请查看当前配置，核对账号连接状态。",returnTo,"查看当前配置",503);
  }
}

function redirect(location:string):Response {
  return new Response(null,{status:303,headers:{...PRIVATE,Location:location}});
}

function page(title:string,message:string,href:string,label:string,status=200,installation?:{label:string;resource:string;email:string;returnTo:string}):Response {
  return new Response(consoleDocument({title,main:h("section",{className:"gate"},h("h1",null,title),
    installation?h("dl",{className:"runtime-authorization-facts"},h("dt",null,"组织账号"),h("dd",null,installation.email),
      h("dt",null,"工具服务"),h("dd",null,installation.label),h("dt",null,"服务地址"),h("dd",null,h("code",null,installation.resource))):null,
    h("p",null,message),installation?h("div",{className:"runtime-gate-actions"},h(Button,{asChild:true},h("a",{href},label)),
      h(Button,{asChild:true,variant:"outline"},h("a",{href:installation.returnTo},"返回工具配置"))):h(Button,{asChild:true},h("a",{href},label)))}),{status,headers:{...PRIVATE,"Content-Type":"text/html; charset=utf-8",
    "Content-Security-Policy":"default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"}});
}
