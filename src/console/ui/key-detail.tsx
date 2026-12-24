import { credentialUsableAs, surfaceSource } from "../../auth/credential-policy";
import { recentRequestDays } from "../request-period";
import { creditStateEntitlesIssuance, type SurfaceCreditState } from "../../auth/credits";
import { keyIsLive, keyLifecycle } from "../../auth/key-state";
import { surfaceOf, type SurfaceId } from "../../plans/execution-plans";
import type { KeyClientVerificationRow } from "../../usage/queries";
import { PRODUCT_ACCESS, type ProductAccessId } from "../client-setup";
import type { ConsolePeopleModel } from "../dashboard-data";
import { formatNumber, formatOperatorInstant, personLabel, presentText, spaceMixed } from "../format";
import { KEY_CAP_RULE, keyStateWord } from "../key-label";
import { allowanceStop } from "../member-data";
import { planLabels, planOkEvidence } from "../plan-labels";
import { SECTION } from "../sections";
import { credentialChoices } from "./access-options";
import { DashLink, TaskLink } from "./chrome";
import { ActionMenu, ActionMenuItem } from "./components/action-menu";
import { Button } from "./components/button";
import { ConfirmationFallback, ReturnField, confirmationAttributes, type Confirmation } from "./fields";
import { accountHref, adminHref, credentialHref } from "./href";
import { Icon } from "./icon";
import { PageTabs } from "./page-tabs";
import { SetupWorkbenchIsland, TaskEditorIsland } from "./islands";
import { consoleErrorMessage } from "./messages";
import { Crumb } from "./crumb";
import { PageHead } from "./page-parts";
import { ObjectTimeline } from "./object-timeline";
import { recentInstant, serviceExceptions, servicesToday, Unread, type ServiceException, type ServiceToday } from "./people-parts";
import { StateWord } from "./state-word";
import { configurationTargets } from "./task-help";

type Key = NonNullable<ConsolePeopleModel["selectedKey"]>;
type Person = NonNullable<ConsolePeopleModel["selectedUser"]>;

/** One service of the key: its account's allowance, today through this key, and the connection it uses. */
interface KeyService {
  readonly client: SurfaceId;
  readonly label: string;
  /** The service runs on the member's own connection, which only that member manages. */
  readonly personal: boolean;
  readonly credentialId: string | null;
  /** The connections the key can choose from; null when unread. */
  readonly choices: ReturnType<typeof credentialChoices>;
  /** Why this connection could not carry a replacement of the key; null when it could, or when that is not known. */
  readonly refused: string | null;
  readonly allowance: SurfaceCreditState | undefined;
  readonly today: ServiceToday | undefined;
}

function keyServices(model: ConsolePeopleModel, key: Key): readonly KeyService[] {
  const today = servicesToday(model);
  return key.grants.map(grant => {
    const client = surfaceOf(grant), choices = credentialChoices(model, client);
    const credentialId = model.credentialBindings.find(binding => binding.api_key_id === key.id && binding.surface_grant === grant)?.credential_id ?? null;
    const row = model.credentials?.find(credential => credential.id === credentialId) ?? null, choice = choices?.find(choice => choice.id === credentialId);
    return { client, label: PRODUCT_ACCESS[client].label, personal: client === "codex" && key.personal_codex_bound === 1, credentialId, choices,
      refused: choices === null ? null : !choice ? "不可用" : choice.state === "not-permitted" || !credentialUsableAs(surfaceSource(grant), row) ? choice.status : null, allowance: model.creditStates?.find(state => state.surface_grant === grant), today: today?.find(row => row.surface === client) };
  });
}

/** What this page already knows would refuse a replacement; the replacement itself checks everything. */
function replacementCauses({ label, personal, refused, allowance }: KeyService): readonly string[] {
  const limit = allowance && !creditStateEntitlesIssuance(allowance) ? `${label} ${allowance.mode === "disabled" ? "已停用" : "额度为 0"}` : null;
  return [...(limit ? [limit] : []), ...(refused && !personal ? [limit ? `连接也${refused}` : `${label} 使用的连接${refused}`] : [])];
}

