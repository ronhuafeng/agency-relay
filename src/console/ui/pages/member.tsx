import type { ReactNode } from "react";
import { generateId } from "../../../crypto";
import type { PersonalAccount } from "../../../codex/personal-subscriptions";
import { KEY_FAMILY_CAP } from "../../../auth/key-state";
import { surfaceOf, type SurfaceId } from "../../../plans/execution-plans";
import { ENVIRONMENT_INSTALL, PRODUCT_ACCESS, type ClientSetupFile, type ProductAccessId } from "../../client-setup";
import { formatNumber, formatOperatorInstant, formatRecentInstant, spaceMixed } from "../../format";
import { KEY_OVERLAP, keyStateWord } from "../../key-label";
import { activeKeyFamilies, type MemberAccessModel, type MemberKeyFact, verificationSurface } from "../../member-access";
import type { MemberKeyTask } from "../../member-href";
import { memberKeyAction } from "../../member-routes";
import { useMemberScope } from "../../member-scope";
import { planOkEvidence } from "../../plan-labels";
import { SECTION } from "../../sections";
import { ActionMenu, ActionMenuItem } from "../components/action-menu";
import { Button } from "../components/button";
import { ConfirmationFallback, ReturnField, confirmationAttributes, type Confirmation } from "../fields";
import { Icon } from "../icon";
import { CopySecretIsland, MemberKeyFormIsland, SetupWorkbenchIsland, TaskEditorIsland } from "../islands";
import { MemberPageHead } from "../member-head";
import { consoleErrorMessage } from "../messages";
import type { MemberKeyFormModel, SelectControl } from "../models";
import { Crumb } from "../crumb";
import { AccountName, PageHead } from "../page-parts";
import { StateWord, type Tone } from "../state-word";
import { configurationTargets } from "../task-help";

type Scope = ReturnType<typeof useMemberScope>;
type Key = MemberKeyFact["key"];
type BindingState = MemberKeyFact["bindings"][number]["state"];
type SurfaceFact = MemberAccessModel["surfaces"][number];

const DAY_MS = 86_400_000;
const label = (surface: SurfaceId) => PRODUCT_ACCESS[surface].label;
const names = (surfaces: readonly SurfaceId[]) => surfaces.map(label).join("、");
const day = (value: string) => formatOperatorInstant(value).slice(0, 10);
/** Under a column that names UTC: today by its word, an earlier day by its date. */
function shortInstant(value: string, now: Date): string {
  const text = formatRecentInstant(value, now, "");
  return text.length === 5 ? `今天 ${text}` : text;
}
/** The services a key can be used with now, as clients to configure. */
const readyClients = (item: MemberKeyFact): SurfaceId[] => item.key.lifecycle.state !== "active" ? [] : item.bindings.filter(binding => binding.state === "ready").map(binding => binding.surface);

function KeysCrumb({ item }: { readonly item?: MemberKeyFact }) {
  const scope = useMemberScope();
  return <Crumb steps={[{ label: scope.title(scope.view("keys")), href: scope.href("keys") },
    ...(item ? [{ label: item.key.name, href: scope.href("keys", item.key.id) }] : [])]} />;
}
function Unreadable({ retry, children }: { readonly retry: string; readonly children: ReactNode }) {
  return <section className="sheet"><p className="sheet-body" role="alert" data-read-state="unknown"><span>{children}暂时无法读取。<a className="link" href={retry}>重新读取</a></span></p></section>;
}

