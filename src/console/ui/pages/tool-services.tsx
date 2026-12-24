import type {ReactNode} from "react";
import {larkHostedTools,larkToolGroups,larkToolsByName} from "../../../runtime/connectors/lark-doc/profile";
import type {ToolListModel,ToolObjectModel} from "../../dashboard-data";
import {feishuToolChanges} from "../../feishu-tool-changes";
import {formatNumber,formatOperatorInstant} from "../../format";
import type {RuntimeAdminModel} from "../../runtime-data";
import {TOOL_NEXT_STEP,type RuntimeSection} from "../../runtime-location";
import {TaskLink} from "../chrome";
import {ActionMenu,ActionMenuItem} from "../components/action-menu";
import {Button} from "../components/button";
import {FeishuChangeSummary,NativeFeishuToolTree,type FeishuGroup} from "../feishu-tool-tree";
import {confirmationAttributes,ConfirmationFallback,Field,ReturnField,type Confirmation} from "../fields";
import {adminHref,runtimeAdminHref} from "../href";
import {Icon,type IconName} from "../icon";
import {TaskEditorIsland} from "../islands";
import { Crumb } from "../crumb";
import { Gate } from "../gate";
import { PageHead } from "../page-parts";
import {PageTabs} from "../page-tabs";
import {StateWord,type Tone} from "../state-word";
import {ObjectTimeline} from "../object-timeline";

type Installation=RuntimeAdminModel["installations"][number];
type ToolTask="tool-rename"|"tool-path"|"tool-credential";
const taskHref=(installation:Installation,task:ToolTask)=>adminHref("runtime",{installation:installation.id,task});

const isFeishu=(installation:Installation)=>installation.profile==="lark.doc";
/** What a change of the service's authority also ends: every member's own Feishu connection. */
const feishuReconnect=(installation:Installation)=>isFeishu(installation)?"成员需要重新连接飞书账号。":"";
const editable=(installation:Installation)=>installation.phase==="ready"&&installation.state!=="unconfigured"&&installation.state!=="retired";

/** One change to a service: where its form posts, what it carries and what it asks first. */
function toolCommand(installation:Installation,action:string,message:string,details="") {
  const configuring=action==="configure";
  const confirmation:Confirmation={primary:`${installation.label}：${message}`,
    // The path field names the address a new configuration gets, not the suggested one.
    details:`${configuring?"":`${installation.resource}。`}${details}`};
  const operation:Record<string,string>=configuring?{}:{expectedRevision:String(installation.revision),
    operationId:action==="recover"?installation.operation_id??"":crypto.randomUUID()};
  const hidden:Record<string,string>={return:runtimeAdminHref(installation.id,action==="tools"?"tools":undefined),action,confirm:"1",...operation};
  return {confirmation,hidden,url:`/admin/ui/runtime-installations/${encodeURIComponent(installation.id)}`};
}
type ToolCommand=ReturnType<typeof toolCommand>;

function ToolForm({command,className,draft,path=false,children}:{readonly command:ToolCommand;readonly className?:string;readonly draft?:"runtime-path"|"runtime-tools";readonly path?:boolean;readonly children:ReactNode}) {
  return <form className={className} method="post" action={command.url} autoComplete={draft?"off":undefined} data-dashboard-draft={draft}
    data-reconcile-label={draft==="runtime-tools"?"查看当前配置":undefined} data-confirm-path={path?"":undefined} {...confirmationAttributes(command.confirmation)}>
    {Object.entries(command.hidden).map(([name,value])=><input key={name} type="hidden" name={name} value={value}/>)}
    {children}
  </form>;
}
const Prompt=({command}:{readonly command:ToolCommand})=><ConfirmationFallback message={command.confirmation.primary} details={command.confirmation.details}/>;
function MenuAction({command,icon,danger,children}:{readonly command:ToolCommand;readonly icon:IconName;readonly danger?:boolean;readonly children:ReactNode}) {
  return <ToolForm command={command}><Prompt command={command}/><ActionMenuItem icon={icon} danger={danger}>{children}</ActionMenuItem></ToolForm>;
}
function HeadAction({command,children}:{readonly command:ToolCommand;readonly children:ReactNode}) {
  return <ToolForm command={command} className="toolbar"><Prompt command={command}/><Button type="submit">{children}</Button></ToolForm>;
}

