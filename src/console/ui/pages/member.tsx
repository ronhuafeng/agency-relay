import { planOkEvidence } from "../../plan-labels";
import { Fragment } from "react";
import { generateId } from "../../../crypto";
import { memberKeyAction } from "../../member-routes";
import { formatNumber, formatOperatorInstant, formatRecentInstant, personalConnectionLabel } from "../../format";
import type { PersonalAccount } from "../../../codex/personal-subscriptions";
import { KEY_CAP_RULE, KEY_OVERLAP, keyStateWord } from "../../key-label";
import { ENVIRONMENT_INSTALL, PRODUCT_ACCESS, type ClientSetupFile, type ProductAccessId } from "../../client-setup";
import { surfaceOf, type SurfaceId } from "../../../plans/execution-plans";
import { activeKeyFamilies, type MemberAccessModel, type MemberKeyFact, verificationSurface } from "../../member-access";
import { CONNECTION_CAUSE } from "../../attention-copy";
import { useMemberScope } from "../../member-scope";
import { KEY_FAMILY_CAP } from "../../../auth/key-state";
import { Button } from "../components/button";
import { ConfirmationFallback } from "../fields";
import { CopySecretIsland, MemberKeyFormIsland, TaskEditorIsland } from "../islands";
import { type CheckControl, type SelectControl } from "../models";
import { SyncTask } from "../key-detail";
import { Badge } from "../components/badge";
import { InfoPopover } from "../components/info-popover";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { Icon } from "../icon";
import { StateWord } from "../state-word";
import { consoleErrorMessage } from "../messages";
import { SECTION } from "../../sections";
import { MemberPageHead } from "../member-head";

const label = (surface: SurfaceId) => PRODUCT_ACCESS[surface].label;
const scopeNames = (scopes: readonly string[]) => scopes.map(surfaceOf);
function keySetupHref(scope: ReturnType<typeof useMemberScope>, key: MemberKeyFact["key"], surface?: string): string {
  const clients = scopeNames(key.grants);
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
  const scope = useMemberScope(); const memberHref = scope.href; return <input type="hidden" name="return" value={memberHref("keys",keyId)}/>; }
