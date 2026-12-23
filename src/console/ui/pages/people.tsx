import { Fragment, type ReactNode } from "react";
import { creditStateEntitlesIssuance } from "../../../auth/credits";
import { SURFACE_IDS, surfaceOf } from "../../../plans/execution-plans";
import type { ConsolePeopleModel } from "../../dashboard-data";
import type { PeopleRow, SurfaceToday } from "../../people-data";
import { PRODUCT_ACCESS, productAccessLabels } from "../../client-setup";
import { humanStatusLabel, projectStoredState } from "../../auth-management";
import { KEY_CAP_RULE, KEY_OVERLAP, keyStateWord } from "../../key-label";
import { keyLifecycle } from "../../../auth/key-state";
import { denialReason } from "../../denial-reasons";
import { allowanceStop } from "../../member-data";
import { formatNumber, formatRecentInstant, personLabel } from "../../format";
import { DASHBOARD_PEOPLE_PAGE_SIZE } from "../../admin-location";
import { SECTION } from "../../sections";
import { Button } from "../components/button";
import { NativeSelect } from "../components/native-select";
import { Label } from "../components/label";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../components/input-group";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { Field, ReturnField, KeyExpiryField, ConfirmationFallback, InventorySearchView, confirmationAttributes, type Confirmation } from "../fields";
import { clientAccess } from "../person-access";
import { TaskEditorIsland, PeopleCreateIsland } from "../islands";
import { connectionCondition, credentialChoices, ClientAccessOption } from "../access-options";
import { PersonCredits } from "../person-credits";
import { KeyPage } from "../key-detail";
import { DashLink, TaskLink } from "../chrome";
import { Icon } from "../icon";
import { InventoryPages, inventorySearchControl } from "../inventory";
import { accountHref, adminHref, credentialHref, inventoryUrl, runtimeAdminHref } from "../href";
import { StateWord } from "../state-word";
import { accountRole, ObjectTimeline } from "../people-parts";
import { ObjectCrumb, ObjectHead } from "../object-head";
import { PageTabs } from "../page-tabs";

/** Today's refusals in a few words: how many at least, and why. */
function deniedWord(denied: number, reasons: number, topReason: string | null) {
  if (!denied) return <span className="muted">0</span>;
  return <StateWord tone="warn" label={`至少 ${formatNumber(denied)} 次 · ${reasons > 1 ? `${formatNumber(reasons)} 种原因` : denialReason(topReason ?? "")}`} />;
}

/* ---------- The list: accounts and the organization default allowance ---------- */

const KIND_CHIPS = [["everyone", "全部"], ["human", "成员"], ["admin", "管理员"], ["service", "服务账号"], ["denied", "今天被拒"], ["keyless", "没有有效密钥"], ["disabled", "已停用"]] as const;

function PeopleListRow({ model, user }: { readonly model: ConsolePeopleModel; readonly user: PeopleRow }) {
  const services = clientAccess(model, user).filter(item => item.state === "granted" || item.state === "paused").map(item => item.label);
  const owner = user.owner_user_id ? `管理人 ${user.owner_name || user.owner_email || user.owner_user_id}${user.owner_status === "disabled" ? "（已停用）" : ""}` : "没有管理人";
  const caption = user.account_kind === "service" ? `服务账号 · ${owner}` : user.display_name && user.email ? `${accountRole(user)} · ${user.email}` : accountRole(user);
  return <TableRow data-user-id={user.id} data-denied={user.denied || undefined}>
    <TableCell><span className="two-line"><a href={adminHref("people", { person: user.id })} data-dashboard-link="" data-row-link="narrow">{personLabel(user)}</a>
      <span className="caption" data-owner-state={user.account_kind === "service" ? user.owner_user_id && user.owner_status !== "disabled" ? "assigned" : "missing" : undefined}>{caption}</span></span></TableCell>
    <TableCell data-label="状态">{user.status === "active" ? <StateWord tone="ok" label="已启用" /> : <StateWord tone="no" label="已停用" />}</TableCell>
    <TableCell data-label="服务">{services.length ? <span className={user.status === "active" ? undefined : "muted"}>{services.join("、")}</span> : <span className="muted">—</span>}</TableCell>
    <TableCell className="number" data-label="密钥">{formatNumber(user.keys)}</TableCell>
    <TableCell data-label="今天的请求">{user.requests ? `${formatNumber(user.requests)} 次${user.failed ? `，${formatNumber(user.failed)} 次失败` : ""}` : <span className="muted">0</span>}</TableCell>
    <TableCell data-label="今天被拒">{deniedWord(user.denied, user.denial_reasons, user.top_reason)}</TableCell>
  </TableRow>;
}

