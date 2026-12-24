import { creditStateEntitlesIssuance } from "../../../auth/credits";
import { recentRequestDays } from "../../request-period";
import { keyLifecycle } from "../../../auth/key-state";
import { SURFACE_IDS, surfaceOf } from "../../../plans/execution-plans";
import type { ConsolePeopleModel } from "../../dashboard-data";
import type { PeopleRow, ToolEligibility } from "../../people-data";
import type { XaiConnectionAccess } from "../../../auth/xai-access";
import { PRODUCT_ACCESS, productAccessLabels } from "../../client-setup";
import { humanStatusLabel, projectStoredState } from "../../auth-management";
import { KEY_CAP_RULE, KEY_OVERLAP, keyStateWord } from "../../key-label";
import { denialReason, denialTone } from "../../denial-reasons";
import { formatNumber, personLabel } from "../../format";
import { DASHBOARD_PEOPLE_PAGE_SIZE } from "../../admin-location";
import { DASHBOARD_PAGE_SIZE } from "../../dashboard-page";
import { SECTION } from "../../sections";
import { Button } from "../components/button";
import { ActionMenu, ActionMenuItem } from "../components/action-menu";
import { Input } from "../components/input";
import { Pagination, PaginationContent, PaginationItem, PaginationLink } from "../components/pagination";
import { NativeSelect } from "../components/native-select";
import { Field, ReturnField, KeyExpiryField, ConfirmationFallback, confirmationAttributes, type Confirmation } from "../fields";
import { TaskEditorIsland, PeopleCreateIsland } from "../islands";
import { credentialChoices, ClientAccessOption } from "../access-options";
import { PersonCredits } from "../person-credits";
import { KeyPage } from "../key-detail";
import { DashLink, TaskLink } from "../chrome";
import { Icon } from "../icon";
import { inventorySearchControl } from "../inventory";
import { accountHref, adminHref, credentialHref, inventoryUrl, runtimeAdminHref } from "../href";
import { Crumb } from "../crumb";
import { AccountName, Filters, PageHead } from "../page-parts";
import { StateWord } from "../state-word";
import { ObjectTimeline } from "../object-timeline";
import { joined, KeyEnd, recentInstant, RefusalCause, repeatedNames, servicesToday, Unread } from "../people-parts";
import { PageTabs } from "../page-tabs";

type Account = NonNullable<ConsolePeopleModel["selectedUser"]>;

/* ---------- Finding and paging, for the accounts and for one account's keys ---------- */

/** One field, so Enter searches with or without scripts. */
function ListSearch({ control, end = false }: { readonly control: ReturnType<typeof inventorySearchControl>; readonly end?: boolean }) {
  return <form className={end ? "list-search end" : "list-search"} method="get" action={control.action} role="search" aria-label={control.label} data-dashboard-search="true">
    {control.hidden.map(field => <input key={field.name} type="hidden" name={field.name} value={field.value} />)}
    {control.clearHref === null ? null : <a className="link" data-dashboard-link="" href={control.clearHref}>清除</a>}
    <label className="search"><Icon name="search" /><input id={control.id} type="search" name={control.field} defaultValue={control.value} placeholder={control.label} aria-label={control.label} maxLength={256} autoComplete="off" enterKeyHint="search" /></label>
  </form>;
}

/** Where this page stands in the list, and the pages beside it; nothing when everything is on one page. */
function ListPages({ base, page, rows, hasNext, size, total, field, label, anchor }: {
  readonly base: string; readonly page: number; readonly rows: number; readonly hasNext: boolean; readonly size: number;
  /** How many there are; null when a search leaves that unknown. */
  readonly total: number | null; readonly field: "page" | "key_page"; readonly label: string; readonly anchor: typeof SECTION.peopleList | typeof SECTION.personDetail;
}) {
  if (page === 1 && !hasNext) return null;
  const first = (page - 1) * size + 1;
  const href = (target: number) => inventoryUrl(base, { [field]: target === 1 ? null : String(target) }, anchor);
  return <><span>{rows ? `第 ${formatNumber(first)} 到 ${formatNumber(first + rows - 1)} 个${total === null ? "" : `，共 ${formatNumber(total)} 个`}` : ""}</span>
    <Pagination className="list-pages" aria-label={`${label}分页`}><PaginationContent>
      {page > 1 ? <PaginationItem><PaginationLink size="default" href={href(page - 1)} data-dashboard-link="">上一页</PaginationLink></PaginationItem> : null}
      {hasNext ? <PaginationItem><PaginationLink size="default" href={href(page + 1)} data-dashboard-link="">下一页</PaginationLink></PaginationItem> : null}
    </PaginationContent></Pagination></>;
}

/* ---------- The list: accounts and the organization default allowance ---------- */

const ACCOUNT_FILTERS = [["everyone", "全部"], ["denied", "今天被拒"], ["keyless", "没有有效密钥"], ["disabled", "已停用"], ["human", "成员"], ["admin", "管理员"], ["service", "服务账号"]] as const;

