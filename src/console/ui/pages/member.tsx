import { planOkEvidence } from "../../plan-labels";
import { Fragment } from "react";
import { generateId } from "../../../crypto";
import { memberKeyAction } from "../../member-routes";
import { formatNumber, formatOperatorInstant, formatRecentInstant } from "../../format";
import { keyLifecycleLabel } from "../../key-label";
import { productLabel, type ClientSetupFile, type ProductAccessId } from "../../client-setup";
import { type MemberAccessModel, type MemberKeyFact, verificationSurface } from "../../member-access";
import { useMemberScope } from "../../member-scope";
import { KEY_FAMILY_CAP } from "../../../auth/bindings";
import { Button } from "../components/button";
import { ConfirmationFallback } from "../fields";
import { CopySecretIsland, MemberKeyFormIsland, TaskEditorIsland } from "../islands";
import { type CheckControl, type SelectControl } from "../models";
import { SyncTask } from "../key-detail";
import { Badge } from "../components/badge";
import { InfoPopover } from "../components/info-popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { Icon } from "../icon";
import { StateWord } from "../timeline-list";
import { consoleErrorMessage } from "../messages";
import { SECTION } from "../../sections";
import { MemberPageHead, SETTINGS_INTRO } from "./member-home";

const label = (surface: string) => productLabel(surface) ?? surface;
const scopeNames = (scopes: readonly string[]) => scopes.map(scope => scope.split(":")[1] ?? scope);
function keySetupHref(scope: ReturnType<typeof useMemberScope>, key: MemberKeyFact["key"], surface?: string): string {
  const clients = scopeNames(key.scopes);
  return scope.location("keys", {key: key.id, client: surface ?? (clients.length===1 ? clients[0] : undefined)}) + "#member-client-setup";
}
const shortDate = (value: string) => instant(value).slice(0, 10);
function instant(value: string | null): string {
  return value ? formatOperatorInstant(value) : "未记录";
}
function expiryControl(now:Date,id:string):SelectControl {
  return {id,name:"expires_at",label:"有效期",required:false,value:"",options:[30,90,180,365].map(days=>({value:days===90?"":new Date(now.getTime()+days*86400000).toISOString(),label:`${days} 天`,disabled:false}))};
}
function ReturnField({keyId}: {keyId?:string}) {
  const scope = useMemberScope(); const memberHref = scope.href; return <input type="hidden" name="key_return" value={memberHref("keys",keyId)}/>; }
/** Revocation names the owning account in its confirmation. Inside the key's action group it
 * reads like its siblings; as the only commit of the bulk popover it is that panel's primary action. */