interface ToolState {readonly tone:Tone;readonly label:string;readonly consequence?:string;readonly step?:string}
/** A tool service in its list: what holds, what that means and the step that resolves it. */
function toolState(row:Installation):ToolState {
  if(row.phase==="writing")return {tone:"warn",label:"凭据写入未确认",consequence:"目前无法调用。不要重新提交凭据。",step:TOOL_NEXT_STEP.write_unconfirmed};
  if(row.phase!=="ready")return {tone:"warn",label:"凭据清理未完成",consequence:"目前无法调用",step:TOOL_NEXT_STEP.cleanup_incomplete};
  if(row.state==="unconfigured")return {tone:"warn",label:"尚未配置",consequence:"配置后还要绑定凭据、启用服务、授予成员资格",step:TOOL_NEXT_STEP.unconfigured};
  if(row.state==="retired")return {tone:"no",label:"已退役"};
  if(!row.credential_ready)return row.state==="enabled"
    ?{tone:"warn",label:"没有可用的凭据",consequence:"目前无法调用",step:TOOL_NEXT_STEP.credential_not_ready}
    :{tone:"warn",label:"还没有上游凭据",consequence:"先绑定上游凭据，再启用服务",step:TOOL_NEXT_STEP.credential_not_ready};
  if(row.state==="disabled")return {tone:"no",label:"已停用"};
  return {tone:"ok",label:"可用"};
}

/** Every declared service in one ledger; a service opens as its own page. */
function ServiceList({installations,delegated}:{readonly installations:readonly Installation[];readonly delegated:ToolListModel["delegated"]}) {
  if(!installations.length)return <>
    <PageHead title="还没有工具服务"/>
    <section className="sheet" aria-label="启用工具服务"><div className="sheet-body">
      <p>工具服务不在控制台里添加。在部署中把 <code className="mono">RUNTIME_MCP_ORIGIN</code> 设为工具服务的 HTTPS 地址后，Google Stitch 和飞书文档会出现在这里。地址不带路径，也不能用控制台的域名。</p>
      <p className="quiet">每个服务还要配置访问地址、绑定上游凭据并启用，获准成员才能使用。</p>
    </div></section>
  </>;
  const rows=installations.map(row=>({row,state:toolState(row)}));
  const first=rows.find(({state})=>state.step)?.row.id;
  return <>
    <PageHead title="工具服务"/>
    {delegated===null?<p className="note warn" role="status"><Icon name="attention"/>获准成员的人数暂时无法读取。</p>:null}
    <section className="sheet" aria-label="工具服务">
      <table className="ledger tool-services" data-steps={first?"":undefined}>
        <thead><tr><th scope="col">服务</th><th scope="col">状态</th><th scope="col">上游账号</th><th scope="col" className="num">获准成员</th>{first?<th scope="col" aria-label="操作"/>:null}</tr></thead>
        <tbody>{rows.map(({row,state})=>{
          const configured=row.state!=="unconfigured",stopped=row.state==="retired"||state.label==="已停用";
          const count=delegated?.[row.id]??0;
          return <tr key={row.id} data-runtime-installation={row.id}>
            <th scope="row"><TaskLink className={stopped?"name quiet":"name"} href={runtimeAdminHref(row.id)}>{row.label}</TaskLink>
              {configured&&row.feishu_tools?<p className="sub">已启用 {formatNumber(row.feishu_tools.length)} 个工具</p>:null}</th>
            <td data-phone="lead"><StateWord tone={state.tone} label={state.label}/>{state.consequence?<p className="sub">{state.consequence}</p>:null}</td>
            <td data-label="上游账号" data-phone="lead">{isFeishu(row)?"成员各自的飞书账号":<>团队共享<p className="sub">资源不按成员隔离</p></>}</td>
            <td className="num" data-label="获准成员" data-tool-delegated={delegated?count:"unavailable"}>{!configured||!delegated?null:count?formatNumber(count):<span className="quiet">没有</span>}</td>
            {first?<td className="act">{state.step?<Button asChild variant={row.id===first?"default":"outline"}><TaskLink href={runtimeAdminHref(row.id)} aria-label={`${state.step}：${row.label}`}>{state.step}</TaskLink></Button>:null}</td>:null}
          </tr>;
        })}</tbody>
      </table>
    </section>
  </>;
}

