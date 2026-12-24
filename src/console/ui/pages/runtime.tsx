import {Fragment,type ReactNode} from "react";
import type {RuntimeMemberModel} from "../../../runtime/oauth";
import type {LarkPermissionNotice} from "../../../runtime/connectors/lark-doc/permissions";
import {larkPermissionMessage} from "../../../runtime/connectors/lark-doc/permissions";
import {formatNumber,formatOperatorInstant,formatRecentInstant,spaceMixed} from "../../format";
import {runtimeClientRevokeHref,runtimeMemberHref,type RuntimeMemberSection} from "../../runtime-location";
import {ActionMenu,ActionMenuItem} from "../components/action-menu";
import {Button} from "../components/button";
import {confirmationAttributes,ConfirmationFallback,ReturnField} from "../fields";
import {Icon} from "../icon";
import { Crumb } from "../crumb";
import { PageHead } from "../page-parts";
import {StateWord} from "../state-word";

type Tool=RuntimeMemberModel["installations"][number];
type Client=RuntimeMemberModel["consents"][number];
type Refusal=RuntimeMemberModel["rejections"][number];
type Transfer=RuntimeMemberModel["activity"][number];

const ready=(tool:Tool)=>tool.state==="enabled"&&tool.phase==="ready"&&tool.credential_ready;
/** Until an administrator configures its Feishu app, the service has nothing to log in to. */
const connectable=(tool:Tool)=>ready(tool)&&tool.personal_feishu!=="app_required";
/** A recent instant in a sentence: a member reads 今天 before a time alone. */
const recent=(value:string,now:Date)=>`${value.slice(0,10)===now.toISOString().slice(0,10)?"今天 ":""}${formatRecentInstant(value,now)}`;

function currentConsent(client:Client,tool:Tool) {
  return client.scope==="runtime.use"&&client.resource===tool.resource
    &&client.authority_revision===tool.authority_revision&&client.access_revision===tool.access_revision;
}
/** Why a recorded consent must be given again; rendered as `data-consent-warning`. */
function consentWarning(client:Client,tool:Tool):"address-changed"|"reauthorize"|null {
  if(client.resource!==tool.resource)return "address-changed";
  return currentConsent(client,tool)?null:"reauthorize";
}
/** A client that registers again replaces the authorization that was refused: its name stays, its registration does not. */
const replaced=(refusal:Refusal,tool:Tool,clients:readonly Client[])=>
  clients.some(client=>client.client_name===refusal.client_name&&client.created_at>=refusal.rejected_at&&currentConsent(client,tool));
const clientName=(refusal:Refusal)=>refusal.client_name??"名称未知的客户端";

/** One client of a tool as its page lists it: a recorded consent, or a refused client that has none left. */
interface ClientRow {
  readonly name:string;
  readonly client:Client|null;
  readonly refusal:Refusal|null;
  readonly warning:ReturnType<typeof consentWarning>;
}
function clientRows(model:RuntimeMemberModel,tool:Tool):ClientRow[] {
  const clients=model.consents.filter(client=>client.installation===tool.id);
  // A full service refuses one request, not the client's authorization.
  const refusals=model.rejections.filter(row=>row.installation===tool.id&&row.reason!=="capacity_reached"&&!replaced(row,tool,clients));
  return [
    ...clients.map(client=>({name:client.client_name,client,warning:consentWarning(client,tool),
      refusal:refusals.find(row=>row.client_id===client.client_id&&row.rejected_at>=client.created_at)??null})),
    // Without a grant the row exists only for its reconnect, which a stopped tool cannot take.
    ...(connectable(tool)?refusals:[]).filter(row=>!clients.some(client=>client.client_id===row.client_id)).map(refusal=>({name:clientName(refusal),client:null,refusal,warning:null})),
  ];
}
const mustReconnect=(row:ClientRow)=>row.warning!==null||row.refusal!==null;