/** Who the account is where its name does not say it. A member is a row without this line. */
function AccountKind({ user }: { readonly user: PeopleRow }) {
  if (user.account_kind === "human") {
    const parts = [user.display_name, user.role === "admin" ? "管理员" : null].filter(Boolean);
    return parts.length ? <p className="sub">{parts.join("，")}</p> : null;
  }
  const manager = user.owner_email ?? user.owner_user_id ?? null;
  if (manager && user.owner_status !== "disabled") return <p className="sub" data-owner-state="assigned">服务账号，由 <AccountName>{manager}</AccountName> 管理</p>;
  const missing = manager ? `管理人 ${manager} 已停用` : "没有管理人";
  return <p className="sub" data-owner-state="missing">{user.status === "active" ? <>服务账号 <StateWord tone="warn" label={missing} /></> : `服务账号，${missing}`}</p>;
}

function PeopleListRow({ user }: { readonly user: PeopleRow }) {
  const services = user.services?.map(surface => PRODUCT_ACCESS[surface].label) ?? null, usable = Boolean(services?.length), reason = user.top_reason ?? "";
  return <tr data-user-id={user.id} data-denied={user.denied || undefined}>
    <th scope="row"><a className={user.status === "active" ? "name" : "name quiet"} href={accountHref(user.id)} data-dashboard-link="" data-row-link="narrow"><AccountName>{personLabel(user)}</AccountName></a><AccountKind user={user} /></th>
    <td data-label={usable ? "可用服务" : undefined} className={usable ? undefined : "quiet"} data-services={services?.length} data-read-state={services ? undefined : "unavailable"}>{services === null ? "暂时无法读取"
      : usable ? services.join("、") : user.status !== "active" ? "已停用" : user.keys ? `暂无，有 ${formatNumber(user.keys)} 把密钥` : "没有有效密钥"}</td>
    <td className="num" data-label="今天的请求" data-requests-today={user.requests}>{user.requests ? <>{formatNumber(user.requests)}{user.failed ? <> <span className="sub nowrap">其中 {formatNumber(user.failed)} 次失败</span></> : null}</> : null}</td>
    <td data-phone="wide">{user.denied ? <StateWord tone={denialTone(reason)} label={`至少 ${formatNumber(user.denied)} 次，${denialReason(reason)}${user.denial_reasons > 1 ? `等 ${formatNumber(user.denial_reasons)} 种原因` : ""}`} /> : null}</td>
  </tr>;
}

function AccountList({ model }: { readonly model: ConsolePeopleModel }) {
  const { page, hasNext } = model.peoplePage;
  const search = new URL(model.canonicalUrl, "https://console.invalid").searchParams.get("q");
  const empty = page > 1 ? ["page", "这一页没有账号。"] : search ? ["filter", "没有匹配的账号，试试其他邮箱或名称。"] : ["none", model.kind === "denied" ? "今天没有账号被拒。" : "这个分类下还没有账号。"];
  const pages = page > 1 || hasNext;
  return <>
    <div className="toolbar" id={SECTION.peopleList} tabIndex={-1}>
      <Filters label="筛选账号" options={ACCOUNT_FILTERS.map(([kind, label]) => ({ id: kind, label, current: kind === model.kind, count: model.counts ? formatNumber(model.counts[kind]) : null,
        href: inventoryUrl(model.canonicalUrl, { kind: kind === "everyone" ? null : kind, page: null, task: null }) }))} />
      <ListSearch control={inventorySearchControl(model.canonicalUrl, "q", "page", "查找账号", SECTION.peopleList)} end />
    </div>
    <section className="sheet" aria-label="账号">
      {model.counts === null ? <Unread href={model.canonicalUrl}>账号数量暂时无法读取，列表不受影响。</Unread> : null}
      {model.users.length === 0 ? <p className="sheet-body quiet" data-empty={empty[0]}>{empty[1]}</p>
        : <table className="ledger account-list" aria-label="账号"><thead><tr>
          <th scope="col">账号</th><th scope="col">可用服务</th><th scope="col" className="num">今天的请求</th><th scope="col">今天被拒</th>
        </tr></thead><tbody>{model.users.map(user => <PeopleListRow key={user.id} user={user} />)}</tbody></table>}
      {pages ? <div className="sheet-foot"><ListPages base={model.canonicalUrl} page={page} rows={model.users.length} hasNext={hasNext} size={DASHBOARD_PEOPLE_PAGE_SIZE}
        total={search ? null : model.counts?.[model.kind] ?? null} field="page" label="账号" anchor={SECTION.peopleList} /></div> : null}
    </section>
  </>;
}