/** What stops the service, in one line under its name. */
function ServiceNote({selected,section}:{readonly selected:Installation;readonly section:RuntimeSection}) {
  if(selected.phase!=="ready")return <div className="note warn" data-runtime-recovery={selected.phase}><Icon name="attention"/>
    <p role="alert">{selected.phase==="writing"?"凭据写入结果未确认，当前无法调用。不要重新提交凭据。":"权限变更已记录，旧凭据清理未完成，当前无法调用。"}</p></div>;
  if(selected.state==="retired")return <p className="note" role="status" data-runtime-blocker="retired">已退役，不能再启用，路径仍保留。</p>;
  if(selected.state==="unconfigured"||selected.credential_ready)return null;
  return <div className="note warn"><Icon name="attention"/><p role="status">{selected.state==="enabled"?"没有可用的上游凭据，当前无法调用。":"先绑定上游凭据，再启用服务。"}{section==="settings"?null:<> <TaskLink href={runtimeAdminHref(selected.id)}>{TOOL_NEXT_STEP.credential_not_ready}</TaskLink></>}</p></div>;
}

/** The one thing to do now: finish an unconfirmed credential change, or put a stopped service back. */
function primaryAction(selected:Installation):ReactNode {
  if(selected.phase==="writing")return <HeadAction command={toolCommand(selected,"recover","放弃这次凭据写入？服务将停用，旧客户端授权失效。","全部凭据会被清除；不会重复写入候选凭据。")}>放弃未确认凭据并停用</HeadAction>;
  if(selected.phase!=="ready")return <HeadAction command={toolCommand(selected,"recover","继续当前版本的凭据清理？","不重新写入凭据，不恢复旧授权。")}>重试清理</HeadAction>;
  if(selected.state!=="disabled"||!selected.credential_ready)return null;
  return <HeadAction command={toolCommand(selected,"enable",isFeishu(selected)?"启用此服务？获准成员可允许客户端访问此服务。":"启用此服务？获准成员可使用团队共享上游账号的工具。",
    "成员通过 OAuth 授权使用。启用不是上游健康或任务成功证明。")}>启用服务</HeadAction>;
}

function ServiceMenu({selected}:{readonly selected:Installation}) {
  return <ActionMenu id="tool-service-actions" name={selected.label}>
    <ActionMenuItem icon="edit" href={taskHref(selected,"tool-rename")}>重命名</ActionMenuItem>
    {selected.state==="enabled"?<MenuAction icon="unavailable" danger command={toolCommand(selected,"disable","停用此服务？后续调用被拒绝，旧客户端授权失效。",
      `凭据与成员资格保留。重新启用后客户端需要重新授权。${feishuReconnect(selected)}`)}>停用服务</MenuAction>:null}
    <MenuAction icon="revoke" danger command={toolCommand(selected,"retire","永久退役此服务？不能重新启用，客户端授权立即失效。",
      "后续调用被拒绝并清理上游凭据；不撤回已执行的上游操作。路径保留，不会再分配。")}>永久退役服务</MenuAction>
  </ActionMenu>;
}

function RenameSheet({selected}:{readonly selected:Installation}) {
  const command=toolCommand(selected,"rename","更改显示名称？","名称只在控制台和授权页显示。服务地址和上游权限不变。");
  return <TaskEditorIsland control={{id:"tool-rename",label:"重命名",action:command.url,submitLabel:"保存名称",hidden:command.hidden,
    fields:[{label:"服务名称",name:"label",value:selected.label,maxLength:64,required:true,width:"short"}],hint:"名称只在控制台和授权页显示。",
    confirmation:command.confirmation.primary,confirmationDetails:command.confirmation.details,draftKind:"runtime-rename",cancelHref:runtimeAdminHref(selected.id)}}/>;
}

function PathField({selected}:{readonly selected:Installation}) {
  return <div className="field"><Field control={{label:"服务路径",name:"path",value:new URL(selected.resource).pathname,maxLength:65,
    pattern:"/[a-z][a-z0-9\\-]{0,63}",describedBy:"tool-path-hint",required:true}}/>
    <p className="hint" id="tool-path-hint">以 / 和小写字母开头。随后可用小写字母、数字和连字符。</p></div>;
}
const Cancel=({selected}:{readonly selected:Installation})=><Button asChild variant="ghost"><TaskLink href={runtimeAdminHref(selected.id)}>取消</TaskLink></Button>;

