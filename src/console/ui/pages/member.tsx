import { CapabilityComparison, capabilityView } from "../capabilities";
import { MemberStart, latestRequest } from "../member-start";
import { Terminal, Orbit, Braces } from "lucide-react";
import { executionPlanEvidence } from "../../../plans/execution-plans";
import { Fragment } from "react";
import { runtimeMemberHref } from "../../runtime-location";
import type { RuntimeMemberInstallation } from "../../../runtime/installations";
import { generateId } from "../../../crypto";
import type { ServiceContext } from "../../../auth/service-delegation";
import { memberHref, memberReceiptsHref } from "../../member-href";
import { formatNumber } from "../../format";
import type { SurfaceCreditState } from "../../../auth/credits";
import type { ClientSetupFile } from "../../client-setup";
import { type MemberAccessModel, type MemberKeyFact, type MemberSurfaceFact, type ReadFact, verificationSurface } from "../../member-access";
import { useMemberScope } from "../../member-scope";
import { Button } from "../components/button";
import { ConfirmationFallback } from "../fields";
import { CopySecretIsland, MemberKeyFormIsland, TaskEditorIsland } from "../islands";
import { type CheckControl, type SelectControl } from "../models";
import { UsagePage, type UsagePageModel } from "./usage";
import { SyncTask } from "./setup";
import { Badge } from "../components/badge";
import { InfoPopover } from "../components/info-popover";
import { Progress } from "../components/progress";
import { Card, CardContent, CardHeader, CardTitle } from "../components/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { Icon } from "../icon";
import { consoleErrorMessage } from "../messages";