/** What revoking ends, for the account named in the confirmation. */
function revokeConfirmation(scope: Scope, ownerEmail: string, primary: string, details: string): Confirmation {
  const owner = scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）` : `个人账号 ${ownerEmail}`;
  return { primary: `${primary} ${owner}。`, details };
}

/** Why a key's connection does not serve its service now, under a column that already names the connection. */
const BINDING_WORD: Record<Exclude<BindingState, "ready">, { readonly tone: Tone; readonly label: string }> = {
  "not-granted": { tone: "warn", label: "没有使用权限，需要管理员授权" }, paused: { tone: "bad", label: "已被管理员暂停" },
  missing: { tone: "bad", label: "没有绑定连接，需要管理员处理" }, unavailable: { tone: "bad", label: "需要管理员重新连接" },
  "personal-reauth": { tone: "bad", label: "需要重新授权" }, unknown: { tone: "no", label: "暂时无法读取" }
};
/** What the member can do about it themselves. */
function bindingStep(scope: Scope, state: BindingState, retry: string) {
  return state === "personal-reauth" ? <a className="link" href={scope.href("credentials")}>重新授权</a> : state === "unknown" ? <a className="link" href={retry}>重新读取</a> : null;
}

/** The connection of each service: named once when they share it. */
function connectionNames(item: MemberKeyFact, named: boolean): readonly { readonly surfaces: readonly SurfaceId[]; readonly name: string }[] {
  const groups = new Map<string, SurfaceId[]>();
  for (const { surface, via } of item.bindings) {
    if (via === null) continue;
    const name = via === "team" ? "团队连接" : named ? `个人订阅 ${via.personal}` : "个人订阅";
    groups.set(name, [...groups.get(name) ?? [], surface]);
  }
  return [...groups].map(([name, surfaces]) => ({ name, surfaces }));
}
/** Subscriptions are told apart by name only where the member has several. */
function severalSubscriptions(model: MemberAccessModel, accounts: readonly { readonly name: string }[]): boolean {
  const used = model.keys.known ? model.keys.value.flatMap(item => item.bindings.flatMap(({ via }) => via !== null && via !== "team" ? [via.personal] : [])) : [];
  return new Set([...used, ...accounts.map(account => account.name)]).size > 1;
}

function KeyRow({ item, now, twin, named }: { readonly item: MemberKeyFact; readonly now: Date; readonly twin: boolean; readonly named: boolean }) {
  const scope = useMemberScope();
  const { key } = item, active = key.lifecycle.state === "active";
  const surfaces = key.grants.map(surfaceOf);
  const word = keyStateWord(key.lifecycle, key.expires_at, now.getTime());
  const connections = connectionNames(item, named);
  const faults = active ? item.bindings.flatMap(({ surface, state }) => state === "ready" ? [] : [{ surface, ...BINDING_WORD[state] }]) : [];
  const calm = active && word.tone === "ok";
  return <tr data-key-id={key.id} className={active ? undefined : "quiet"}>
    <th scope="row"><a className={active ? "name" : "name quiet"} href={scope.href("keys", key.id)} data-row-link="">{key.name}</a>
      {twin ? <p className="sub mono">{key.key_prefix}</p> : null}
      {active && item.family.liveSecrets > 1 ? <p className="sub" data-key-overlap="">{KEY_OVERLAP}</p> : null}</th>
    <td data-label="服务">{surfaces.length ? names(surfaces) : "没有服务"}</td>
    <td data-label="连接" data-phone={faults.length || connections.length > 1 ? "wide" : undefined}>
      {connections.length === 1 ? <span data-key-connection=""><AccountName>{connections[0]!.name}</AccountName></span> : connections.map(({ name, surfaces: used }) => <p key={name}>{names(used)}：<span data-key-connection=""><AccountName>{name}</AccountName></span></p>)}
      {faults.map(({ surface, tone, label: text }) => <p key={surface}><StateWord tone={tone} label={surfaces.length > 1 ? `${label(surface)} ${text}` : text} /></p>)}
    </td>
    <td data-label="最近使用（UTC）">{key.last_used_at ? <time dateTime={key.last_used_at}>{shortInstant(key.last_used_at, now)}</time> : <span className="quiet">尚未使用</span>}</td>
    <td data-label={calm ? "到期" : undefined} data-phone={calm ? undefined : "wide"} data-key-state={word.hook}>
      {calm ? <time dateTime={key.expires_at}>{day(key.expires_at)}</time> : <StateWord tone={word.tone} label={word.hook === "paused" ? word.label : `${word.label}，${day(word.hook === "revoked" && key.revoked_at ? key.revoked_at : key.expires_at)}`} />}</td>
  </tr>;
}

const ENDED: Record<Key["lifecycle"]["state"], number> = { active: 0, paused: 0, expired: 1, revoked: 2 };
/** Live keys first, the one that ends soonest on top; ended keys after them. */
function listed(keys: readonly MemberKeyFact[]): MemberKeyFact[] {
  return [...keys].sort((a, b) => ENDED[a.key.lifecycle.state] - ENDED[b.key.lifecycle.state]
    || (ENDED[a.key.lifecycle.state] ? b.key.expires_at.localeCompare(a.key.expires_at) : a.key.expires_at.localeCompare(b.key.expires_at)));
}

/** Why a new key cannot include a service now. */
function creationReason({ entitlement, default: connection, selectable }: SurfaceFact): string | null {
  if (selectable) return null;
  if (entitlement === "disabled") return "未开放，需要管理员开通";
  if (entitlement === "zero") return "额度为 0，需要管理员开通";
  if (entitlement === "unknown" || connection === "unknown") return "暂时无法读取";
  return connection === "not-granted" ? "没有使用权限，需要管理员授权" : "没有可用的连接，需要管理员处理";
}
function expiryControl(now: Date, id: string): SelectControl {
  return { id, name: "expires_at", label: "有效期", required: false, value: "", options: [30, 90, 180, 365].map(days => ({ value: days === 90 ? "" : new Date(now.getTime() + days * DAY_MS).toISOString(), label: `${days} 天`, disabled: false })) };
}

interface MemberKeysProps {
  readonly model: MemberAccessModel;
  readonly now: Date;
  readonly ownerEmail: string;
  readonly personalCodex?: readonly (PersonalAccount & { id: string })[];
  readonly selectedId?: string | null;
  readonly task?: MemberKeyTask;
  readonly client?: ProductAccessId;
  readonly connection?: string;
}
export function MemberKeysPage(props: MemberKeysProps) {
  if (props.task === "setup") return <SetupPage {...props} />;
  return props.selectedId ? <KeyPage {...props} selectedId={props.selectedId} /> : <KeyList {...props} />;
}

function KeyList({ model, now, ownerEmail, personalCodex = [], client, connection }: MemberKeysProps) {
  const scope = useMemberScope();
  const keys = model.keys.known ? listed(model.keys.value) : [];
  const disabled = scope.service?.status === "disabled";
  const accounts = model.personalCodex ? personalCodex : [];
  const stale = Boolean(connection) && !accounts.some(account => account.id === connection);
  const canCreate = model.canCreate && !disabled && !stale;
  const first = model.keys.known && keys.length === 0;
  const ready = keys.map(readyClients).find(clients => clients.length)?.[0];
  const shared = model.surfaces.some(fact => fact.id === "codex" && fact.default === "configured");
  const named = severalSubscriptions(model, accounts);
  const only = client === "codex" && !shared && accounts.length === 1 ? accounts[0]!.id : "";
  const form: MemberKeyFormModel = {
    action: memberKeyAction("create", scope.prefix), returnHref: scope.href("keys"), submissionId: generateId("submit"),
    cancelHref: first ? null : `#${SECTION.memberKeyCreate}`, expiry: expiryControl(now, "member-key-expiry"),
    surfaces: model.surfaces.map(fact => ({ name: "surfaces", value: fact.id, label: label(fact.id), disabled: !fact.selectable, checked: fact.selectable && client === fact.id, reason: creationReason(fact) })),
    codexConnection: accounts.length ? {
      id: "member-key-codex-connection", name: "personal_codex_id", label: "Codex 使用的连接", value: connection || only, required: !shared,
      options: [{ value: "", label: shared ? "团队连接（默认）" : "请选择个人订阅", disabled: false }, ...accounts.map(account => ({ value: account.id, label: `个人订阅 ${named ? account.name : "ChatGPT"}`, disabled: false }))]
    } : undefined
  };
  const live = activeKeyFamilies(model.keys);
  const revokeAll = revokeConfirmation(scope, ownerEmail, `撤销${scope.label("全部密钥")}？`, `${live ? `${formatNumber(live)} 把有效密钥会立即失效，` : ""}撤销后不能恢复。其他账号的密钥不受影响。已开始的请求和外部任务可能继续。`);
  const revokeLabel = `撤销${scope.label("全部密钥")}`;
  const nameCount = new Map<string, number>();
  for (const { key } of keys) nameCount.set(key.name, (nameCount.get(key.name) ?? 0) + 1);
  const refusals = new Map<string, SurfaceId[]>();
  for (const fact of model.surfaces) { const reason = creationReason(fact); if (reason) refusals.set(reason, [...refusals.get(reason) ?? [], fact.id]); }
  return <>
    <MemberPageHead section="settings" view="keys" action={disabled || first ? undefined : <>
      {live !== 0 ? <Button asChild variant="outline"><a href={scope.location("keys", { client: ready, task: "setup" })}>配置客户端</a></Button> : null}
      {canCreate ? <Button asChild><a id={SECTION.memberKeyCreate} href={`#${SECTION.memberKeyForm}`}>创建密钥</a></Button> : null}
    </>} />
    {canCreate ? <section className="sheet key-create" id={SECTION.memberKeyForm} tabIndex={-1} aria-labelledby="member-key-form-title" data-first-key={first ? "" : undefined}>
      <div className="sheet-head"><h2 id="member-key-form-title">{first ? "创建第一把密钥" : "创建密钥"}</h2></div>
      <MemberKeyFormIsland model={form} />
    </section>
      : disabled ? first ? <section className="sheet"><p className="sheet-body quiet">还没有密钥。</p></section> : null
      : <p className={stale ? "note bad" : "note"} id={SECTION.memberKeyForm} tabIndex={-1} role={stale ? "alert" : undefined} data-key-creation={stale ? "stale-connection" : model.capacity === "available" ? "no-service" : model.capacity}><Icon name="attention" /><span>
        {stale ? <>这条个人订阅已失效或无法读取，不能用它创建密钥。<a href={scope.href("credentials")}>重新选择个人订阅</a></>
          : model.capacity === "unknown" ? <>密钥数量暂时无法读取，现在不能创建密钥。</>
          : model.capacity === "key_family_cap" ? consoleErrorMessage("key_family_cap")
          : <>{first ? "还没有密钥，现在也不能创建。" : "现在不能创建密钥。"}{[...refusals].map(([reason, ids]) => `${names(ids)} ${reason}`).join("；")}。</>}
      </span></p>}
    {!model.keys.known ? <Unreadable retry={scope.href("keys")}>密钥列表</Unreadable> : first ? null : <section className="sheet" aria-label={scope.service ? "密钥" : "我的密钥"}>
      <table className="ledger member-keys" aria-label={scope.service ? "密钥" : "我的密钥"}>
        <thead><tr><th scope="col">密钥</th><th scope="col">服务</th><th scope="col">连接</th><th scope="col">最近使用（UTC）</th><th scope="col">到期</th></tr></thead>
        <tbody>{keys.map(item => <KeyRow key={item.key.id} item={item} now={now} named={named} twin={nameCount.get(item.key.name)! > 1} />)}</tbody>
      </table>
      <div className="sheet-foot"><p data-active-keys={live ?? 0}><span className="nowrap">{formatNumber(live ?? 0)} 个有效密钥，最多 {KEY_FAMILY_CAP} 个</span><wbr /><span className="nowrap">（更换期间的新旧密钥算一个）。</span></p>
        {keys.some(item => item.key.status !== "revoked") ? <form method="post" action={memberKeyAction("revoke-all", scope.prefix)} {...confirmationAttributes(revokeAll)}>
          <ReturnField href={scope.href("keys")} /><ConfirmationFallback message={revokeAll.primary} details={revokeAll.details} />
          <Button type="submit" variant="danger" aria-label={revokeLabel} data-confirm-label={revokeLabel}>撤销全部密钥</Button>
        </form> : null}</div>
    </section>}
  </>;
}