/** Names once each, with a count where one name holds several registrations. */
function clientNames(names:readonly string[],limit=2):string {
  const counts=new Map<string,number>();
  for(const name of names)counts.set(name,(counts.get(name)??0)+1);
  const shown=[...counts].slice(0,limit).map(([name,count])=>count>1?`${name}（${count} 个）`:name).join("、");
  return spaceMixed(counts.size>limit?`${shown}等 ${names.length} 个`:shown);
}

const reconnectNames=(names:readonly string[])=>spaceMixed(`${clientNames(names)}要重新授权`);

/** The Feishu permission notices that still hold. A member's own missing scope is asked for only while they
 * can grant it, and until they have. */
function openNotices(tool:Tool,transfer:Transfer|undefined):readonly LarkPermissionNotice[] {
  if(tool.state==="retired")return [];
  return (transfer?.feishu_permissions??[]).filter(notice=>{
    if(notice.kind!=="member_scope")return true;
    if(!connectable(tool)||tool.personal_feishu!=="connected")return false;
    if(!notice.scopes.length||!tool.feishu_scopes)return true;
    const granted=notice.scopes.filter(scope=>tool.feishu_scopes!.includes(scope));
    return !(notice.anyOf?granted.length:granted.length===notice.scopes.length);
  });
}
const updatesFeishu=(notices:readonly LarkPermissionNotice[])=>notices.some(notice=>notice.kind==="member_scope");

interface ToolEntry {
  /** Rendered as `data-tool-state`; with `stale`, the grants to give again, as `data-stale-grants`. */
  readonly state:string;
  readonly stale:number;
  /** Names of the clients that can call the tool, and of all it is authorized for. */
  readonly usable:string;
  readonly authorized:string;
  readonly needs:ReactNode;
  readonly quiet:boolean;
  readonly step:string|null;
}
/** What a tool holds for the member and what it still needs. */
function toolEntry(model:RuntimeMemberModel,tool:Tool):ToolEntry {
  const rows=clientRows(model,tool);
  const clients=rows.filter(row=>row.client);
  const names={authorized:clientNames(clients.map(row=>row.name)),usable:clientNames(clients.filter(row=>!mustReconnect(row)).map(row=>row.name))};
  const stopped=(state:string,needs:string)=>({...names,state,stale:0,needs,quiet:state==="retired",step:null});
  if(tool.state==="retired")return stopped("retired","已退役");
  if(tool.state==="disabled")return stopped("disabled","管理员已停用");
  if(!ready(tool))return stopped("unavailable","暂时不可用，请联系管理员");
  if(tool.personal_feishu==="app_required")return stopped("feishu-app-required","等管理员配置飞书应用");
  if(tool.personal_feishu==="required")return {...names,state:"feishu-required",stale:0,needs:clients.length?"还没有连接飞书账号":null,quiet:false,step:"连接飞书账号"};
  const stale=clients.filter(row=>row.warning).length;
  const again=rows.filter(mustReconnect).map(row=>row.name);
  const update=updatesFeishu(openNotices(tool,model.activity.find(row=>row.installation===tool.id)));
  const state=stale?"stale-grants":tool.personal_feishu==="connected"?"feishu-connected":clients.length?"granted":"no-clients";
  return {...names,state,stale,quiet:false,
    needs:[again.length?reconnectNames(again):null,update?"要更新飞书授权":null].filter(Boolean).join("，")||null,
    step:clients.length||again.length?null:"接入客户端"};
}
const sameName=(model:RuntimeMemberModel,tool:Tool)=>model.installations.some(other=>other.id!==tool.id&&other.label===tool.label);
const Needs=({entry}:{readonly entry:ToolEntry})=>entry.needs?<StateWord tone={entry.quiet?"no":"warn"} label={entry.needs}/>:null;