/** The change of one service's connection, while the key can still be used. */
function ConnectionChange({ model, apiKey: key, service: { client, label, credentialId, choices } }: { readonly model: ConsolePeopleModel; readonly apiKey: Key; readonly service: KeyService }) {
  const current = choices!.find(choice => choice.id === credentialId);
  const warning: Confirmation = {
    primary: `更改 ${key.key_prefix} 的 ${label} 上游连接？之后的请求立即改用所选连接。${client === "xai" ? "将使用所选连接的团队共享资源。" : ""}`,
    details: "已有资源和历史保留在原连接。"
  };
  return <TaskEditorIsland control={{
    id: `binding-${key.id}-${client}`, label: "更改连接", accessibleLabel: `更改 ${label} 使用的连接`, submitLabel: "使用这个连接",
    action: `/admin/ui/keys/${encodeURIComponent(key.id)}/credential-bindings/${client}`, dataAction: "credential-binding-set", draftKind: "binding",
    fields: [], hidden: {return: model.canonicalUrl}, confirmation: warning.primary, confirmationDetails: warning.details, confirmCredential: true,
    blocked: choices!.some(choice => !choice.disabled) ? undefined : "没有可用连接。",
    // A connection that cannot be chosen again is not offered as the answer.
    select: {id: `select-binding-${key.id}-${client}`, name: "credential_id", label: `${label} 上游连接`, required: true, value: current && !current.disabled ? current.id : "",
      options: [{value: "", label: "选择连接", disabled: true}, ...choices!.map(choice => ({value: choice.id, label: `${choice.label} · ${choice.status}`, disabled: choice.disabled, state: choice.state}))]}
  }}/>;
}

/** What today says about the service: what refuses it, then the requests it admitted. */
function KeyToday({ service, connection, inUse }: { readonly service: KeyService; readonly connection: NonNullable<KeyService["choices"]>[number] | undefined; readonly inUse: boolean }) {
  const { today, allowance } = service;
  // The connection's own state does not depend on today's figures.
  if (!today) return <>{connection && !connection.serving && inUse ? <p><StateWord tone={connection.state === "not-permitted" ? "warn" : "bad"} label={connection.status} /></p> : null}<p className="quiet">请求暂时无法读取</p></>;
  const stop = inUse && allowance ? allowanceStop(allowance) : null;
  const exceptions: readonly ServiceException[] = [
    ...(!today.denied && stop === "exhausted" ? [{ tone: "warn" as const, label: `额度用完，${allowance!.reset_at.slice(0, 10)} 重置` }] : []),
    ...serviceExceptions(today, inUse, count => `${count}被拒`)
  ];
  const limit = today.denied || !inUse ? null : allowance?.mode === "disabled" ? "服务已停用" : stop === "zero-allowance" ? "额度为 0" : null;
  const requests = today.requests ? `${today.denied ? "另有 " : ""}${formatNumber(today.requests)} 次请求${today.failed ? `，${formatNumber(today.failed)} 次失败` : ""}` : null;
  return <>{exceptions.map(exception => <p key={exception.label}><StateWord {...exception} /></p>)}{limit ? <p className="quiet">{limit}</p> : null}
    {requests ? <p className={exceptions.length ? "sub" : undefined}>{requests}</p> : null}</>;
}

function KeyServiceRow({ model, apiKey, service, inUse }: { readonly model: ConsolePeopleModel; readonly apiKey: Key; readonly service: KeyService; readonly inUse: boolean }) {
  const { client, label, personal, credentialId, choices } = service;
  const current = choices?.find(choice => choice.id === credentialId);
  const connection = personal ? "个人连接" : current ? <a className="link" href={credentialHref(client === "codex" ? "chatgpt" : "grok", current.id)} data-dashboard-link="">{current.label}</a>
    : choices === null ? "暂时无法读取" : credentialId ? "连接不可用" : "未选择连接";
  return <tr data-key-binding={client} data-credential-id={credentialId ?? undefined} data-credential-read-state={choices === null && !personal ? "unknown" : undefined}>
    <th scope="row"><span className="name">{label}</span>{client === "xai" ? <p className="sub">可以操作团队共享资源</p> : null}</th>
    <td data-label="上游连接" className={personal || current ? undefined : "quiet"} data-connection-state={personal ? undefined : current?.state}>{connection}</td>
    <td data-label="今天" data-phone="wide"><KeyToday service={service} connection={personal ? undefined : current} inUse={inUse} /></td>
    <td className="act">{keyIsLive(apiKey, model.nowMs) && !personal && choices ? <ConnectionChange model={model} apiKey={apiKey} service={service} /> : null}</td>
  </tr>;
}