/** A setting being changed: its name, then its form, in the row it changes. */
function SettingEditor({id,title,children}:{readonly id:string;readonly title:string;readonly children:ReactNode}) {
  return <tr className="tool-setting-editor"><td colSpan={4}><section className="tool-setting" aria-labelledby={id}><h2 className="name" id={id}>{title}</h2><div className="fields">{children}</div></section></td></tr>;
}

function PathEditor({selected}:{readonly selected:Installation}) {
  const command=toolCommand(selected,"path","更改服务路径？旧地址将关闭，已有客户端授权失效。",`获准成员需要在客户端更新地址并重新授权。${feishuReconnect(selected)}旧路径不会分配给其他服务。`);
  return <SettingEditor id="tool-path" title="服务地址">
    <p><span className="mono">{selected.resource}</span><br/><span className="sub">保存后这个地址关闭。{isFeishu(selected)?"成员要换新地址、重新授权并重新连接飞书账号。":"成员要换新地址并重新授权。"}</span></p>
    <ToolForm command={command} className="fields" draft="runtime-path" path><PathField selected={selected}/><Prompt command={command}/>
      <div className="toolbar"><Button type="submit">保存路径</Button><Cancel selected={selected}/></div></ToolForm>
  </SettingEditor>;
}

function CredentialEditor({selected}:{readonly selected:Installation}) {
  const cancel=selected.credential_ready?<Cancel selected={selected}/>:null;
  const secret=(label:string,name:string,maxLength:number)=><Field control={{label,name,type:"password",required:true,autoComplete:"off",maxLength}}/>;
  const header=<Field control={{label:"凭据请求头名",name:"credentialHeader",value:selected.credential_header,required:true,maxLength:64}}/>;
  if(isFeishu(selected)) {
    const command=toolCommand(selected,"supply","保存飞书应用凭据？已有客户端授权将失效。",`成员保留工具服务使用资格，客户端需要重新授权。${feishuReconnect(selected)}`);
    return <SettingEditor id="tool-credential" title="飞书应用凭据">
      {selected.credential_ready?<p className="quiet">保存后已有客户端授权失效。成员要重新授权并重新连接飞书账号。</p>:null}
      <ToolForm command={command} className="fields"><input type="hidden" name="authority" value="rebind"/>
        {header}<Field control={{label:"App ID",name:"appId",required:true,autoComplete:"off",maxLength:128}}/>{secret("App Secret","appSecret",256)}<Prompt command={command}/>
        <div className="toolbar"><Button type="submit">保存飞书应用</Button>{cancel}</div></ToolForm>
    </SettingEditor>;
  }
  const same=toolCommand(selected,"supply","确认新凭据仍属于同一上游账号及同一权限？","保存后清理旧凭据，已有客户端授权保留。不要将不同上游账号当成材料轮换。");
  const rebind=toolCommand(selected,"supply","保存请求头和凭据？旧客户端授权将失效。","旧上游资源和历史不会迁移。启用后获准成员使用新上游账号的共享工具权限。");
  const mode=`credential-mode-${selected.id}`;
  return <SettingEditor id="tool-credential" title="上游凭据">
    {selected.credential_ready?<fieldset className="tool-credential-modes"><legend className="sr-only">新凭据属于哪个上游账号</legend>
      <label className="choice"><input type="radio" name={mode} value="same" defaultChecked/><span>还是同一个上游账号<br/><span className="sub">已有客户端授权保留</span></span></label>
      <label className="choice"><input type="radio" name={mode} value="rebind"/><span>更换账号或请求头<br/><span className="sub">已有客户端授权失效，旧账号里的资源和历史不会迁移</span></span></label>
    </fieldset>:null}
    {selected.credential_ready?<div data-credential-mode="same"><ToolForm command={same} className="fields"><input type="hidden" name="authority" value="same"/>
      <div className="field"><Field control={{label:"新的凭据",name:"material",type:"password",required:true,autoComplete:"off",maxLength:4096,describedBy:"tool-material-hint"}}/>
        <p className="hint" id="tool-material-hint">使用请求头 <span className="mono">{selected.credential_header}</span></p></div><Prompt command={same}/>
      <div className="toolbar"><Button type="submit">更新凭据</Button>{cancel}</div></ToolForm></div>:null}
    <div data-credential-mode="rebind"><ToolForm command={rebind} className="fields"><input type="hidden" name="authority" value="rebind"/>
      {header}{secret("上游凭据","material",4096)}<Prompt command={rebind}/>
      <div className="toolbar"><Button type="submit">绑定上游凭据</Button>{cancel}</div></ToolForm></div>
  </SettingEditor>;
}

