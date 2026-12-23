import {Button} from "../components/button";
import {runtimeMemberHref} from "./runtime";
import type {RuntimeOAuthReason} from "../../../runtime/mcp-logs";
import {larkToolIdentities,larkTools} from "../../../runtime/connectors/lark-doc/profile";

/** Client metadata is untrusted text; React escaping is the only projection. */
export function RuntimeConsent({client_id,client_name,callbackOrigin,label,resource,scope,action,email,feishu_installation,feishu_tools,feishu_service_tag,reconnect}:{readonly reconnect?:number;readonly client_id:string;readonly callbackOrigin:string;readonly client_name:string;readonly label:string;readonly resource:string;readonly scope:string;readonly action:string;readonly email:string;readonly feishu_installation?:string;readonly feishu_tools?:string[];readonly feishu_service_tag?:string}) {
  return <section className="gate runtime-consent">
    {reconnect?<>
      <h1>重新连接这个客户端到「{label}」？</h1>
      <p className="lede">{client_name} · <code>{client_id.slice(0,8)}</code></p>
      <section className="runtime-recovery" aria-labelledby="runtime-reconnect-title" data-runtime-reconnect="client">
        <p id="runtime-reconnect-title" className="runtime-recovery-title">Relay 已没有这个客户端的登记</p>
        <p>通常是以前连接过、登记已过期的客户端。它原来的名称已经无法核实，这里按回调来源命名：允许后，授权只会交给这个来源。请确认你刚才是在这个客户端里选择了重新连接。</p>
      </section>
    </>:<>
      <h1>允许这个客户端使用「{label}」？</h1>
      <p className="lede">{client_name} · <code>{client_id.slice(0,8)}</code></p>
      <p>注册名称由客户端提供，不代表 Agency Relay 已验证其身份。</p>
    </>}
    <dl className="runtime-authorization-facts"><dt>组织账号</dt><dd>{email}</dd>{reconnect?<><dt>客户端 ID</dt><dd><code>{client_id}</code></dd></>:null}<dt>回调来源</dt><dd><code>{callbackOrigin}</code></dd><dt>服务地址</dt><dd><code>{resource}</code></dd><dt>权限</dt><dd data-consent-scope={feishu_installation ? "feishu-documents" : "all-tools"}><code>{scope}</code>{feishu_installation?" · 使用此飞书文档服务":" · 使用此服务的全部工具"}</dd></dl>
    <h2>允许后的权限</h2>
    {feishu_installation?<><p>允许后，此客户端可使用这项服务当前和以后开放的飞书工具，可能读取或写入。管理员调整工具后，客户端刷新即可看到变更。</p><p>Relay 优先使用你的飞书账号。标有「应用身份备用」的工具也可在成员令牌缺少权限时使用应用身份，访问应用获准的数据。</p>
      <p><a href={runtimeMemberHref(feishu_installation)} target="_blank" rel="noreferrer">连接或更新飞书账号授权</a>。</p>
      {feishu_tools?.length?<details><summary>查看当前启用的工具（{feishu_tools.length} 项）</summary><ul>{larkTools.filter(tool=>feishu_tools.includes(tool.name)).map(tool=><li key={tool.name}>
        {tool.label}{tool.highRisk?" · 高风险写入":tool.writes?" · 写入":""} · {larkToolIdentities[tool.identity]}
      </li>)}</ul></details>:<p>管理员尚未启用任何飞书工具。</p>}</>
      :<p>客户端会使用组织共享的上游账号，工具可能读取或修改共享资源。撤销授权可以阻止后续调用，但不能撤回已完成的操作。</p>}
    <p>{reconnect?"以前的授权不会恢复，这次会建立新的授权。":""}授权最长保留 30 天，到期后在客户端重新连接即可。退出浏览器不会撤销客户端授权。每次调用仍会检查你的当前权限。</p>
    {reconnect?null:<details><summary>完整注册标识</summary><code>{client_id}</code></details>}
    <form className="member-form runtime-gate-actions" method="post" action={action}>
      {feishu_service_tag?<input type="hidden" name="feishu_service" value={feishu_service_tag}/>:null}
      <Button type="submit" name="decision" value="allow" disabled={feishu_tools?.length===0}>允许</Button>
      <Button type="submit" name="decision" value="deny" variant="outline">拒绝</Button>
    </form>
  </section>;
}

interface CurrentClientReview {
  client_id:string;
  client_name:string;
  label:string;
  resource:string;
  email:string;
}

export function RuntimeConsentFailure({status,retryPath,review,reason}:{readonly status:number;readonly retryPath?:string;readonly review?:CurrentClientReview;readonly reason?:RuntimeOAuthReason}) {
  if(retryPath&&review)return <section className="gate"><h1>客户端授权已达上限</h1>
    <p className="lede">「{review.label}」已有 5 个客户端授权。</p>
    <dl><dt>组织成员</dt><dd>{review.email}</dd><dt>本次客户端</dt><dd>{review.client_name} · <code>{review.client_id}</code></dd>
      <dt>服务地址</dt><dd><code>{review.resource}</code></dd></dl>
    <p>到<a href={runtimeMemberHref()} target="_blank" rel="noreferrer">设置 → 工具</a>撤销一个不用的客户端，再返回授权确认页。</p>
    <Button asChild variant="outline"><a href={retryPath}>返回授权确认</a></Button>
  </section>;
  // Restarting cannot help a client that names an address no service has, or a member without current access.
  if(reason==="resource_unknown")return <section className="gate" data-error-code="runtime_address_unknown"><h1>本次授权未完成</h1>
    <p className="lede">客户端里填写的不是当前的服务地址。</p>
    <p>到<a href={runtimeMemberHref()}>设置 → 工具</a>打开这项服务，复制当前地址，在客户端里替换后重新授权。</p>
    <Button asChild variant="outline"><a href="/">返回 Agency Relay</a></Button>
  </section>;
  if(reason==="authority_missing")return <section className="gate" data-error-code="runtime_access_missing"><h1>本次授权未完成</h1>
    <p className="lede">你目前没有这个工具服务的使用权限。</p>
    <p>请联系组织管理员开通后，再回到客户端重新连接。</p>
    <Button asChild variant="outline"><a href="/">返回 Agency Relay</a></Button>
  </section>;
  return <section className="gate"><h1>本次授权未完成</h1>
    <p className="lede">{status===503?"目前无法确认服务权限。":status===429?"当前的授权请求过多，请稍后再试。":status===403?"本次授权的身份或权限已变更。":"本次授权已过期或无效。"}</p>
    <p>请回到客户端重新开始授权。</p>
    <Button asChild variant="outline"><a href="/">返回 Agency Relay</a></Button>
  </section>;
}
