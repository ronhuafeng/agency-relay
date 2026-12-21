import type { AdminDashboardPeopleModel } from "../dashboard-data";
import type { KeyClientVerificationRow } from "../../usage/queries";
import { keyIsExpired, keyStateLabel } from "../key-label";
import { keyLifecycle } from "../../auth/key-state";
import { PRODUCT_ACCESS, productAccessLabels, type ProductAccessId } from "../client-setup";
import { denialReason } from "../denial-reasons";
import { formatNumber, formatOperatorInstant, formatOperatorInstantOrDash, presentText } from "../format";
import { planLabels, planOkEvidence } from "../plan-labels";
import { SECTION } from "../sections";
import { credentialChoices, clientFromGrant, type Client } from "./access-options";
import { Button } from "./components/button";
import { ConfirmationFallback, confirmationAttributes, type Confirmation } from "./fields";
import { SelectView } from "./forms";
import { DashLink, TaskLink } from "./chrome";
import { Icon } from "./icon";
import { SetupWorkbenchIsland } from "./islands";
import { configurationTargets, type ConfigurationHelpProps } from "./task-help";
import { adminHref, credentialHref } from "./href";
import { StateWord } from "./timeline-list";
import { accountName, ObjectTimeline, PeopleCrumb } from "./people-parts";

type Key = NonNullable<AdminDashboardPeopleModel["selectedKey"]>;
type Person = NonNullable<AdminDashboardPeopleModel["selectedUser"]>;

/** One service of the key: the connection it uses, and the choice of another while the key can still be used. */
function KeyBinding({model, keyId, grant, client, editable}: {readonly model: AdminDashboardPeopleModel; readonly keyId: string; readonly grant: string; readonly client: Client; readonly editable: boolean}) {
  const binding = model.credentialBindings.find(binding => binding.api_key_id === keyId && binding.surface_grant === grant);
  const credentialId = binding?.credential_id ?? ""; const credentials = credentialChoices(model, client);
  const label = PRODUCT_ACCESS[client].label;
  const today = model.today?.find(row => row.surface === client);
  const word = !today ? {tone: "no" as const, label: "暂时无法读取"} : today.denied ? {tone: "warn" as const, label: `今天至少 ${formatNumber(today.denied)} 次被拒 · ${denialReason(today.topReason ?? "")}`}
    : today.requests ? {tone: today.failed ? "warn" as const : "ok" as const, label: `今天 ${formatNumber(today.requests)} 次请求${today.failed ? `，${formatNumber(today.failed)} 次失败` : ""}`} : {tone: "no" as const, label: "今天尚无请求"};
  const current = credentials?.find(credential => credential.id === credentialId);
  const source = PRODUCT_ACCESS[client].grant === "surface:codex" ? "chatgpt" : "grok";
  const connection = client === "codex" && model.selectedKey?.personal_codex_bound === 1 ? <span>个人连接 · 成员自行管理</span>
    : current ? <a href={credentialHref(source, current.id)} data-dashboard-link="">{current.label}</a>
    : <span className="muted">{credentialId ? "连接不可用" : "未选择连接"}</span>;
  let change = null;
  if (credentials === null) change = <p role="alert">连接列表暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p>;
  else if (editable && !(client === "codex" && model.selectedKey?.personal_codex_bound === 1)) {
    const selected = credentials.some(credential => credential.id === credentialId) ? credentialId : "";
    const prefix = model.selectedKey?.key_prefix ?? keyId;
    const warning: Confirmation = {
      primary: `更改 ${prefix} 的 ${label} 上游连接？之后的请求立即改用所选连接。${client === "xai" ? "将使用所选连接的团队共享资源。" : ""}`,
      details: "密钥之后使用所选连接。已有资源和历史保留在原连接。"
    };
    change = <form className="inline-form key-binding-form" method="post" action={`/admin/ui/keys/${encodeURIComponent(keyId)}/credential-bindings/${client}${model.selectedPersonId ? `?person=${encodeURIComponent(model.selectedPersonId)}` : ""}`} data-action="credential-binding-set" autoComplete="off" data-dashboard-draft="binding" {...confirmationAttributes(warning)} data-confirm-credential="">
      <input type="hidden" name="key_return" value={model.canonicalUrl}/>
      <SelectView control={{id: `select-binding-${keyId}-${client}`, name: "credential_id", label: `${label} 上游连接`, required: true, value: selected, options: credentials.length === 0 ? [{value: "", label: "没有可用连接", disabled: true}] : [{value: "", label: "选择连接", disabled: selected.length > 0}, ...credentials.map(credential => ({value: credential.id, label: `${credential.label} · ${credential.status}`, disabled: credential.disabled, state: credential.state}))]}}/>
      <ConfirmationFallback message={warning.primary} details={warning.details}/>
      <Button type="submit" variant="outline" disabled={!credentials.some(credential => !credential.disabled)}>使用这个连接</Button>
    </form>;
  }
  return <li data-key-binding={client} data-credential-id={credentialId || undefined} data-credential-read-state={credentials === null ? "unknown" : undefined}>
    <span className="two-line"><strong>{label}</strong><span className="key-binding-connection">{connection}</span><StateWord {...word}/></span>
    {change ?? <span/>}
  </li>;
}