/** The member's tools on their home: who can call each, and what a tool still needs. Each is one link to its page. */
export function RuntimeServiceRows({model}:{readonly model:RuntimeMemberModel}) {
  return <ul className="rows" aria-label="我的工具">{model.installations.map(tool=>{
    const entry=toolEntry(model,tool),href=runtimeMemberHref(tool.id);
    return <li key={tool.id} data-tool-state={entry.state} data-stale-grants={entry.stale||undefined}>
      <div className="grow">
        <p><a className={entry.quiet?"name quiet":"name"} href={href}>{tool.label}</a>{sameName(model,tool)?<> <span className="sub mono">{tool.id}</span></>:null}</p>
        {entry.needs?<p><Needs entry={entry}/></p>:null}
        {entry.usable?<p className="sub">已授权 {entry.usable}</p>:entry.step&&!entry.authorized?<p className="sub">{entry.state==="feishu-required"?"还没有连接飞书账号":"还没有接入客户端"}</p>:null}
      </div>
    </li>;
  })}</ul>;
}

/** The member's tools: whose account each uses, the clients allowed to call it, and what needs the member. */
function ToolList({model,memberEmail}:{readonly model:RuntimeMemberModel;readonly memberEmail:string}) {
  const rows=model.installations.map(tool=>({tool,entry:toolEntry(model,tool)}));
  const attention=rows.some(({entry})=>entry.needs);
  const lost=model.consents.filter(client=>!model.installations.some(tool=>tool.id===client.installation));
  return <>
    <section className="sheet" aria-label="我的工具">{!rows.length?<div className="sheet-body"><p data-empty="runtime-tools">目前没有获准使用的工具服务。请联系管理员；重复登录不会增加权限。</p></div>
      :<table className="ledger my-tools" data-attention={attention?"":undefined}>
        <thead><tr><th scope="col">工具</th><th scope="col">使用的账号</th><th scope="col">已授权的客户端</th>{attention?<th scope="col">需要处理</th>:null}</tr></thead>
        <tbody>{rows.map(({tool,entry})=><tr key={tool.id} data-tool-state={entry.state} data-stale-grants={entry.stale||undefined}>
          <th scope="row"><a className={entry.quiet?"name quiet":"name"} href={runtimeMemberHref(tool.id)}>{tool.label}</a>{sameName(model,tool)?<p className="sub mono">{tool.id}</p>:null}</th>
          <td data-label="使用的账号" data-phone="wide">{tool.personal_feishu?"你的飞书账号":"团队共享账号"}</td>
          <td data-label={entry.authorized?"已授权的客户端":undefined} data-phone="wide">{entry.authorized||(entry.step
            ?<a className="link" href={runtimeMemberHref(tool.id)} aria-label={`${entry.step}：${tool.label}`}>{entry.step}</a>:null)}</td>
          {attention?<td data-phone="wide">{entry.needs?<Needs entry={entry}/>:null}</td>:null}
        </tr>)}</tbody>
      </table>}</section>
    {lost.length?<LostClients clients={lost} memberEmail={memberEmail}/>:null}
  </>;
}

const shortId=(client:Client)=>client.client_id.slice(0,8);
/** The part of a registration that tells it from another of the same name; null when the name does. */
function clientIdentifier(client:Client,clients:readonly Client[]):string|null {
  const others=clients.filter(item=>item!==client&&item.client_name===client.client_name);
  return !others.length?null:others.some(item=>item.client_id.startsWith(shortId(client)))?client.client_id:shortId(client);
}
function RevokeClient({client,identifier,installation,memberEmail}:{readonly client:Client;readonly identifier:string|null;readonly installation?:string;readonly memberEmail:string}) {
  const primary=`撤销 ${client.client_name}（${identifier??shortId(client)}）的客户端授权？`;
  const details=`成员 ${memberEmail}。注册标识 ${client.client_id}。服务 ${client.resource}。此客户端的后续请求将被拒绝。其他客户端的授权不变。`;
  return <form method="post" action={runtimeClientRevokeHref(client.id)} {...confirmationAttributes({primary,details})}>
    <ReturnField href={runtimeMemberHref(installation)}/><input type="hidden" name="installation" value={client.installation}/><input type="hidden" name="confirm" value="1"/>
    <ConfirmationFallback message={primary} details={details}/>
    <button className="link" type="submit" data-variant="danger" aria-label={`撤销授权 ${client.client_name}${identifier?` ${identifier}`:""}`}>撤销授权</button>
  </form>;
}
const ClientName=({name,identifier}:{readonly name:string;readonly identifier:string|null})=>
  <><span className="name">{name}</span>{identifier?<p className="sub mono">{identifier}</p>:null}</>;