function lastResult(client: ProductAccessId, verifications: readonly KeyClientVerificationRow[] | null, userId: string, keyId: string) {
  if (!verifications) return {result: "not-verified" as const, at: null, readState: "unavailable" as const};
  const rows = verifications.filter(row => row.user_id === userId && row.key_id === keyId && planLabels(row.plan_id).profile === client);
  const latestSuccess = rows.map(row => row.last_success_at).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  const latestFailure = rows.map(row => row.last_failure_at).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  if (latestFailure && (!latestSuccess || latestFailure > latestSuccess)) return {result: "failed" as const, at: latestFailure, readState: null};
  if (latestSuccess) {
    const accepted = rows.some(row => row.last_success_at === latestSuccess && planOkEvidence(row.plan_id) === "http_acceptance");
    return {result: accepted ? "not-verified" as const : "works" as const, at: latestSuccess, readState: null};
  }
  return {result: "not-verified" as const, at: null, readState: null};
}

/** The files for a client: by replacing the key and downloading its package, or from the full key saved when it was created. */
function ConfigureClient({model, apiKey: key, person, keyUrl}: {readonly model: ConsolePeopleModel; readonly apiKey: Key; readonly person: Person; readonly keyUrl: string}) {
  const setup = model.setup;
  const keysUrl = accountHref(person.id, "keys");
  const files = configurationTargets(key.grants);
  const reason = person.status !== "active" ? "account-disabled" : key.status !== "active" ? "revoked" : setup?.replacement?.reason ?? (!setup?.replacement ? "unknown" : null);
  const blockers = {
    "account-disabled": ["账号已停用，无法创建或更换密钥。", "核对账号状态", accountHref(person.id)],
    revoked: ["此密钥已撤销。", "核对账号密钥", keysUrl],
    permission: ["此账号缺少原绑定 xAI 连接的访问权限。", "核对 xAI 连接权限", accountHref(person.id, "access")],
    policy: ["当前服务额度政策不允许更换这个密钥。", "核对额度", accountHref(person.id)],
    binding: ["原绑定连接当前无法用于更换。", "核对密钥绑定", `${keyUrl}#key-detail`],
    family: [consoleErrorMessage("key_family_overlap"), "核对账号密钥", keysUrl],
    capacity: [`此账号已达上限：${KEY_CAP_RULE}。`, "核对账号密钥", keysUrl],
    unknown: ["暂时无法确认能否更换。", "重新读取", model.canonicalUrl]
  } as const;
  const blocked = reason ? blockers[reason] : null;
  const quotaLabel = {eligible: "允许更换", zero: "额度为 0", disabled: "已停用", unknown: "未知"};
  const checks = setup?.preflight;
  const scoped = checks?.find(item => item.surface === "xai");
  const xaiIncluded = key.grants.includes("surface:xai");
  const bindingState = (replaceable: boolean | null) => replaceable === null ? "unknown" : replaceable ? "replaceable" : "blocked";
  const preflight = [
    {fact: "account", state: person.status === "active" ? "active" : "disabled", label: "所属账号", value: person.status === "active" ? "已启用" : "已停用"},
    {fact: "quota", state: checks?.map(item => `${item.surface}:${item.entitlement}`).join(" ") || "unknown", label: "服务额度", value: checks?.map(item => `${PRODUCT_ACCESS[item.surface].label}：${quotaLabel[item.entitlement]}`).join("；") || "未知"},
    {fact: "binding", state: checks?.map(item => `${item.surface}:${bindingState(item.replaceable)}`).join(" ") || "unknown", label: "原绑定连接", value: checks?.map(item => `${PRODUCT_ACCESS[item.surface].label}：${item.replaceable === null ? "未知" : item.replaceable ? "可更换" : "不可更换"}`).join("；") || "未知"},
    {fact: "xai-access", state: !xaiIncluded ? "not-included" : scoped?.xaiAllowed === true ? "granted" : scoped?.xaiAllowed === false ? "denied" : "unknown", label: "xAI 连接权限", value: !xaiIncluded ? "此密钥不含 xAI API" : scoped?.xaiAllowed === true ? "已获原绑定连接授权" : scoped?.xaiAllowed === false ? "未获原绑定连接授权" : "未知"}
  ];
  const canReplace = !reason && setup?.replacement?.allowed === true;
  const returnHref = adminHref("people", {person: person.id, key: key.id, task: "configure-client"});
  const service = person.account_kind === "service";
  return <SetupWorkbenchIsland control={{id: "setup-workbench", held: model.task === "configure-held-key", localFiles: files, selected: {
    id: key.id,
    preflight, replacementBlocker: reason && blocked ? {reason, message: blocked[0], action: blocked[1], href: blocked[2]} : undefined,
    files,
    verifications: files.map(file => ({client: file.client, ...lastResult(file.client, setup?.verifications ?? null, person.id, key.id)})),
    requestsHref: adminHref("requests", {audit_user: person.id, audit_key: key.id, ...recentRequestDays(30, new Date(model.nowMs))}, "request-history"),
    replacement: canReplace ? {action: `/admin/ui/keys/${encodeURIComponent(key.id)}/replace`, returnHref,
      confirmation: `${service ? `服务账号 ${presentText(personLabel(person))}（${person.id}） · ` : ""}为 ${key.key_prefix} 更换密钥并下载配置包？这会创建一个新密钥。`,
      confirmationDetails: "原密钥不会自动撤销。请先保存文件，再验证客户端。"} : undefined
  }}}/>;
}