/** What an administrator has to do before the key can be replaced, one phrase per service. */
function administratorSteps(item: MemberKeyFact): string[] {
  return item.key.grants.map(surfaceOf).flatMap(surface => {
    const entitlement = item.preflight.find(test => test.surface === surface)?.entitlement;
    const state = item.bindings.find(binding => binding.surface === surface)?.state;
    const open = entitlement === "zero" ? `开通 ${label(surface)} 额度` : entitlement === "disabled" ? `开放 ${label(surface)}` : null;
    const its = open ? "" : `${label(surface)} 的`;
    const connect = state === "not-granted" ? `授权使用${open ? "" : ` ${label(surface)} `}连接` : state === "missing" ? `绑定${its ? ` ${its}` : ""}连接`
      : state === "unavailable" || state === "paused" ? `恢复${its ? ` ${its}` : ""}连接` : null;
    return open || connect ? [[open, connect].filter(Boolean).join("并")] : [];
  });
}
/** What has to happen before the key can be replaced, without its full stop. */
function replacementNote(item: MemberKeyFact, scope: Scope): ReactNode {
  const { allowed, reason } = item.replacement;
  if (allowed === null) return <>能否更换暂时无法读取。<a href={scope.href("keys", item.key.id)}>重新读取</a></>;
  if (reason === "capacity") return consoleErrorMessage("key_family_cap").replace(/。$/, "");
  const steps = administratorSteps(item);
  const own = item.bindings.some(binding => binding.state === "personal-reauth");
  const admin = steps.length ? `管理员${steps.join("，")}` : "";
  if (own) return <><a href={scope.href("credentials")}>重新授权个人订阅</a>{admin ? `，并且${admin}` : ""}后才能更换</>;
  return `${admin || "管理员处理这把密钥的连接"}后才能更换`;
}