/** Revocation names the owning account in its confirmation; `scopeLabel` names what a short label leaves out. */
function RevokeForm({action,message,details,submitLabel,scopeLabel,keyId,ownerEmail}: {ownerEmail:string;action:string;message:string;details?:string;submitLabel:string;scopeLabel?:string;keyId?:string}) {
  const scope = useMemberScope();
  const owner = scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）` : `个人账号 ${ownerEmail}`;
  message = `${message} ${owner}。`;
  return <form className="member-form" method="post" action={action} data-confirmation={message} data-confirmation-details={details}><ReturnField keyId={keyId}/><ConfirmationFallback message={message} details={details}/><Button type="submit" variant="danger" aria-label={scopeLabel} data-confirm-label={scopeLabel}><Icon name="revoke"/>{submitLabel}</Button></form>;
}
function TaskEvidence({item,requestsHref}: {item:MemberKeyFact;requestsHref:string}) {
  const memberHref = useMemberScope().href;
  return <section className="key-task-evidence" aria-label="这个密钥的任务记录"><h3>最近任务结果</h3>
    {!item.tasks.known?<p role="alert">任务记录暂时无法读取。<a href={memberHref("keys",item.key.id)}>重新读取</a></p>:scopeNames(item.key.grants).map(surface=>{
      const rows=item.tasks.known?item.tasks.value.filter(row=>verificationSurface(row.plan_id)===surface):[];
      const success=rows.map(row=>row.last_success_at).filter((value):value is string=>value!==null).sort().at(-1);
      const accepted=rows.some(row=>row.last_success_at===success && planOkEvidence(row.plan_id)==="http_acceptance");
      const failure=rows.map(row=>row.last_failure_at).filter((value):value is string=>value!==null).sort().at(-1);
      return <div className="key-task-row" key={surface} data-key-task={surface}><strong>{label(surface)}</strong><div className="key-task-times">{success ? <time dateTime={success} data-tone={accepted?undefined:"ok"}>{accepted?"HTTP 已接受 ":"最近成功 "}{instant(success)}</time> : null}{failure ? <time dateTime={failure} data-tone="bad">最近失败 {instant(failure)}</time> : null}{success || failure ? null : <span data-task-success="none">尚无记录</span>}</div></div>;
    })}
    <a className="action-link" href={requestsHref}>查看这把密钥的请求<Icon name="arrow"/></a>
  </section>;
}
type BindingState = MemberKeyFact["bindings"][number]["state"];
/** Why a key's binding does not serve now, in the one wording of its row, its detail and its client configuration. */
const BINDING_NOTE: Record<Exclude<BindingState, "ready">, string> = {"not-granted":"连接未获授权，请联系管理员",paused:CONNECTION_CAUSE.paused,missing:"未绑定连接，请联系管理员",unavailable:CONNECTION_CAUSE.unavailable,"personal-reauth":"个人订阅需重新授权",unknown:"绑定状态未知"};
const bindingNote = (state: BindingState) => state === "ready" ? null : BINDING_NOTE[state];
/** What the member can do about it themselves. */
function bindingStep(scope: ReturnType<typeof useMemberScope>, keyId: string, state: BindingState) {
  return state === "personal-reauth" ? <a href={scope.href("credentials")}>重新授权</a> : state === "unknown" ? <a href={scope.href("keys", keyId)}>重新读取</a> : null;
}
/** Which services' allowances refuse a replacement, and the key that can be created instead. */
function policyHint(item: MemberKeyFact, creatable: readonly SurfaceId[]): string {
  const refused = item.preflight.filter(({entitlement}) => entitlement === "zero" || entitlement === "disabled").map(({surface, entitlement}) => `${label(surface)} ${entitlement === "zero" ? "额度为 0" : "未开放"}`);
  const others = scopeNames(item.key.grants).filter(surface => creatable.includes(surface)).map(label);
  return `${refused.join("、")}，请管理员开通后再更换${others.length ? `，或创建只含 ${others.join("、")} 的密钥` : ""}。`;
}
/** `creatable`: the services a new key can include now. */
function KeyDetail({item,now,ownerEmail,creatable}: {item:MemberKeyFact;now:Date;ownerEmail:string;creatable:readonly SurfaceId[]}) {
  const scope = useMemberScope(); const memberHref = scope.href; const key = item.key;
  const hidden = {return: memberHref("keys",key.id)};
  const serviceDisabled = scope.service?.status === "disabled";
  const reconnectBinding = item.bindings.some(binding => binding.state === "personal-reauth");
  const replacementReason = serviceDisabled ? "service-disabled" : item.replacement.reason ?? "unknown";
  const replacementHint = serviceDisabled ? "服务账号已停用，无法更换密钥。"
    : item.replacement.allowed === null ? "更换条件无法读取"
    : item.replacement.reason === "capacity" ? consoleErrorMessage("key_family_cap")
    : item.replacement.reason === "family" ? consoleErrorMessage("key_family_overlap")
    : item.replacement.reason === "permission" ? "此密钥的 xAI 连接未获授权。请联系管理员。"
    : item.replacement.reason === "binding" ? reconnectBinding ? "重新授权个人订阅后可更换密钥" : "绑定连接需管理员处理"
    : policyHint(item, creatable);
  // A service that works needs no line here: the key's row already names it.
  const limited = key.lifecycle.state !== "active" ? [] : item.bindings.map(binding => {
    const entitlement = item.preflight.find(test => test.surface === binding.surface)?.entitlement ?? "unknown";
    return {binding, permission: entitlement === "eligible" ? null : entitlement === "zero" ? "额度为 0，只能使用不计额度的操作" : entitlement === "unknown" ? "服务权限暂时无法读取" : "服务未开放"};
  }).filter(({binding, permission}) => permission !== null || binding.state !== "ready");
  const replaceMessage = `更换 ${key.key_prefix}？将创建一把新密钥，只显示一次。`;
  const replaceDetails = key.lifecycle.state === "active" ? "旧密钥在撤销或到期前仍可用。" : "旧密钥不会恢复有效。";
  return <section className="member-key-detail" data-key-detail={key.id} aria-label={`管理密钥 ${key.name}`}>
    {/* The row above names the key and is its only open/close control. */}
    <h2 className="sr-only">{key.name}</h2>
    {/* Expiry and last use are in the key's own row; the detail adds only what the row does not show. */}
    <dl className="key-facts"><div><dt>创建</dt><dd>{instant(key.created_at)}</dd></div></dl>
    <TaskEvidence item={item} requestsHref={scope.location("requests", {key: key.id})}/>
    {item.family.relatives.length > 0 && <section className="key-related-versions" aria-label="同一密钥的其他版本">
      <h3>同一密钥的其他版本</h3>
      <ul className="grid gap-2">{item.family.relatives.map(other => { const word = keyStateWord(other, other.expires_at, now.getTime()); return <li key={other.id} className="flex flex-wrap items-center gap-2">
        <a href={memberHref("keys",other.id)} data-member-key-toggle={other.id}><code>{other.prefix}</code></a>
        <Badge data-related-key-state={word.hook} data-tone={word.tone}>{word.label}</Badge>
      </li>; })}</ul>
      <p className="caption">新旧密钥需要分别撤销。</p>
    </section>}
    {limited.length > 0 && <section className="key-diagnosis" aria-label="连接和权限"><h3>现在不能使用的服务</h3>
      {limited.map(({binding, permission}) => <div key={binding.surface} role={binding.state === "unknown" ? "alert" : undefined} data-binding-surface={binding.surface} data-binding-state={binding.state}>
        <strong>{label(binding.surface)}</strong> · {[permission, bindingNote(binding.state), bindingStep(scope, key.id, binding.state)].filter(Boolean).map((part, index) => <Fragment key={index}>{index > 0 && " · "}{part}</Fragment>)}
      </div>)}
    </section>}
    <div className="key-edit-actions">
      <TaskEditorIsland control={{id:`rename-${key.id}`,label:"重命名",icon:"edit",action:memberKeyAction("rename",scope.prefix,key.id),submitLabel:"保存名称",fields:[{label:"密钥名称",name:"name",value:key.name,required:true,maxLength:64}],hidden}}/>
      {item.replacement.allowed && !serviceDisabled ? <TaskEditorIsland control={{id:`replace-${key.id}`,label:"更换密钥",icon:"refresh",action:memberKeyAction("replace",scope.prefix,key.id),submitLabel:"更换",fields:[],select:expiryControl(now,`replace-expiry-${key.id}`),hidden:{...hidden,submission_id:generateId("submit")},confirmation:scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）：${replaceMessage}` : replaceMessage,confirmationDetails:replaceDetails,replacedKeyState:key.lifecycle.state}}/> : key.status === "active" ? <p className="caption" data-replacement-state={replacementReason}>{replacementHint}</p> : null}
      {key.status !== "revoked" ? <RevokeForm ownerEmail={ownerEmail} action={memberKeyAction("revoke",scope.prefix,key.id)} keyId={key.id} message={`撤销「${key.name}」的密钥？`} details={`公开前缀 ${key.key_prefix}。撤销后不能恢复，新请求会被拒。其他密钥不受影响。已开始的请求和外部任务可能继续。`} submitLabel="撤销密钥"/> : null}
    </div>
  </section>;
}
export function MemberKeysPage({model, now, selectedId, ownerEmail, personalCodex = [], client, connection}: {connection?:string|null;client?:string;model:MemberAccessModel;now:Date;selectedId:string|null;ownerEmail:string;personalCodex?: readonly (PersonalAccount & {id:string})[]}) {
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
      {value: "", label: sharedCodex ? "团队连接（默认）" : "请选择个人连接", disabled: false},
      ...personalCodex.map(account => ({value: account.id, label: personalConnectionLabel(account), disabled: false}))
    ]
  } : undefined;
  const surfaces:CheckControl[] = model.surfaces.map(fact=>
    ({name:"surfaces",value:fact.id,label:label(fact.id),disabled:!fact.selectable,checked:canCreate && fact.selectable && client===fact.id}));
  const requested = surfaces.find(option=>option.value===client);
  const choice = !requested || requested.checked ? "" : `目前不能为 ${requested.label} 创建密钥。`;
  const capacity = model.capacity === "unknown" ? "密钥数量暂时无法读取。" : model.capacity === "key_family_cap" ? consoleErrorMessage("key_family_cap") : "";
  const conditions = model.surfaces.filter(fact => !fact.selectable).map(fact => `${label(fact.id)}：${fact.entitlement === "unknown" || fact.default === "unknown" ? "创建条件无法读取" : fact.default === "not-granted" ? "新密钥的连接未获授权，请联系管理员" : fact.entitlement === "disabled" ? "服务未开放" : fact.entitlement === "zero" ? "额度为 0" : "默认连接需管理员处理"}`).join("；");
  // A first key opens its creation form; otherwise it opens on request.
  const blocked = choice || (scope.service?.status === "disabled" ? "服务账号已停用。" : "") || capacity || (conditions && `${conditions}。`);
  const firstKey = model.keys.known && model.keys.value.length===0 && canCreate && !selectedId;
  const createRow = <TableRow id="member-key-create-row" className="member-key-expanded-row" data-member-create-row data-client={client ?? ""} data-first-key={firstKey ? "true" : undefined}><TableCell colSpan={6}><MemberKeyFormIsland model={{action:memberKeyAction("create",scope.prefix),returnHref:memberHref("keys"),submissionId:generateId("submit"),surfaces,codexConnection,expiry:expiryControl(now,"member-key-expiry"),canCreate,lead:[choice,scope.service?.status === "disabled" ? "服务账号已停用。" : "",capacity,conditions].filter(Boolean).join(" ") || null}}/></TableCell></TableRow>;
  const live = activeKeyFamilies(model.keys);
  const selected = model.keys.known ? model.keys.value.find(item => item.key.id === selectedId && item.key.lifecycle.state === "active") : undefined;
  const available = selected?.bindings.filter(binding => binding.state === "ready").map(binding => binding.surface);
  // A requested client this key cannot serve leaves the choice open: another is never picked in its place.
  const refusedClient = client && available && !available.includes(client as ProductAccessId) ? client as ProductAccessId : undefined;
  const setupClient = (refusedClient ? undefined : client ?? (available?.length === 1 ? available[0] : undefined)) as ProductAccessId | undefined;
  // With no usable service there is nothing to configure, so each one's reason takes the task's place.
  const unusable = selected && available ? selected.bindings.filter(binding => available.length === 0 || binding.surface === refusedClient) : [];
  return <>
    <MemberPageHead section="settings" view="keys" />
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
        {!model.keys.known ? <TableRow><TableCell colSpan={6}><p role="alert" data-read-state="unknown">密钥列表暂时无法读取。<a href={memberHref("keys",selectedId ?? undefined)}>重新读取</a></p></TableCell></TableRow> : model.keys.value.length === 0 ? <TableRow><TableCell colSpan={6}><p className="empty">{canCreate ? "还没有密钥。创建第一把密钥。" : `还没有密钥，现在也不能创建。${blocked}`}</p></TableCell></TableRow> : model.keys.value.map(item=>{
          const days = Math.ceil((Date.parse(item.key.expires_at) - now.getTime()) / 86_400_000);
          const notes = item.key.lifecycle.state === "active" ? item.bindings.filter(binding => binding.state !== "ready").map(binding => `${label(binding.surface)} ${bindingNote(binding.state)}`) : [];
          // Services under the connection they use, so a key on the member's own subscription is told from one on the team's.
          const connections = new Map<string, SurfaceId[]>();
          for (const {surface, via} of item.bindings) {
            const name = via === null ? "" : via === "team" ? "团队连接" : `个人订阅 · ${via.personal}`;
            connections.set(name, [...connections.get(name) ?? [], surface]);
          }
          const {hook, ...state} = keyStateWord(item.key.lifecycle, item.key.expires_at, now.getTime());
          return <Fragment key={item.key.id}><TableRow data-key-id={item.key.id} data-state={selectedId === item.key.id ? "selected" : undefined}>
          <TableCell><a className="key-manage-link" href={toggleHref(item.key.id)} data-member-key-toggle={item.key.id} aria-controls={`member-key-detail-${item.key.id}`} aria-expanded={selectedId === item.key.id} aria-current={selectedId === item.key.id ? "true" : undefined}><strong>{item.key.name}</strong><code className="record-subline">{item.key.key_prefix}</code></a>
            {item.key.lifecycle.state === "active" && item.family.liveSecrets > 1 ? <span className="caption" data-key-overlap="">{KEY_OVERLAP}</span> : null}</TableCell>
          <TableCell><span className="two-line">{[...connections].map(([via, surfaces]) => <Fragment key={via}><span>{surfaces.map((id,index)=><Fragment key={id}>{index>0 && "、"}<span className="key-scope">{label(id)}</span></Fragment>)}</span>{via && <span className="caption" data-key-connection="">{via}</span>}</Fragment>)}{!connections.size && "没有服务"}{notes.length ? <span className="caption">{notes.join("；")}</span> : null}</span></TableCell>
          <TableCell><span className="two-line"><time dateTime={item.key.expires_at} title={instant(item.key.expires_at)}>{shortDate(item.key.expires_at)}</time>{item.key.lifecycle.state === "active" ? <span className="caption">{formatNumber(Math.max(days, 0))} 天后</span> : null}</span></TableCell>
          <TableCell>{item.key.last_used_at ? <time dateTime={item.key.last_used_at} title={instant(item.key.last_used_at)}>{formatRecentInstant(item.key.last_used_at, now)}</time> : "尚未使用"}</TableCell>
          <TableCell><span data-key-state={hook}><StateWord {...state}/></span></TableCell>
          <TableCell className="row-actions">{item.key.lifecycle.state === "active" && item.bindings.some(binding => binding.state === "ready") ? <Button asChild variant="ghost" size="icon"><a href={keySetupHref(scope,item.key)} aria-label={`配置客户端：${item.key.name ?? item.key.key_prefix}`} title="配置客户端"><Icon name="configure"/></a></Button> : null}<Button asChild variant="ghost" size="icon"><a href={toggleHref(item.key.id)} data-member-key-toggle={item.key.id} aria-controls={`member-key-detail-${item.key.id}`} aria-expanded={selectedId === item.key.id} aria-label={`管理密钥：${item.key.name ?? item.key.key_prefix}`} title="管理密钥"><Icon name="expand"/></a></Button></TableCell>
        </TableRow><TableRow className="member-key-expanded-row" id={`member-key-detail-${item.key.id}`} data-member-key-row={item.key.id} data-member-key-open={selectedId === item.key.id ? "true" : undefined} hidden={selectedId !== item.key.id}><TableCell colSpan={6}><KeyDetail item={item} now={now} ownerEmail={ownerEmail} creatable={canCreate ? model.surfaces.filter(fact => fact.selectable).map(fact => fact.id) : []}/></TableCell></TableRow></Fragment>;})}
        {selectedId && model.keys.known && !model.keys.value.some(item=>item.key.id===selectedId) ? <TableRow data-member-key-missing><TableCell colSpan={6}><p data-key-state="missing">{selectedId.startsWith("key_ui_") ? "没有找到这次提交的新密钥。刷新后仍没有，就可以重新操作。" : "没有这个密钥。"}<a href={memberHref("keys")}>查看密钥列表</a></p></TableCell></TableRow> : null}
        {selectedId && createRow}
      </TableBody></Table>
      {model.keys.known ? <div className="sheet-foot"><span className="caption">{KEY_CAP_RULE}。</span>{model.keys.value.some(item => item.key.status !== "revoked") ? <div className="member-bulk-actions"><RevokeForm ownerEmail={ownerEmail} action={memberKeyAction("revoke-all",scope.prefix)} message={`撤销${scope.label("全部密钥")}？`} details={`${live ? `${formatNumber(live)} 把有效密钥会立即失效，` : ""}撤销后不能恢复。其他账号的密钥不受影响。已开始的请求和外部任务可能继续。`} submitLabel="撤销全部" scopeLabel={`撤销${scope.label("全部密钥")}`}/></div> : null}</div> : null}
    </section>
    </div>
    <section className="sheet span-12" id="member-client-setup" tabIndex={-1} aria-labelledby="member-client-title">
      <div className="sheet-head"><h2 id="member-client-title">配置客户端</h2></div>
      <div className="sheet-pad">
        {selected ? <p>为 <strong>{selected.key.name}</strong> · <code>{selected.key.key_prefix}</code> 生成本机配置。<a href={memberHref("keys")}>改为通用配置</a></p> : null}
        {refusedClient && !selected?.bindings.some(binding => binding.surface === refusedClient) ? <p role="alert" data-setup-client-unavailable={refusedClient}>这把密钥不包含 {label(refusedClient)}。</p> : null}
        {unusable.map(({surface, state}) => <p key={surface} role={surface === refusedClient ? "alert" : undefined} data-setup-client-unavailable={surface}>不能用这把密钥配置 {label(surface)}：{bindingNote(state)}。{bindingStep(scope, selected!.key.id, state)}</p>)}
        {available?.length === 0 ? null : <SyncTask recoveryHref={view => scope.href(view)} newKeyHref={client => scope.location("keys", {client})} client={setupClient} available={available}/>}
      </div>
      <div className="sheet-foot"><span className="caption">配置后发一次请求，结果会出现在请求记录里；没有出现，说明请求没有到达 Relay。</span><a className="text-link" href={scope.href("requests")}>{scope.service ? "查看请求" : "查看我的请求"}<Icon name="arrow"/></a></div>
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
      <p className="lede">离开这个页面后不会再显示。</p>
      <CopySecretIsland control={{token:props.token}}/>
      <p className="note">新密钥前缀：<code data-new-key-prefix="">{props.keyPrefix}</code></p>
    </section>
    {props.previousPrefix && <p className="note" data-previous-key-active={String(Boolean(props.oldKeyRemainsActive))}>上一个密钥 <code data-old-key-prefix="">{props.previousPrefix}</code> {props.oldKeyRemainsActive ? "仍可认证，直到到期或另行撤销。请验证新密钥后再单独撤销旧密钥。" : "不会因为这次更换恢复有效。"}</p>}
    {props.files.map(file=><section key={file.client} data-client-setup={file.client}><h2>{file.clientLabel}</h2><p>将 <code>{file.filename}</code> 中的选项{file.installTarget === null ? ENVIRONMENT_INSTALL : <>合并到 <code>{file.installTarget}</code>。先备份原配置。</>}</p><div className="credential-actions"><Button asChild variant="outline"><a href={`data:text/plain;charset=utf-8,${encodeURIComponent(file.content)}`} download={file.filename}>下载 {file.filename}</a></Button><InfoPopover id={`created-file-${file.client}`} label="查看配置内容"><pre>{file.content}</pre></InfoPopover></div></section>)}
    <p className="note">安装配置后，可在密钥详情核对第一次请求。</p><p><a className="text-link" href={memberHref("keys",props.keyId)}>管理新密钥<Icon name="arrow"/></a></p>
  </article>;
}