function DefaultCredits({ model }: { readonly model: ConsolePeopleModel }) {
  const defaults = model.defaults ?? [];
  const complete = defaults.length === SURFACE_IDS.length;
  const warning: Confirmation = {
    primary: "保存组织默认额度？继承它的账号立即使用新上限。",
    details: "个人额度不受影响。调整上限会保留本月已用量。额度按 UTC 自然月重置。0 credits 只允许原本获准的不计额度的操作。"
  };
  return <form className="sheet" aria-label="组织默认额度" method="post" action="/admin/ui/credit-defaults" autoComplete="off"
    data-dashboard-draft="credit-defaults" data-approval-heading="本次保存的三项月额度" {...confirmationAttributes(warning)}>
    {complete ? null : <Unread href={model.canonicalUrl}>组织默认额度未完整读到，不能保存。</Unread>}
    {model.impact === null ? <Unread href={model.canonicalUrl}>使用默认额度的账号数暂时无法读取。</Unread> : null}
    <table className="ledger default-credits" aria-label="各服务的默认额度"><thead><tr><th scope="col">服务</th><th scope="col">每月额度（credits）</th><th scope="col">使用默认额度的账号</th></tr></thead><tbody>{defaults.map(row => {
      const surface = surfaceOf(row.surface_grant), label = PRODUCT_ACCESS[surface].label, id = `organization-quota-${surface}`;
      const affected = model.impact?.find(item => item.surface_grant === row.surface_grant);
      return <tr key={row.surface_grant} data-quota-default={surface} data-quota-label={label}>
        <th scope="row" className="name">{label}</th>
        <td data-label="每月额度" data-phone="lead"><input type="hidden" name={`expected_${surface}`} value={row.monthly_allowance} />
          <Input id={id} aria-label={`${label} 每月额度`} aria-describedby={`${id}-reach`} name={surface} defaultValue={row.monthly_allowance} type="number" min="0" step="1" required inputMode="numeric" /></td>
        <td data-label={affected ? "使用默认额度" : undefined} data-phone="wide" id={`${id}-reach`}>{affected ? <span data-inherited={affected.inherited} data-overridden={affected.overridden}>{affected.overridden
          ? `${formatNumber(affected.inherited)} 个启用的账号，另有 ${formatNumber(affected.overridden)} 个用个人额度` : `全部 ${formatNumber(affected.inherited)} 个启用的账号`}</span> : null}
          {surface === "xai" ? <p className="sub">还需要在每个账号上授予连接权限</p> : null}</td>
      </tr>;
    })}</tbody></table>
    <ReturnField href={model.canonicalUrl} /><input type="hidden" name="confirm" value="1" />
    <div className="sheet-foot default-credits-save"><ConfirmationFallback message={warning.primary} details={warning.details} /><Button type="submit" disabled={!complete}>保存额度</Button>
      <span>额度按 UTC 自然月重置。额度为 0 时仍可使用不计额度的操作。</span></div>
  </form>;
}

function PeopleList({ model }: { readonly model: ConsolePeopleModel }) {
  const flash = model.mutationFlash;
  const error = flash?.kind === "user_create_error" ? { kind: "human" as const, value: flash.email, message: flash.message, code: flash.error_code }
    : flash?.kind === "service_error" && flash.action === "create" ? { kind: "service" as const, value: flash.display_name, message: flash.message, code: flash.error_code } : null;
  return <>
    {model.tab === "defaults" ? <PageHead title="成员与服务" />
      : <PeopleCreateIsland control={{ returnHref: inventoryUrl(model.canonicalUrl, { task: null }), initialKind: model.task === "add-service" ? "service" : model.task === "add-person" ? "human" : null, error }} />}
    <PageTabs label="成员与服务" current={model.tab} tabs={[
      { id: "accounts", label: "账号", href: adminHref("people") },
      { id: "defaults", label: "组织默认额度", href: adminHref("people", { tab: "defaults" }) }
    ]} />
    {model.tab === "defaults" ? <DefaultCredits model={model} /> : <AccountList model={model} />}
  </>;
}

/* ---------- One account ---------- */

function statusConfirmation(user: NonNullable<ConsolePeopleModel["selectedUser"]>): Confirmation {
  const next = user.status === "active" ? "disabled" : "active", name = personLabel(user);
  return user.account_kind === "service"
    ? next === "disabled" ? { primary: `停用服务账号 ${name}（${user.id}）？后续 API 鉴权立即被拒绝。`, details: "不保证中止已经开始的请求或外部任务。" }
      : { primary: `启用服务账号 ${name}（${user.id}）？有效密钥恢复原有访问。`, details: "额度限制仍然有效。已撤销的密钥不会恢复。" }
    : next === "disabled" ? { primary: `停用 ${name}？此人立即无法登录，个人密钥停止工作。`, details: "服务账号及其密钥不受影响，已复制的服务密钥仍可能被使用，请另行核对并撤销或更换；不会移出飞书；已开始的请求或外部任务不保证中止。" }
      : { primary: `启用 ${name}？有效密钥恢复原有访问。`, details: "额度限制仍然有效。旧控制台会话不会恢复，需要重新登录。" };
}

/** What the name does not say: the kind of account, who manages it, and why it cannot sign in or has not been used. */
function AccountIdentity({ model, user }: { readonly model: ConsolePeopleModel; readonly user: Account }) {
  const service = user.account_kind === "service", owner = model.serviceOwner;
  return joined([
    ...(user.display_name && !service ? [user.display_name] : []),
    service ? "服务账号" : user.role === "admin" ? "管理员" : "成员",
    ...(user.status === "active" ? [] : ["已停用"]),
    ...(owner?.owner_user_id ? [<span key="owner" data-owner-status={owner.owner_status ?? "none"}>由 <DashLink className="link" href={accountHref(owner.owner_user_id)}>{owner.owner_email ?? owner.owner_user_id}</DashLink> 管理</span>] : []),
    ...(service ? [] : [`${user.created_at.slice(0, 10)} 加入`]),
    ...(service || user.can_sign_in ? [] : ["尚不能登录"]),
    ...(model.idle ? ["30 天内没有请求"] : [])
  ]);
}