function KeyPage({ model, now, selectedId, ownerEmail, personalCodex = [], task }: MemberKeysProps & { readonly selectedId: string }) {
  const scope = useMemberScope();
  if (!model.keys.known) return <><KeysCrumb /><PageHead title="密钥" /><Unreadable retry={scope.href("keys", selectedId)}>这把密钥</Unreadable></>;
  const item = model.keys.value.find(({ key }) => key.id === selectedId);
  if (!item) return <MissingKey id={selectedId} />;
  const { key } = item, { state } = key.lifecycle;
  const self = scope.href("keys", key.id);
  const surfaces = key.grants.map(surfaceOf);
  const disabled = scope.service?.status === "disabled";
  const word = keyStateWord(key.lifecycle, key.expires_at, now.getTime());
  const ending = state === "expired" || state === "active" && word.tone === "warn";
  const canReplace = item.replacement.allowed === true && !disabled;
  const refused = key.status === "active" && !canReplace;
  const creatable = model.canCreate && !disabled ? surfaces.filter(surface => model.surfaces.some(fact => fact.id === surface && fact.selectable)) : [];
  const instead = refused && creatable.length > 0 && ["policy", "binding", "permission"].includes(item.replacement.reason ?? "");
  const clients = readyClients(item);
  const replaceHref = scope.location("keys", { key: key.id, task: "replace" });
  const revoke = revokeConfirmation(scope, ownerEmail, `撤销「${key.name}」的密钥？`, `公开前缀 ${key.key_prefix}。撤销后不能恢复，新请求会被拒。其他密钥不受影响。已开始的请求和外部任务可能继续。`);
  const replaceMessage = `更换 ${key.key_prefix}？将创建一把新密钥，只显示一次。`;
  const replacing = state === "active" && item.family.liveSecrets > 1;
  // The note on the key's versions says why a replacement under way cannot start another.
  const replaceNote = refused && !disabled && item.replacement.reason !== "family" ? replacementNote(item, scope) : null;
  return <>
    <KeysCrumb />
    <PageHead title={key.name} titleId="member-key-name" identity={<><span className="mono">{key.key_prefix}</span>，{state === "revoked" ? "已撤销" : `${formatOperatorInstant(key.expires_at)} 到期`}</>} actionsLabel="这把密钥" actions={<>
      {canReplace && !ending && task !== "replace" ? <Button asChild variant="outline"><a href={replaceHref}>更换密钥</a></Button> : null}
      {clients.length ? <Button asChild variant={ending || instead ? "outline" : "default"}><a href={scope.location("keys", { key: key.id, client: clients[0], task: "setup" })}>配置客户端</a></Button> : null}
      {canReplace && ending && task !== "replace" ? <Button asChild><a href={replaceHref}>更换密钥</a></Button> : null}
      {instead ? <Button asChild><a href={`${scope.location("keys", { client: creatable[0] })}#${SECTION.memberKeyForm}`}>创建 {names(creatable.slice(0, 1))} 密钥</a></Button> : null}
      <ActionMenu id="member-key-manage" name={`密钥 ${key.name}`}>
        <ActionMenuItem icon="edit" href={scope.location("keys", { key: key.id, task: "rename" })}>重命名</ActionMenuItem>
        {key.status === "revoked" ? null : <form method="post" action={memberKeyAction("revoke", scope.prefix, key.id)} {...confirmationAttributes(revoke)}>
          <ReturnField href={self} /><ConfirmationFallback message={revoke.primary} details={revoke.details} />
          <ActionMenuItem icon="revoke" danger>撤销密钥</ActionMenuItem>
        </form>}
      </ActionMenu>
    </>} />
    <div className="view-stack" data-key-detail={key.id} data-key-state={state}>
      {task === "rename" ? <TaskEditorIsland control={{ id: `rename-${key.id}`, label: "重命名密钥", action: memberKeyAction("rename", scope.prefix, key.id), submitLabel: "保存名称", cancelHref: self,
        fields: [{ label: "密钥名称", name: "name", value: key.name, required: true, maxLength: 64, autoFocus: true }], hidden: { return: self } }} /> : null}
      {task === "replace" && canReplace ? <TaskEditorIsland control={{ id: `replace-${key.id}`, label: "更换密钥", action: memberKeyAction("replace", scope.prefix, key.id), submitLabel: "更换", cancelHref: self,
        fields: [], select: { ...expiryControl(now, `replace-expiry-${key.id}`), label: "新密钥的有效期" }, hidden: { return: self, submission_id: generateId("submit") },
        confirmation: scope.service ? `服务账号 ${scope.service.display_name}（${scope.service.id}）：${replaceMessage}` : replaceMessage,
        confirmationDetails: state === "active" ? "旧密钥在撤销或到期前仍可用。" : "旧密钥不会恢复有效。", replacedKeyState: state }} /> : null}
      {state === "revoked" ? <p className="note">{key.revoked_at ? `${formatOperatorInstant(key.revoked_at)} 撤销。` : ""}撤销后不能恢复，用它的请求都会被拒。</p>
        : disabled ? <p className="note" data-replacement-state="service-disabled"><Icon name="attention" /><span>账号已停用，这把密钥不能使用，也不能更换。只有管理员能重新启用账号。</span></p>
        : ending || replaceNote ? <p className={ending ? "note warn" : "note"} data-replacement-state={replaceNote ? item.replacement.reason ?? "unknown" : undefined}><Icon name="attention" /><span>
          {state === "expired" ? "已经到期，用它的请求都会被拒。" : ending ? `${word.label}，之后的请求会被拒。` : ""}
          {replaceNote}{instead ? `，或者现在创建一把${creatable.length < surfaces.length ? `只含 ${names(creatable)} 的` : "新"}密钥` : ""}{replaceNote ? "。" : ""}
        </span></p> : null}
      {item.family.relatives.length ? <p className="note" data-key-versions="" data-replacement-state={refused && item.replacement.reason === "family" ? "family" : undefined}>
        {replacing ? "正在更换，新旧密钥都有效，需要分别撤销。确认新密钥可用后撤销旧的，在那之前不能再次更换。" : ""}同一密钥的其他版本：{item.family.relatives.map((other, index) => {
          const its = keyStateWord(other, other.expires_at, now.getTime());
          return <span key={other.id}>{index ? "、" : ""}<a className="mono" href={scope.href("keys", other.id)}>{other.prefix}</a>（<span data-related-key-state={its.hook}>{its.label}</span>）</span>;
        })}。</p> : null}
      <section className="sheet" aria-label="服务">
        {surfaces.length ? <table className="ledger member-key-services" aria-label="这把密钥的服务">
          <thead><tr><th scope="col">服务</th><th scope="col">连接</th><th scope="col">现在</th><th scope="col">最近结果（UTC）</th></tr></thead>
          <tbody>{item.bindings.map(binding => <ServiceRow key={binding.surface} item={item} binding={binding} fact={model.surfaces.find(fact => fact.id === binding.surface)} now={now} named={severalSubscriptions(model, personalCodex)} />)}</tbody>
        </table> : <p className="sheet-body quiet">这把密钥不含任何服务。</p>}
        <div className="sheet-foot"><p><span className="nowrap">{formatOperatorInstant(key.created_at)} 创建，</span><wbr /><span className="nowrap">{key.last_used_at ? spaceMixed(`最近使用${shortInstant(key.last_used_at, now)} UTC`) : "尚未使用"}</span></p>
          <span className="key-records"><a className="link" href={scope.location("requests", { key: key.id })}>{scope.view("requests")}</a><a className="link" href={scope.location("timeline", { key: key.id })}>{scope.view("timeline")}</a></span></div>
      </section>
    </div>
  </>;
}