function AccountList({ model }: { readonly model: ConsolePeopleModel }) {
  const search = new URL(model.canonicalUrl, "https://console.invalid").searchParams;
  const current = (kind: string) => kind === model.kind || kind === "everyone" && !search.has("kind");
  const total = model.counts?.[model.kind] ?? null;
  const shown = model.users.length + (model.peoplePage.page - 1) * Number(search.get("page_size") ?? DASHBOARD_PEOPLE_PAGE_SIZE);
  const emptyKind = model.peoplePage.page > 1 ? "page" : search.get("q") ? "filter" : "none";
  return <>
    <div className="people-bar" id={SECTION.peopleList} tabIndex={-1}>
      <InventorySearchView control={inventorySearchControl(model.canonicalUrl, "q", "page", "查找账号", "people-list")} />
      <nav className="chip-group" aria-label="类型">{KIND_CHIPS.map(([kind, label]) => <a key={kind} data-dashboard-link=""
        href={inventoryUrl(model.canonicalUrl, { kind: kind === "everyone" ? null : kind, page: null }, "people-list")} aria-current={current(kind) ? "true" : undefined}>
        {label}{model.counts ? <b>{formatNumber(model.counts[kind])}</b> : null}</a>)}</nav>
    </div>
    <section className="sheet" aria-label="账号">
      {model.counts === null ? <p className="sheet-pad" role="alert" data-read-state="unknown">账号数量暂时无法读取，列表不受影响。<a href={model.canonicalUrl}>重新读取</a></p> : null}
      <Table className="people-table" aria-label="账号"><TableHeader><TableRow>
        <TableHead scope="col">账号</TableHead><TableHead scope="col">状态</TableHead><TableHead scope="col">服务</TableHead>
        <TableHead scope="col" className="number">密钥</TableHead><TableHead scope="col">今天的请求</TableHead><TableHead scope="col">今天被拒</TableHead>
      </TableRow></TableHeader><TableBody>
        {model.users.length === 0 ? <TableRow><TableCell colSpan={6}><p className="empty" data-empty={emptyKind}>{emptyKind === "page" ? "这一页没有账号。" : emptyKind === "filter" ? "没有匹配的账号，试试其他邮箱或名称。" : model.kind === "denied" ? "今天没有账号被拒。" : "这个分类下还没有账号。"}</p></TableCell></TableRow>
          : model.users.map(user => <PeopleListRow key={user.id} model={model} user={user} />)}
      </TableBody></Table>
      <div className="sheet-foot"><span className="caption">按今天被拒次数排序，其次按请求数。{total !== null && model.users.length ? `显示 ${formatNumber(shown)} / ${formatNumber(total)}。` : ""}</span>
        <InventoryPages base={model.canonicalUrl} page={model.peoplePage.page} pageSize={Number(search.get("page_size") ?? DASHBOARD_PEOPLE_PAGE_SIZE)} hasNext={model.peoplePage.hasNext} field="page" label="账号" anchor="people-list" /></div>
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
  return <form className="sheet people-defaults" aria-labelledby="people-defaults" method="post" action="/admin/ui/credit-defaults" autoComplete="off"
    data-dashboard-draft="credit-defaults" data-approval-heading="本次保存的三项月额度" {...confirmationAttributes(warning)}>
    <ReturnField href={model.canonicalUrl} /><input type="hidden" name="confirm" value="1" />
    <h2 className="sr-only" id="people-defaults">组织默认额度</h2>
    {model.impact === null ? <p className="sheet-pad" role="alert" data-read-state="unavailable">账号额度来源暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p> : null}
    <div className="metric-row">{defaults.map(row => {
      const surface = surfaceOf(row.surface_grant);
      const label = PRODUCT_ACCESS[surface].label;
      const affected = model.impact?.find(item => item.surface_grant === row.surface_grant);
      const id = `organization-quota-${surface}`;
      return <div key={row.surface_grant} data-quota-default={surface} data-quota-label={label}>
        <Label htmlFor={id}>{label}<span className="sr-only"> 每月额度</span></Label>
        <input type="hidden" name={`expected_${surface}`} value={row.monthly_allowance} />
        <InputGroup><InputGroupInput id={id} aria-describedby={`${id}-impact`} name={surface} defaultValue={row.monthly_allowance} type="number" min="0" step="1" required inputMode="numeric" /><InputGroupAddon align="inline-end">credits / 月</InputGroupAddon></InputGroup>
        <span className="caption" id={`${id}-impact`}>{affected ? <span data-inherited={affected.inherited} data-overridden={affected.overridden}>{formatNumber(affected.inherited)} 个账号使用默认 · {formatNumber(affected.overridden)} 个有个人额度</span> : null}
          {surface === "xai" ? <span>连接权限在每个账号上按连接单独授予</span> : null}</span>
      </div>;
    })}</div>
    <div className="sheet-foot"><p className="caption">没有个人额度的账号使用这里的值，按 UTC 自然月计。额度为 0 时仍允许不计额度的操作。三项一起保存。</p>
      <ConfirmationFallback message={warning.primary} details={warning.details} /><Button type="submit" disabled={!complete}>保存额度</Button></div>
    {!complete ? <p className="sheet-pad" role="alert">组织默认额度未完整读到，不能保存。<a href={model.canonicalUrl}>重新读取</a></p> : null}
  </form>;
}