/** The account's rarely used actions: its address or name, its role, and whether it may be used at all. */
function AccountMenu({ model, user, pageUrl }: { readonly model: ConsolePeopleModel; readonly user: Account; readonly pageUrl: string }) {
  const role = user.role === "admin" ? "user" : "admin", roleLabel = role === "admin" ? "设为管理员" : "设为普通成员";
  const roleWarning: Confirmation = { primary: `${roleLabel}：${personLabel(user)}？${role === "admin" ? "管理员可以管理组织成员、额度和上游连接。" : "此人立即失去组织管理权。"}`, details: "个人密钥与额度不会随角色改变。" };
  const next = user.status === "active" ? "disabled" : "active", statusWarning = statusConfirmation(user);
  const service = user.account_kind === "service";
  return <ActionMenu id="account-manage" name={personLabel(user)}>
    <ActionMenuItem icon="edit" href={inventoryUrl(model.canonicalUrl, { task: service ? "rename-service" : "change-email" })}>{service ? "重命名" : "更改登录邮箱"}</ActionMenuItem>
    {!service && user.can_sign_in ? <form method="post" action={`/admin/ui/users/${encodeURIComponent(user.id)}/role`} data-action="user-role" {...confirmationAttributes(roleWarning)}>
      <ConfirmationFallback message={roleWarning.primary} details={roleWarning.details} /><input type="hidden" name="role" value={role} /><input type="hidden" name="confirm" value="1" /><ReturnField href={pageUrl} />
      <ActionMenuItem icon="people">{roleLabel}</ActionMenuItem></form> : null}
    <form method="post" action={`/admin/ui/users/${encodeURIComponent(user.id)}/status`} data-action="user-status" data-next-status={next} {...confirmationAttributes(statusWarning)}>
      <ConfirmationFallback message={statusWarning.primary} details={statusWarning.details} /><input type="hidden" name="status" value={next} /><input type="hidden" name="confirm" value="1" /><ReturnField href={pageUrl} />
      <ActionMenuItem icon={next === "disabled" ? "revoke" : "check"} danger={next === "disabled"}>{next === "disabled" ? "停用账号" : "启用账号"}</ActionMenuItem></form>
  </ActionMenu>;
}

function AccountHead({ model, user, pageUrl }: { readonly model: ConsolePeopleModel; readonly user: Account; readonly pageUrl: string }) {
  const refused = servicesToday(model)?.filter(service => service.denied) ?? [];
  const denied = refused.reduce((sum, service) => sum + service.denied, 0);
  const active = user.status === "active", holding = active && refused.some(service => service.holding);
  // While requests are refused for want of allowance, raising it is the next step; otherwise giving access is.
  const exhausted = active ? refused.find(service => service.holding && service.reason === "surface_credit_exhausted") : undefined;
  const owner = user.account_kind === "service" ? model.serviceOwner : null;
  const unmanaged = !owner ? null : !owner.owner_user_id ? "没有管理人" : owner.owner_status !== "active" ? `管理人 ${owner.owner_email ?? owner.owner_user_id} 已停用` : null;
  return <>
    <PageHead title={<AccountName>{personLabel(user)}</AccountName>} identity={<AccountIdentity model={model} user={user} />} actions={<>
      {active && model.task !== "give-access" ? <Button asChild variant={exhausted || model.task ? "outline" : "default"}><TaskLink href={adminHref("people", { person: user.id, section: "keys", task: "give-access" }, SECTION.giveAccess)}>创建密钥</TaskLink></Button> : null}
      {exhausted ? <Button asChild variant={model.task ? "outline" : "default"}><TaskLink href={`${accountHref(user.id)}#credit-${exhausted.surface}`}>调整 {exhausted.label} 额度</TaskLink></Button> : null}
      <AccountMenu model={model} user={user} pageUrl={pageUrl} />
    </>} />
    {denied ? <p className={holding ? "note warn" : "note"} data-tone={holding ? "warn" : undefined} data-denied-today={denied}>{holding ? <Icon name="attention" /> : null}<span>今天至少 {formatNumber(denied)} 次请求被拒：{joined(refused.map(service => <RefusalCause key={service.surface} service={service} />))}。</span></p> : null}
    {unmanaged ? <p className={active ? "note warn" : "note"} data-tone={active ? "warn" : undefined} data-owner-state="missing">{active ? <Icon name="attention" /> : null}<span>{unmanaged}，成员端无人能管理它的密钥。</span></p> : null}
  </>;
}