/** A service's allowance when it stops or limits this key. `held`: the connection does not serve it either. */
function allowanceWord(fact: SurfaceFact | undefined, held: boolean): { readonly tone: Tone; readonly label: string } | null {
  if (!fact || fact.entitlement === "unknown") return { tone: "no", label: "额度暂时无法读取" };
  if (fact.entitlement === "disabled") return { tone: "warn", label: "服务未开放，需要管理员开通" };
  if (fact.entitlement === "zero") return { tone: "warn", label: held ? "额度为 0，恢复后只能使用不计额度的操作" : "额度为 0，只能使用不计额度的操作" };
  const quota = fact.quota.known ? fact.quota.value : null;
  return quota?.mode === "limited" && (quota.remaining_credits ?? 0) <= 0 ? { tone: "warn", label: `额度用完，${day(quota.reset_at)} 重置` } : null;
}

function ServiceRow({ item, binding, fact, now, named }: { readonly item: MemberKeyFact; readonly binding: MemberKeyFact["bindings"][number]; readonly fact: SurfaceFact | undefined; readonly now: Date; readonly named: boolean }) {
  const scope = useMemberScope();
  const { surface, state, via } = binding;
  const active = item.key.lifecycle.state === "active";
  const fault = active && state !== "ready" ? BINDING_WORD[state] : null;
  const allowance = active ? allowanceWord(fact, fault !== null) : null;
  const main = fault ?? allowance ?? { tone: "ok" as const, label: active ? "可以使用" : "不能使用" };
  return <tr data-binding-surface={surface} data-binding-state={state}>
    <th scope="row"><span className="name">{label(surface)}</span>{surface === "xai" ? <p className="sub">可以操作团队共享资源</p> : null}</th>
    <td data-label="连接">{via === null ? <span className="quiet">{state === "unknown" ? "暂时无法读取" : "没有连接"}</span> : <span data-key-connection=""><AccountName>{via === "team" ? "团队连接" : named ? `个人订阅 ${via.personal}` : "个人订阅"}</AccountName></span>}</td>
    <td data-phone="wide"><StateWord tone={main.tone} label={main.label} /> {active ? bindingStep(scope, state, scope.href("keys", item.key.id)) : null}
      {fault && allowance ? <p className="sub">{allowance.label}</p> : null}</td>
    <LastResult item={item} surface={surface} now={now} />
  </tr>;
}