function RevokeForm({action,message,details,submitLabel,keyId,primary=false,ownerEmail}: {ownerEmail:string;action:string;message:string;details?:string;submitLabel:string;keyId?:string;primary?:boolean}) {
  const scope = useMemberScope();
  const owner = scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）` : `个人账号 ${ownerEmail}`;
  message = `${message} ${owner}。`;
  return <form className="member-form" method="post" action={action} data-confirmation={message} data-confirmation-details={details}><ReturnField keyId={keyId}/><ConfirmationFallback message={message} details={details}/><Button type="submit" variant={primary ? "destructive" : "ghost"}>{primary ? null : <Icon name="revoke"/>}{submitLabel}</Button></form>;
}
function TaskEvidence({item,requestsHref}: {item:MemberKeyFact;requestsHref:string}) {
  return <section className="key-task-evidence" aria-label="这个密钥的任务记录"><h3>最近任务请求结果</h3>
    {!item.tasks.known?<p>任务记录暂时无法读取。</p>:scopeNames(item.key.scopes).map(surface=>{
      const rows=item.tasks.known?item.tasks.value.filter(row=>verificationSurface(row.plan_id)===surface):[];
      const success=rows.map(row=>row.last_success_at).filter((value):value is string=>value!==null).sort().at(-1);
      const accepted=rows.some(row=>row.last_success_at===success && planOkEvidence(row.plan_id)==="http_acceptance");
      const failure=rows.map(row=>row.last_failure_at).filter((value):value is string=>value!==null).sort().at(-1);
      return <div className="key-task-row" key={surface} data-key-task={surface}><strong>{label(surface)}</strong><div className="key-task-times">{success ? <time dateTime={success} data-tone={accepted?undefined:"ok"}>{accepted?"请求已接受 ":"请求记录成功 "}{instant(success)}</time> : <span data-task-success="none">未记录成功请求</span>}{failure ? <time dateTime={failure} data-tone="bad">请求记录失败 {instant(failure)}</time> : null}</div></div>;
    })}
    <a className="action-link" href={requestsHref}>查看这把密钥的请求<Icon name="arrow"/></a>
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
    {/* The row above names the key and is its only open/close control. */}
    <h2 className="sr-only">{key.name ?? "未命名密钥"}</h2>
    {/* Expiry and last use are in the key's own row; the detail adds only what the row does not show. */}
    <dl className="key-facts"><div><dt>创建</dt><dd>{instant(key.created_at)}</dd></div></dl>
    <TaskEvidence item={item} requestsHref={scope.location("requests", {key: key.id})}/>
    {item.family.relatives.length > 0 && <section className="key-related-versions" aria-label="同一密钥的其他版本">
      <h3>同一密钥的其他版本</h3>
      <ul className="grid gap-2">{item.family.relatives.map(other => <li key={other.id} className="flex flex-wrap items-center gap-2">
        <a href={memberHref("keys",other.id)} data-member-key-toggle={other.id}><code>{other.prefix}</code></a>
        <Badge data-related-key-state={other.state} data-tone={other.state === "active" ? "ok" : ["paused","expired","revoked"].includes(other.state) ? "bad" : undefined}>{keyLifecycleLabel({state: other.state})}</Badge>
      </li>)}</ul>
      <p className="caption">新旧密钥需要分别撤销。</p>
    </section>}
    <section className="key-diagnosis" aria-label="连接和权限"><h3>连接和权限</h3>
      {item.bindings.map(binding => {
        const check=item.preflight.find(test=>test.surface===binding.surface);
        const permission=check?.entitlement==="eligible" ? "服务已开放" : check?.entitlement==="zero" ? "额度为 0" :
          !check || check.entitlement==="unknown" ? "服务权限未知" : "服务未开放";
        return <div key={binding.surface} role={binding.state === "unknown" ? "alert" : undefined} data-binding-surface={binding.surface} data-binding-state={binding.state}>
          <strong>{label(binding.surface)}</strong> · {permission} · {{"not-granted":"此密钥的连接未获授权，请联系管理员",paused:"连接已暂停接收请求，请联系管理员",missing:"未绑定连接，请联系管理员",unavailable:"绑定连接需管理员处理","personal-reauth":<a href={memberHref("credentials")}>在个人订阅重新授权</a>,unknown:<a href={memberHref("keys",key.id)}>重新读取绑定状态</a>,ready:"已绑定连接"}[binding.state]}
          {binding.state==="ready" && check?.entitlement==="eligible" && key.lifecycle.state==="active" && !serviceDisabled &&
            <a className="action-link" href={keySetupHref(scope,key,binding.surface)}>核对客户端配置<Icon name="arrow"/></a>}
        </div>;
      })}
      <p className="caption">绑定状态不能证明调用成功。<a className="action-link" href={memberHref("usage")}>核对本月剩余额度<Icon name="arrow"/></a></p>
    </section>
    <div className="key-edit-actions">
      <TaskEditorIsland control={{id:`rename-${key.id}`,label:"重命名",icon:"edit",action:memberKeyAction("rename",scope.prefix,key.id),submitLabel:"保存名称",fields:[{label:"密钥名称",name:"name",value:key.name ?? "",required:true,maxLength:64}],hidden}}/>
      {item.replacement.allowed && !serviceDisabled ? <TaskEditorIsland control={{id:`replace-${key.id}`,label:"更换密钥",icon:"refresh",action:memberKeyAction("replace",scope.prefix,key.id),submitLabel:"更换",fields:[],select:expiryControl(now,`replace-expiry-${key.id}`),hidden:{...hidden,submission_id:generateId("submit")},confirmation:scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）：${replaceMessage}` : replaceMessage,confirmationDetails:replaceDetails,replacedKeyState:key.lifecycle.state}}/> : key.status === "active" ? <p className="caption" data-replacement-state={replacementReason}>{replacementHint}</p> : null}
      {key.status !== "revoked" ? <RevokeForm ownerEmail={ownerEmail} action={memberKeyAction("revoke",scope.prefix,key.id)} keyId={key.id} message={`撤销「${key.name ?? "未命名密钥"}」的密钥？`} details={`公开前缀 ${key.key_prefix}。这把密钥永久失效，后续新请求将被拒绝。其他密钥仍按原状态认证。已开始的请求或外部任务可能继续。`} submitLabel="撤销密钥"/> : null}
    </div>
  </section>;
}
export function MemberKeysPage({model, now, selectedId, ownerEmail, personalCodex = [], client, connection}: {connection?:string|null;client?:string;model:MemberAccessModel;now:Date;selectedId:string|null;ownerEmail:string;personalCodex?: readonly {id:string;label:string}[]}) {
  const scope = useMemberScope(); const memberHref = scope.href;
  // A row toggle opens its key; on the open row the same control closes to the collection.
  const toggleHref = (id: string) => memberHref("keys", selectedId === id ? undefined : id);
  const eligiblePersonal = model.personalCodex && personalCodex.length > 0;
  const sharedCodex = model.surfaces.some(fact => fact.id === "codex" && fact.default === "configured");
  const staleConnection = !!connection && (!eligiblePersonal || !personalCodex.some(item=>item.id===connection));
  const automatic = client==="codex" && !sharedCodex && personalCodex.length===1 ? personalCodex[0]!.id : "";
  const canCreate = !staleConnection && model.canCreate && scope.service?.status !== "disabled";
  const codexConnection: SelectControl | undefined = eligiblePersonal && !staleConnection ? {
    id: "member-key-codex-connection", name: "personal_codex_id", label: "Codex 使用的连接", value: connection || automatic, required: !sharedCodex,
    options: [
      {value: "", label: sharedCodex ? "组织共享连接（默认）" : "请选择个人连接", disabled: false},
      ...personalCodex.map(({id, label}) => ({value: id, label, disabled: false}))
    ]
  } : undefined;
  const surfaces:CheckControl[] = model.surfaces.map(fact=>
    ({name:"surfaces",value:fact.id,label:label(fact.id),disabled:!fact.selectable,checked:canCreate && fact.selectable && client===fact.id}));
  const requested = surfaces.find(option=>option.value===client);
  const choice = !requested || requested.checked ? "" : `目前不能为 ${requested.label} 创建密钥。`;
  const capacity = model.capacity === "unknown" ? "密钥数量暂时无法读取。" : model.capacity === "key_family_cap" ? consoleErrorMessage("key_family_cap") : "";
  const conditions = model.surfaces.filter(fact => !fact.selectable).map(fact => `${label(fact.id)}：${fact.entitlement === "unknown" || fact.default === "unknown" ? "创建条件无法读取" : fact.default === "not-granted" ? "新密钥的连接未获授权，请联系管理员" : fact.entitlement === "disabled" ? "服务未开放" : fact.entitlement === "zero" ? "额度为 0" : "默认连接需管理员处理"}`).join("；");
  // A first key opens its creation form; otherwise it opens on request.
  const firstKey = model.keys.known && model.keys.value.length===0 && canCreate && !selectedId;
  const createRow = <TableRow id="member-key-create-row" className="member-key-expanded-row" data-member-create-row data-client={client ?? ""} data-first-key={firstKey ? "true" : undefined}><TableCell colSpan={6}><MemberKeyFormIsland model={{action:memberKeyAction("create",scope.prefix),returnHref:memberHref("keys"),submissionId:generateId("submit"),surfaces,codexConnection,expiry:expiryControl(now,"member-key-expiry"),canCreate,lead:[choice,scope.service?.status === "disabled" ? "服务账号已停用。" : "",capacity,conditions].filter(Boolean).join(" ") || null}}/></TableCell></TableRow>;
  const live = model.keys.known ? new Set(model.keys.value.filter(item => item.key.lifecycle.state === "active").map(item => item.key.family_id ?? item.key.id)).size : null;
  const selected = model.keys.known ? model.keys.value.find(item => item.key.id === selectedId && item.key.lifecycle.state === "active") : undefined;
  const available = selected?.bindings.filter(binding => binding.state === "ready").map(binding => binding.surface);
  const setupClient = (client && (!available || available.includes(client as never)) ? client : available?.length === 1 ? available[0] : undefined) as ProductAccessId | undefined;
  const bindingNote: Record<string, string> = {"not-granted":"连接未获授权",paused:"连接已暂停",missing:"未绑定连接",unavailable:"连接需管理员处理","personal-reauth":"个人订阅需重新授权",unknown:"绑定状态未知"};
  return <>
    <MemberPageHead section="settings" view="keys" intro={scope.service ? "这个服务账号的密钥和客户端配置。" : SETTINGS_INTRO} />
    <div className="page-grid">
    <div className="member-key-workspace span-12" data-selected-key={String(Boolean(selectedId))}>
    <section className="sheet member-key-inventory" id={SECTION.memberKeyInventory} tabIndex={-1} aria-labelledby="member-key-title" data-member-key-collection={memberHref("keys")}>
      <header className="sheet-head"><h2 id="member-key-title">{scope.service ? "密钥" : "我的密钥"}</h2>
        <div className="member-key-header-actions">{live !== null ? <span className="caption">{formatNumber(live)} / {formatNumber(KEY_FAMILY_CAP)}</span> : null}
          <Button asChild><a href="#member-key-form" data-member-create-toggle aria-controls="member-key-create-row" aria-expanded={Boolean(firstKey)} aria-label="创建密钥"><Icon name="keys"/>创建密钥</a></Button>
        </div>
      </header>
      {staleConnection && <p className="sheet-pad" role="alert">此连接已失效或无法读取。<a href={memberHref("credentials")}>重新选择个人订阅</a></p>}
      <Table className="member-keys-table" aria-labelledby="member-key-title"><TableHeader><TableRow><TableHead>名称</TableHead><TableHead>服务与连接</TableHead><TableHead>到期</TableHead><TableHead>最近使用</TableHead><TableHead>状态</TableHead><TableHead className="member-key-actions-head">操作</TableHead></TableRow></TableHeader><TableBody>
        {!selectedId && createRow}
        {!model.keys.known ? <TableRow><TableCell colSpan={6}><p role="alert" data-read-state="unknown">密钥列表暂时无法读取。<a href={memberHref("keys",selectedId ?? undefined)}>重新读取</a></p></TableCell></TableRow> : model.keys.value.length === 0 ? <TableRow><TableCell colSpan={6}><p className="empty">{canCreate ? "还没有密钥。创建第一把密钥。" : "还没有密钥。当前不能创建，展开创建区域查看条件。"}</p></TableCell></TableRow> : model.keys.value.map(item=>{
          const days = Math.ceil((Date.parse(item.key.expires_at) - now.getTime()) / 86_400_000);
          const notes = item.key.lifecycle.state === "active" ? item.bindings.filter(binding => binding.state !== "ready").map(binding => `${label(binding.surface)} ${bindingNote[binding.state]}`) : [];
          const state = item.key.lifecycle.state !== "active" ? {tone: "no" as const, label: keyLifecycleLabel(item.key.lifecycle)} : days <= 14 ? {tone: "warn" as const, label: "将到期"} : {tone: "ok" as const, label: "有效"};
          return <Fragment key={item.key.id}><TableRow data-key-id={item.key.id} data-state={selectedId === item.key.id ? "selected" : undefined}>
          <TableCell><a className="key-manage-link" href={toggleHref(item.key.id)} data-member-key-toggle={item.key.id} aria-controls={`member-key-detail-${item.key.id}`} aria-expanded={selectedId === item.key.id} aria-current={selectedId === item.key.id ? "true" : undefined}><strong>{item.key.name ?? "未命名密钥"}</strong><code className="record-subline">{item.key.key_prefix}</code></a></TableCell>
          <TableCell><span className="two-line"><span>{scopeNames(item.key.scopes).map((id,index)=><Fragment key={id}>{index>0 && "、"}<span className="key-scope">{label(id)}</span></Fragment>)}{!item.key.scopes.length && "没有服务"}</span>{notes.length ? <span className="caption">{notes.join("；")}</span> : null}</span></TableCell>
          <TableCell><span className="two-line"><time dateTime={item.key.expires_at} title={instant(item.key.expires_at)}>{shortDate(item.key.expires_at)}</time>{item.key.lifecycle.state === "active" ? <span className="caption">{formatNumber(Math.max(days, 0))} 天后</span> : null}</span></TableCell>
          <TableCell>{item.key.last_used_at ? <time dateTime={item.key.last_used_at} title={instant(item.key.last_used_at)}>{formatRecentInstant(item.key.last_used_at, now)}</time> : "尚未使用"}</TableCell>
          <TableCell><span data-key-state={item.key.lifecycle.state}><StateWord {...state}/></span></TableCell>
          <TableCell className="row-actions">{item.key.lifecycle.state === "active" && item.bindings.some(binding => binding.state === "ready") ? <Button asChild variant="ghost" size="icon"><a href={keySetupHref(scope,item.key)} aria-label={`配置客户端：${item.key.name ?? item.key.key_prefix}`} title="配置客户端"><Icon name="configure"/></a></Button> : null}<Button asChild variant="ghost" size="icon"><a href={toggleHref(item.key.id)} data-member-key-toggle={item.key.id} aria-controls={`member-key-detail-${item.key.id}`} aria-expanded={selectedId === item.key.id} aria-label={`管理密钥：${item.key.name ?? item.key.key_prefix}`} title="管理密钥"><Icon name="expand"/></a></Button></TableCell>
        </TableRow><TableRow className="member-key-expanded-row" id={`member-key-detail-${item.key.id}`} data-member-key-row={item.key.id} data-member-key-open={selectedId === item.key.id ? "true" : undefined} hidden={selectedId !== item.key.id}><TableCell colSpan={6}><KeyDetail item={item} now={now} ownerEmail={ownerEmail}/></TableCell></TableRow></Fragment>;})}
        {selectedId && model.keys.known && !model.keys.value.some(item=>item.key.id===selectedId) ? <TableRow data-member-key-missing><TableCell colSpan={6}><p data-key-state="missing">没有这个密钥。<a href={memberHref("keys")}>查看密钥列表</a></p></TableCell></TableRow> : null}
        {selectedId && createRow}
      </TableBody></Table>
      <div className="sheet-foot"><span className="caption">更换会创建一把同样设置的新密钥。重命名、更换和撤销在每把密钥的详情里。</span>
      {model.keys.known && model.keys.value.length > 0 ? <div className="member-bulk-actions"><Button variant="ghost" aria-label={`撤销${scope.label("全部密钥")}`} title={`撤销${scope.label("全部密钥")}`} popoverTarget="key-bulk-actions"><Icon name="revoke"/>撤销全部</Button><div id="key-bulk-actions" popover="auto" className="key-action-popover"><RevokeForm ownerEmail={ownerEmail} action={memberKeyAction("revoke-all",scope.prefix)} message={`撤销${scope.label("全部密钥")}？`} details="此账号的全部密钥将永久失效。其他账号的密钥仍按原状态认证。已开始的任务可能继续。" submitLabel={`撤销${scope.label("全部密钥")}`} primary/></div></div> : null}</div>
    </section>
    </div>
    <section className="sheet span-8" id="member-client-setup" tabIndex={-1} aria-labelledby="member-client-title">
      <div className="sheet-head"><h2 id="member-client-title">配置客户端</h2></div>
      <div className="sheet-pad">
        {selected ? <p>为 <strong>{selected.key.name ?? "未命名密钥"}</strong> · <code>{selected.key.key_prefix}</code> 生成本机配置。使用创建时保存的完整密钥；生成的文件不会验证连接。<a href={memberHref("keys")}>改为通用配置</a></p>
          : <p>选择客户端，生成本机配置文件，再填入创建时复制的密钥。要为某把密钥生成，点它那一行的配置按钮。</p>}
        <SyncTask recoveryHref={view => scope.href(view)} newKeyHref={client => scope.location("keys", {client})} client={setupClient} available={available}/>
        <p className="caption">配置好后发一次请求，结果会出现在「记录」里。没有出现，说明请求没有到达 Relay。</p>
      </div>
      <div className="sheet-foot"><span className="caption">密钥只在创建时显示一次；找不到完整密钥时，更换一把。</span><a className="text-link" href={scope.href("requests")}>{scope.service ? "查看请求" : "查看我的请求"}<Icon name="arrow"/></a></div>
    </section>
    <section className="sheet span-4" aria-labelledby="member-key-rules">
      <div className="sheet-head"><h2 id="member-key-rules">密钥规则</h2></div>
      <ul className="value-rows">{["密钥内容只在创建时显示一次", "默认 90 天到期", `同时最多 ${formatNumber(KEY_FAMILY_CAP)} 把有效密钥`, "新密钥绑定到当时的默认连接"].map(rule => <li key={rule}><span>{rule}</span><Icon name="check"/></li>)}</ul>
    </section>
    </div>
  </>;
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
