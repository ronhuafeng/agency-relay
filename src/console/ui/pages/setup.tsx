import type { MemberKeyFact } from "../../member-access";
import type { DashboardMutationFlash } from "../../dashboard-data";
import { MutationNotice } from "../mutation-notice";
import { parseApiKeyScopes } from "../../../auth/authenticate";
import { keyIsExpired, keyStateLabel } from "../../key-label";
import { formatOperatorInstant, personLabel, presentText } from "../../format";
import { PRODUCT_ACCESS, productAccessLabels } from "../../client-setup";
import type { DashboardKey, DashboardPage } from "../../inventory";
import { executionPlanEvidence, executionPlanPresentation } from "../../../plans/execution-plans";
import type { KeyClientVerificationRow } from "../../../usage/queries";
import { DashLink } from "../chrome";
import { inventoryUrl } from "../href";
import { Icon } from "../icon";
import { configurationTargets, type ConfigurationHelpProps } from "../task-help";
import { inventorySearchControl } from "../inventory";
import { SetupWorkbenchIsland } from "../islands";
import { Card } from "../components/card";
import { SetupKeyChoices, type SetupKeyInventoryControl } from "../setup-key-inventory";
import { TaskClose } from "../task-workspace";
import { adminHref } from "../href";

interface SetupUser {
  readonly id: string;
  readonly status: string;
  readonly account_kind?: string;
}
export interface SetupPageModel {
  readonly canonicalUrl: string;
  readonly nowMs: number;
  readonly selectedPersonId: string | null;
  readonly selectedKeyId: string | null;
  readonly selectedKey: DashboardKey | null;
  readonly users: readonly SetupUser[];
  readonly keys: readonly DashboardKey[];
  readonly keyPage: Pick<DashboardPage<DashboardKey>, "page" | "hasNext">;
  readonly verifications: readonly KeyClientVerificationRow[] | null;
  readonly replacement: MemberKeyFact["replacement"] | null;
  readonly preflight: MemberKeyFact["preflight"] | null;
  readonly canCreate: boolean;
  readonly mutationFlash?: DashboardMutationFlash | null;
}

function freshAccessHref(userId: string, base: string): string {
  return inventoryUrl(base, {view:"people",range:null,person:userId,task:"give-access",key:null,q:null,page:null}, "give-access");
}
function verificationText(client: string, verifications: readonly KeyClientVerificationRow[] | null, userId: string, keyId: string) {
  if (!verifications) return {result:"not-verified" as const,text:"请求记录暂时无法读取",at:null,readState:"unavailable" as const};
  const rows = verifications.filter(row=>row.user_id===userId && row.key_id===keyId && executionPlanPresentation(row.plan_id).clientLabel===client);
  const latestSuccess = rows.map(row=>row.last_success_at).filter((value): value is string=>Boolean(value)).sort().at(-1) ?? null;
  const latestFailure = rows.map(row=>row.last_failure_at).filter((value): value is string=>Boolean(value)).sort().at(-1) ?? null;
  if (latestFailure && (!latestSuccess || latestFailure>latestSuccess)) return {result:"failed" as const,text:"请求记录失败 "+formatOperatorInstant(latestFailure),at:latestFailure,readState:null};
  if (latestSuccess) return {result:rows.some(row=>row.last_success_at===latestSuccess && executionPlanEvidence(row.plan_id)==="http_acceptance") ? "not-verified" as const : "works" as const,text:(rows.some(row=>row.last_success_at===latestSuccess && executionPlanEvidence(row.plan_id)==="http_acceptance") ? "请求已接受 " : "请求记录成功 ")+formatOperatorInstant(latestSuccess),at:latestSuccess,readState:null};
  return {result:"not-verified" as const,text:"尚无任务请求记录",at:null,readState:null};
}
function localFiles() {
  return configurationTargets(Object.values(PRODUCT_ACCESS).map(access=>access.grant));
}