/** The latest task of one service through this key, and the other outcome under it. */
function LastResult({ item, surface, now }: { readonly item: MemberKeyFact; readonly surface: SurfaceId; readonly now: Date }) {
  const retry = useMemberScope().href("keys", item.key.id);
  const cell = { "data-label": "最近结果（UTC）", "data-key-task": surface };
  if (!item.tasks.known) return <td {...cell} data-task-success="unknown"><span className="quiet">暂时无法读取</span> <a className="link" href={retry}>重新读取</a></td>;
  const rows = item.tasks.value.filter(row => verificationSurface(row.plan_id) === surface);
  const latest = (field: "last_success_at" | "last_failure_at") => rows.map(row => row[field]).filter((value): value is string => value !== null).sort().at(-1) ?? null;
  const success = latest("last_success_at"), failure = latest("last_failure_at");
  if (!success && !failure) return <td {...cell} data-task-success="none"><span className="quiet">尚无记录</span></td>;
  const accepted = rows.some(row => row.last_success_at === success && planOkEvidence(row.plan_id) === "http_acceptance");
  const failed = failure !== null && (success === null || failure > success);
  const good = success && <time dateTime={success}>{shortInstant(success, now)} {accepted ? "HTTP 已接受" : "成功"}</time>;
  const bad = failure && <time dateTime={failure}>{shortInstant(failure, now)} 失败</time>;
  return <td {...cell} data-phone="wide" data-task-success={success ? accepted ? "accepted" : "confirmed" : "none"}>{failed ? <StateWord tone="bad" label={bad} /> : good}
    {success && failure ? <p className="sub">{failed ? good : bad}</p> : null}</td>;
}