/** What concerns the whole key: its end, its account, and why it cannot be replaced where that is already known. */
function KeyNote({ apiKey: key, person, nowMs, causes }: { readonly apiKey: Key; readonly person: Person; readonly nowMs: number; readonly causes: readonly string[] }) {
  const word = keyStateWord(keyLifecycle(key, person.status, nowMs), key.expires_at, nowMs);
  if (word.hook === "revoked") return <p className="note">已撤销，不会恢复。使用它的请求会被拒。</p>;
  const disabled = person.status !== "active", ending = word.hook === "expired" ? "已过期，使用它的请求会被拒。" : word.tone === "warn" ? `${word.label}，之后的请求会被拒。` : "";
  const replacing = disabled ? <span data-issuance-blocker="account-disabled">账号已停用，这把密钥暂停使用，也不能更换。</span>
    : key.personal_codex_bound === 1 ? "这把密钥使用个人连接，由成员自行更换。"
    : causes.length ? spaceMixed(`${causes.join("，")}，${causes.length > 1 ? "都" : ""}解决后才能更换密钥。`) : null;
  if (!ending && !replacing) return null;
  const tone = word.tone === "bad" ? "bad" : ending ? "warn" : null;
  return <p className={tone ? `note ${tone}` : "note"} data-tone={tone ?? undefined}>{tone ? <Icon name={tone === "bad" ? "close" : "attention"} /> : null}<span>{ending}{replacing}</span></p>;
}