const Expiry=({client}:{readonly client:Client})=><time className="nowrap" dateTime={client.expires_at} title={formatOperatorInstant(client.expires_at,"second")}>{client.expires_at.slice(0,10)}</time>;

/** Grants for tools the member may no longer use. This is the only place left to end them. */
function LostClients({clients,memberEmail}:{readonly clients:readonly Client[];readonly memberEmail:string}) {
  return <section className="sheet" aria-labelledby="lost-clients">
    <div className="sheet-head"><h2 id="lost-clients">不能再使用的授权</h2></div>
    <table className="ledger lost-clients">
      <thead><tr><th scope="col">客户端</th><th scope="col">服务地址</th><th scope="col">到期（UTC）</th><th scope="col" aria-label="操作"/></tr></thead>
      <tbody>{clients.map(client=>{const identifier=clientIdentifier(client,clients);return <tr key={client.id} data-client-consent={client.client_id} data-consent-warning="access-revoked">
        <th scope="row"><ClientName name={client.client_name} identifier={identifier}/></th>
        <td data-label="服务地址" data-phone="wide"><span className="mono">{client.resource}</span></td>
        <td data-label="到期（UTC）" data-phone="wide"><Expiry client={client}/></td>
        <td className="act" data-phone="top"><RevokeClient client={client} identifier={identifier} memberEmail={memberEmail}/></td>
      </tr>;})}</tbody>
    </table>
    <p className="sheet-foot">你已没有这些工具的使用资格，客户端的请求会被拒绝。</p>
  </section>;
}

/** What a refusal without a usable grant means, in one clause. */
const REFUSAL_CAUSE={family_ended:"授权已满 30 天到期",authority_changed:"使用资格或服务配置已变更",authority_missing:"当时没有这个工具的使用资格"} as const;
function ReconnectCell({row,feishu,now}:{readonly row:ClientRow;readonly feishu:boolean;readonly now:Date}) {
  const reason=row.refusal?.reason==="capacity_reached"?undefined:row.refusal?.reason;
  const cause=row.warning==="address-changed"?"服务地址已更改":reason?REFUSAL_CAUSE[reason]:REFUSAL_CAUSE.authority_changed;
  const place=row.client||row.refusal?.client_name?`在 ${row.name} 里`:"在原来的客户端里";
  return <div data-consent-warning={row.warning??undefined} data-runtime-reconnect={reason}>
    <p><StateWord tone="warn" label="要重新授权"/></p>
    <p>{feishu?"先连接飞书账号，再":""}{row.warning==="address-changed"?`${place}换成新的服务地址，然后重新授权。`:`${place}重新连接，不用删除后重新添加。`}</p>
    <p className="sub">{cause}{row.refusal?<>，<time dateTime={row.refusal.rejected_at}>{recent(row.refusal.rejected_at,now)}</time> 的请求被拒</>:null}。</p>
  </div>;
}