function MissingKey({ id }: { readonly id: string }) {
  const scope = useMemberScope();
  return <><KeysCrumb /><PageHead title="没有这个密钥" />
    <section className="sheet"><p className="sheet-body" data-key-state="missing"><span>{id.startsWith("key_ui_") ? "没有找到这次提交的新密钥。刷新后仍没有，就可以重新操作。" : "这个账号下没有它，可能地址不完整。"}<a className="link" href={scope.href("keys")}>查看密钥列表</a></span></p></section></>;
}

/** Writing a client's configuration on this machine, from the plaintext saved when a key was created. */
function SetupPage({ model, selectedId, client }: MemberKeysProps) {
  const scope = useMemberScope();
  const files = configurationTargets(Object.values(PRODUCT_ACCESS).map(access => access.grant));
  const item = selectedId && model.keys.known ? model.keys.value.find(({ key }) => key.id === selectedId) : undefined;
  const unread = Boolean(selectedId) && !model.keys.known;
  if (selectedId && !item && !unread) return <MissingKey id={selectedId} />;
  const ready = item ? readyClients(item) : files.map(file => file.client);
  // A requested client this key cannot serve leaves the choice open: another is never picked in its place.
  const refused = item && client && !ready.includes(client) ? client : null;
  const unusable = !item ? [] : item.key.lifecycle.state !== "active" ? [] : item.bindings.filter(binding => binding.state !== "ready" && (ready.length === 0 || binding.surface === refused));
  const issuable = !model.canCreate || scope.service?.status === "disabled" ? [] : model.surfaces.filter(fact => fact.selectable).map(fact => fact.id);
  const word = item && item.key.lifecycle.state !== "active" ? item.key.lifecycle.state === "paused" ? "账号已停用" : item.key.lifecycle.state === "expired" ? "已经到期" : "已撤销" : null;
  return <>
    <KeysCrumb item={item} />
    <PageHead title="配置客户端" identity={item ? <span className="mono">{item.key.key_prefix}</span> : undefined} />
    {/* A file is written from the saved plaintext alone, so it does not wait for this read. */}
    {unread ? <p className="note" role="alert" data-read-state="unknown"><Icon name="attention" /><span>这把密钥暂时无法读取，不能核对它包含哪些服务。<a href={scope.location("keys", { key: selectedId!, client, task: "setup" })}>重新读取</a></span></p> : null}
    {word ? <p className="note warn" role="alert" data-setup-client-unavailable="key"><Icon name="attention" /><span>{item!.key.lifecycle.state === "paused" ? `${word}，这把密钥不能使用。` : `这把密钥${word}，不能再用来配置客户端。`}</span></p> : null}
    {refused && !word && !item!.bindings.some(binding => binding.surface === refused) ? <p className="note warn" role="alert" data-setup-client-unavailable={refused}><Icon name="attention" /><span>这把密钥不包含 {label(refused)}。</span></p> : null}
    {unusable.map(({ surface, state }) => <p key={surface} className="note bad" role={surface === refused ? "alert" : undefined} data-setup-client-unavailable={surface}><Icon name="close" /><span>{label(surface)} {state === "ready" ? "" : BINDING_WORD[state].label}。{bindingStep(scope, state, scope.href("keys", item!.key.id))}</span></p>)}
    {ready.length ? <SetupWorkbenchIsland control={{
      id: "setup-workbench", localFiles: files.filter(file => ready.includes(file.client)),
      initialClient: refused ? undefined : client ?? (ready.length === 1 ? ready[0] : undefined),
      member: {
        requests: scope.location("requests", { key: item?.key.id }), requestsTitle: scope.view("requests"), timeline: scope.location("timeline", { key: item?.key.id }),
        newKey: Object.fromEntries(issuable.map(id => [id, { label: label(id), href: `${scope.location("keys", { client: id })}#${SECTION.memberKeyForm}` }]))
      }
    }} /> : null}
  </>;
}