function GiveAccess({ model, personId, cancelHref }: { readonly model: ConsolePeopleModel; readonly personId: string; readonly cancelHref: string }) {
  const services = Object.values(PRODUCT_ACCESS).map(access => {
    const state = model.creditStates?.find(row => row.user_id === personId && row.surface_grant === access.grant);
    return { access, accounts: credentialChoices(model, access.id), entitled: Boolean(state && creditStateEntitlesIssuance(state)) };
  });
  const canCreate = services.some(({ accounts, entitled }) => entitled && accounts?.some(account => !account.disabled));
  return <section className="sheet" id={SECTION.giveAccess} tabIndex={-1} data-action="give-access" aria-labelledby="give-access-title">
    <div className="sheet-head"><h2 id="give-access-title">创建密钥</h2></div>
    <form className="sheet-body" method="post" action="/admin/ui/keys" autoComplete="off" data-dashboard-draft="access" data-draft-scope={personId}>
      <input type="hidden" name="user_id" value={personId} /><Field control={{ label: "密钥名称", name: "name", value: "客户端访问", required: true, maxLength: 64, autoComplete: "off", width: "short" }} />
      <fieldset className="access-fieldset"><legend>新密钥包含的服务</legend><div className="access-choice-grid" data-access-choices="three" data-credential-selectors="three">{model.creditStates === null
        ? <p role="alert" data-issuance-read-state="unknown">额度暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p>
        : services.map(({ access, accounts, entitled }) => <ClientAccessOption key={access.id} access={access} accounts={accounts} entitled={entitled} retryHref={model.canonicalUrl}
          accessHref={accountHref(personId, "access")} creditsHref={accountHref(personId)} />)}</div></fieldset>
      <KeyExpiryField /><div className="person-form-actions"><Button type="submit" disabled={!canCreate}>创建密钥</Button><Button asChild variant="ghost"><TaskLink data-task-close="" href={cancelHref}>取消</TaskLink></Button></div>
    </form>
  </section>;
}

/** The task open on the account, as a sheet under its head. A task the account cannot have opens nothing. */
function AccountTask({ model, user, pageUrl }: { readonly model: ConsolePeopleModel; readonly user: Account; readonly pageUrl: string }) {
  const service = user.account_kind === "service", flash = model.mutationFlash;
  if (model.task === "give-access" && user.status === "active") return <GiveAccess model={model} personId={user.id} cancelHref={accountHref(user.id, "keys")} />;
  if (model.task === "rename-service" && service) {
    const error = flash?.kind === "service_error" && flash.action === "rename" ? flash : null;
    return <TaskEditorIsland control={{ id: "rename-service", label: "重命名服务账号", action: `/admin/ui/services/${encodeURIComponent(user.id)}/name`, submitLabel: "保存名称", cancelHref: pageUrl,
      fields: [{ label: "服务名称", name: "display_name", required: true, maxLength: 64, autoComplete: "off", width: "short", autoFocus: true, value: error?.display_name ?? user.display_name ?? "", error: error && { message: error.message, code: error.error_code } }],
      hidden: { return: pageUrl }, draftKind: "service-name", draftScope: user.id }} />;
  }
  if (model.task === "change-email" && !service) {
    const error = flash?.kind === "user_lifecycle_error" && flash.action === "email" ? flash : null;
    return <TaskEditorIsland control={{ id: "change-email", label: "更改登录邮箱", action: `/admin/ui/users/${encodeURIComponent(user.id)}/email`, submitLabel: "迁移邮箱", cancelHref: pageUrl,
      fields: [{ label: "新的组织邮箱", name: "email", type: "email", required: true, maxLength: 254, autoComplete: "off", width: "short", autoFocus: true, value: error?.email ?? "", error: error && { message: error.message, code: error.error_code } }],
      hidden: { confirm: "1", return: pageUrl }, confirmation: `迁移 ${personLabel(user)} 的登录邮箱？旧会话立即失效。`, confirmationDetails: "需用新邮箱重新登录。账号 ID、密钥、额度和历史保留；此前复制的密钥不会自动撤销。",
      confirmEmail: true, draftKind: "person", draftScope: user.id }} />;
  }
  return null;
}

function Credits({ model, user }: { readonly model: ConsolePeopleModel; readonly user: Account }) {
  const resets = [...new Set((model.creditStates ?? []).map(state => state.reset_at.slice(0, 10)))];
  const unread = [model.creditStates === null ? "额度" : null, model.today === null ? "今天的请求" : null].filter(Boolean).join("和");
  return <section className="sheet" data-credit-allowances="true" aria-label="服务与额度">
    {unread ? <Unread href={model.canonicalUrl}>{unread}暂时无法读取。</Unread> : null}
    <PersonCredits model={model} person={user} returnHref={accountHref(user.id)} />
    <div className="sheet-foot"><span>所有密钥共用本月额度{resets.length === 1 ? `，${resets[0]}（UTC）重置` : ""}。额度为 0 时仍可使用不计额度的操作。</span>
      <span className="foot-links"><DashLink className="link" href={adminHref("requests", { audit_user: user.id, ...recentRequestDays(30, new Date(model.nowMs)) }, "request-history")}>请求记录</DashLink>
        <DashLink className="link" href={adminHref("usage", { person: user.id })}>用量报告</DashLink><DashLink className="link" href={adminHref("people", { tab: "defaults" })}>组织默认额度</DashLink></span></div>
  </section>;
}