function credentialValue(selected:Installation):string {
  if(selected.phase==="writing")return "写入结果未确认";
  if(selected.phase!=="ready")return "旧凭据清理未完成";
  if(!selected.credential_ready)return "未保存";
  return isFeishu(selected)?"已保存，没有向飞书验证":"已保存，没有向上游验证";
}

/** Each setting: what it is now and what changing it does. One opens at a time, in its own row. */
function ServiceSettings({selected,task}:{readonly selected:Installation;readonly task:string|null|undefined}) {
  const feishu=isFeishu(selected),open=editable(selected),retired=selected.state==="retired";
  return <section className="sheet" aria-label="服务配置">
    <table className="ledger tool-settings" data-steps={open?"":undefined}>
      <thead><tr><th scope="col">设置</th><th scope="col">当前</th>{retired?null:<th scope="col">更改的影响</th>}{open?<th scope="col" aria-label="操作"/>:null}</tr></thead>
      <tbody>
        {open&&task==="tool-path"?<PathEditor selected={selected}/>:<tr>
          <th scope="row" className="name">服务地址</th>
          <td data-phone="lead"><span className="tool-address" data-runtime-snippet=""><code className="mono">{selected.resource}</code><Button type="button" variant="ghost" size="icon" data-runtime-copy="" aria-label="复制服务地址" hidden><Icon name="copy"/></Button><span role="status" className="sub"/></span></td>
          {retired?null:<td data-label="更改后" data-phone="wide"><span className="quiet">旧地址关闭。<br/>{feishu?"成员要换新地址、重新授权并重新连接飞书账号。":"成员要换新地址并重新授权。"}</span></td>}
          {open?<td className="act" data-phone="top"><TaskLink className="link" href={taskHref(selected,"tool-path")}>更改路径</TaskLink></td>:null}
        </tr>}
        {open&&(task==="tool-credential"||!selected.credential_ready)?<CredentialEditor selected={selected}/>:<tr>
          <th scope="row" className="name">{feishu?"飞书应用凭据":"上游凭据"}</th>
          <td data-phone="lead">{credentialValue(selected)}{selected.credential_ready?<p className="sub">请求头 <span className="mono">{selected.credential_header}</span></p>:null}</td>
          {retired?null:<td data-label="更改后" data-phone="wide"><span className="quiet">{feishu?<>已有客户端授权失效。<br/>成员要重新授权并重新连接飞书账号。</>:<>同一账号的新凭据保留客户端授权。<br/>更换账号或请求头后，已有客户端授权失效。</>}</span></td>}
          {open?<td className="act" data-phone="top"><TaskLink className="link" href={taskHref(selected,"tool-credential")}>更换凭据</TaskLink></td>:null}
        </tr>}
      </tbody>
    </table>
    <p className="sheet-foot">{retired?null:<span>{feishu?"凭据保存后不能再查看。成员和应用的飞书授权会自动续期，不影响客户端授权。":"凭据保存后不能再查看，也不会向上游验证。"}</span>}<span>配置版本 {selected.revision}，权限版本 {selected.authority_revision}</span></p>
  </section>;
}

function ConfigureService({selected}:{readonly selected:Installation}) {
  const command=toolCommand(selected,"configure","建立此已审查服务的配置？","初始状态为停用，尚无上游凭据和成员资格。");
  return <section className="sheet" aria-labelledby="tool-configure">
    <div className="sheet-head"><h2 id="tool-configure">建立服务配置</h2></div>
    <div className="sheet-body"><p>建立后服务是停用的。接着绑定上游凭据、授予成员资格，再启用服务。</p>
      <p>建议地址 <span className="mono">{selected.resource}</span></p>
      <ToolForm command={command} className="fields tool-form" path><PathField selected={selected}/><Prompt command={command}/>
        <div className="toolbar"><Button type="submit">建立配置</Button></div></ToolForm></div>
  </section>;
}