export type MemberView = "home" | "keys" | "usage" | "quota" | "setup" | "integrations" | "subscriptions";
export const MEMBER_VIEWS: readonly MemberView[] = ["home", "keys", "setup", "integrations", "usage", "quota", "subscriptions"];
export function isMemberView(value: string): value is MemberView { return MEMBER_VIEWS.includes(value as MemberView); }
const label = (surface: string) => ({codex:"Codex",grok:"Grok",xai:"xAI API"}[surface] ?? surface);
const scopeNames = (scopes: readonly string[]) => scopes.map(scope => scope.split(":")[1] ?? scope);
function keySetupHref(href: string, key: MemberKeyFact["key"], surface?: string): string {
  const clients = scopeNames(key.scopes);
  const target = surface ?? (clients.length===1 ? clients[0] : undefined);
  return href+"&key="+encodeURIComponent(key.id)+(target ? "&client="+target : "");
}
function instant(value: string | null): string {
  if (!value) return "未记录";
  const time = Date.parse(value);
  return Number.isFinite(time) ? `${new Date(time).toISOString().slice(0,16).replace("T"," ")} UTC` : value;
}
const serviceStatus: Record<MemberSurfaceFact["reason"],string> = {"access-denied":"当前连接未获 xAI 访问权限",unknown:"状态无法读取",unconfigured:"待配置",disabled:"已停用",zero:"额度为 0",exhausted:"本月额度已用完",capacity:"有效密钥组数已达上限","no-key":"待创建密钥","default-unavailable":"新建连接需管理员处理","default-unknown":"新建连接状态未知",expired:"密钥已失效","binding-unavailable":"连接需处理","binding-unknown":"连接状态未知","metadata-ready":"待任务验证"};
function shortDate(value:string|null):string { return value ? instant(value).slice(0,10) : "无到期时间"; }
function CreditUsage({state,service,showUsedFraction=true}: {state:SurfaceCreditState;service:string;showUsedFraction?:boolean}) {
  const cap = state.mode === "unlimited" ? "不限" : state.mode === "disabled" ? "已停用" : formatNumber(state.monthly_allowance ?? 0);
  const progress = showUsedFraction && state.mode === "limited" && state.monthly_allowance !== null && state.monthly_allowance > 0
    ? Math.min(100,Math.max(0,state.consumed_credits / state.monthly_allowance * 100)) : null;
  return <div className="member-credit-usage"><span className="member-credit-value"><span className="sr-only">已用 / 上限：</span>{formatNumber(state.consumed_credits)} / {cap}</span>{progress !== null ? <Progress value={progress} aria-label={`${service} 本月已用额度占比`}/> : null}</div>;
}
export function MemberHomePage({model,tools,personalAvailable=false}: {
  personalAvailable?:boolean;
  model: MemberAccessModel;
  tools: readonly Pick<RuntimeMemberInstallation,"id"|"label"|"state">[] | null;
}) {
  const scope = useMemberScope(); const memberHref = scope.href;
  const needsAdministrator = model.surfaces.some(fact => ["zero","disabled","unconfigured","default-unavailable"].includes(fact.reason) ||
    fact.reason === "access-denied" && !(fact.default === "configured" && fact.entitlement === "eligible" && model.canCreate));
  const active = model.keys.known ? model.keys.value.filter(item=>item.key.lifecycle.state==="active") : [];
  const canUsePersonal = personalAvailable && model.liveFamilies!==null && model.liveFamilies<5 && !scope.service &&
    model.surfaces.some(fact=>fact.id==="codex" && fact.entitlement==="eligible");
  const first = model.keys.known && !active.length && (model.canCreate || canUsePersonal) && scope.service?.status!=="disabled";
  const recentFrom = Date.parse(model.asOf) - 7*86400000;
  const bindingLabel = {paused:"连接已暂停",unavailable:"连接不可用","not-granted":"未授权","personal-reauth":"需重新授权",missing:"未绑定",unknown:"状态未知",ready:"已绑定"};
  const services = model.surfaces.map(fact=>{
    const keys = active.filter(item=>item.key.scopes.includes(`surface:${fact.id}:production`));
    const observed = keys.length ? keys : model.keys.known ? model.keys.value : [];
    const latest = latestRequest(observed, fact.id);
    const unknownTasks = !model.keys.known || observed.some(item=>item.key.scopes.includes(`surface:${fact.id}:production`) && !item.tasks.known);
    const ready = keys.filter(item=>item.bindings.some(binding=>binding.surface===fact.id && binding.state==="ready"));
    const personalStart=fact.id==="codex" && canUsePersonal && !keys.length;
    const canStart = personalStart || model.canCreate && scope.service?.status!=="disabled" && (fact.reason==="no-key" || fact.reason==="expired" ||
      fact.reason==="access-denied" && fact.default==="configured" && fact.entitlement==="eligible");
    const recent = keys.length && latest && Date.parse(latest.at)>=recentFrom;
    const needsHelp = keys.length && (unknownTasks || ready.length!==keys.length || recent && !latest.ok || fact.reason!=="metadata-ready");
    const lane = needsHelp ? 0 : recent ? 1 : keys.length ? 2 : canStart ? 3 : 4;
    return {fact,keys,latest,observed,unknownTasks,ready,canStart,lane,personalStart};
  }).sort((a,b)=>a.lane-b.lane || (b.latest?.at??"").localeCompare(a.latest?.at??""));
  const blocked = model.keys.known && !active.length && !services.some(item=>item.canStart) && services.every(item=>["disabled","zero","unconfigured","default-unavailable"].includes(item.fact.reason));
  const toolsFirst = blocked && !scope.service && !!tools?.some(tool=>tool.state==="enabled");
  const directory = !scope.service && (tools === null ? <p role="alert" data-tool-read-state="unknown">工具服务暂时无法读取。 <a href={memberHref("home")}>重新读取</a></p> :
      tools.length > 0 ? <Card className="member-delegated-services" aria-label="已获准的工具服务"><CardHeader><CardTitle><h2>我的工具</h2></CardTitle></CardHeader><CardContent><ul>{tools.map(tool =>
        <li key={tool.id}><a href={runtimeMemberHref(tool.id)}><strong>{tool.label}</strong>{tool.state !== "enabled" && <span>{tool.state === "retired" ? "已退役" : "已停用"}</span>}<Icon name="arrow"/></a></li>
      )}</ul></CardContent></Card> : null);
  return <><header className="page-head"><h1>{scope.service ? scope.label("工作台") : first?"选择要接入的服务":toolsFirst?"接入工具":"我的工作区"}</h1>
      <nav className="workspace-links" aria-label="服务选择">
        <a className="action-link" href={memberHref("setup")}>客户端配置<Icon name="configure"/></a>
        {!scope.service && <a className="action-link" href={memberHref("integrations")}>工具授权<Icon name="arrow"/></a>}
      </nav>
    </header>
    {toolsFirst ? directory : <MemberStart model={model} hasTools={!!tools?.some(tool=>tool.state==="enabled")}/>}
    {scope.service ? <p className="note">负责人交接后，原有服务密钥仍按各自状态认证。 <a href={memberHref("keys")}>核对并轮换服务密钥</a></p> : null}
    {blocked && <p className="service-unavailable note">暂无可接入的模型服务。请联系管理员核对服务和额度。</p>}
    <section className="member-workbench" data-member-home="true" aria-label="服务与用量">
      {services.map(({fact,keys,latest,observed,unknownTasks,ready,canStart,lane,personalStart},index)=>{
        const Mark = fact.id === "codex" ? Terminal : fact.id === "grok" ? Orbit : Braces;
        const client = {codex:"Codex CLI",grok:"Grok Build",xai:"xAI API"}[fact.id];
        const description = {codex:"在终端使用 Codex",grok:"在项目中使用 Grok",xai:"从应用调用接口"}[fact.id];
        const accepted = latest && executionPlanEvidence(latest.plan) === "http_acceptance";
        const retry = ["unknown","default-unknown","binding-unknown"].includes(fact.reason);
        const showHistory = fact.existing.known && fact.existing.value.total > 0 && !keys.length;
        const state = fact.quota.known ? fact.quota.value : null;
        const setup = ready.length===1 ? keySetupHref(memberHref("setup"),ready[0]!.key,fact.id) : undefined;
        const sharedUnlimited = state?.mode==="unlimited" && model.surfaces.every(item=>item.quota.known && item.quota.value.mode==="unlimited");
        const section=["需要处理","最近 7 天使用","近期未使用","接入新服务","暂不可用"][lane];
        return <Fragment key={fact.id}>
          {services[index-1]?.lane!==lane && <h2>{section}</h2>}
          <article data-surface={fact.id} data-lane={lane} data-service-reason={fact.reason} className="service-record">
          <div className="service-intro"><header className="service-heading"><span className="service-emblem"><Mark aria-hidden="true" size={22}/></span>
            <div><strong>{label(fact.id)}</strong><span className="record-subline">{description}</span></div>
          </header>
          {personalStart ? <span className="caption">可用个人订阅接入</span> : fact.reason!=="metadata-ready" && !(scope.service?.status==="disabled" && ["expired","no-key"].includes(fact.reason)) ?
            <div data-service-blocker="">{serviceStatus[fact.reason]}{fact.reason==="exhausted" && state && " · "+state.reset_at.slice(0,10)+" UTC 重置"}</div> : null}
          </div>
          {!sharedUnlimited && (!blocked || keys.length>0 || latest || unknownTasks) && <div className="service-credit">
            <span className="caption">本月剩余 · credits</span>
            {state ? <><b>{remainingLabel(state)}</b>{state.source!=="unconfigured" && <CreditUsage state={state} service={label(fact.id)}/>}</> :
              <span data-read-state="unknown">无法读取</span>}
          </div>}
          {(keys.length>0 || latest || unknownTasks) && <div className="service-activity"><span className="caption">{keys.length ? "最近请求" : "历史密钥的最近请求"}</span>
            {unknownTasks ? <span data-read-state="unknown">结果无法读取</span> : latest ?
              <a className="member-task-result" href={memberHref("keys",latest.key.id)}>
                <strong data-request-result={!latest.ok ? "failed" : accepted ? "accepted" : "recorded"} data-tone={!latest.ok ? "bad" : accepted ? undefined : "ok"}>
                  {!latest.ok ? "请求记录失败" : accepted ? "请求已接受" : "请求记录成功"}
                </strong>
                <time dateTime={latest.at}>{instant(latest.at)}</time><span className="caption">来自 {latest.key.name && observed.filter(item=>item.key.name===latest.key.name).length===1 ? latest.key.name : latest.key.key_prefix}</span>
              </a> : <span data-task-result="none">暂无记录</span>}
          </div>}
          <footer>
            {!model.keys.known ? <span data-read-state="unknown">密钥无法读取</span> : keys.length ?
              <ul className="workbench-key-links" aria-label="有效密钥">{[...keys].sort((a,b)=>Number(ready.includes(b))-Number(ready.includes(a))).map(item=>{
                const name=item.key.name && !keys.some(other=>other!==item && other.key.name===item.key.name) ? item.key.name : [item.key.name,item.key.key_prefix].filter(Boolean).join(" · ");
                const binding=item.bindings.find(value=>value.surface===fact.id);
                return <li key={item.key.id}>
                  <a href={memberHref("keys",item.key.id)}>{name}</a>
                  {ready.includes(item) ? <Button asChild variant="outline"><a href={setup??keySetupHref(memberHref("setup"),item.key,fact.id)} aria-label={`配置客户端：${name}`} title={client}>配置<Icon name="configure"/></a></Button> :
                    <span className="service-warning">{bindingLabel[binding?.state??"unknown"]}</span>}
                </li>;
              })}</ul> : showHistory ? <a href={memberHref("keys")}>查看历史密钥</a> : null}
            {canStart ? <Button asChild><a href={memberHref("keys")+"&client="+fact.id+"#member-key-form"} aria-label={`接入 ${client}，创建密钥`}>接入 {client}<Icon name="arrow"/></a></Button>
              : retry ? <a href={memberHref("home")}>重新读取</a> : !blocked && (fact.reason==="exhausted" || fact.reason==="zero") ? <a href={memberHref("quota")}>查看额度</a>
              : fact.reason==="capacity" ? <a href={memberHref("keys")}>查看密钥</a> : null}
          </footer>
        </article></Fragment>;
      })}
    </section>
    <div className="workspace-links">
      <a className="action-link" href={memberHref("usage")}>{model.surfaces.every(item=>item.quota.known && item.quota.value.mode==="unlimited") ? "本月额度不限 · 查看用量" : "用量与额度"}<Icon name="arrow"/></a>
      <a className="action-link" href={memberHref("keys")}>管理密钥<Icon name="arrow"/></a>
    </div>
    {needsAdministrator && !blocked && <p className="caption">如需开通或调整受限服务，请联系管理员。</p>}
    <CapabilityComparison model={{ view: capabilityView }} />
    {!toolsFirst && directory}
  </>;
}
export function MemberDelegatedServices({services}: {readonly services:readonly ServiceContext[] | null}) {
  const scope = useMemberScope();
  if (services?.length === 0) return null;
  return <Card className="member-delegated-services" aria-label="我管理的服务账号"><CardHeader><CardTitle><h2>我管理的服务账号</h2></CardTitle></CardHeader><CardContent>{services === null ? <p role="alert" data-delegated-read-state="unknown">我管理的服务账号暂时无法读取。<a href={scope.href("home")}>重新读取</a></p> : <ul>{services.map(service=><li key={service.id}><a href={memberHref("home",undefined,service.id)} aria-label={`${service.display_name}（${service.id}）`}><span className="member-delegated-identity"><strong>{service.display_name}</strong></span><Badge data-tone={service.status==="active"?"ok":undefined}>{service.status==="active"?"已启用":"已停用"}</Badge><Icon name="arrow"/></a></li>)}</ul>}</CardContent></Card>;
}
function remainingLabel(state:SurfaceCreditState) {
  if (state.source==="unconfigured") return "未配置";
  if (state.mode==="unlimited") return "不限";
  if (state.mode==="disabled") return "已停用";
  return state.remaining_credits === null ? "无法读取" : formatNumber(state.remaining_credits);
}
export function MemberQuotaPage({states,embedded=false}: {states:ReadFact<SurfaceCreditState[]>;embedded?:boolean}) {
  const scope = useMemberScope(); const memberHref = scope.href;
  return <>{!embedded && <header className="page-head"><h1>{scope.label("额度")}</h1><Button asChild variant="outline"><a href={memberHref("usage")}>查看用量</a></Button></header>}
    {!states.known ? <p role="alert" data-read-state="unknown">额度暂时无法读取。<a href={memberHref("quota")}>重新读取</a></p> : <section className="member-quota-board" aria-label="额度">
      <Table className="member-quota-table" data-member-quota="true" aria-label="各服务的额度政策">
        <TableHeader><TableRow><TableHead>服务</TableHead><TableHead>剩余（credits）</TableHead><TableHead>重置（UTC）</TableHead><TableHead>已用 / 上限</TableHead></TableRow></TableHeader>
        <TableBody>{states.value.map(state => {
          const surface = state.surface_grant.split(":")[1]!;
          const remaining = remainingLabel(state);
          const detail = state.mode === "limited" && state.source !== "unconfigured" && state.remaining_credits === 0
            ? state.monthly_allowance === 0 ? "仅限零计次操作" : "本月额度已用完" : null;
          const availablePercent = state.source !== "unconfigured" && state.mode === "limited"
            && state.monthly_allowance !== null && state.monthly_allowance > 0 && state.remaining_credits !== null
            ? Math.min(100, Math.max(0, state.remaining_credits / state.monthly_allowance * 100)) : null;
          const source = state.source === "personal" ? scope.service ? "服务账号单独设置" : "个人额度" : state.source === "organization" ? "组织默认" : "未配置";
          return <TableRow key={surface} data-surface={surface} data-credit-mode={state.mode}>
            <TableCell><strong>{label(surface)}</strong><span className="record-subline">{source}</span></TableCell>
            <TableCell className="number" data-credit-remaining="">{availablePercent === null ? <strong>{remaining}</strong> : <div className="member-credit-usage"><strong>{remaining}</strong><Progress value={availablePercent}
              aria-label={`${label(surface)} 本月剩余额度占比`} aria-valuetext={`${remaining} / ${formatNumber(state.monthly_allowance!)} credits`}/></div>}{detail && <span className="record-subline">{detail}</span>}</TableCell>
            <TableCell><time dateTime={state.reset_at}>{state.reset_at.slice(0,10)}</time></TableCell>
            <TableCell className="credit-used">{state.source === "unconfigured" ? "—" : <CreditUsage state={state} service={label(surface)} showUsedFraction={false}/>}</TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>
      <div className="member-quota-footer"><p className="caption">此账号的密钥共用相应服务的额度。更换密钥后，本月已用额度保留。</p><InfoPopover id="member-quota-rules" label="额度规则" iconOnly><p>额度为 0 时，只能执行已有权限的不计额度操作。停用会拒绝新请求。xAI API 使用上游团队共享资源，连接权限由管理员单独授予。</p></InfoPopover></div>
    </section>}
  </>;
}
function expiryControl(now:Date,id:string):SelectControl {
  return {id,name:"expires_at",label:"有效期",required:false,value:"",options:[30,90,180,365].map(days=>({value:days===90?"":new Date(now.getTime()+days*86400000).toISOString(),label:`${days} 天`,disabled:false}))};
}
function ReturnField({keyId}: {keyId?:string}) {
  const scope = useMemberScope(); const memberHref = scope.href; return <input type="hidden" name="key_return" value={memberHref("keys",keyId)}/>; }
function ConfirmForm({action,message,details,submitLabel,keyId,children,quiet=false,ownerEmail}: {ownerEmail:string;action:string;message:string;details?:string;submitLabel:string;keyId?:string;children?:React.ReactNode;quiet?:boolean}) {
  const scope = useMemberScope();
  const owner = scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）` : `个人账号 ${ownerEmail}`;
  message = `${message} ${owner}。`;
  return <form className="member-form" method="post" action={action} data-confirmation={message} data-confirmation-details={details}><ReturnField keyId={keyId}/><ConfirmationFallback message={message} details={details}/>{children}<Button type="submit" variant={quiet?"outline":"destructive"} className={quiet?"quiet-destructive":undefined}>{submitLabel}</Button></form>;
}
const lifecycleLabels: Record<MemberKeyFact["key"]["lifecycle"]["state"],string> = {active:"有效",expired:"已过期",revoked:"已撤销",paused:"已暂停 — 账号已停用",inactive:"已停用",unknown:"状态未知"};
function TaskEvidence({item}: {item:MemberKeyFact}) {
  return <section className="key-task-evidence" aria-label="这个密钥的任务记录"><h3>最近任务请求结果</h3>
    {!item.tasks.known?<p>任务记录暂时无法读取。</p>:scopeNames(item.key.scopes).map(surface=>{
      const rows=item.tasks.known?item.tasks.value.filter(row=>verificationSurface(row.route_profile_id)===surface):[];
      const success=rows.map(row=>row.last_success_at).filter((value):value is string=>value!==null).sort().at(-1);
      const accepted=rows.some(row=>row.last_success_at===success && executionPlanEvidence(row.route_profile_id)==="http_acceptance");
      const failure=rows.map(row=>row.last_failure_at).filter((value):value is string=>value!==null).sort().at(-1);
      return <div className="key-task-row" key={surface} data-key-task={surface}><strong>{label(surface)}</strong><div className="key-task-times">{success ? <time dateTime={success} data-tone={accepted?undefined:"ok"}>{accepted?"请求已接受 ":"请求记录成功 "}{instant(success)}</time> : <span>未记录成功请求</span>}{failure ? <time dateTime={failure} data-tone="bad">请求记录失败 {instant(failure)}</time> : null}</div></div>;
    })}
  </section>;
}
function KeyDetail({item,now,ownerEmail}: {item:MemberKeyFact;now:Date;ownerEmail:string}) {
  const scope = useMemberScope(); const memberHref = scope.href; const key = item.key;
  const hidden = {key_return: memberHref("keys",key.id)};
  const serviceDisabled = scope.service?.status === "disabled";
  const reconnectBinding = item.bindings.some(binding => binding.state === "personal-reauth");
  const replacementReason = serviceDisabled ? "service-disabled" : item.replacement.reason ?? "unknown";
  const replacementHint = serviceDisabled ? "服务账号已停用，无法更换密钥。"
    : item.replacement.allowed === null ? "更换条件无法读取"
    : item.replacement.reason === "capacity" ? consoleErrorMessage("key_family_cap")
    : item.replacement.reason === "family" ? consoleErrorMessage("key_family_overlap")
    : item.replacement.reason === "permission" ? "此密钥的 xAI 连接未获授权。请联系管理员。"
    : item.replacement.reason === "binding" ? reconnectBinding ? "重新授权个人连接后可更换密钥" : "绑定连接需管理员处理"
    : "当前额度政策不允许更换";
  const replaceMessage = `更换 ${key.key_prefix}？将创建一个新密钥替换它。`;
  const replaceDetails = key.lifecycle.state === "active" ? "旧密钥在到期或被撤销前仍然有效；确认新密钥可用后，再撤销旧密钥。" : "旧密钥不会恢复有效。";
  return <section className="member-key-detail" data-key-detail={key.id} aria-label={`管理密钥 ${key.name ?? key.key_prefix}`}>
    <header className="person-access-head"><h2>{key.name ?? "未命名密钥"}</h2><Button asChild variant="ghost"><a href={memberHref("keys")} data-member-key-close={key.id}><Icon name="close"/>收起</a></Button></header>
    <TaskEvidence item={item}/>
    <a href={memberReceiptsHref(key.id, scope.service?.id)}>查看最近计次请求</a>
    <dl className="key-facts"><div><dt>公开前缀</dt><dd><code>{key.key_prefix}</code></dd></div><div><dt>创建</dt><dd>{instant(key.created_at)}</dd></div><div><dt>到期</dt><dd>{key.expires_at ? instant(key.expires_at) : "无到期时间"}</dd></div><div><dt>最近使用</dt><dd>{key.last_used_at ? instant(key.last_used_at) : "尚未使用"}</dd></div></dl>
    {item.family.relatives.length > 0 && <section className="key-related-versions" aria-label="同一密钥的其他版本">
      <h3>同一密钥的其他版本</h3>
      <ul className="grid gap-2">{item.family.relatives.map(other => <li key={other.id} className="flex flex-wrap items-center gap-2">
        <a href={memberHref("keys",other.id)} data-member-key-toggle={other.id}><code>{other.prefix}</code></a>
        <Badge data-related-key-state={other.state} data-tone={other.state === "active" ? "ok" : ["paused","expired","revoked"].includes(other.state) ? "bad" : undefined}>{lifecycleLabels[other.state as keyof typeof lifecycleLabels] ?? other.state}</Badge>
      </li>)}</ul>
      <p className="caption">新旧密钥需要分别撤销。</p>
    </section>}
    <section className="key-diagnosis" aria-label="连接和权限"><h3>连接和权限</h3>
      {item.bindings.map(binding => {
        const check=item.preflight.find(test=>test.surface===binding.surface);
        const permission=check?.entitlement==="eligible" ? "服务已开放" : check?.entitlement==="zero" ? "额度为 0" :
          !check || check.entitlement==="unknown" ? "服务权限未知" : "服务未开放";
        return <div key={binding.surface} role={binding.state === "unknown" ? "alert" : undefined}>
          <strong>{label(binding.surface)}</strong> · {permission} · {{"not-granted":"此密钥的连接未获授权，请联系管理员",paused:"连接已暂停接收请求，请联系管理员",missing:"未绑定连接，请联系管理员",unavailable:"绑定连接需管理员处理","personal-reauth":<a href={memberHref("subscriptions")}>在我的订阅重新授权</a>,unknown:<a href={memberHref("keys",key.id)}>重新读取绑定状态</a>,ready:"已绑定连接"}[binding.state]}
          {binding.state==="ready" && check?.entitlement==="eligible" && key.lifecycle.state==="active" && !serviceDisabled &&
            <a className="action-link" href={keySetupHref(memberHref("setup"),key,binding.surface)}>核对客户端配置<Icon name="arrow"/></a>}
        </div>;
      })}
      <p className="caption">绑定状态不能证明调用成功。<a href={memberHref("quota")}>核对本月剩余额度</a></p>
    </section>
    <div className="key-edit-actions">
      <TaskEditorIsland control={{id:`rename-${key.id}`,label:"重命名",action:`${scope.prefix}/ui/keys/${encodeURIComponent(key.id)}/rename`,submitLabel:"保存名称",fields:[{label:"密钥名称",name:"name",value:key.name ?? "",required:true,maxLength:64}],hidden}}/>
      {item.replacement.allowed && !serviceDisabled ? <TaskEditorIsland control={{id:`replace-${key.id}`,label:"更换密钥",action:`${scope.prefix}/ui/keys/${encodeURIComponent(key.id)}/replace`,submitLabel:"更换",fields:[],select:expiryControl(now,`replace-expiry-${key.id}`),hidden:{...hidden,submission_id:generateId("submit")},confirmation:scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）：${replaceMessage}` : replaceMessage,confirmationDetails:replaceDetails}}/> : key.status === "active" ? <p className="caption" data-replacement-state={replacementReason}>{replacementHint}</p> : null}
      {key.status !== "revoked" ? <ConfirmForm ownerEmail={ownerEmail} action={`${scope.prefix}/ui/keys/${encodeURIComponent(key.id)}/revoke`} keyId={key.id} message={`撤销「${key.name ?? "未命名密钥"}」的密钥？`} details={`公开前缀 ${key.key_prefix}。这把密钥永久失效，后续新请求将被拒绝。其他密钥仍按原状态认证。已开始的请求或外部任务可能继续。`} submitLabel="撤销密钥" quiet/> : null}
    </div>
  </section>;
}
export function MemberKeysPage({model, now, selectedId, ownerEmail, personalCodex = [], client, connection}: {connection?:string|null;client?:string;model:MemberAccessModel;now:Date;selectedId:string|null;ownerEmail:string;personalCodex?: readonly {id:string;label:string}[]}) {
  const scope = useMemberScope(); const memberHref = scope.href;
  const eligiblePersonal = model.surfaces.some(fact => fact.id === "codex" && fact.entitlement === "eligible") && personalCodex.length > 0;
  const sharedCodex = model.surfaces.some(fact => fact.id === "codex" && fact.default === "configured");
  const staleConnection = !!connection && (!eligiblePersonal || !personalCodex.some(item=>item.id===connection));
  const automatic = client==="codex" && !sharedCodex && personalCodex.length===1 ? personalCodex[0]!.id : "";
  const canCreate = !staleConnection && (model.canCreate || eligiblePersonal && model.liveFamilies !== null && model.liveFamilies < 5) && scope.service?.status !== "disabled";
  const codexConnection: SelectControl | undefined = eligiblePersonal && !staleConnection ? {
    id: "member-key-codex-connection", name: "personal_codex_id", label: "Codex 使用的连接", value: connection || automatic, required: !sharedCodex,
    options: [
      {value: "", label: sharedCodex ? "组织共享连接（默认）" : "请选择个人连接", disabled: false},
      ...personalCodex.map(({id, label}) => ({value: id, label, disabled: false}))
    ]
  } : undefined;
  const surfaces:CheckControl[] = model.surfaces.map(fact=>{
    const disabled = fact.entitlement!=="eligible" || (fact.default!=="configured" && !(fact.id === "codex" && eligiblePersonal));
    return {name:"surfaces",value:fact.id,label:label(fact.id),disabled,checked:canCreate && !disabled && client===fact.id};
  });
  const requested = surfaces.find(option=>option.value===client);
  const choice = !requested || requested.checked ? "" : `目前不能为 ${requested.label} 创建密钥。`;
  const capacity = model.liveFamilies === null ? "密钥数量暂时无法读取。" : model.liveFamilies >= 5 ? consoleErrorMessage("key_family_cap") : "";
  const conditions = model.surfaces.filter(fact => fact.entitlement !== "eligible" || fact.default !== "configured" && !(fact.id === "codex" && eligiblePersonal)).map(fact => `${label(fact.id)}：${fact.entitlement === "unknown" || fact.default === "unknown" ? "创建条件无法读取" : fact.default === "not-granted" ? "新密钥的连接未获授权，请联系管理员" : fact.entitlement === "disabled" || fact.entitlement === "unconfigured" ? "服务未开放" : fact.entitlement === "zero" ? "额度为 0" : "默认连接需管理员处理"}`).join("；");
  const createRow = <TableRow id="member-key-create-row" className="member-key-expanded-row" data-member-create-row data-first-key={model.keys.known && model.keys.value.length===0 && canCreate && !selectedId ? "true" : undefined}><TableCell colSpan={6}><MemberKeyFormIsland model={{action:`${scope.prefix}/ui/keys`,returnHref:memberHref("keys"),submissionId:generateId("submit"),surfaces,codexConnection,expiry:expiryControl(now,"member-key-expiry"),canCreate,lead:[choice,scope.service?.status === "disabled" ? "服务账号已停用。" : "",capacity,conditions].filter(Boolean).join(" ") || null}}/></TableCell></TableRow>;
  return <><div className="member-key-workspace" data-selected-key={String(Boolean(selectedId))}>
    <section className="member-key-inventory" id="member-key-inventory" tabIndex={-1} aria-label="密钥列表" data-member-key-collection={memberHref("keys")}>
      <header className="page-head"><h1>{scope.label("密钥")}</h1>
        <div className="member-key-header-actions">
          <Button asChild><a href="#member-key-form" data-member-create-toggle aria-controls="member-key-create-row" aria-expanded="true" aria-label="创建密钥"><Icon name="plus"/>创建密钥</a></Button>
        </div>
      </header>
      {staleConnection && <p role="alert">此连接已失效或无法读取。<a href={memberHref("subscriptions")}>重新选择个人订阅</a></p>}
      <Table className="member-keys-table" aria-label="密钥"><TableHeader><TableRow><TableHead>名称 / 前缀</TableHead><TableHead>服务</TableHead><TableHead>状态</TableHead><TableHead>到期</TableHead><TableHead>最近使用</TableHead><TableHead className="member-key-actions-head">操作</TableHead></TableRow></TableHeader><TableBody>
        {!selectedId && createRow}
        {!model.keys.known ? <TableRow><TableCell colSpan={6}><p role="alert" data-read-state="unknown">密钥列表暂时无法读取。<a href={memberHref("keys",selectedId ?? undefined)}>重新读取</a></p></TableCell></TableRow> : model.keys.value.length === 0 ? <TableRow><TableCell colSpan={6}><p className="empty">{canCreate ? "还没有密钥。请创建第一个密钥。" : "还没有密钥。当前不能新建，请展开创建区域查看条件。"}</p></TableCell></TableRow> : model.keys.value.map(item=><Fragment key={item.key.id}><TableRow data-key-id={item.key.id} data-state={selectedId === item.key.id ? "selected" : undefined}>
          <TableCell><a className="key-manage-link" href={memberHref("keys",item.key.id)} data-member-key-toggle={item.key.id} aria-controls={`member-key-detail-${item.key.id}`} aria-expanded={selectedId === item.key.id} aria-current={selectedId === item.key.id ? "true" : undefined}><strong>{item.key.name ?? "未命名密钥"}</strong><code className="record-subline">{item.key.key_prefix}</code></a></TableCell>
          <TableCell>{scopeNames(item.key.scopes).map((id,index)=><Fragment key={id}>{index>0 && "、"}<span className="key-scope">{label(id)}</span></Fragment>)}{!item.key.scopes.length && "没有服务"}</TableCell><TableCell><Badge data-key-state={item.key.lifecycle.state}>{lifecycleLabels[item.key.lifecycle.state]}</Badge></TableCell>
          <TableCell>{shortDate(item.key.expires_at)}</TableCell><TableCell>{item.key.last_used_at ? shortDate(item.key.last_used_at) : "尚未使用"}</TableCell>
          <TableCell className="row-actions">{item.key.lifecycle.state === "active" && item.bindings.some(binding => binding.state === "ready") ? <Button asChild variant="ghost" size="icon"><a href={keySetupHref(memberHref("setup"),item.key)} aria-label={`配置客户端：${item.key.name ?? item.key.key_prefix}`} title="配置客户端"><Icon name="configure"/></a></Button> : null}<Button asChild variant="ghost" size="icon"><a href={memberHref("keys",item.key.id)} data-member-key-toggle={item.key.id} aria-controls={`member-key-detail-${item.key.id}`} aria-expanded={selectedId === item.key.id} aria-label={`管理密钥：${item.key.name ?? item.key.key_prefix}`} title="管理密钥"><Icon name="expand"/></a></Button></TableCell>
        </TableRow><TableRow className="member-key-expanded-row" id={`member-key-detail-${item.key.id}`} data-member-key-row={item.key.id} data-member-key-open={selectedId === item.key.id ? "true" : undefined} hidden={selectedId !== item.key.id}><TableCell colSpan={6}><KeyDetail item={item} now={now} ownerEmail={ownerEmail}/></TableCell></TableRow></Fragment>)}
        {selectedId && model.keys.known && !model.keys.value.some(item=>item.key.id===selectedId) ? <TableRow data-member-key-missing><TableCell colSpan={6}><p data-key-state="missing">没有这个密钥。<a href={memberHref("keys")}>查看密钥列表</a></p></TableCell></TableRow> : null}
        {selectedId && createRow}
      </TableBody></Table>
    {model.keys.known && model.keys.value.length > 0 ? <div className="member-bulk-actions"><Button variant="ghost" aria-label={`撤销${scope.label("全部密钥")}`} title={`撤销${scope.label("全部密钥")}`} popoverTarget="key-bulk-actions"><Icon name="revoke"/>撤销全部</Button><div id="key-bulk-actions" popover="auto" className="key-action-popover"><ConfirmForm ownerEmail={ownerEmail} action={`${scope.prefix}/ui/keys/revoke-all`} message={`撤销${scope.label("全部密钥")}？`} details="此账号的全部密钥将永久失效。其他账号的密钥仍按原状态认证。已开始的任务可能继续。" submitLabel={`撤销${scope.label("全部密钥")}`} quiet/></div></div> : null}
    </section>
  </div></>;
}
export function MemberUsagePage({model,credits}: {model:UsagePageModel;credits:ReadFact<SurfaceCreditState[]>}) {
  const scope = useMemberScope();
  const unlimited=credits.known && credits.value.length>0 && credits.value.every(state=>state.mode==="unlimited");
  return <><section className="allowances" aria-label="本月额度">
      <h1>{scope.label("用量")}</h1>
      {credits.known ? <>
        <details className="allowance-detail"><summary>{unlimited ? "本月不限 · 查看额度" : "本月剩余 · credits"}</summary>
          <p className="caption">当前自然月的额度不受日期和模型筛选影响。</p>
          <MemberQuotaPage states={credits} embedded/>
        </details>
        {!unlimited && <><div className="allowance-strip" aria-label="本月剩余额度">{credits.value.map(state=>{
          const service=state.surface_grant.split(":")[1]!;
          return <article key={service} data-surface={service}><strong>{label(service)}</strong>
            <b>{remainingLabel(state)}</b>
          </article>;
        })}</div>
        </>}
      </> : <p role="alert">本月额度暂时无法读取。<a href={model.searchUrl}>重新读取</a></p>}
    </section>
    <UsagePage model={model}/></>;
}
export function MemberSetupPage({client,selected,unavailable}: {unavailable?:boolean;client?:"codex"|"grok"|"xai";selected?:{id:string;name:string|null;prefix:string;available:string[]}}) {
  const scope = useMemberScope();
  return <><header className="page-head"><h1>{scope.service ? scope.label("客户端配置") : "客户端配置"}</h1><Button asChild variant="outline"><a href={scope.href("keys")}><Icon name="keys"/>管理密钥</a></Button></header>
    {unavailable && <p role="alert">无法确认所选密钥及其服务范围。下方仅提供通用本机配置。<a href={scope.href("keys")}>检查密钥</a></p>}
    {selected && <section className="selected-setup" aria-label="配置已有密钥">
      <h2>{selected.name??"未命名密钥"} · <code>{selected.prefix}</code></h2>
      <p>使用已保存的完整密钥在本机生成配置。请核对前缀，生成文件不会验证连接。</p>
      <a href={scope.href("keys",selected.id)}>找不到完整密钥？查看更换选项<Icon name="arrow"/></a>
    </section>}
    <section className="member-setup-config" aria-label="本机配置"><SyncTask recoveryHref={scope.href} client={client} available={selected?.available}/></section></>;
}
export function MemberSecretPage(props:{token:string;files:readonly ClientSetupFile[];previousPrefix:string|null;oldKeyRemainsActive?:boolean;keyId?:string;keyPrefix:string}) {
  const scope = useMemberScope(); const memberHref = scope.href;
  const title = props.previousPrefix ? "新密钥已创建" : "密钥已创建";
  return <article className="panel one-time-result" data-one-time-key="true" data-member-return={memberHref("keys",props.keyId)}>
    <h1>{scope.service ? `${scope.service.display_name} · ${title}` : title}</h1>
    <section className="one-time-save" aria-labelledby="one-time-save-heading">
      <h2 id="one-time-save-heading">现在保存一次性密钥</h2>
      <p className="lede">请现在复制或选择密钥，保存到安全位置。离开这个页面后不会再显示。</p>
      <CopySecretIsland control={{token:props.token}}/>
      <p className="note">新密钥前缀：<code data-new-key-prefix="">{props.keyPrefix}</code></p>
    </section>
    {props.previousPrefix && <p className="note" data-previous-key-active={String(Boolean(props.oldKeyRemainsActive))}>上一个密钥 <code data-old-key-prefix="">{props.previousPrefix}</code> {props.oldKeyRemainsActive ? "仍可认证，直到到期或另行撤销。请验证新密钥后再单独撤销旧密钥。" : "不会因为这次更换恢复有效。"}</p>}
    {props.files.map(file=><section key={file.client} data-client-setup={file.client}><h2>{file.clientLabel}</h2><p>将 <code>{file.filename}</code> 中的选项合并到 <code>{file.installTarget}</code>。先备份原配置。</p><div className="credential-actions"><Button asChild variant="outline"><a href={`data:text/plain;charset=utf-8,${encodeURIComponent(file.content)}`} download={file.filename}>下载 {file.filename}</a></Button><InfoPopover id={`created-file-${file.client}`} label="查看配置内容"><pre>{file.content}</pre></InfoPopover></div></section>)}
    <p className="note">新密钥尚无任务验证记录。安装配置后，可从密钥详情核对第一次请求。</p><p><Button asChild variant="link"><a href={memberHref("keys",props.keyId)}>管理新密钥</a></Button></p>
  </article>;
}
export function MemberUnavailablePage({retryUrl}:{retryUrl:string}) {
  return <section className="gate" data-read-state="unavailable" role="alert"><h1>页面暂时打不开</h1><p>没有读到当前数据，请稍后重试。</p><Button asChild><a href={retryUrl}>再试一次</a></Button></section>;}
export function MemberMissingPage() {const scope = useMemberScope(); const memberHref = scope.href; return <section className="gate"><h1>没有这个页面</h1><p>请从导航中选择页面。</p><Button asChild><a href={memberHref("home")}>返回首页</a></Button></section>;}