function AccountKeys({ model, user }: { readonly model: ConsolePeopleModel; readonly user: Account }) {
  const list = model.keyPage, search = new URL(model.canonicalUrl, "https://console.invalid").searchParams.get("key_q");
  const repeated = repeatedNames(model.keys);
  const empty = !list ? null : list.page > 1 ? ["page", "这一页没有密钥。"] : search ? ["filter", "没有匹配的密钥。"] : ["none", "还没有密钥。"];
  return <>
    {list && (model.keys.length > 5 || list.page > 1 || list.hasNext || search) ? <div className="toolbar"><ListSearch control={inventorySearchControl(model.canonicalUrl, "key_q", "key_page", "搜索密钥", SECTION.personDetail)} /></div> : null}
    <section className="sheet" aria-label="密钥" data-advanced-keys="true">
      {!list ? <Unread href={model.canonicalUrl}>密钥列表暂时无法读取，不代表没有密钥。</Unread>
        : model.keys.length === 0 ? <p className="sheet-body quiet" data-empty={empty![0]}>{empty![1]}</p>
        : <table className="ledger account-keys" aria-label="密钥"><thead><tr><th scope="col">密钥</th><th scope="col">服务</th><th scope="col">最近使用（UTC）</th><th scope="col">到期</th></tr></thead><tbody>{model.keys.map(key => {
          const lifecycle = keyLifecycle(key, user.status, model.nowMs), services = productAccessLabels(key.grants);
          return <tr key={key.id} data-key-id={key.id}>
            <th scope="row"><a className="name" href={adminHref("people", { person: user.id, key: key.id })} data-dashboard-link="" data-row-link="narrow">{key.name}</a>
              {repeated.has(key.name) ? <p className="sub mono">{key.key_prefix}</p> : null}
              {key.other_version_live && lifecycle.state === "active" ? <p className="sub" data-key-overlap="">{KEY_OVERLAP}</p> : null}</th>
            <td data-label="服务" className={services.length ? undefined : "quiet"}>{services.join("、") || "无服务权限"}</td>
            <td data-label={key.last_used_at ? "最近使用（UTC）" : undefined} className={key.last_used_at ? undefined : "quiet"}>{key.last_used_at ? recentInstant(key.last_used_at, model.nowMs) : "尚未使用"}</td>
            <td {...keyStateWord(lifecycle, key.expires_at, model.nowMs).tone === "ok" ? { "data-label": "到期" } : { "data-phone": "wide" }}><KeyEnd lifecycle={lifecycle} expiresAt={key.expires_at} nowMs={model.nowMs} /></td>
          </tr>;
        })}</tbody></table>}
      <div className="sheet-foot">{user.status === "active" ? <span>{KEY_CAP_RULE}。</span> : <span data-issuance-blocker="account-disabled">账号已停用，无法创建或更换密钥。</span>}
        {list && (list.page > 1 || list.hasNext) ? <span className="foot-links"><ListPages base={model.canonicalUrl} page={list.page} rows={model.keys.length} hasNext={list.hasNext} size={DASHBOARD_PAGE_SIZE} total={null} field="key_page" label="密钥" anchor={SECTION.personDetail} /></span> : null}</div>
    </section>
  </>;
}

/** Whether this account may use one shared xAI connection, changed in place. */
function XaiAccessRow({ connection, user, nowMs, accessUrl }: { readonly connection: XaiConnectionAccess; readonly user: Account; readonly nowMs: number; readonly accessUrl: string }) {
  const { credential_id: id, label, granted } = connection, subject = personLabel(user);
  const state = projectStoredState(connection.status, null, nowMs);
  // The read says only that it does not serve; a connection whose stored state is sound is a paused one.
  const issue = connection.usable ? null : { tone: state === "active" || state === "retiring" ? "warn" as const : "bad" as const, word: state === "active" ? "已暂停接收请求" : humanStatusLabel(state) };
  const confirmation: Confirmation = {
    primary: granted ? `收回 ${subject} 对「${label}」的 xAI 访问权限？` : `授予 ${subject} 对「${label}」的 xAI 访问权限？`,
    details: granted ? `连接 ${id} 将拒绝此账号之后的 xAI 请求。已签发的上游凭据可能在到期前继续有效，已经建立的连接可能继续工作。`
      : `此账号将能通过连接 ${id} 操作上游团队共享资源。月额度仍按当前政策执行。`
  };
  const changeable = granted || !issue && user.status === "active";
  return <tr data-xai-connection={id} data-granted={String(granted)}>
    <th scope="row"><a className="name" href={credentialHref("grok", id)} data-dashboard-link="">{label}</a></th>
    <td>xAI 连接</td>
    <td className={granted ? undefined : "quiet"} data-connection-state={issue ? connection.status : undefined}>{granted ? <span className="access-state">已授予{issue ? <StateWord tone={issue.tone} label={issue.word} /> : null}</span>
      : issue ? state === "reauth_required" ? "未授予，需要先重新连接" : `未授予，连接${issue.word}` : user.status === "active" ? "未授予" : "未授予，账号已停用"}</td>
    <td className="act" data-phone={changeable ? "top" : undefined}>{changeable ? <form method="post" action={`/admin/ui/users/${encodeURIComponent(user.id)}/xai-access/${encodeURIComponent(id)}`} className="inline-form" {...confirmationAttributes(confirmation)}>
      <input type="hidden" name="expected_revision" value={connection.revision} /><input type="hidden" name="action" value={granted ? "revoke" : "grant"} /><input type="hidden" name="confirm" value="1" /><ReturnField href={accessUrl} />
      <ConfirmationFallback message={confirmation.primary} details={confirmation.details} /><button type="submit" className="link" aria-label={`${granted ? "收回权限" : "授予权限"}：${label}`}>{granted ? "收回权限" : "授予权限"}</button>
    </form> : null}</td>
  </tr>;
}