/** Every client that may call the tool in the member's name, with the way to end each. */
function ClientLedger({rows,tool,memberEmail,now}:{readonly rows:readonly ClientRow[];readonly tool:Tool;readonly memberEmail:string;readonly now:Date}) {
  const clients=rows.flatMap(row=>row.client??[]);
  const attention=connectable(tool)&&rows.some(mustReconnect);
  // Two grants of one name in the same minute need their seconds.
  const precision=(client:Client)=>clients.some(item=>item!==client&&item.client_name===client.client_name&&item.created_at.slice(0,16)===client.created_at.slice(0,16))?"second" as const:"minute" as const;
  return <section className="sheet" aria-label="已授权的客户端">
    <table className="ledger tool-clients" data-attention={attention?"":undefined}>
      <thead><tr><th scope="col">已授权的客户端</th>{attention?<th scope="col">需要处理</th>:null}<th scope="col">授权时间（UTC）</th><th scope="col">到期（UTC）</th><th scope="col" aria-label="操作"/></tr></thead>
      <tbody>{rows.map(row=>{
        const {client}=row,identifier=client?clientIdentifier(client,clients):null;
        return <tr key={client?.id??`refused-${row.refusal!.client_id}`} data-client-consent={client?.client_id} data-client-refused={client?undefined:row.refusal!.client_id}>
          <th scope="row"><ClientName name={row.name} identifier={identifier}/></th>
          {attention?<td data-phone="lead">{mustReconnect(row)?<ReconnectCell row={row} feishu={tool.personal_feishu==="required"} now={now}/>:null}</td>:null}
          <td data-label="授权时间（UTC）" data-phone="wide">{client?<time dateTime={client.created_at}>{formatOperatorInstant(client.created_at,precision(client)).replace(" UTC","").split(" ").map((part,index)=><Fragment key={part}>{index?" ":null}<span className="nowrap">{part}</span></Fragment>)}</time>:null}</td>
          <td data-label="到期（UTC）" data-phone="wide">{client?<Expiry client={client}/>:null}</td>
          <td className="act" data-phone="top">{client?<RevokeClient client={client} identifier={identifier} installation={tool.id} memberEmail={memberEmail}/>:null}</td>
        </tr>;
      })}</tbody>
    </table>
    <p className="sheet-foot">{!connectable(tool)?"":tool.personal_feishu?"管理员调整工具后，在客户端刷新工具列表。":SHARED_ACCOUNT}授权到期后不会自动续期，退出浏览器也不会撤销授权。</p>
  </section>;
}
const SHARED_ACCOUNT="客户端可能读取或修改团队的共享资源，没有只读模式，也不按成员隔离。";

const Fact=({label,children}:{readonly label:string;readonly children:ReactNode})=><div><dt>{label}</dt><dd>{children}</dd></div>;
const REFUSED_REQUEST={...REFUSAL_CAUSE,
  capacity_reached:"同时进行的请求超过上限：每位成员在这个工具上最多 4 个，整个服务最多 16 个。等正在进行的请求结束后再试，不需要重新连接。"} as const;