export function KeyPage({model, user: person}: {readonly model: ConsolePeopleModel; readonly user: Person}) {
  const key = model.selectedKey, name = personLabel(person);
  const steps = [{label: "成员与服务", href: adminHref("people")}, {label: name, href: accountHref(person.id)}];
  if (!key) return <><Crumb steps={steps}/><PageHead title="没有这个密钥"/>
    <p className="note" data-key-missing="">这个账号没有这个密钥。<TaskLink href={accountHref(person.id, "keys")}>查看这个账号的密钥</TaskLink></p></>;
  const keyUrl = adminHref("people", {person: person.id, key: key.id});
  const lifecycle = keyLifecycle(key, person.status, model.nowMs), prefix = <code className="mono">{key.key_prefix}</code>;
  if (model.task) return <div className="people-object" id={SECTION.keyDetail} tabIndex={-1} data-key-detail={key.id} data-key-state={lifecycle.state}>
    <Crumb steps={[...steps, {label: key.name, href: keyUrl, closes: true}]}/><PageHead title="配置客户端" identity={prefix}/>
    <PageTabs label="配置方式" current={model.task} tabs={([["configure-client", "更换密钥"], ["configure-held-key", "已有密钥"]] as const).map(([task, label]) => ({id: task, label, href: adminHref("people", {person: person.id, key: key.id, task})}))}>
      <ConfigureClient model={model} apiKey={key} person={person} keyUrl={keyUrl}/>
    </PageTabs>
  </div>;
  const services = keyServices(model, key);
  // Only an administrator's key of an active account is replaced or configured here.
  const managed = key.status === "active" && person.status === "active" && key.personal_codex_bound !== 1;
  const causes = managed ? services.flatMap(replacementCauses) : [];
  // Allowance stands between the key and its requests, or its replacement: raising it comes first.
  const limited = managed ? services.filter(({allowance}) => allowance && (allowanceStop(allowance) !== null || !creditStateEntitlesIssuance(allowance))) : [];
  const revoke: Confirmation = {primary: `撤销 ${key.key_prefix}？此密钥立即且永久失效。`, details: "已经开始的请求或外部任务不保证立即停止。"};
  const unread = [model.today === null ? "今天的请求" : null, services.some(service => !service.personal && service.choices === null) ? "连接列表" : null].filter(Boolean).join("和");
  return <div className="people-object" id={SECTION.keyDetail} tabIndex={-1} data-key-detail={key.id} data-key-state={lifecycle.state} data-owner-active={String(lifecycle.owner_active)}>
    <Crumb steps={steps}/>
    <PageHead title={key.name} identity={<>{prefix}，{formatOperatorInstant(key.expires_at)} 到期</>} actions={key.status === "active" ? <>
      {managed && causes.length === 0 ? <Button asChild variant={limited.length ? "outline" : "default"}><TaskLink href={adminHref("people", {person: person.id, key: key.id, task: "configure-client"})}>更换密钥</TaskLink></Button> : null}
      {limited.length ? <Button asChild><TaskLink href={`${accountHref(person.id)}#credit-${limited[0]!.client}`}>{limited.length === 1 ? `调整 ${limited[0]!.label} 额度` : "调整额度"}</TaskLink></Button> : null}
      <ActionMenu id="key-manage" name={`密钥 ${key.name}`}>
        {managed ? <ActionMenuItem icon="configure" href={adminHref("people", {person: person.id, key: key.id, task: "configure-held-key"})}>配置客户端</ActionMenuItem> : null}
        <form method="post" action={`/admin/ui/keys/${encodeURIComponent(key.id)}/revoke`} data-action="revoke-key" {...confirmationAttributes(revoke)}>
          <ConfirmationFallback message={revoke.primary} details={revoke.details}/><ReturnField href={model.canonicalUrl}/><input type="hidden" name="confirm" value="1"/>
          <ActionMenuItem icon="revoke" danger>撤销密钥</ActionMenuItem></form>
      </ActionMenu>
    </> : undefined}/>
    <KeyNote apiKey={key} person={person} nowMs={model.nowMs} causes={causes}/>
    <section className="sheet" aria-label="每个服务使用的连接">
      {unread ? <Unread href={model.canonicalUrl}>{unread}暂时无法读取。</Unread> : null}
      {services.length === 0 ? <p className="sheet-body quiet" data-empty="none">这个密钥不含任何服务。</p>
        : <table className="ledger key-services" aria-label="每个服务使用的连接"><thead><tr><th scope="col">服务</th><th scope="col">上游连接</th><th scope="col">今天</th><th scope="col" className="act" aria-label="更改连接"/></tr></thead>
          <tbody>{services.map(service => <KeyServiceRow key={service.client} model={model} apiKey={key} service={service} inUse={key.status === "active" && person.status === "active"}/>)}</tbody></table>}
      <p className="sheet-foot"><span>{recentInstant(key.created_at, model.nowMs)} 创建，{key.last_used_at ? spaceMixed(`最近使用${recentInstant(key.last_used_at, model.nowMs)}`) : "尚未使用"}（UTC）</span>
        <DashLink className="link" href={adminHref("requests", {audit_user: person.id, audit_key: key.id, ...recentRequestDays(30, new Date(model.nowMs))}, "request-history")}>请求记录</DashLink></p>
    </section>
    <ObjectTimeline timeline={model.timeline} subject={`api_key:${key.id}`} retryHref={keyUrl} titled/>
  </div>;
}