export function MemberSecretPage({ token, files, previousPrefix, oldKeyRemainsActive, keyId, keyPrefix }: { readonly token: string; readonly files: readonly ClientSetupFile[]; readonly previousPrefix: string | null; readonly oldKeyRemainsActive?: boolean; readonly keyId?: string; readonly keyPrefix: string }) {
  const scope = useMemberScope();
  const title = previousPrefix ? "新密钥已创建" : "密钥已创建";
  return <article className="view-stack one-time-key" data-one-time-key="true" data-member-return={scope.href("keys", keyId)}>
    <PageHead title={scope.service ? `${scope.service.display_name}：${title}` : title} identity={<span className="mono" data-new-key-prefix="">{keyPrefix}</span>}
      actions={<Button asChild variant="outline"><a href={scope.href("keys", keyId)}>管理新密钥</a></Button>} />
    <section className="sheet" aria-labelledby="one-time-save-heading">
      <div className="sheet-head"><h2 id="one-time-save-heading">现在保存一次性密钥</h2><p>离开这个页面后不会再显示。</p></div>
      <div className="sheet-body"><CopySecretIsland control={{ token }} /></div>
    </section>
    <section className="sheet" aria-labelledby="one-time-files-heading">
      <div className="sheet-head"><h2 id="one-time-files-heading">配置客户端</h2></div>
      <ul className="rows">{files.map(file => <li key={file.client} data-client-setup={file.client}>
        <div className="grow"><h3>{file.clientLabel}</h3><p>{file.installTarget === null ? <>下载 <span className="mono nowrap">{file.filename}</span>，{ENVIRONMENT_INSTALL}</> : <>先备份 <span className="mono">{file.installTarget}</span>，再合并下载的 <span className="mono nowrap">{file.filename}</span>，保留已有的模型、MCP 和用户设置。</>}</p>
          <details className="one-time-file"><summary>查看配置内容</summary><pre className="code" tabIndex={0}>{file.content}</pre></details></div>
        <Button asChild variant="outline"><a href={`data:text/plain;charset=utf-8,${encodeURIComponent(file.content)}`} download={file.filename} aria-label={`下载 ${file.filename}`}>下载</a></Button>
      </li>)}</ul>
      <p className="sheet-foot">启动客户端发送一次请求，确认可用。结果记在{scope.view("requests")}。</p>
    </section>
    {previousPrefix ? <p className="note" data-previous-key-active={String(Boolean(oldKeyRemainsActive))}>上一把密钥 <span className="mono" data-old-key-prefix="">{previousPrefix}</span> {oldKeyRemainsActive ? "在撤销或到期前仍然有效。确认新密钥可用后，请单独撤销它。" : "不会因为这次更换恢复有效。"}</p> : null}
  </article>;
}
