import {Button} from "../components/button";
import {Gate} from "../gate";
import {Icon} from "../icon";
import {runtimeMemberHref} from "../../runtime-location";
import type {RuntimeOAuthReason} from "../../../runtime/mcp-logs";
import {larkToolIdentities,larkTools} from "../../../runtime/connectors/lark-doc/profile";

interface ConsentProps {
  readonly client_id:string;
  readonly client_name:string;
  readonly callbackOrigin:string;
  readonly label:string;
  readonly resource:string;
  readonly scope:string;
  readonly action:string;
  readonly email:string;
  /** Present for the Feishu Docs service, with the tools an administrator has enabled. */
  readonly feishu_installation?:string;
  readonly feishu_tools?:string[];
  readonly feishu_service_tag?:string;
  /** The client's registration lapsed; it is named after its callback host. */
  readonly reconnect?:number;
}

function FeishuTools({installation,tools}:{readonly installation:string;readonly tools:readonly string[]}) {
  return <div className="gate-tools">
    <p><a href={runtimeMemberHref(installation)} target="_blank" rel="noreferrer">连接或更新飞书账号授权</a></p>
    {tools.length?<details><summary>查看当前启用的工具（{tools.length} 项）</summary><ul>{larkTools.filter(tool=>tools.includes(tool.name)).map(tool=><li key={tool.name}>
      {tool.label}<span className="quiet">，{tool.highRisk?"高风险写入，":tool.writes?"写入，":""}{larkToolIdentities[tool.identity]}</span>
    </li>)}</ul></details>:<p className="note">管理员尚未启用任何飞书工具，现在不能允许。</p>}
  </div>;
}

/** Client metadata is untrusted text; React escaping is the only projection. */
export function RuntimeConsent({client_id,client_name,callbackOrigin,label,resource,scope,action,email,feishu_installation,feishu_tools,feishu_service_tag,reconnect}:ConsentProps) {
  return <Gate wide title={reconnect?`重新连接这个客户端到「${label}」？`:`允许这个客户端使用「${label}」？`} lead={feishu_installation?<>
      <p>它可以使用这项服务当前和以后开放的全部飞书工具，可能读取或写入。管理员调整工具后，在客户端刷新即可看到变更。</p>
      <p>Relay 优先使用你的飞书账号。标有「应用身份备用」的工具也可在成员令牌缺少权限时使用应用身份，访问应用获准的数据。</p>
    </>:<p>它会用组织共享的上游账号使用这项服务的全部工具，可能读取或修改共享资源。撤销授权只能阻止后续调用，不能撤回已完成的操作。</p>}>
    {feishu_installation?<FeishuTools installation={feishu_installation} tools={feishu_tools??[]}/>:null}
    {reconnect?<p className="note warn" data-runtime-reconnect="client"><Icon name="attention"/><span>Relay 已没有这个客户端的登记，通常是以前连接过、登记已过期的客户端。请确认你刚才是在这个客户端里选择了重新连接。</span></p>:null}
    <dl className="pairs">
      <dt>客户端</dt><dd><p className="name">{client_name}</p><p className="sub">{reconnect?"原来的名称已经无法核实，这里按回调来源命名。":"名称由客户端提供，Agency Relay 没有核实它的身份。"}</p></dd>
      <dt>客户端 ID</dt><dd className="mono">{client_id}</dd>
      <dt>回调来源</dt><dd><p className="mono">{callbackOrigin}</p><p className="sub">授权只会交给这个来源。</p></dd>
      <dt>服务地址</dt><dd className="mono">{resource}</dd>
      <dt>权限</dt><dd className="mono" data-consent-scope={feishu_installation?"feishu-documents":"all-tools"}>{scope}</dd>
      <dt>你的账号</dt><dd>{email}</dd>
    </dl>
    <p className="quiet">{reconnect?"以前的授权不会恢复，这次会建立新的授权。":""}授权最长保留 30 天，到期后在客户端重新连接。退出浏览器不会撤销它，要在设置的「工具」里撤销。每次调用仍会检查当前权限。</p>
    <form className="gate-actions decide" method="post" action={action}>
      {feishu_service_tag?<input type="hidden" name="feishu_service" value={feishu_service_tag}/>:null}
      <Button type="submit" name="decision" value="allow" disabled={feishu_tools?.length===0}>允许</Button>
      <Button type="submit" name="decision" value="deny" variant="outline">拒绝</Button>
    </form>
  </Gate>;
}

interface CurrentClientReview {
  client_id:string;
  client_name:string;
  label:string;
  resource:string;
  email:string;
}

const home=<div className="gate-actions"><Button asChild variant="outline"><a href="/">返回 Agency Relay</a></Button></div>;

export function RuntimeConsentFailure({status,retryPath,review,reason}:{readonly status:number;readonly retryPath?:string;readonly review?:CurrentClientReview;readonly reason?:RuntimeOAuthReason}) {
  if(retryPath&&review)return <Gate title="客户端授权已达上限" lead={<p>「{review.label}」已有 5 个客户端授权。到<a href={runtimeMemberHref()} target="_blank" rel="noreferrer">设置里的「工具」</a>撤销一个不用的客户端，再返回授权确认页。</p>}>
    <dl className="pairs">
      <dt>本次客户端</dt><dd><p className="name">{review.client_name}</p><p className="mono">{review.client_id}</p></dd>
      <dt>服务地址</dt><dd className="mono">{review.resource}</dd>
      <dt>你的账号</dt><dd>{review.email}</dd>
    </dl>
    <div className="gate-actions"><Button asChild><a href={retryPath}>返回授权确认</a></Button></div>
  </Gate>;
  // Restarting cannot help a client that names an address no service has, or a member without current access.
  if(reason==="resource_unknown")return <Gate title="本次授权未完成" data-error-code="runtime_address_unknown"
    lead={<p>客户端里填写的不是当前的服务地址。到<a href={runtimeMemberHref()}>设置里的「工具」</a>打开这项服务，复制当前地址，在客户端里替换后重新授权。</p>}>{home}</Gate>;
  if(reason==="authority_missing")return <Gate title="本次授权未完成" data-error-code="runtime_access_missing"
    lead={<p>你目前没有这个工具服务的使用权限。请联系组织管理员开通后，再回到客户端重新连接。</p>}>{home}</Gate>;
  return <Gate title="本次授权未完成"
    lead={<p>{status===503?"目前无法确认服务权限。":status===429?"当前的授权请求过多，请稍后再试。":status===403?"本次授权的身份或权限已变更。":"本次授权已过期或无效。"}请回到客户端重新开始授权。</p>}>{home}</Gate>;
}