type ServiceMember=NonNullable<RuntimeAdminModel["members"]>[number];
function MemberRow({member,selected,model}:{readonly member:ServiceMember;readonly selected:Installation;readonly model:RuntimeAdminModel}) {
  const feishu=isFeishu(selected),changeable=editable(selected);
  const expired=member.state==="expired",granted=member.state==="granted";
  const revoke=granted||expired&&!member.canGrant;
  const subject=member.email??member.id;
  const confirmation:Confirmation={
    primary:revoke?`撤回 ${subject} 的「${selected.label}」使用资格？${expired?"此授权已过期。":"后续调用被拒绝。"}`
      :`授予 ${subject} 不设期限的「${selected.label}」使用资格？${feishu?"可允许客户端访问此服务。":"可使用团队共享上游账号的工具。"}`,
    details:`${selected.resource}。${revoke?"保留记录，不影响其他成员和浏览器登录。":feishu?"成员允许客户端访问整个服务。管理员以后新增的工具对已有客户端生效，调用时仍要检查飞书权限。":"通过 OAuth 使用，不保证资源隔离。"}`};
  const label=revoke?"撤回资格":"授予资格";
  return <tr>
    <th scope="row"><span className={member.status==="active"?"name":"name quiet"}>{subject}</span>{member.status==="active"?null:<p className="sub">账号已停用</p>}</th>
    <td data-phone="wide" data-access-state={member.state??"absent"}>{!granted&&!expired?<span className="quiet">未授予</span>
      :member.expires_at?<><time dateTime={member.expires_at}>{formatOperatorInstant(member.expires_at)}</time> {expired?"已过期":"到期"}</>:"不设期限"}</td>
    {changeable?<td className="act" data-phone="top">{revoke||member.canGrant?<form method="post" action={`/admin/ui/runtime-installations/${encodeURIComponent(selected.id)}`} {...confirmationAttributes(confirmation)}>
      <ReturnField href={runtimeAdminHref(selected.id,"members",model.search,model.page)}/><input type="hidden" name="action" value="access"/><input type="hidden" name="confirm" value="1"/>
      <input type="hidden" name="subject" value={member.id}/><input type="hidden" name="expectedRevision" value={member.revision}/>
      <input type="hidden" name="state" value={revoke?"revoked":"granted"}/><input type="hidden" name="expiresAt" value=""/>
      <ConfirmationFallback message={confirmation.primary} details={confirmation.details}/>
      <button className="link" type="submit" data-variant={revoke?"danger":undefined} aria-label={`${label} ${subject}`}>{label}</button>
    </form>:null}</td>:null}
  </tr>;
}

function ServiceMembers({model,selected,delegated}:{readonly model:RuntimeAdminModel;readonly selected:Installation;readonly delegated:number|null|undefined}) {
  const counted=delegated!==null&&delegated!==undefined;
  return <section className="sheet" aria-labelledby="tool-members">
    <div className="sheet-head"><h2 id="tool-members">{!counted?"成员资格":delegated?`${formatNumber(delegated)} 个获准成员`:"还没有获准成员"}</h2>
      <form className="tool-member-search" method="get" action="/admin" role="search" aria-label="查找成员" data-dashboard-search="true">
        <input type="hidden" name="view" value="runtime"/><input type="hidden" name="installation" value={selected.id}/><input type="hidden" name="section" value="members"/>
        <label className="search"><Icon name="search"/><input type="search" name="q" defaultValue={model.search} placeholder="组织邮箱或成员 ID" aria-label="查找成员" maxLength={256} autoComplete="off"/></label>
      </form></div>
    {model.members===null?<div className="sheet-body"><p role="alert" data-read-state="unavailable">成员资格暂时无法读取。<a href={runtimeAdminHref(selected.id,"members",model.search,model.page)}>重新读取</a></p></div>
      :!model.members.length?<div className="sheet-body"><p className="quiet" data-empty="tool-members">{model.search?"没有匹配的成员。":"还没有可授权的成员。"}</p></div>
      :<table className="ledger tool-members"><thead><tr><th scope="col">成员</th><th scope="col">使用资格</th>{editable(selected)?<th scope="col" aria-label="操作"/>:null}</tr></thead>
        <tbody>{model.members.map(member=><MemberRow key={member.id} member={member} selected={selected} model={model}/>)}</tbody></table>}
    {model.page>1||model.more?<nav className="sheet-foot" aria-label="成员分页">
      {model.page>1?<TaskLink className="link" href={runtimeAdminHref(selected.id,"members",model.search,model.page-1)}>上一页</TaskLink>:null}
      <span aria-current="page">第 {formatNumber(model.page)} 页</span>
      {model.more?<TaskLink className="link" href={runtimeAdminHref(selected.id,"members",model.search,model.page+1)}>下一页</TaskLink>:null}</nav>:null}
    <p className="sheet-foot">撤回资格后，成员已授权的客户端立即失效。{isFeishu(selected)?"":"获准成员共用上游账号，资源不按成员隔离。"}</p>
  </section>;
}