function verificationText(client: ProductAccessId, verifications: readonly KeyClientVerificationRow[] | null, userId: string, keyId: string) {
  if (!verifications) return {result: "not-verified" as const, text: "请求记录暂时无法读取", at: null, readState: "unavailable" as const};
  const rows = verifications.filter(row => row.user_id === userId && row.key_id === keyId && planLabels(row.plan_id).profile === client);
  const latestSuccess = rows.map(row => row.last_success_at).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  const latestFailure = rows.map(row => row.last_failure_at).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  if (latestFailure && (!latestSuccess || latestFailure > latestSuccess)) return {result: "failed" as const, text: "请求记录失败 " + formatOperatorInstant(latestFailure), at: latestFailure, readState: null};
  if (latestSuccess) {
    const accepted = rows.some(row => row.last_success_at === latestSuccess && planOkEvidence(row.plan_id) === "http_acceptance");
    return {result: accepted ? "not-verified" as const : "works" as const, text: (accepted ? "请求已接受 " : "请求记录成功 ") + formatOperatorInstant(latestSuccess), at: latestSuccess, readState: null};
  }
  return {result: "not-verified" as const, text: "尚无任务请求记录", at: null, readState: null};
}

/** The client configuration task: replace the key and download its package, or build files from a held key. */
function ConfigureClient({model, apiKey: key, person, keyUrl}: {readonly model: AdminDashboardPeopleModel; readonly apiKey: Key; readonly person: Person; readonly keyUrl: string}) {
  const setup = model.setup;
  const accountUrl = adminHref("people", {person: person.id});
  const files = configurationTargets(key.grants);
  const expired = keyIsExpired(key, model.nowMs);
  const reason = person.status !== "active" ? "account-disabled" : key.status !== "active" ? "revoked" : setup?.replacement?.reason ?? (!setup?.replacement ? "unknown" : null);
  const blockers = {
    "account-disabled": ["账号已停用，无法创建或更换密钥。", "核对账号状态", `${accountUrl}#identity`],
    revoked: ["此密钥已撤销。", "核对账号密钥", `${accountUrl}#keys`],
    permission: ["此账号缺少原绑定 xAI 连接的访问权限。", "核对 xAI 连接权限", `${accountUrl}#xai-access`],
    policy: ["当前服务额度政策不允许更换这个密钥。", "核对额度", `${accountUrl}#credits`],
    binding: ["原绑定连接当前无法用于更换。", "核对密钥绑定", `${keyUrl}#key-detail`],
    family: ["此密钥组已有两个有效密钥。", "核对同组密钥", `${accountUrl}#keys`],
    capacity: ["此账号已达到有效密钥组上限。", "核对账号密钥", `${accountUrl}#keys`],
    unknown: ["暂时无法确认能否更换。", "重新读取", model.canonicalUrl]
  } as const;
  const blocked = reason ? blockers[reason] : null;
  const quotaLabel = {eligible: "允许更换", zero: "限额为零", disabled: "已停用", unknown: "未知"};
  const checks = setup?.preflight;
  const scoped = checks?.find(item => item.surface === "xai");
  const xaiIncluded = key.grants.includes("surface:xai");
  const bindingState = (replaceable: boolean | null) => replaceable === null ? "unknown" : replaceable ? "replaceable" : "blocked";
  const preflight = [
    {fact: "account", state: person.status === "active" ? "active" : "disabled", label: "所属账号", value: person.status === "active" ? "正常" : "已停用"},
    {fact: "quota", state: checks?.map(item => `${item.surface}:${item.entitlement}`).join(" ") || "unknown", label: "服务额度", value: checks?.map(item => `${PRODUCT_ACCESS[item.surface].label}：${quotaLabel[item.entitlement]}`).join("；") || "未知"},
    {fact: "binding", state: checks?.map(item => `${item.surface}:${bindingState(item.replaceable)}`).join(" ") || "unknown", label: "原绑定连接", value: checks?.map(item => `${PRODUCT_ACCESS[item.surface].label}：${item.replaceable === null ? "未知" : item.replaceable ? "可更换" : "不可更换"}`).join("；") || "未知"},
    {fact: "xai-access", state: !xaiIncluded ? "not-included" : scoped?.xaiAllowed === true ? "granted" : scoped?.xaiAllowed === false ? "denied" : "unknown", label: "xAI 连接权限", value: !xaiIncluded ? "此密钥不含 xAI API" : scoped?.xaiAllowed === true ? "已获原绑定连接授权" : scoped?.xaiAllowed === false ? "未获原绑定连接授权" : "未知"}
  ];
  const canReplace = !expired && !reason && setup?.replacement?.allowed === true;
  const taskUrl = adminHref("people", {person: person.id, key: key.id, task: "configure-client"}, "sync-configuration");
  const service = person.account_kind === "service";
  return <section className="span-12 key-configure" aria-label="配置客户端"><SetupWorkbenchIsland control={{id: "setup-workbench", localFiles: configurationTargets(Object.values(PRODUCT_ACCESS).map(access => access.grant)), selected: {
    id: key.id, owner: service ? `服务账号 · ${presentText(accountName(person))}` : presentText(accountName(person)), name: key.name ?? "未命名密钥", prefix: presentText(key.key_prefix),
    preflight, replacementBlocker: reason && blocked ? {reason, message: blocked[0], action: blocked[1], href: blocked[2]} : undefined,
    state: key.status !== "active" ? "revoked" : expired ? "expired" : person.status !== "active" ? "paused" : "active", status: keyStateLabel(key, person, model.nowMs), files,
    verifications: files.map(file => ({client: file.client, ...verificationText(file.client, setup?.verifications ?? null, person.id, key.id)})),
    closeHref: keyUrl, heldHref: taskUrl, selectedHref: taskUrl, manageHref: `${accountUrl}#keys`,
    newKeyHref: person.status === "active" && key.status === "active" && expired && setup?.canCreate ? adminHref("people", {person: person.id, task: "give-access"}, "give-access") : undefined,
    replacement: canReplace ? {action: `/admin/ui/keys/${encodeURIComponent(key.id)}/replace`, returnHref: keyUrl,
      confirmation: `${service ? `服务账号 ${presentText(accountName(person))}（${person.id}） · ` : ""}为 ${key.key_prefix} 更换密钥并下载配置包？这会创建一个新密钥。`,
      confirmationDetails: "原密钥不会自动撤销。请先保存文件，再验证客户端。"} : undefined
  }}}/></section>;
}