function SetupDetail({model,closeHref,held}: {readonly model: SetupPageModel; readonly closeHref: string; readonly held: boolean}) {
  const key = model.selectedKey;
  const person = model.users.find(user=>user.id===model.selectedPersonId);
  if (!key || !person) return <Card className="workspace-section" data-setup-missing=""><div className="task-card-head"><h2>没有这个密钥</h2><TaskClose href={closeHref} label="收起密钥配置"/></div><p className="caption">这个账号没有这个密钥。</p></Card>;
  const files = configurationTargets(parseApiKeyScopes(key.scopes));
  const expired = keyIsExpired(key,model.nowMs);
  const justCreated = (model.mutationFlash?.kind==="key_created" || model.mutationFlash?.kind==="key_replacement_created") && model.mutationFlash.key_id===key.id;
  const subject = adminHref("people", {person: person.id});
  const reason = person.status !== "active" ? "account-disabled" : key.status !== "active" ? "revoked"
    : model.replacement?.reason ?? (!model.replacement ? "unknown" : null);
  const blockers = {
    "account-disabled": ["账号已停用，无法创建或更换密钥。","核对账号状态",subject+"#identity"],
    revoked: ["此密钥已撤销。","核对账号密钥",subject+"#keys"],
    permission: ["此账号缺少原绑定 xAI 连接的访问权限。","核对 xAI 连接权限",subject+"#xai-access"],
    policy: ["当前服务额度政策不允许换发这把密钥。","核对额度政策",subject+"#credits"],
    binding: ["原绑定连接当前无法用于换发。","核对密钥绑定",subject+"&key="+encodeURIComponent(key.id)],
    family: ["此密钥组已有两把有效密钥。","核对同组密钥",subject+"#keys"],
    capacity: ["此账号已达到有效密钥组上限。","核对账号密钥",subject+"#keys"],
    scope: ["此密钥包含无法换发的服务范围。","核对密钥服务",subject+"&key="+encodeURIComponent(key.id)],
    unknown: ["暂时无法确认换发资格。","重新读取配置页",model.canonicalUrl]
  } as const;
  const blocked = reason ? blockers[reason] : null;
  const canReplace = !justCreated && !expired && !reason && model.replacement?.allowed === true;
  const quotaLabel = {eligible:"允许换发", zero:"限额为零", disabled:"已停用", unknown:"未知"};
  const checks = model.preflight;
  const scoped = checks?.find(item => item.surface === "xai");
  const xaiIncluded = parseApiKeyScopes(key.scopes).includes("surface:xai");
  const bindingState = (replaceable: boolean | null) => replaceable === null ? "unknown" : replaceable ? "replaceable" : "blocked";
  const preflight = [
    {fact:"account", state:person.status === "active" ? "active" : "disabled", label:"所属账号", value:person.status === "active" ? "正常" : "已停用"},
    {fact:"quota", state:checks?.map(item => `${item.surface}:${item.entitlement}`).join(" ") || "unknown", label:"服务额度政策", value:checks?.map(item => `${PRODUCT_ACCESS[item.surface].label}：${quotaLabel[item.entitlement]}`).join("；") || "未知"},
    {fact:"binding", state:checks?.map(item => `${item.surface}:${bindingState(item.replaceable)}`).join(" ") || "unknown", label:"原绑定连接", value:checks?.map(item => `${PRODUCT_ACCESS[item.surface].label}：${item.replaceable === null ? "未知" : item.replaceable ? "可换发" : "不可换发"}`).join("；") || "未知"},
    {fact:"xai-access", state:!xaiIncluded ? "not-included" : scoped?.xaiAllowed === true ? "granted" : scoped?.xaiAllowed === false ? "denied" : "unknown", label:"xAI 连接授权", value:!xaiIncluded ? "此密钥未包含 xAI API" : scoped?.xaiAllowed === true ? "已获原绑定连接授权" : scoped?.xaiAllowed === false ? "未获原绑定连接授权" : "未知"}
  ];
  return <SetupWorkbenchIsland control={{id:"setup-workbench",localFiles:localFiles(),initialMode:held?"held":undefined,selected:{
    id:key.id,owner:person.account_kind==="service" ? `服务账号 · ${presentText(personLabel(person))}` : presentText(personLabel(person)),name:key.name ?? "未命名密钥",prefix:presentText(key.key_prefix),
    preflight: justCreated ? undefined : preflight,
    replacementBlocker: !justCreated && reason && blocked ? {reason, message:blocked[0], action:blocked[1], href:blocked[2]} : undefined,
    state:key.status!=="active"?"revoked":expired?"expired":person.status!=="active"?"paused":"active",status:keyStateLabel(key,person,model.nowMs),files,hideTemplates:justCreated,
    verifications:files.map(file=>({client:file.client,...verificationText(Object.values(PRODUCT_ACCESS).find(access=>access.id===file.client)!.label,model.verifications,person.id,key.id)})),
    closeHref,heldHref:inventoryUrl(model.canonicalUrl,{task:"sync-configuration"},"setup-detail"),selectedHref:inventoryUrl(model.canonicalUrl,{task:null},"setup-detail"),manageHref:inventoryUrl(model.canonicalUrl,{view:"people",q:null,page:null,task:null}),
    newKeyHref:!justCreated && person.status === "active" && key.status === "active" && expired && model.canCreate ? freshAccessHref(person.id,model.canonicalUrl) : undefined,
    replacement:canReplace ? {action:"/admin/ui/keys/"+encodeURIComponent(key.id)+"/replace",returnHref:model.canonicalUrl,confirmation:(person.account_kind==="service"?`服务账号 ${presentText(personLabel(person))}（${person.id}） · `:"")+"为 "+key.key_prefix+" 更换密钥并下载配置包？这会创建一个新密钥。",confirmationDetails:"原密钥不会自动撤销。请先保存文件，再验证客户端。"} : undefined
  }}}/>;
}
export function SyncTask({recoveryHref,client,available}: ConfigurationHelpProps & {available?:string[];client?:"codex"|"grok"|"xai"}) {
  return <SetupWorkbenchIsland control={{id:"setup-workbench",initialClient:client,existing:!!available,localFiles:localFiles().filter(file=>!available||available.includes(file.client)),recovery:recoveryHref?{keys:recoveryHref("keys"),credits:recoveryHref("credits")}:undefined}}/>;
}
export function SetupPage({model}: {readonly model: SetupPageModel}) {
  const query = new URL(model.canonicalUrl,"https://dashboard.invalid").searchParams;
  const syncing = query.get("task")==="sync-configuration";
  const parentUrl = inventoryUrl(model.canonicalUrl,{person:null,key:null,task:null});
  const previousHref = model.keyPage.page>1 ? inventoryUrl(model.canonicalUrl,{page:model.keyPage.page===2?null:String(model.keyPage.page-1)},"setup-list") : null;
  const nextHref = model.keyPage.hasNext ? inventoryUrl(model.canonicalUrl,{page:String(model.keyPage.page+1)},"setup-list") : null;
  const pickerControl: SetupKeyInventoryControl = {selectedId:model.selectedKeyId,search:inventorySearchControl(model.canonicalUrl,"q","page","搜索账号或密钥","setup-list"),page:model.keyPage.page,previousHref,nextHref,choices:model.keys.map(key=>{
    const person = model.users.find(user=>user.id===key.user_id);
    return {id:key.id,href:inventoryUrl(parentUrl,{person:key.user_id,key:key.id},"setup-detail"),owner:presentText(personLabel(person,key.user_id))+(person?.account_kind==="service" && model.users.some(other=>other.id!==person.id && personLabel(other)===personLabel(person)) ? " · "+person.id : ""),name:key.name,kind:person?.account_kind==="service"?"service":"human",prefix:presentText(key.key_prefix),clients:productAccessLabels(parseApiKeyScopes(key.scopes)).join(" · ")||"无服务权限",state:key.status!=="active"?"revoked":keyIsExpired(key,model.nowMs)?"expired":person!==undefined && person.status!=="active"?"paused":"active",status:keyStateLabel(key,person,model.nowMs)};
  })};
  const selectedPerson = model.users.find(person=>person.id===model.selectedPersonId);
  return <section aria-label="连接客户端" className="setup-workspace" data-view-role="setup" id="setup-detail" tabIndex={-1}>
    <MutationNotice flash={model.mutationFlash}/>
    <details className="setup-context-picker" id="setup-list" open={query.has("q") || model.keyPage.page>1}>
      <summary><span>{selectedPerson?.account_kind==="service" ? "服务账号" : "账号与密钥"}</span><strong>{model.selectedKey ? presentText(personLabel(selectedPerson,model.selectedPersonId ?? ""))+" · "+(model.selectedKey.name ?? model.selectedKey.key_prefix) : "选择要配置的密钥"}</strong><Icon name="arrow"/></summary>
      {selectedPerson?.account_kind==="service" && <p className="caption">服务账号标识 <code>{selectedPerson.id}</code></p>}
      <div className="setup-choice-card"><SetupKeyChoices control={pickerControl} showHeading={false}/>{model.keys.length===0 && !query.get("q") && model.keyPage.page===1 && !model.selectedKeyId ? <DashLink className="action-link" href={inventoryUrl(model.canonicalUrl,{view:"people",person:null,key:null,task:null,q:null,page:null})}>创建新密钥 <Icon name="arrow"/></DashLink> : null}</div>
    </details>
    <div className="setup-detail" data-setup-detail={model.selectedKeyId ?? ""}>{model.selectedKeyId ? <SetupDetail model={model} held={syncing} closeHref={parentUrl+"#setup-list"}/> : <SyncTask/>}</div>
  </section>;
}