const feishuDomainTitles: Readonly<Record<string,string>> = {
  docx:"云文档", wiki:"知识库", bitable:"多维表格", calendar:"日历", contact:"通讯录", im:"消息",
  drive:"云空间", sheets:"电子表格", task:"任务", approval:"审批", minutes:"妙记", mail:"邮箱",
};
/** Whose token calls a tool, short enough for a table column. */
const toolIdentity={uat:"成员",tat:"应用",both:"成员，应用备用"} as const;
const hostedToolOrder = new Map(["search-doc","fetch-doc","search-user","add-comments","list-docs","get-user"]
  .map((name,index)=>[name,index]));

function FeishuToolSelection({installation,domains,draft}:{readonly installation:Installation;readonly domains:NonNullable<RuntimeAdminModel["openApiDomains"]>;readonly draft?:readonly string[]}) {
  const enabled=new Set(draft??installation.feishu_tools);
  const domainsByName=new Map(domains);
  const orderedDomains=[...Object.keys(feishuDomainTitles).flatMap(name=>{
    const tools=domainsByName.get(name);
    return tools?[[name,tools] as const]:[];
  }),...domains.filter(([name])=>!Object.hasOwn(feishuDomainTitles,name))];
  const groups:FeishuGroup[]=[{
    name:"hosted",title:"飞书托管工具",
    tools:[...larkHostedTools].sort((a,b)=>(hostedToolOrder.get(a.name)??hostedToolOrder.size)-(hostedToolOrder.get(b.name)??hostedToolOrder.size)).map(tool=>({
      name:tool.name,title:tool.label,description:tool.group?larkToolGroups[tool.group]:undefined,
      scopes:[...tool.scopes],supplementalScopes:tool.supplementalScopes?[...tool.supplementalScopes]:undefined,
      authority:toolIdentity[tool.identity],writes:tool.writes,enabled:enabled.has(tool.name),
    })),
  },...orderedDomains.map(([name,tools])=>({name,title:feishuDomainTitles[name]??name,tools:tools.map(tool=>{
    const executable=larkToolsByName.get(tool.name);
    return {name:tool.name,title:tool.name,description:tool.description,docsUrl:tool.docsUrl,scopes:tool.scopes,alternatives:tool.alternatives,
      writes:executable?.writes,highRisk:executable?.highRisk,
      authority:executable?toolIdentity[executable.identity]
        :tool.scopes.length?"当前执行方式未接入":"核实应用权限后可接入",
      enabled:executable?enabled.has(tool.name):undefined};
  })}))];
  return <section aria-label="飞书工具">
    <ToolForm draft="runtime-tools" command={toolCommand(installation,"tools","保存飞书工具设置？","关闭的工具会停止接受新调用。已授权的客户端可使用新增工具，Relay 仍会检查飞书权限。")}>
      <NativeFeishuToolTree groups={groups}/>
    </ToolForm>
  </section>;
}