const TERMINAL={completed:"传输正常结束，不代表工具任务已经完成",cancelled:"传输已取消，不代表工具任务已经撤销",error:"传输没有正常结束"} as const;
function transferGuidance(transfer:Transfer,tool:Tool,noticed:boolean):string|null {
  if(transfer.feishu_permissions?.length)return noticed?null:"这次请求遇到了飞书权限问题。";
  if(!transfer.error||tool.state==="retired")return null;
  if(transfer.error==="lark_user_authorization_required")return "请连接飞书账号，并检查这个工具所需的权限。";
  if(transfer.error==="upstream_credential_unavailable")return "上游凭据不可用，请联系管理员，不用反复登录。";
  return "先查看当前授权和服务状态。Relay 不会自动重试工具操作。";
}
/** The latest request of any of the member's clients; a refusal after it stands above it. */
function LatestRequest({tool,transfer,refusal,clients,noticed,now}:{readonly tool:Tool;readonly transfer:Transfer|undefined;readonly refusal:Refusal|undefined;readonly clients:readonly Client[];readonly noticed:boolean;readonly now:Date}) {
  const from=clients.find(client=>client.id===transfer?.client_authorization_id);
  const guidance=transfer?transferGuidance(transfer,tool,noticed):null;
  const stale=transfer&&transfer.authority_revision!==tool.authority_revision;
  return <section className="sheet" aria-labelledby="latest-request">
    <div className="sheet-head"><h2 id="latest-request">最近一次请求</h2></div>
    {refusal?<dl className="sheet-body facts request-facts" data-runtime-rejection={refusal.reason}>
      <Fact label="时间"><time dateTime={refusal.rejected_at}>{recent(refusal.rejected_at,now)}</time></Fact>
      <Fact label="客户端">{clientName(refusal)}</Fact>
      <Fact label="结果"><StateWord tone="warn" label="Relay 已拒绝，没有发往上游"/><p className="sub">{REFUSED_REQUEST[refusal.reason]}</p></Fact>
    </dl>:null}
    {refusal&&transfer?<h3 className="group-row">上一次传输</h3>:null}
    {transfer?<dl className="sheet-body facts request-facts" data-upstream-status={transfer.attempted?transfer.upstream_status??"unrecorded":"not-sent"} data-transfer-terminal={transfer.terminal} data-stale-authority={stale?"":undefined}>
      <Fact label="时间"><time dateTime={transfer.finished_at}>{recent(transfer.finished_at,now)}</time></Fact>
      {from?<Fact label="客户端">{from.client_name}</Fact>:null}
      <Fact label="结果">{!transfer.attempted?"没有发往上游":transfer.upstream_status===null?"没有收到上游状态":`上游 HTTP ${transfer.upstream_status}`}
        <p className="sub">{TERMINAL[transfer.terminal]}{stale?"。这是权限变更之前的记录":""}</p>{guidance?<p className="sub" role="status">{guidance}</p>:null}</Fact>
      <Fact label="时长">{formatNumber(transfer.duration_ms)} ms</Fact>
      <Fact label="请求与响应">{formatNumber(transfer.request_bytes_observed)} / {formatNumber(transfer.response_bytes_observed)} bytes</Fact>
    </dl>:refusal?null:<div className="sheet-body"><p className="quiet" data-empty="latest-request">还没有请求记录。</p></div>}
  </section>;
}

function Snippet({text,label}:{readonly text:string;readonly label:string}) {
  return <div className="copyable" data-runtime-snippet=""><pre className="code" tabIndex={0}><code>{text}</code></pre>
    <Button type="button" variant="ghost" size="icon" data-runtime-copy="" aria-label={label} hidden><Icon name="copy"/></Button><span role="status" className="sub"/></div>;
}
const feishuAction=(tool:Tool,action:"connect"|"disconnect")=>`/runtime/feishu-user/${encodeURIComponent(tool.id)}/${action}`;

/** What a member does before a client can call the tool, in order; `titled` when the page's own heading names it. */
function SetupSteps({tool,memberEmail,titled=false}:{readonly tool:Tool;readonly memberEmail:string;readonly titled?:boolean}) {
  const feishu=tool.personal_feishu==="required";
  return <section className="sheet" aria-label="接入步骤">
    {feishu?<FeishuStep tool={tool} memberEmail={memberEmail}/>:null}
    {titled&&!feishu?null:<div className="sheet-head"><h2>{feishu?"再接入客户端":"接入客户端"}</h2></div>}
    <div className="sheet-body"><div className="setup-clients">
      <div><h3 className="name">支持远程 MCP 的客户端</h3>
        <p>添加这个地址并登录。已添加过的，核对地址后重新连接。</p>
        <Snippet label="复制服务地址" text={tool.resource}/></div>
      <div><h3 className="name">Codex</h3>
        <p>合并到 <span className="mono">~/.codex/config.toml</span> 或受信任项目的 <span className="mono">.codex/config.toml</span>，保留已有配置。</p>
        <Snippet label="复制 Codex 配置" text={`[mcp_servers.${tool.id}]\nurl = ${JSON.stringify(tool.resource)}\n`}/>
        <p>然后在终端运行，在授权页核对客户端、服务和权限。</p>
        <Snippet label="复制登录命令" text={`codex mcp login ${tool.id}`}/></div>
    </div></div>
    <p className="sheet-foot">登录凭据由客户端保存在本地，请勿提交或共享。{tool.personal_feishu?"":SHARED_ACCOUNT}</p>
  </section>;
}
function FeishuStep({tool,memberEmail}:{readonly tool:Tool;readonly memberEmail:string}) {
  return <><div className="sheet-head"><h2>先连接你的飞书账号</h2></div>
    <div className="sheet-body" data-feishu-connect=""><p>请选择与 {memberEmail} 匹配的飞书账号，工具会优先以你的身份运行。</p>
      <form method="post" action={feishuAction(tool,"connect")}><Button type="submit">连接飞书账号</Button></form></div></>;
}