function ToolRow({ tool, user }: { readonly tool: ToolEligibility; readonly user: Account }) {
  const ends = tool.expires_at?.slice(0, 10);
  return <tr data-tool={tool.id} data-tool-access={tool.access}>
    <th scope="row"><a className="name" href={runtimeAdminHref(tool.id)} data-dashboard-link="" data-row-link="narrow">{tool.label}</a></th>
    <td>工具服务</td>
    <td className={tool.configured && (tool.access === "granted" || tool.access === "expired") ? undefined : "quiet"}>{!tool.configured ? "工具服务未配置"
      : tool.access === "granted" ? `已授予${ends ? `，${ends} 到期` : ""}` : tool.access === "expired" ? <StateWord tone="warn" label={`已过期${ends ? `，${ends}` : ""}`} /> : tool.access === "revoked" ? "已撤回" : "未授予"}</td>
    <td className="act" data-phone={tool.configured ? "top" : undefined}>{tool.configured ? <a className="link" href={runtimeAdminHref(tool.id, "members", user.email ?? user.id)} data-dashboard-link="" aria-label={`调整资格：${tool.label}`}>调整资格</a> : null}</td>
  </tr>;
}

function Permissions({ model, user, accessUrl }: { readonly model: ConsolePeopleModel; readonly user: Account; readonly accessUrl: string }) {
  const { xaiAccess, tools } = model, name = user.account_kind === "service" ? "连接权限" : "连接与工具权限";
  return <section className="sheet" aria-label={name} data-permissions="">
    {xaiAccess === null ? <Unread href={accessUrl}>xAI 连接权限暂时无法读取。</Unread> : null}
    {tools === null ? <Unread href={accessUrl}>工具资格暂时无法读取。</Unread> : null}
    {xaiAccess?.length || tools?.length ? <table className="ledger account-access" aria-label={name}><thead><tr><th scope="col">资源</th><th scope="col">类型</th><th scope="col">权限</th><th scope="col" aria-label="操作" /></tr></thead><tbody>
      {xaiAccess?.map(connection => <XaiAccessRow key={connection.credential_id} connection={connection} user={user} nowMs={model.nowMs} accessUrl={accessUrl} />)}
      {tools?.map(tool => <ToolRow key={tool.id} tool={tool} user={user} />)}
    </tbody></table> : xaiAccess && tools ? <p className="sheet-body quiet" data-empty="none">没有可授权的 xAI 连接{user.account_kind === "service" ? "" : "或工具服务"}。</p> : null}
    {xaiAccess?.length ? <p className="sheet-foot">获得同一个 xAI 连接权限的账号共用团队资源，互不隔离。</p> : null}
  </section>;
}

function ManagedServices({ model, user, accessUrl }: { readonly model: ConsolePeopleModel; readonly user: Account; readonly accessUrl: string }) {
  const impact = model.assignedServiceImpact;
  if (!impact || impact.known && impact.services.length === 0) return null;
  return <section className="sheet" aria-labelledby="assigned-services-title" data-assigned-service-impact="">
    <div className="sheet-head"><h2 id="assigned-services-title">管理的服务账号</h2></div>
    {!impact.known ? <Unread href={accessUrl} data-service-impact-state="unknown">服务分配暂时无法读取，不代表没有服务账号。</Unread> : <>
      <table className="ledger managed-services" aria-labelledby="assigned-services-title"><thead><tr><th scope="col">服务账号</th><th scope="col">密钥</th><th scope="col">到期</th></tr></thead><tbody>{impact.services.map(service => {
        const keysUrl = accountHref(service.id, "keys"), repeated = repeatedNames(service.keys ?? []);
        return <tr key={service.id} data-service-id={service.id}>
          <th scope="row"><a className={service.status === "active" ? "name" : "name quiet"} href={accountHref(service.id)} data-dashboard-link="" data-row-link="narrow">{service.display_name}</a>{service.status === "active" ? null : <p className="sub">已停用</p>}</th>
          {service.keys === null ? <td colSpan={2} className="quiet" data-service-impact-state="unknown">密钥暂时无法读取，不代表没有密钥。<a className="link" href={keysUrl} data-dashboard-link="">在密钥页核对</a></td>
            : service.keys.length === 0 ? <td colSpan={2} className="quiet">没有密钥</td>
            : <td colSpan={2} data-phone="wide">{service.keys.map(key => <p key={key.id} className="service-key">
              <span data-label="密钥"><a className="link" href={adminHref("people", { person: service.id, key: key.id })} data-dashboard-link="">{key.name}</a>{repeated.has(key.name) ? <> <span className="sub mono">{key.key_prefix}</span></> : null}</span>
              <span data-label="到期"><KeyEnd lifecycle={keyLifecycle(key, service.status, model.nowMs)} expiresAt={key.expires_at} nowMs={model.nowMs} /></span></p>)}
              {service.moreKeys ? <p className="service-key"><a className="link" href={keysUrl} data-dashboard-link="">查看全部密钥</a></p> : null}</td>}
        </tr>;
      })}</tbody></table>
      <p className="sheet-foot"><span>停用 {personLabel(user)} 不会停用这些服务账号，也不会撤销它们的密钥。{impact.moreServices ? "只列出前 20 个。" : ""}</span></p>
    </>}
  </section>;
}