export function KeyPage({model}: {readonly model: AdminDashboardPeopleModel}) {
  const key = model.selectedKey; const person = model.selectedUser!;
  const accountUrl = adminHref("people", {person: person.id});
  if (!key) return <><PeopleCrumb trail={[{label: accountName(person), href: accountUrl}, {label: "没有这个密钥"}]}/>
    <section className="sheet" data-key-missing=""><div className="sheet-pad"><h2>没有这个密钥</h2><p className="caption">这个账号没有这个密钥。</p>
      <TaskLink className="text-link" href={`${accountUrl}#keys`}>查看这个账号的密钥</TaskLink></div></section></>;
  const keyUrl = adminHref("people", {person: person.id, key: key.id});
  const lifecycle = keyLifecycle(key, person.status, model.nowMs);
  const expired = keyIsExpired(key, model.nowMs);
  const usable = key.status === "active" && !expired;
  const tone = lifecycle.state === "active" ? "ok" : lifecycle.state === "expired" ? "bad" : "no";
  const revoke: Confirmation = {primary: `撤销 ${key.key_prefix}？此密钥立即且永久失效。`, details: "已经开始的请求或外部任务不保证立即停止。"};
  const grants = key.grants.flatMap(grant => { const client = clientFromGrant(grant); return client ? [{grant, client}] : []; });
  return <>
    <PeopleCrumb trail={[{label: accountName(person), href: accountUrl}, {label: key.name ?? "未命名密钥"}]}/>
    <div className="page-grid people-object" id={SECTION.keyDetail} tabIndex={-1} data-key-detail={key.id}>
      <section className="sheet span-12 object-head" aria-label="状态与动作">
        <div className="object-state">
          <p className="eyebrow">密钥 · {accountName(person)}</p>
          <h2>{key.name ?? "未命名密钥"}</h2>
          <p><span className="key-state" data-key-state={lifecycle.state} data-owner-active={String(lifecycle.owner_active)}><StateWord tone={tone} label={keyStateLabel(key, person, model.nowMs)}/></span><span className="muted"> · <code className="technical">{key.key_prefix}</code></span></p>
          <p className="muted">{productAccessLabels(key.grants).join("、") || "无服务权限"} · {key.expires_at.slice(0, 10)} 到期 · {key.last_used_at ? `最近使用 ${formatOperatorInstant(key.last_used_at)}` : "尚未使用"}</p>
          {key.personal_codex_bound === 1 ? <p className="muted">此密钥使用个人连接，由成员自行更换。</p> : person.status !== "active" ? <p className="muted" data-issuance-blocker="account-disabled">账号已停用，无法更换密钥。</p> : null}
        </div>
        <div className="object-actions">
          {lifecycle.state === "expired" && person.status === "active" ? <Button asChild><TaskLink href={adminHref("people", {person: person.id, task: "give-access"}, "give-access")}><Icon name="plus"/>创建新密钥</TaskLink></Button> : null}
          {lifecycle.state === "active" && !model.configuring && key.personal_codex_bound !== 1 ? <Button asChild><TaskLink href={adminHref("people", {person: person.id, key: key.id, task: "configure-client"}, "sync-configuration")}><Icon name="configure"/>更换或配置客户端</TaskLink></Button> : null}
          {key.status === "active" ? <form className="inline-form" method="post" action={`/admin/ui/keys/${encodeURIComponent(key.id)}/revoke?person=${encodeURIComponent(person.id)}`} data-action="revoke-key" {...confirmationAttributes(revoke)}>
            <ConfirmationFallback message={revoke.primary} details={revoke.details}/><input type="hidden" name="key_return" value={model.canonicalUrl}/><input type="hidden" name="confirm" value="1"/><Button type="submit" variant="outline" className="danger-action">撤销密钥</Button></form> : null}
        </div>
      </section>
      {model.configuring ? <ConfigureClient model={model} apiKey={key} person={person} keyUrl={keyUrl}/> : null}
      <div className="page-stack span-8 people-main">
        <section className="sheet" aria-labelledby="key-bindings">
          <div className="sheet-head"><h2 id="key-bindings">每个服务使用的连接</h2>{usable && grants.length ? <span className="caption">更改只影响这个密钥之后的请求</span> : null}</div>
          {grants.length === 0 ? <p className="sheet-pad empty">这个密钥不含任何服务。</p>
            : <ul className="value-rows key-bindings">{grants.map(({grant, client}) => <KeyBinding key={grant} model={model} keyId={key.id} grant={grant} client={client} editable={usable}/>)}</ul>}
          {key.grants.includes("surface:xai") ? <div className="sheet-foot"><span className="caption">xAI API 可以操作所选连接的团队共享资源。</span></div> : null}
        </section>
        <ObjectTimeline timeline={model.timeline} subject={`api_key:${key.id}`} retryHref={keyUrl}/>
      </div>
      <aside className="sheet span-4" aria-labelledby="key-facts">
        <div className="sheet-head"><h2 id="key-facts">密钥信息</h2></div>
        <div className="sheet-pad"><dl className="fact-list">
          <dt>所属账号</dt><dd><a href={accountUrl} data-dashboard-link="">{accountName(person)}</a></dd>
          <dt>前缀</dt><dd className="technical">{key.key_prefix}</dd>
          <dt>服务</dt><dd>{productAccessLabels(key.grants).join("、") || "无"}</dd>
          <dt>创建</dt><dd>{formatOperatorInstantOrDash(key.created_at)}</dd>
          <dt>到期</dt><dd>{formatOperatorInstantOrDash(key.expires_at)}</dd>
          <dt>最近使用</dt><dd>{key.last_used_at ? formatOperatorInstantOrDash(key.last_used_at) : "尚未使用"}</dd>
        </dl></div>
        <div className="sheet-foot"><DashLink className="text-link" href={adminHref("requests", {audit_user: person.id}, "request-history")}>这个账号的请求记录<Icon name="arrow"/></DashLink></div>
      </aside>
    </div>
  </>;
}


/** The member's sync task: write a client's files locally, with recovery links when a key cannot serve. */
export function SyncTask({recoveryHref,newKeyHref,client,available}: ConfigurationHelpProps & {newKeyHref?:(client:ProductAccessId)=>string;available?:string[];client?:ProductAccessId}) {
  const newKey = newKeyHref && Object.fromEntries((Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).map(id => [id, newKeyHref(id)])) as Record<ProductAccessId, string>;
  const localFiles = configurationTargets(Object.values(PRODUCT_ACCESS).map(access => access.grant));
  return <SetupWorkbenchIsland control={{id:"setup-workbench",initialClient:client,existing:!!available,localFiles:localFiles.filter(file=>!available||available.includes(file.client)),recovery:recoveryHref&&newKey?{requests:recoveryHref("requests"),usage:recoveryHref("usage"),newKey}:undefined}}/>;
}