function FeishuMenu({tool,memberEmail,updating}:{readonly tool:Tool;readonly memberEmail:string;readonly updating:boolean}) {
  const disconnect={primary:`断开「${tool.label}」里的飞书账号 ${memberEmail}？`,
    details:"需要以你的飞书身份调用的工具会停止工作。客户端授权保留，重新连接飞书账号后即可恢复。"};
  return <ActionMenu id="feishu-account" name="飞书账号">
    {updating?null:<form method="post" action={feishuAction(tool,"connect")}><ActionMenuItem icon="refresh">更新飞书授权</ActionMenuItem></form>}
    <form method="post" action={feishuAction(tool,"disconnect")} {...confirmationAttributes(disconnect)}>
      <ConfirmationFallback message={disconnect.primary} details={disconnect.details}/><ActionMenuItem icon="disconnect" danger>断开飞书账号</ActionMenuItem></form>
  </ActionMenu>;
}

/** Why the tool cannot be called, when no member can change that. */
function stoppedNote(tool:Tool):string|null {
  if(tool.state==="retired")return "这个工具已永久退役，客户端不能再调用。";
  if(tool.state==="disabled")return "管理员已停用这个工具，客户端的请求会被拒绝。重新授权不能恢复，请联系管理员。";
  if(!ready(tool))return "这个工具暂时不可用，正在等管理员处理。重新授权不能恢复。";
  return tool.personal_feishu==="app_required"?"管理员还没有配置好飞书应用，现在不能连接飞书账号，也不能接入客户端。请联系管理员。":null;
}
function PermissionNotice({notice,at,now}:{readonly notice:LarkPermissionNotice;readonly at:string;readonly now:Date}) {
  const time=<><time dateTime={at}>{recent(at,now)}</time>，</>;
  return <li className="note warn" data-feishu-resolution={notice.kind}><Icon name="attention"/><p>{notice.kind==="member_scope"
    ?<>{time}工具「{notice.tool}」{notice.scopes.length?<>{notice.anyOf?"需要以下任一飞书权限":"缺少飞书权限"} <span className="mono">{notice.scopes.join("、")}</span></>:"缺少飞书接口权限"}，请更新飞书授权。飞书提示应用未开通权限时，请联系管理员。</>
    :<>{time}{larkPermissionMessage(notice)}{notice.kind==="app_scope"?<> <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">打开飞书开放平台</a></>:null}</>}</p></li>;
}

function identity(tool:Tool,memberEmail:string):string|null {
  const account=!tool.personal_feishu?"团队共享账号":tool.personal_feishu==="connected"?`你的飞书账号 ${memberEmail}`:null;
  const expires=tool.access_expires_at?`使用资格 ${formatOperatorInstant(tool.access_expires_at)} 到期`:null;
  return [account,expires].filter(Boolean).join("，")||null;
}

export function RuntimeMemberPage({model,selectedId,section,memberEmail,now}:{readonly model:RuntimeMemberModel;readonly selectedId:string|null;readonly section:RuntimeMemberSection|null;readonly memberEmail:string;readonly now:Date}) {
  if(!selectedId)return <ToolList model={model} memberEmail={memberEmail}/>;
  const root={label:"工具",href:runtimeMemberHref()};
  const tool=model.installations.find(row=>row.id===selectedId);
  if(!tool)return <div className="tool-page"><Crumb steps={[root]}/><PageHead title="没有这个工具服务"/>
    <section className="sheet" role="alert"><div className="sheet-body"><p>该服务不存在或你目前无使用权限。</p><p><a className="link" href={runtimeMemberHref()}>查看工具</a></p></div></section></div>;
  const rows=clientRows(model,tool),clients=rows.flatMap(row=>row.client??[]);
  const open=connectable(tool);
  if(open&&section==="setup"&&rows.length)return <><Crumb steps={[root,{label:tool.label,href:runtimeMemberHref(tool.id)}]}/>
    <PageHead title="接入客户端" identity={identity(tool,memberEmail)}/><SetupSteps tool={tool} memberEmail={memberEmail} titled/></>;
  const transfer=model.activity.find(row=>row.installation===tool.id);
  const refusal=model.rejections.find(row=>row.installation===tool.id&&(!transfer||row.rejected_at>=transfer.finished_at)&&!replaced(row,tool,clients));
  const notices=openNotices(tool,transfer),updating=updatesFeishu(notices);
  const connected=open&&tool.personal_feishu==="connected";
  const stopped=stoppedNote(tool);
  return <div className="tool-page" id="runtime-detail">
    <Crumb steps={[root]}/>
    <PageHead title={tool.label} identity={identity(tool,memberEmail)} actions={open&&rows.length||connected?<>
      {open&&rows.length?<Button asChild variant={updating||tool.personal_feishu==="required"?"outline":"default"}><a href={runtimeMemberHref(tool.id,"setup")}>接入客户端</a></Button>:null}
      {updating?<form method="post" action={feishuAction(tool,"connect")}><Button type="submit">更新飞书授权</Button></form>:null}
      {connected?<FeishuMenu tool={tool} memberEmail={memberEmail} updating={updating}/>:null}
    </>:null}/>
    {stopped?<p className={tool.state==="retired"?"note":"note warn"} role="status" data-tool-stopped={tool.state==="enabled"?"unavailable":tool.state}>{tool.state==="retired"?null:<Icon name="attention"/>}<span>{stopped}</span></p>:null}
    {transfer&&notices.length?<ul className="tool-notices" aria-label="飞书权限提示">{notices.map(notice=><PermissionNotice key={`${notice.tool}:${notice.kind}:${notice.identity??""}`} notice={notice} at={transfer.finished_at} now={now}/>)}</ul>:null}
    {open&&rows.length&&tool.personal_feishu==="required"?<section className="sheet" aria-label="连接飞书账号"><FeishuStep tool={tool} memberEmail={memberEmail}/></section>:null}
    {rows.length?<ClientLedger rows={rows} tool={tool} memberEmail={memberEmail} now={now}/>:open?<SetupSteps tool={tool} memberEmail={memberEmail}/>:null}
    {rows.length||transfer||refusal?<LatestRequest tool={tool} transfer={transfer} refusal={refusal} clients={clients} noticed={notices.length>0} now={now}/>:null}
    {tool.state==="retired"?<section className="sheet" aria-labelledby="former-setup"><div className="sheet-head"><h2 id="former-setup">原有 Codex 配置</h2></div>
      <div className="sheet-body"><p>如果配置过这个工具，可以从 Codex 配置文件中移除 <code className="mono">[mcp_servers.{tool.id}]</code> 条目。原来的服务地址是 <span className="mono">{tool.resource}</span>。</p></div></section>:null}
  </div>;
}