function ServiceManager({ model, user, accessUrl }: { readonly model: ConsolePeopleModel; readonly user: Account; readonly accessUrl: string }) {
  const owner = model.serviceOwner, current = owner?.owner_user_id ?? null, currentName = owner?.owner_email ?? current;
  const warning: Confirmation = {
    primary: current ? `更改「${user.display_name}」的管理人？` : `为「${user.display_name}」指定管理人？`,
    details: `${current ? `${currentName} 会失去控制台管理权，但保存过的密钥在到期或撤销前仍可调用 API。` : ""}管理人可管理服务密钥并读取额度和用量。`
  };
  const kept = model.serviceOwnerKeys?.filter(key => key.status === "active").length ?? 0;
  return <section className="sheet" aria-labelledby="service-manager-title" data-service-manager="">
    <div className="sheet-head"><h2 id="service-manager-title">{!owner ? "管理人" : current ? "更改管理人" : "指定管理人"}</h2></div>
    {!owner || !model.serviceOwnerCandidates || !model.serviceOwnerKeys ? <Unread href={accessUrl} data-service-owner-state="unknown">管理人或交接影响暂时无法读取，不代表未分配或没有密钥。</Unread> : <>
      <form className="sheet-body" method="post" action={`/admin/ui/services/${encodeURIComponent(user.id)}/owner`} {...confirmationAttributes(warning)} data-confirm-service-owner="">
        <p>{current ? `${currentName} 会失去这个服务账号的管理权。新的管理人` : "管理人"}可以管理它的密钥，并读取额度和用量。</p>
        <input type="hidden" name="expected_revision" value={owner.revision ?? 0} /><ReturnField href={accessUrl} /><input type="hidden" name="confirm" value="1" />
        <div className="manager-choice"><NativeSelect id="service-owner" name="owner_selection" aria-label="新的管理人" required defaultValue="">
          <option value="" disabled>{current ? "选择管理人或移除分配" : "选择管理人"}</option>
          {current ? <option value="remove">移除分配，由管理员管理</option> : null}
          {model.serviceOwnerCandidates.filter(candidate => candidate.id !== current).map(candidate => <option key={candidate.id} value={`user:${candidate.id}`}>{candidate.email}</option>)}
        </NativeSelect><ConfirmationFallback message={warning.primary} details={warning.details} /><Button type="submit" variant="outline">更新管理人</Button></div>
      </form>
      <p className="sheet-foot"><span data-kept-keys={kept}>{kept ? `更改后，已有的 ${formatNumber(kept)} 个未撤销密钥继续有效，保存过它的人仍可调用 API。` : "没有未撤销的密钥。"}</span><DashLink className="link" href={accountHref(user.id, "keys")}>查看密钥</DashLink></p>
    </>}
  </section>;
}

const ACCOUNT_SECTIONS = [["credits", "服务与额度"], ["keys", "密钥"], ["access", "权限"], ["timeline", "时间线"]] as const;

/** One account: who it is, what stops it and what to do on every tab; then one ledger per tab. */
function AccountPage({ model }: { readonly model: ConsolePeopleModel }) {
  const user = model.selectedUser, crumb = <Crumb steps={[{ label: "成员与服务", href: adminHref("people"), closes: true }]} />;
  if (!user) return <>{crumb}<PageHead title="没有这个账号" /><p className="note" data-person-missing="">账号可能已被移除，或地址有误。</p></>;
  const section = model.section, accessUrl = accountHref(user.id, "access");
  const pageUrl = inventoryUrl(model.canonicalUrl, { task: null });
  return <div className="people-object" id={SECTION.personDetail} tabIndex={-1} data-person-detail={user.id}>
    {crumb}
    <AccountHead model={model} user={user} pageUrl={pageUrl} />
    <AccountTask model={model} user={user} pageUrl={pageUrl} />
    <PageTabs label="账号" current={section} tabs={ACCOUNT_SECTIONS.map(([id, label]) => ({ id, label, href: accountHref(user.id, id), count: id === "keys" ? model.liveKeys : undefined }))} />
    {section === "credits" ? <Credits model={model} user={user} /> : null}
    {section === "keys" ? <AccountKeys model={model} user={user} /> : null}
    {section === "access" ? <><Permissions model={model} user={user} accessUrl={accessUrl} />
      {user.account_kind === "service" ? <ServiceManager model={model} user={user} accessUrl={accessUrl} /> : <ManagedServices model={model} user={user} accessUrl={accessUrl} />}</> : null}
    {section === "timeline" ? <ObjectTimeline timeline={model.timeline} subject={`user:${user.id}`} retryHref={accountHref(user.id, "timeline")} /> : null}
  </div>;
}

export function PeoplePage({ model }: { readonly model: ConsolePeopleModel }) {
  return <div className="people-page" data-view-role="people" data-keys-admin="true">
    {model.selectedPersonId === null ? <PeopleList model={model} /> : model.selectedKeyId !== null && model.selectedUser ? <KeyPage model={model} user={model.selectedUser} /> : <AccountPage model={model} />}
  </div>;
}