function PeopleList({ model }: { readonly model: ConsolePeopleModel }) {
  const error = model.mutationFlash?.kind === "user_create_error" ? model.mutationFlash : null;
  const serviceError = model.mutationFlash?.kind === "service_error" && model.mutationFlash.action === "create" ? model.mutationFlash : null;
  return <>
    <div className="people-head">
      <PageTabs label="成员与服务" current={model.tab} tabs={[
        { id: "accounts", label: "账号", href: adminHref("people") },
        { id: "defaults", label: "组织默认额度", href: adminHref("people", { tab: "defaults" }) }
      ]} />
      <PeopleCreateIsland control={{ returnHref: inventoryUrl(model.canonicalUrl, { task: null }), initialKind: model.addingService ? "service" : model.addingPerson ? "human" : null,
        error: error ? { kind: "human", value: error.email, message: error.message, code: error.error_code } : serviceError ? { kind: "service", value: serviceError.display_name, message: serviceError.message, code: serviceError.error_code } : null }} />
    </div>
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

function AccountHead({ model, personUrl }: { readonly model: ConsolePeopleModel; readonly personUrl: string }) {
  const user = model.selectedUser!;
  const next = user.status === "active" ? "disabled" : "active";
  const warning = statusConfirmation(user);
  const refused = (model.today ?? []).filter(row => row.denied);
  const denied = refused.reduce((sum, row) => sum + row.denied, 0);
  // A raised allowance or an opened service leaves today's refusals as a plain fact, as 待处理 drops them.
  const holding = refused.filter(row => {
    const state = model.creditStates?.find(state => state.user_id === user.id && surfaceOf(state.surface_grant) === row.surface);
    return !state || (row.topReason === "surface_credit_exhausted" ? allowanceStop(state) !== null : row.topReason === "surface_disabled" ? !creditStateEntitlesIssuance(state) : true);
  });
  const unmanaged = user.account_kind === "service" && model.serviceOwner !== undefined && model.serviceOwner !== null && (!model.serviceOwner.owner_user_id || model.serviceOwner.owner_status !== "active");
  const active = user.status === "active";
  const refusedTone = active && holding.length ? "warn" : undefined, unmanagedTone = active ? "warn" : undefined;
  // While requests are refused for want of allowance, raising it is the next step; otherwise giving access is.
  const exhausted = active ? holding.find(row => row.topReason === "surface_credit_exhausted") : undefined;
  const kind = user.account_kind === "service" ? "服务账号" : `${accountRole(user)}账号`;
  return <ObjectHead name={personLabel(user)}
    state={user.status === "active" ? <StateWord tone="ok" label="已启用" /> : <StateWord tone="no" label="已停用" />}
    meta={`${kind} · 自 ${user.created_at.slice(0, 10)} 加入${personLabel(user) !== (user.email ?? user.id) ? ` · ${user.email ?? user.id}` : ""}`}
    actions={<>
      {exhausted ? <Button asChild><TaskLink href={`${personUrl}#credit-${exhausted.surface}`}>调整 {PRODUCT_ACCESS[exhausted.surface].label} 额度</TaskLink></Button> : null}
      {user.status === "active" && !model.givingAccess ? <Button asChild variant={exhausted ? "outline" : "default"}><TaskLink href={adminHref("people", { person: user.id, section: "keys", task: "give-access" }, "give-access")}><Icon name="plus" />创建密钥</TaskLink></Button> : null}
      <form className="inline-form" id={SECTION.personStatus} aria-label="账号访问状态" method="post" action={`/admin/ui/users/${encodeURIComponent(user.id)}/status`} data-action="user-status" data-next-status={next} {...confirmationAttributes(warning)}>
        <ConfirmationFallback message={warning.primary} details={warning.details} /><input type="hidden" name="return" value={personUrl} /><input type="hidden" name="status" value={next} /><input type="hidden" name="confirm" value="1" />
        <Button type="submit" variant={next === "disabled" ? "danger" : "outline"}>{next === "disabled" ? "停用账号" : "启用账号"}</Button>
      </form>
    </>}>
    {denied ? <p className="object-note" data-tone={refusedTone} data-denied-today={denied}><Icon name="attention" />{refusedTone ? <span className="sr-only">需要留意：</span> : null}今天至少 {formatNumber(denied)} 次请求被拒：{refused.map(row => `${PRODUCT_ACCESS[row.surface].label} ${denialReason(row.topReason ?? "")}`).join("；")}。</p> : null}
    {unmanaged ? <p className="object-note" data-tone={unmanagedTone} data-owner-state="missing"><Icon name="attention" />{unmanagedTone ? <span className="sr-only">需要留意：</span> : null}没有可用的管理人，成员端无人能管理它的密钥。</p> : null}
  </ObjectHead>;
}

function GiveAccess({ model, personId, cancelHref }: { readonly model: ConsolePeopleModel; readonly personId: string; readonly cancelHref: string }) {
  const services = Object.values(PRODUCT_ACCESS).map(access => {
    const state = model.creditStates?.find(row => row.user_id === personId && row.surface_grant === access.grant);
    return { access, accounts: credentialChoices(model, access.id), entitled: Boolean(state && creditStateEntitlesIssuance(state)) };
  });
  const canCreate = services.some(({ accounts, entitled }) => entitled && accounts?.some(account => !account.disabled));
  return <section className="sheet span-12" id={SECTION.giveAccess} tabIndex={-1} data-action="give-access" aria-labelledby="give-access-title">
    <div className="sheet-head"><h2 id="give-access-title">创建密钥</h2></div>
    <form className="board-form sheet-pad" method="post" action="/admin/ui/keys" autoComplete="off" data-dashboard-draft="access" data-draft-scope={personId}>
      <input type="hidden" name="user_id" value={personId} /><Field control={{ label: "密钥名称", name: "name", value: "客户端访问", required: true, maxLength: 64, autoComplete: "off", width: "short" }} />
      <fieldset className="access-fieldset"><legend>新密钥包含的服务</legend><div className="access-choice-grid" data-access-choices="three" data-credential-selectors="three">{model.creditStates === null
        ? <p role="alert" data-issuance-read-state="unknown">额度暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p>
        : services.map(({ access, accounts, entitled }) => <ClientAccessOption key={access.id} access={access} accounts={accounts} entitled={entitled} retryHref={model.canonicalUrl}
          accessHref={accountHref(personId, "access")} creditsHref={accountHref(personId)} />)}</div></fieldset>
      <KeyExpiryField /><div className="person-form-actions"><Button type="submit" disabled={!canCreate}>创建密钥</Button><a className="action-link" data-dashboard-link="" data-task-link="" data-task-close="" href={cancelHref}>取消</a></div>
    </form>
  </section>;
}

function todayWord(row: SurfaceToday | undefined): { tone: "ok" | "bad" | "warn" | "no"; label: string } {
  if (!row) return { tone: "no", label: "暂时无法读取" };
  if (row.denied) return { tone: "warn", label: `至少 ${formatNumber(row.denied)} 次被拒 · ${denialReason(row.topReason ?? "")}` };
  if (row.requests) return { tone: row.failed ? "warn" : "ok", label: `${formatNumber(row.requests)} 次请求${row.failed ? `，${formatNumber(row.failed)} 次失败` : ""}` };
  return { tone: "no", label: "尚无请求" };
}

function Credits({ model, personUrl }: { readonly model: ConsolePeopleModel; readonly personUrl: string }) {
  const resets = [...new Set((model.creditStates ?? []).map(state => state.reset_at.slice(0, 10)))];
  return <section className="sheet" data-credit-allowances="true" aria-labelledby="credits-title">
    <h2 className="sr-only" id="credits-title">服务与额度</h2>
    <PersonCredits model={model} person={model.selectedUser!} returnHref={personUrl} today={service => {
      const row = model.today?.find(entry => entry.surface === service);
      return { word: model.today === null ? { tone: "no", label: "暂时无法读取" } : todayWord(row),
        connections: (row?.connections ?? []).map(connection => {
          // Only its member may inspect a personal connection, so its state is not told here.
          if (connection.personal) return { label: "个人连接", href: null, issue: null };
          const condition = connectionCondition(connection, service !== "xai" || model.xaiAccess === null || model.xaiAccess.some(access => access.credential_id === connection.id && access.granted), model.nowMs);
          return { label: connection.label, href: credentialHref(connection.source, connection.id), issue: condition.serving ? null : condition.status };
        }) };
    }} />
    <div className="sheet-foot"><span className="caption">这个账号的密钥共用本月额度{resets.length === 1 ? `，${resets[0]} 重置（UTC）` : ""}。额度为 0 时仍允许不计额度的操作。</span>
      <DashLink className="text-link" href={adminHref("people", { tab: "defaults" })}>组织默认额度<Icon name="arrow" /></DashLink></div>
  </section>;
}

function AccountKeys({ model }: { readonly model: ConsolePeopleModel }) {
  const user = model.selectedUser!;
  const keyHref = (id: string) => adminHref("people", { person: user.id, key: id });
  const search = new URL(model.canonicalUrl, "https://console.invalid").searchParams;
  const state = (key: ConsolePeopleModel["keys"][number]) => keyStateWord(keyLifecycle(key, user.status, model.nowMs), key.expires_at, model.nowMs);
  return <section className="sheet" aria-labelledby="keys-title" data-advanced-keys="true">
    <h2 className="sr-only" id="keys-title">密钥</h2>
    {!model.keyPage ? <p className="sheet-pad" role="alert">密钥列表暂时无法读取，不代表没有密钥。<a href={model.canonicalUrl}>重新读取</a></p> : <>
      {model.keys.length > 5 || model.keyPage.page > 1 || search.get("key_q") ? <div className="sheet-pad"><InventorySearchView control={inventorySearchControl(model.canonicalUrl, "key_q", "key_page", "搜索密钥", SECTION.personDetail)} /></div> : null}
      {model.keys.length === 0 ? <p className="sheet-pad empty" data-empty={model.keyPage.page > 1 ? "page" : search.get("key_q") ? "filter" : "none"}>{model.keyPage.page > 1 ? "这一页没有密钥。" : search.get("key_q") ? "没有匹配的密钥。" : "还没有密钥。"}</p>
        : <ul className="value-rows">{model.keys.map(key => {
          const word = state(key);
          return <li key={key.id} data-key-id={key.id}><span className="two-line"><a href={keyHref(key.id)} data-dashboard-link="" data-row-link="narrow" aria-label={`${key.name} · ${key.key_prefix}`}>{key.name}</a>
            <span className="caption"><code>{key.key_prefix}</code> · {productAccessLabels(key.grants).join("、") || "无服务权限"} · {key.expires_at.slice(0, 10)} 到期</span>
            {key.other_version_live && word.hook === "active" ? <span className="caption" data-key-overlap="">{KEY_OVERLAP}</span> : null}</span>
            <span data-key-state={word.hook}><StateWord tone={word.tone} label={word.label} /></span></li>;
        })}</ul>}
      <InventoryPages base={model.canonicalUrl} page={model.keyPage.page} hasNext={model.keyPage.hasNext} field="key_page" label="密钥" anchor={SECTION.personDetail} />
    </>}
    <div className="sheet-foot">{user.status !== "active" ? <span className="caption" data-issuance-blocker="account-disabled">账号已停用，无法创建或更换密钥。</span>
      : <span className="caption">{KEY_CAP_RULE}。</span>}</div>
  </section>;
}

function XaiConnectionAccess({ model, accessUrl }: { readonly model: ConsolePeopleModel; readonly accessUrl: string }) {
  const user = model.selectedUser!;
  const subject = personLabel(user);
  return <section className="sheet" aria-labelledby="xai-access-title">
    <div className="sheet-head"><h2 id="xai-access-title">xAI 连接权限</h2><span className="caption">获授权的账号共用团队资源，互不隔离</span></div>
    {model.xaiAccess === null ? <p className="sheet-pad" role="alert" data-read-state="unknown">连接权限暂时无法读取。<a href={accessUrl}>重新读取</a></p>
      : model.xaiAccess.length === 0 ? <p className="sheet-pad empty">没有可授权或收回的 xAI 连接。</p>
      : <ul className="value-rows">{model.xaiAccess.map(connection => {
        const confirmation: Confirmation = {
          primary: connection.granted ? `收回 ${subject} 对「${connection.label}」的 xAI 访问权限？` : `授予 ${subject} 对「${connection.label}」的 xAI 访问权限？`,
          details: connection.granted ? `连接 ${connection.credential_id} 将拒绝此账号之后的 xAI 请求。已签发的上游凭据可能在到期前继续有效，已经建立的连接可能继续工作。`
            : `此账号将能通过连接 ${connection.credential_id} 操作上游团队共享资源。月额度仍按当前政策执行。`
        };
        return <li key={connection.credential_id} data-xai-connection={connection.credential_id} data-granted={String(connection.granted)}>
          <span className="two-line"><a href={credentialHref("grok", connection.credential_id)} data-dashboard-link="">{connection.label}</a>
            {connection.usable ? null : <StateWord tone="bad" label={humanStatusLabel(projectStoredState(connection.status, null, model.nowMs))} data-connection-state={connection.status} />}</span>
          <form method="post" action={`/admin/ui/users/${encodeURIComponent(user.id)}/xai-access/${encodeURIComponent(connection.credential_id)}`} className="inline-form" {...confirmationAttributes(confirmation)}>
            <input type="hidden" name="expected_revision" value={connection.revision} /><input type="hidden" name="action" value={connection.granted ? "revoke" : "grant"} /><input type="hidden" name="confirm" value="1" /><input type="hidden" name="return" value={accessUrl} />
            <ConfirmationFallback message={confirmation.primary} details={confirmation.details} /><Button type="submit" variant={connection.granted ? "danger" : "outline"} disabled={!connection.granted && (user.status !== "active" || !connection.usable)}>{connection.granted ? "收回权限" : "授予权限"}</Button>
          </form>
        </li>;
      })}</ul>}
  </section>;
}

function ToolEligibility({ model }: { readonly model: ConsolePeopleModel }) {
  const user = model.selectedUser!;
  const word = (access: string) => access === "granted" ? { tone: "ok" as const, label: "已授予" } : access === "expired" ? { tone: "warn" as const, label: "已过期" } : access === "revoked" ? { tone: "no" as const, label: "已撤回" } : { tone: "no" as const, label: "未授予" };
  return <section className="sheet" aria-labelledby="tools-title" data-tool-eligibility="">
    <div className="sheet-head"><h2 id="tools-title">工具资格</h2></div>
    {model.tools === null ? <p className="sheet-pad" role="alert" data-read-state="unknown">工具资格暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p>
      : model.tools.length === 0 ? <p className="sheet-pad empty">这个部署没有工具服务。</p>
      : <ul className="value-rows">{model.tools.map(tool => <li key={tool.id} data-tool={tool.id} data-tool-access={tool.access}>
        <span className="two-line"><a href={runtimeAdminHref(tool.id, "members", user.email ?? user.id)} data-dashboard-link="" data-row-link="narrow">{tool.label}</a>
          {!tool.configured ? <span className="caption">工具服务未配置</span> : tool.access === "granted" && tool.expires_at ? <span className="caption">{tool.expires_at.slice(0, 10)} 到期</span> : null}</span>
        <StateWord {...word(tool.access)} /></li>)}</ul>}
  </section>;
}

type ServiceKey = { readonly id: string; readonly key_prefix: string; readonly name: string; readonly status: "active" | "revoked"; readonly expires_at: string };
/** A service's keys by safe facts only: name, prefix, expiry and whether they still work, each linked to its own page. */
function ServiceKeys({ keys, serviceId, ownerStatus, nowMs }: { readonly keys: readonly ServiceKey[]; readonly serviceId: string; readonly ownerStatus: string; readonly nowMs: number }) {
  return <ul className="service-keys">{keys.map(key => {
    const word = keyStateWord(keyLifecycle(key, ownerStatus, nowMs), key.expires_at, nowMs);
    return <li key={key.id} className="caption" data-key-state={word.hook}><a href={adminHref("people", { person: serviceId, key: key.id })} data-dashboard-link="">{key.name}</a> · <code className="technical">{key.key_prefix}</code> · {key.expires_at.slice(0, 10)} 到期 · {word.label}</li>;
  })}</ul>;
}

function ManagedServices({ model, accessUrl }: { readonly model: ConsolePeopleModel; readonly accessUrl: string }) {
  const impact = model.assignedServiceImpact;
  if (!impact || impact.known && impact.services.length === 0 && !impact.moreServices) return null;
  return <section className="sheet" aria-labelledby="assigned-services-title" data-assigned-service-impact="">
    <div className="sheet-head"><h2 id="assigned-services-title">管理的服务</h2></div>
    {!impact.known ? <p className="sheet-pad" role="alert" data-service-impact-state="unknown">服务分配暂时无法读取，不代表没有服务账号。<a href={accessUrl}>重新读取</a></p> : <>
      <ul className="value-rows">{impact.services.map(service => <li key={service.id} data-service-id={service.id}>
        <span className="two-line"><a href={adminHref("people", { person: service.id })} data-dashboard-link="" data-row-link="narrow">{service.display_name}</a>
          <span className="caption">{service.keys === null ? <span data-service-impact-state="unknown">密钥暂时无法读取，不代表没有密钥。<a href={accountHref(service.id, "keys")} data-dashboard-link="">在服务密钥页面核对</a></span> : `${formatNumber(service.keys.filter(key => key.status === "active").length)} 个未撤销的密钥${service.moreKeys ? "（仅读取前 10 个）" : ""}`}</span>
          {service.keys?.length ? <ServiceKeys keys={service.keys} serviceId={service.id} ownerStatus={service.status} nowMs={model.nowMs} /> : null}</span>
        {service.status === "active" ? <StateWord tone="ok" label="已启用" /> : <StateWord tone="no" label="已停用" />}</li>)}</ul>
      <div className="sheet-foot"><span className="caption">停用这个账号不会停用这些服务，也不会撤销它们的密钥。{impact.moreServices ? "仅显示前 20 个。" : ""}</span></div>
    </>}
  </section>;
}

function ServiceNameField({ model }: { readonly model: ConsolePeopleModel }) {
  const user = model.selectedUser!;
  const flash = model.mutationFlash;
  const error = flash?.kind === "service_error" && flash.action === "rename" && flash.user_id === user.id ? flash : null;
  return <Field control={{ label: "服务名称", name: "display_name", required: true, maxLength: 64, autoComplete: "off", width: "short",
    value: error?.display_name ?? user.display_name ?? "", error: error && { message: error.message, code: error.error_code } }} />;
}

function ServiceManager({ model, accessUrl }: { readonly model: ConsolePeopleModel; readonly accessUrl: string }) {
  const user = model.selectedUser!;
  const owner = model.serviceOwner;
  const current = owner?.owner_user_id ?? null;
  const warning: Confirmation = {
    primary: current ? `更改「${user.display_name}」的管理人？` : `为「${user.display_name}」指定管理人？`,
    details: `${current ? `${owner?.owner_email ?? current} 会失去控制台管理权，但保存过的密钥在到期或撤销前仍可调用 API。` : ""}管理人可管理服务密钥并读取额度和用量。`
  };
  return <section className="sheet" aria-labelledby="service-manager-title" data-service-manager="">
    <div className="sheet-head"><h2 id="service-manager-title">管理人</h2>
      {owner ? <span data-owner-status={owner.owner_status ?? "none"}>{owner.owner_user_id && owner.owner_status === "active" ? <StateWord tone="ok" label={owner.owner_email ?? owner.owner_user_id} />
        : <StateWord tone="warn" label={owner.owner_user_id ? `${owner.owner_email ?? owner.owner_user_id} · 已停用` : "没有管理人"} />}</span> : null}</div>
    {!owner || !model.serviceOwnerCandidates || !model.serviceOwnerKeys ? <p className="sheet-pad" role="alert" data-service-owner-state="unknown">管理人或交接影响暂时无法读取，不代表未分配或没有密钥。<a href={model.canonicalUrl}>重新读取</a></p> :
      <form className="board-form sheet-pad" method="post" action={`/admin/ui/services/${encodeURIComponent(user.id)}/owner`} {...confirmationAttributes(warning)} data-confirm-service-owner="">
        <label htmlFor={`service-owner-${user.id}`}>新的管理人</label>
        <NativeSelect id={`service-owner-${user.id}`} name="owner_selection" required defaultValue="">
          <option value="" disabled>{current ? "选择管理人或移除分配" : "选择管理人"}</option>
          {current ? <option value="remove">移除分配，由管理员管理</option> : null}
          {model.serviceOwnerCandidates.filter(candidate => candidate.id !== current).map(candidate => <option key={candidate.id} value={`user:${candidate.id}`}>{candidate.email}</option>)}
        </NativeSelect>
        <p className="caption">更改管理人后，已有的 {formatNumber(model.serviceOwnerKeys.filter(key => key.status === "active").length)} 个未撤销密钥继续有效。<a href={accountHref(user.id, "keys")} data-dashboard-link="">管理服务密钥</a></p>
        {model.serviceOwnerKeys.length ? <div id={`service-owner-keys-${user.id}`}><ServiceKeys keys={model.serviceOwnerKeys} serviceId={user.id} ownerStatus={user.status} nowMs={model.nowMs} /></div> : null}
        <input type="hidden" name="expected_revision" value={owner.revision ?? 0} /><input type="hidden" name="return" value={accessUrl} /><input type="hidden" name="confirm" value="1" />
        <ConfirmationFallback message={warning.primary} details={warning.details} /><Button type="submit" variant="outline">更新管理人</Button>
      </form>}
  </section>;
}

function AccountFacts({ model, identityUrl }: { readonly model: ConsolePeopleModel; readonly identityUrl: string }) {
  const user = model.selectedUser!;
  const service = user.account_kind === "service";
  const facts: Array<[string, ReactNode]> = [
    ...(service ? [] : [["登录邮箱", <span key="identity" className="technical">{user.email ?? "—"}</span>] as [string, ReactNode]]),
    ["登录方式", service ? "不能登录" : user.can_sign_in ? "组织单点登录" : "尚不能登录"],
    ["最近请求", model.lastRequestAt ? formatRecentInstant(model.lastRequestAt, new Date(model.nowMs)) : "30 天内没有请求"]
  ];
  const role = user.role === "admin" ? "user" : "admin";
  const roleLabel = role === "admin" ? "设为管理员" : "设为普通成员";
  const roleWarning: Confirmation = { primary: `${roleLabel}：${personLabel(user)}？${role === "admin" ? "管理员可以管理组织成员、额度和上游连接。" : "此人立即失去组织管理权。"}`, details: "个人密钥与额度不会随角色改变。" };
  const emailWarning: Confirmation = { primary: `迁移 ${personLabel(user)} 的登录邮箱？旧会话立即失效。`, details: "需用新邮箱重新登录。账号 ID、密钥、额度和历史保留；此前复制的密钥不会自动撤销。" };
  const emailError = model.mutationFlash?.kind === "user_lifecycle_error" && model.mutationFlash.action === "email" ? model.mutationFlash : null;
  return <section className="sheet" aria-labelledby="identity-title">
    <h2 className="sr-only" id="identity-title">账号信息</h2>
    <div className="sheet-pad">
      <dl className="fact-list">{facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl>
      {service ? <form className="board-form" method="post" action={`/admin/ui/services/${encodeURIComponent(user.id)}/name`} autoComplete="off" data-dashboard-draft="service-name" data-draft-scope={user.id}>
        <ServiceNameField model={model} /><input type="hidden" name="return" value={identityUrl} /><Button type="submit" variant="outline">保存名称</Button>
      </form> : <div className="person-identity-actions">
        {user.can_sign_in ? <form className="inline-form" method="post" action={`/admin/ui/users/${encodeURIComponent(user.id)}/role`} data-action="user-role" {...confirmationAttributes(roleWarning)}>
          <ConfirmationFallback message={roleWarning.primary} details={roleWarning.details} /><input type="hidden" name="role" value={role} /><input type="hidden" name="confirm" value="1" /><input type="hidden" name="return" value={identityUrl} />
          <Button type="submit" variant="outline">{roleLabel}</Button>
        </form> : null}
        <TaskEditorIsland control={{ id: `email-${user.id}`, label: "更改登录邮箱", action: `/admin/ui/users/${encodeURIComponent(user.id)}/email`, submitLabel: "迁移邮箱", fields: [{ label: "新的组织邮箱", name: "email", type: "email", required: true, maxLength: 254, autoComplete: "off", width: "short", value: emailError?.email ?? "", error: emailError && { message: emailError.message, code: emailError.error_code } }], hidden: { confirm: "1", return: identityUrl }, confirmation: emailWarning.primary, confirmationDetails: emailWarning.details, confirmEmail: true, draftKind: "person", draftScope: user.id }} />
      </div>}
    </div>
    <div className="sheet-foot">
      <DashLink className="text-link" href={adminHref("requests", { audit_user: user.id }, "request-history")}>请求记录<Icon name="arrow" /></DashLink>
      <DashLink className="text-link" href={adminHref("usage", { person: user.id })}>用量报告<Icon name="arrow" /></DashLink>
    </div>
  </section>;
}

const ACCOUNT_SECTIONS = [["credits", "服务与额度"], ["keys", "密钥"], ["access", "权限"], ["identity", "账号信息"], ["timeline", "时间线"]] as const;

/** One account: its state and actions above tabs that each hold one task region. */
function AccountPage({ model }: { readonly model: ConsolePeopleModel }) {
  const user = model.selectedUser;
  if (!user) return <><ObjectCrumb trail={[{ label: "没有这个账号" }]} />
    <section className="sheet" data-person-missing=""><div className="sheet-pad"><h2>没有这个账号</h2><p className="caption">账号可能已被移除，或地址有误。</p>
      <DashLink className="text-link" href={adminHref("people")}>返回账号列表<Icon name="arrow" /></DashLink></div></section></>;
  const personUrl = accountHref(user.id);
  const section = model.section;
  return <div className="object-page people-object" id={SECTION.personDetail} tabIndex={-1} data-person-detail={user.id}>
    <ObjectCrumb trail={[{ label: personLabel(user) }]} />
    <AccountHead model={model} personUrl={personUrl} />
    <PageTabs label="账号" current={section} tabs={ACCOUNT_SECTIONS.map(([id, label]) => ({ id, label, href: accountHref(user.id, id), count: id === "keys" ? model.liveKeys : undefined }))}>
      {section === "credits" ? <Credits model={model} personUrl={personUrl} /> : null}
      {section === "keys" ? <div className="page-stack">
        {model.givingAccess && user.status === "active" ? <GiveAccess model={model} personId={user.id} cancelHref={accountHref(user.id, "keys")} /> : null}
        <AccountKeys model={model} />
      </div> : null}
      {section === "access" ? <div className="account-access">
        <XaiConnectionAccess model={model} accessUrl={accountHref(user.id, "access")} />
        {user.account_kind === "service" ? <ServiceManager model={model} accessUrl={accountHref(user.id, "access")} /> : <ToolEligibility model={model} />}
        <ManagedServices model={model} accessUrl={accountHref(user.id, "access")} />
      </div> : null}
      {section === "identity" ? <AccountFacts model={model} identityUrl={accountHref(user.id, "identity")} /> : null}
      {section === "timeline" ? <ObjectTimeline timeline={model.timeline} subject={`user:${user.id}`} retryHref={accountHref(user.id, "timeline")} /> : null}
    </PageTabs>
  </div>;
}

export function PeoplePage({ model }: { readonly model: ConsolePeopleModel }) {
  return <div className="people-page" data-view-role="people" data-keys-admin="true">
    {model.selectedPersonId === null ? <PeopleList model={model} /> : model.selectedKeyId !== null && model.selectedUser ? <KeyPage model={model} /> : <AccountPage model={model} />}
  </div>;
}