/** This native POST only previews a draft; the final form carries the reviewed version. */
export function RuntimeToolsReview({installation,domains,selected,operationId}:{installation:Installation;domains:NonNullable<RuntimeAdminModel["openApiDomains"]>;selected:string[];operationId:string}) {
  const changes=feishuToolChanges([...larkToolsByName.values()],new Set(installation.feishu_tools),new Set(selected));
  const current=runtimeAdminHref(installation.id,"tools");
  return <Gate wide title={`保存「${installation.label}」的工具设置？`} aria-label="确认工具变更"
    lead={<p>已有客户端刷新后可发现新增工具。关闭的工具将拒绝新的调用。飞书仍会检查权限。</p>}>
      <FeishuChangeSummary changes={changes} review/>
      {changes.addedHighRisk.length?<div><h2 className="name">新增高风险写入</h2><ul className="tool-review-list">{changes.addedHighRisk.map(name=><li key={name}><code className="mono">{name}</code></li>)}</ul></div>:null}
      <form method="post" action={`/admin/ui/runtime-installations/${encodeURIComponent(installation.id)}`} className="gate-actions">
        <ReturnField href={current}/><input type="hidden" name="action" value="tools"/><input type="hidden" name="confirm" value="1"/>
        <input type="hidden" name="expectedRevision" value={installation.revision}/><input type="hidden" name="operationId" value={operationId}/>
        {selected.map(name=><input key={name} type="hidden" name={`tool.${name}`} value="1"/>)}
        <Button type="submit">确认保存工具设置</Button><Button asChild variant="ghost"><a href={current}>放弃草稿，查看当前配置</a></Button>
      </form>
      <details className="tool-review-draft"><summary>继续调整草稿</summary>
        <FeishuToolSelection installation={installation} domains={domains} draft={selected}/>
      </details>
  </Gate>;
}

export function RuntimeAdminPage({model,task,tool,tools}:{readonly model:RuntimeAdminModel;readonly task?:string|null;readonly tool?:ToolObjectModel|null;readonly tools?:ToolListModel|null}) {
  if(!model.selectedId)return <ServiceList installations={model.installations} delegated={tools?.delegated??null}/>;
  const crumb=<Crumb steps={[{label:"工具服务",href:runtimeAdminHref()}]}/>;
  const selected=model.installations.find(row=>row.id===model.selectedId);
  if(!selected)return <div className="tool-page">{crumb}<PageHead title="没有这个工具服务"/>
    <section className="sheet" data-runtime-missing=""><div className="sheet-body"><p>地址里的工具服务不在这次部署中。</p><p><TaskLink className="link" href={runtimeAdminHref()}>查看工具服务</TaskLink></p></div></section></div>;
  const open=editable(selected),primary=primaryAction(selected);
  const sections:{id:RuntimeSection;label:string;count?:number|null}[]=[{id:"settings",label:"服务配置"}];
  if(selected.state!=="unconfigured")sections.push({id:"members",label:"成员资格",count:tool?.delegated});
  if(open&&isFeishu(selected))sections.push({id:"tools",label:"飞书工具",count:selected.feishu_tools?.length});
  sections.push({id:"timeline",label:"时间线"});
  return <div className="tool-page" id="runtime-detail" data-tool-delegated={tool?.delegated??"unavailable"}>
    {crumb}
    <PageHead title={selected.label} identity={`${isFeishu(selected)?"使用成员各自的飞书账号":"共享上游账号"}${open&&selected.state==="disabled"?"，已停用":""}`}
      actions={open||primary?<>{primary}{open?<ServiceMenu selected={selected}/>:null}</>:null}/>
    <ServiceNote selected={selected} section={model.section}/>
    {open&&task==="tool-rename"?<RenameSheet selected={selected}/>:null}
    <PageTabs label="服务管理" current={model.section} tabs={sections.map(section=>({...section,
      href:runtimeAdminHref(selected.id,section.id,section.id==="members"?model.search:"",section.id==="members"?model.page:1)}))}>
      {model.section==="settings"?selected.state==="unconfigured"?<ConfigureService selected={selected}/>:<ServiceSettings selected={selected} task={task}/>:null}
      {model.section==="members"?<ServiceMembers model={model} selected={selected} delegated={tool?.delegated}/>:null}
      {model.section==="tools"&&model.openApiDomains?<FeishuToolSelection installation={selected} domains={model.openApiDomains}/>:null}
      {model.section==="timeline"?<ObjectTimeline timeline={tool?.timeline??null} subject={`tool:${selected.id}`} retryHref={runtimeAdminHref(selected.id,"timeline")}/>:null}
    </PageTabs>
  </div>;
}
