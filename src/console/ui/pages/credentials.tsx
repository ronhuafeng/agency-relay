import type { CodexAccountSnapshot } from "../../../codex/account";
import { AccountDossier } from "../account-dossier";
import { CredentialDailyUsage } from "../credential-daily-usage";
import type { AdminDashboardCredentialsModel } from "../../dashboard-data";
import type { AuthManagementAction, AuthManagementProjection } from "../../auth-management";
import { actionButtonLabel, operatorHintForState, statusToneForState } from "../../auth-management";
import { PRODUCT_ACCESS, productAccessLabels, type ProductAccessId } from "../../client-setup";
import { formatNumber, formatOperatorInstant, personLabel, presentText } from "../../format";
import { keyStateLabel } from "../../key-label";
import { AddAccountIsland } from "../islands";
import { Button } from "../components/button";
import { ConfirmationFallback, Field, InventorySearchView, ReturnFields, confirmationAttributes, type Confirmation } from "../fields";
import { TaskLink } from "../chrome";
import { Icon } from "../icon";
import { InventoryPages, inventorySearchControl } from "../inventory";
import { Badge } from "../components/badge";
import { Card } from "../components/card";
import { InfoPopover } from "../components/info-popover";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { Label } from "../components/label";
import { Switch } from "../components/switch";
import { ObjectWorkspace, TaskClose } from "../task-workspace";
import type { RetirementPreview } from "../../../auth/credential-defaults";
import { capabilitySourceLabel, surfaceSource, type CapabilitySource } from "../../../auth/credential-policy";
import { adminHref, credentialDashboardUrl, inventoryUrl } from "../href";
import { SECTION } from "../../sections";

type CredentialSection = typeof SECTION.dailyUsage | typeof SECTION.credentialKeys | typeof SECTION.upstreamUsage;

// Keep identical labels distinguishable even if two ids share their suffix.
function disambiguation(credential:{id:string;label:string}, credentials:readonly {id:string;label:string}[]) {
  const others=credentials.filter(item=>item.id!==credential.id && presentText(item.label)===presentText(credential.label));
  if (!others.length) return "";
  const suffix=credential.id.slice(-6);
  return " · "+(others.some(other=>other.id.endsWith(suffix)) ? credential.id : suffix);
}

interface CredentialRecord {
  readonly key: string;
  readonly id: string;
  readonly capability_source: CapabilitySource;
  readonly label: string;
  readonly defaultEligible: boolean;
  readonly projection: AuthManagementProjection;
}

interface LinkedKey {
  readonly id: string;
  readonly user_id: string;
  readonly user_email: string | null;
  readonly key_prefix: string;
  readonly status: "active" | "revoked";
  readonly expires_at: string;
  readonly user_status: string | null;
  readonly bound_grants: readonly string[];
}

export interface CredentialsPageModel {
  readonly snapshot: CodexAccountSnapshot | null;
  readonly canonicalUrl: string;
  readonly nowMs: number;
  readonly credentials: readonly CredentialRecord[];
  readonly selectedCredentialKey: string | null;
  readonly linkedKeys: { readonly page: { readonly rows: readonly LinkedKey[]; readonly page: number; readonly hasNext: boolean }; readonly total: number } | null;
  readonly issuanceDefaults: readonly { readonly surface_grant: string; readonly credential_id: string | null }[] | null;
  readonly retirement: RetirementPreview | null;
  readonly dailyUsage?: AdminDashboardCredentialsModel["dailyUsage"];
}

interface CredentialRoutes {
  readonly start: string;
  readonly complete: string;
  readonly refresh: string;
  readonly logout: string;
  readonly startAction: string;
  readonly completeAction: string;
  readonly refreshAction: string;
  readonly logoutAction: string;
}

function CredentialAdmission({ model }: { readonly model: CredentialsPageModel }) {
  const credential = model.credentials.find(candidate => candidate.key === model.selectedCredentialKey);
  if (!credential || credential.capability_source !== "chatgpt" || credential.projection.admissionState === null) return null;
  const paused = credential.projection.admissionState === "paused";
  const impact = model.retirement;
  const blocked = !impact ? "暂时无法读取影响，请先查看当前状态。"
    : ["revoked", "absent"].includes(credential.projection.state) ? "连接后可更改是否接收请求，重新连接不会自动解除暂停。"
    : impact.status === "retiring" ? "此连接正在退役，请核对剩余绑定和默认连接，再断开旧连接。" : null;
  const count = impact ? new Set(impact.live_keys.map(key => key.id)).size : null;
  const impactText = impact ? `${count} 个未撤销密钥、${impact.live_keys.length} 项绑定使用此连接。${impact.default_surfaces.length ? "当前默认连接保留；暂停期间，新密钥不能使用这个默认连接。" : ""}` : "";
  const effect = paused
    ? "只解除管理员设置的暂停，连接、授权与额度检查仍然生效。已断开或失效的凭据不会恢复。"
    : "拒绝此连接的后续上游请求，不会自动切换连接。已接受的请求或外部任务不会因此取消。";
  const confirmation: Confirmation = {
    primary: `${paused ? "恢复" : "暂停"}接收 ChatGPT · ${credential.label}（${credential.id}）的请求？${paused ? "" : "后续上游请求将被拒绝。"}`,
    details: `${impactText}${paused ? effect : "不会自动切换连接。已接受的请求或外部任务不会因此取消。"}连接凭据、密钥、绑定、默认设置、额度与历史用量保留。`
  };
  const params = new URL(model.canonicalUrl, "https://dashboard.invalid").searchParams;
  const controlId = `credential-admission-${encodeURIComponent(credential.id)}`;
  return <section className="workspace-section" aria-label="ChatGPT 接收请求" data-credential-admission-control="">
    <form method="post" action={`/admin/ui/credentials/${encodeURIComponent(credential.id)}/${paused ? "resume" : "pause"}`} data-action={`chatgpt-${paused ? "resume" : "pause"}`} data-credential-admission-form="" data-admission-state={credential.projection.admissionState} {...(impact ? {"data-impact-keys": count ?? 0, "data-impact-bindings": impact.live_keys.length, "data-impact-defaults": impact.default_surfaces.length} : {})} {...confirmationAttributes(confirmation)}>
      <ReturnFields query={params.get("q") ?? ""} page={params.get("page") ?? "1"}/>
      <input type="hidden" name="confirm" value="1"/>
      <div className="status-switch-control"><Label htmlFor={controlId}>允许新请求</Label><Badge data-credential-admission="" className="tone-warn" hidden={!paused}>已暂停</Badge><InfoPopover id="credential-admission-help" label="暂停接收请求的影响" iconOnly><p data-admission-impact="">{impactText}</p><p>{effect}</p></InfoPopover><Switch id={controlId} type="submit" checked={!paused} disabled={blocked !== null} aria-label={`ChatGPT · ${credential.label}：允许新请求`} data-confirm-label={paused ? "恢复接收请求" : "暂停接收请求"}/></div>
      {blocked ? <p className="caption">{blocked}</p> : <ConfirmationFallback message={confirmation.primary} details={confirmation.details}/>}
      <p className="caption" data-credential-admission-changed="" hidden>是否接收请求已变化，请先查看当前状态，再确认操作。</p>
      <a data-credential-admission-read="" data-dashboard-link="" data-task-link="" href={credentialDashboardUrl(model.canonicalUrl, credential.key)} hidden={!blocked}>查看当前状态</a>
    </form>
  </section>;
}

/** Why disconnect is unavailable; `reason` is the stable `data-disconnect-block` hook, `message` its visible title. */
type DisconnectBlock = {readonly reason: "impact-unread" | "live-keys" | "default-connections"; readonly message: string};

function RetirementImpact({ model, disconnect }: { readonly model: CredentialsPageModel; readonly disconnect: React.ReactNode }) {
  if (!model.retirement) return (
    <section data-retirement="unavailable" className="connection-exit" aria-label="断开连接">
      <div className="connection-impact">
        <p data-read-state="unavailable">暂时无法读取停用影响。 <TaskLink href={model.canonicalUrl}>重新读取</TaskLink></p>
        {disconnect}
      </div>
    </section>
  );
  const retirement = model.retirement;
  const credential = model.credentials.find((credential) => credential.key === model.selectedCredentialKey);
  if (!credential) return null;
  const path = `/admin/ui/credentials/${encodeURIComponent(credential.id)}`;
  const params = new URL(model.canonicalUrl, "https://dashboard.invalid").searchParams;
  const fields = <ReturnFields query={params.get("q") ?? ""} page={params.get("page") ?? "1"}/>;
  const migrating = retirement.live_keys.length > 0 || retirement.default_surfaces.length > 0;
  if (!disconnect && !migrating && retirement.status !== "revoked" && retirement.status !== "retiring") return null;
  const bindings = new Map<string, { id: string; label: string; grants: string[] }>();
  for (const binding of retirement.live_keys) {
    const key = bindings.get(binding.id);
    if (key) key.grants.push(binding.surface_grant);
    else bindings.set(binding.id, {id: binding.id, label: binding.key_prefix, grants: [binding.surface_grant]});
  }
  const keys = [...bindings.values()];
  const migrationWarning: Confirmation = {primary: `迁移「${credential.label}」的所选项目？旧连接将进入退役阶段。`, details: "所选绑定和默认连接之后改用替代连接。旧连接不能再用于新绑定，未选的项目保持不变。服务商持有的文件、响应、任务和历史不会迁移。完成后还需单独断开旧连接。"};
  const cleanupWarning: Confirmation = {primary: `重试清理 ${credential.label} 的旧凭据？`, details: "此操作不会恢复连接或更改密钥绑定。"};
  return (
    <section data-retirement="true" className="connection-exit" aria-label="停用影响">
      <div className="connection-impact">
        <div>
          <div className="connection-exit-title">
            <h3>{retirement.status === "revoked" ? "断开结果" : migrating ? "断开前需处理" : "断开连接"}</h3>
            <InfoPopover id="account-retirement-help" label="停用影响" iconOnly><p>成员停用或密钥到期不会自动解除绑定，这里包括所有尚未撤销的密钥。</p><p>更改组织默认连接不会迁移现有密钥。服务商持有的文件、响应、任务和历史不会随连接停用或密钥换绑而迁移。</p>{retirement.shared_provider_authority ? <p>迁移 xAI 密钥前，请在「成员与服务」为每个密钥的账号授予替代连接的权限。现有团队资源保留在原连接。</p> : null}</InfoPopover>
          </div>
          {migrating && <p data-retirement-block="true" data-live-keys={keys.length} data-default-connections={retirement.default_surfaces.length}>
            {keys.length > 0 && <span>{formatNumber(keys.length)} 个未撤销密钥</span>}
            {retirement.default_surfaces.length > 0 && <span>{retirement.default_surfaces.length} 项默认连接</span>}
          </p>}
          {!migrating && disconnect && <p>断开后，客户端将无法通过此连接发起请求。</p>}
        </div>
        {disconnect}
      </div>
      {retirement.status === "retiring" && <p role="status">已停止接受新绑定。保留的旧绑定可继续使用原连接，直到迁移、撤销或断开。</p>}
      <div className="connection-exit-actions">
        {migrating && retirement.status !== "revoked" ? retirement.compatible_replacements.length ? (
          <section className="credential-migration-task">
            <h3 data-credential-migration-heading="">迁移绑定与默认连接</h3>
            <Button type="button" variant="outline" hidden data-credential-migration-toggle="" aria-controls="credential-migration-fields" aria-expanded="false">迁移绑定与默认连接<Icon name="expand"/></Button>
            <form id="credential-migration-fields" method="post" action={`${path}/migrate`} data-action="credential-migrate" data-approval-heading="本次迁移" {...confirmationAttributes(migrationWarning)} data-confirm-credential="">
              {fields}<input type="hidden" name="confirm" value="1"/>
              <Label htmlFor="retirement-replacement">替代连接</Label>
              <NativeSelect id="retirement-replacement" name="replacement_credential_id" defaultValue="" required>
                <NativeSelectOption value="" disabled>请选择兼容连接</NativeSelectOption>
                {retirement.compatible_replacements.map(replacement => <NativeSelectOption key={replacement.id} value={replacement.id}>{presentText(replacement.label)}{disambiguation(replacement,retirement.compatible_replacements)}</NativeSelectOption>)}
              </NativeSelect>
              {keys.length > 0 && <fieldset>
                <legend>要迁移的密钥绑定</legend>
                {keys.map(key => <Label key={key.id} className="credential-migration-choice">
                  <input type="checkbox" name="key_ids" value={key.id}
                    data-migration-choice={`密钥 ${key.label} · ${key.id} · ${productAccessLabels(key.grants).join("、")}`}/>
                  <span><code>{presentText(key.label)}{disambiguation(key, keys)}</code> · {productAccessLabels(key.grants).join(" · ")}</span>
                </Label>)}
              </fieldset>}
              {retirement.default_surfaces.length ? <fieldset><legend>新密钥默认连接</legend>{retirement.default_surfaces.map(surface => <Label key={surface} className="credential-migration-choice"><input type="checkbox" name="default_surfaces" data-migration-choice={`新密钥默认连接 · ${productAccessLabels([surface])[0]}`} value={surface.split(":")[1]}/><span>{productAccessLabels([surface])[0]}</span></Label>)}</fieldset> : null}
              <p>只迁移勾选的项目。迁移后需单独断开原连接。</p>
              <ConfirmationFallback message={migrationWarning.primary} details={"请核对上面已勾选的密钥和默认连接。" + migrationWarning.details}/>
              <Button type="submit">迁移所选项目</Button>
            </form>
          </section>
        ) : <p>暂无可替换连接，请先添加兼容的上游连接。</p> : null}
        {retirement.status === "revoked" && retirement.token_cleanup === "cleared" ? <p role="status" data-token-cleanup="cleared">连接已断开，旧凭据已清理。</p> : null}
        {retirement.status === "revoked" && retirement.token_cleanup !== "cleared" ? <form className="credential-cleanup-task" method="post" action={`${path}/cleanup`} data-action="credential-cleanup" {...confirmationAttributes(cleanupWarning)}>{fields}<input type="hidden" name="confirm" value="1"/><p>{retirement.token_cleanup === "failed" ? "连接已断开，旧凭据清理待处理。重试仅清理旧凭据。" : "连接已断开。当时未记录清理结果，可重新确认旧凭据清理。"}</p><ConfirmationFallback message={cleanupWarning.primary} details={cleanupWarning.details}/><Button type="submit" variant="outline">重试清理</Button></form> : null}
        <a className="action-link" href={adminHref("control-audit")} data-dashboard-link="">管理记录<Icon name="arrow"/></a>
      </div>
    </section>
  );
}

function SteadyAction(props: {
  readonly action: AuthManagementAction;
  readonly routes: CredentialRoutes;
  readonly secondary: boolean;
  readonly logoutConfirm: string;
  readonly reauthConfirm: string | null;
  readonly query: string;
  readonly page: string;
  readonly disconnectBlock: DisconnectBlock | null;
}) {
  const label = actionButtonLabel(props.action);
  const variant = props.secondary ? "outline" : "default";
  const fields = <ReturnFields query={props.query} page={props.page} />;
  switch (props.action) {
    case "connect":
      return <form className="inline-form" method="post" action={props.routes.start} data-action={props.routes.startAction}>{fields}<Button type="submit" variant={variant}>{label}</Button></form>;
    case "reauth":
      return (
        <form className="inline-form" method="post" action={props.routes.start} data-action={props.routes.startAction} data-confirmation={props.reauthConfirm ?? undefined}>
          {fields}
          {props.reauthConfirm ? <ConfirmationFallback message={props.reauthConfirm} /> : null}
          <Button type="submit" variant={variant}>{label}</Button>
        </form>
      );
    case "refresh":
      return (
        <form className="inline-form" method="post" action={props.routes.refresh} data-action={props.routes.refreshAction} data-credential-refresh="">
          <input type="hidden" name="confirm" value="1" />
          {fields}
          <Button type="submit" variant={variant}>{label}</Button>
        </form>
      );
    case "logout":
      return (
        <form className="inline-form" method="post" action={props.routes.logout} data-action={props.routes.logoutAction} data-confirmation={props.logoutConfirm}>
          {fields}
          {!props.disconnectBlock ? <ConfirmationFallback message={props.logoutConfirm} /> : null}
          <input type="hidden" name="confirm" value="1" />
          <Button type="submit" variant={variant} disabled={props.disconnectBlock !== null} title={props.disconnectBlock?.message} data-disconnect-block={props.disconnectBlock?.reason}>{label}</Button>
        </form>
      );
    case "continue_authorize":
    case "save_redirect":
    case "cancel":
      return null;
  }
}

function AuthorizingStrip(props: {
  readonly projection: AuthManagementProjection;
  readonly routes: CredentialRoutes;
  readonly placeholder: string;
  readonly cancelUrl: string;
  readonly query: string;
  readonly page: string;
}) {
  const { projection } = props;
  if (!projection.authorizeUrl || !projection.sessionId) return null;
  return (
    <div className="oauth-pending" data-authorizing="true" data-oauth-session={projection.sessionId}>
      <p className="credential-callout credential-oauth-guide" role="status">请在浏览器中完成登录，然后粘贴回调地址并保存。切换页面、取消或收起后需重新发起授权，回调地址不会保留。</p>
      <div className="credential-actions">
        <Button asChild>
          <a href={projection.authorizeUrl} data-oauth-open="true" target="_blank" rel="noopener noreferrer">{actionButtonLabel("continue_authorize")}</a>
        </Button>
        <Button asChild variant="outline">
          <a href={props.cancelUrl} data-dashboard-link="" data-task-link="" data-action="oauth-cancel">{actionButtonLabel("cancel")}</a>
        </Button>
      </div>
      <form className="board-form credential-complete" method="post" action={props.routes.complete} data-action={props.routes.completeAction}>
        <ReturnFields query={props.query} page={props.page} />
        <input type="hidden" name="confirm" value="1" />
        <input type="hidden" name="session_id" value={projection.sessionId} />
        <Field control={{ label: "回调地址", name: "callback_url", type: "url", required: true, autoComplete: "off", autoFocus: true, placeholder: props.placeholder }} />
        <Button type="submit">{actionButtonLabel("save_redirect")}</Button>
      </form>
    </div>
  );
}

function IdentityCard(props: {
  readonly credential: CredentialRecord;
  readonly sections: readonly { id: CredentialSection; label: string; content: React.ReactNode }[];
  readonly query: string;
  readonly page: string;
  readonly cancelUrl: string;
  readonly closeHref: string;
  readonly admission: React.ReactNode;
  readonly model: CredentialsPageModel;
  readonly disconnectBlock: DisconnectBlock | null;
}) {
  const projection = { ...props.credential.projection, label: capabilitySourceLabel(props.credential.capability_source) };
  const providerLabel = projection.label;
  const path = `/admin/ui/credentials/${encodeURIComponent(props.credential.id)}`;
  const routes: CredentialRoutes = {
    start: `${path}/oauth/start`,
    complete: `${path}/oauth/complete`,
    refresh: `${path}/refresh`,
    logout: `${path}/logout`,
    startAction: `oauth-${props.credential.capability_source}-start`,
    completeAction: `oauth-${props.credential.capability_source}-complete`,
    refreshAction: `refresh-${props.credential.capability_source}`,
    logoutAction: `logout-${props.credential.capability_source}`
  };
  const logoutConfirm = `断开 ${providerLabel} · ${props.credential.label}？已绑定的客户端在重新连接之前会失败。`;
  const reauthConfirm = projection.reauthReplacesActive ? `重新连接 ${providerLabel} · ${props.credential.label}？这会替换当前的上游连接。` : null;
  const placeholder = props.credential.capability_source === "chatgpt"
    ? "http://localhost:1455/auth/callback?code=…&state=…"
    : "http://127.0.0.1:56121/callback?code=…&state=…";
  const titleId = `account-title-${props.credential.capability_source}-${props.credential.id}`;
  const order = [...projection.primaryActions, ...projection.secondaryActions];
  const actionControl = (action: AuthManagementAction) => (
    <SteadyAction key={action} action={action} routes={routes} secondary={projection.secondaryActions.includes(action)}
      logoutConfirm={logoutConfirm} reauthConfirm={reauthConfirm} query={props.query} page={props.page}
      disconnectBlock={action === "logout" ? props.disconnectBlock : null} />
  );
  const maintenance = order.filter(action => action !== "logout");
  const hint = operatorHintForState(projection.state);
  return (
    <Card
      className="credential-card account-detail-content"
      data-capability-source={props.credential.capability_source}
      data-credential-id={props.credential.id}
      data-credential-key={`${props.credential.capability_source}:${props.credential.id}`}
      data-credential-retrieve="oauth"
      data-mgmt-state={projection.state}
      data-oauth-pending={projection.state === "authorizing" ? "true" : undefined}
      aria-labelledby={titleId}
    >
      <div className="panel-head credential-card-head">
        <div className="credential-title-stack connection-title">
          <h2 id={titleId}>{presentText(props.credential.label)}</h2>
          <span className="credential-title-label">{providerLabel}</span>
          <Badge data-credential-status="" className={`credential-status-meta tone-${statusToneForState(projection.state)}`}>{presentText(projection.statusLabel)}</Badge>
          <InfoPopover id="connection-identifier" label="连接标识" iconOnly><code>{presentText(props.credential.id)}</code></InfoPopover>
        </div>
        <div className="task-head-actions"><TaskClose href={props.closeHref} label={projection.state === "authorizing" ? "放弃授权并收起连接详情" : "收起连接详情"}/></div>
      </div>
      <p className="credential-callout" data-operator-hint="true" data-credential-hint="" role="status" hidden={!hint}>{hint}</p>
      <a data-credential-read-current="" data-dashboard-link="" data-task-link="" href={props.cancelUrl} hidden>查看当前连接</a>
      {props.sections.length > 0 && <nav className="section-links credential-sections" aria-label="连接详情分区">
        <a href={`#${SECTION.connectionManagement}`} data-credential-section-link={SECTION.connectionManagement}>连接管理</a>
        {props.sections.map(section => <a key={section.id} href={`#${section.id}`} data-credential-section-link={section.id}>{section.label}</a>)}
      </nav>}
      <div id={SECTION.connectionManagement} data-credential-section={SECTION.connectionManagement} data-mgmt-actions={order.join(" ")} className="credential-pane credential-management" role="region" aria-label="连接管理" tabIndex={-1}>
        <div className="credential-body">
          <dl className="credential-status" data-credential-dates="" hidden={!(projection.email || projection.expiresAt || projection.lastRefreshAt)}>
            {projection.email ? <div><dt>邮箱</dt><dd>{presentText(projection.email)}</dd></div> : null}
            <div data-credential-expiry="" hidden={!projection.expiresAt}><dt>{projection.state === "expired" ? "已过期" : "到期时间"}</dt><dd>{projection.expiresAt ? formatOperatorInstant(projection.expiresAt) : ""}</dd></div>
            <div data-credential-last-refresh="" hidden={!projection.lastRefreshAt}><dt>上次刷新</dt><dd>{projection.lastRefreshAt ? formatOperatorInstant(projection.lastRefreshAt) : ""}</dd></div>
          </dl>
          <fieldset className="oauth-task-controls credential-admission-control" disabled={projection.state === "authorizing"}>{props.admission}</fieldset>
          {projection.state === "authorizing" ? (
            <AuthorizingStrip projection={projection} routes={routes} placeholder={placeholder} cancelUrl={props.cancelUrl} query={props.query} page={props.page} />
          ) : (
            maintenance.length > 0 && <div className="credential-actions" role="group" aria-label="维护连接">
              {maintenance.map(actionControl)}
            </div>
          )}
        </div>
        <fieldset className="oauth-task-controls" disabled={projection.state === "authorizing"}>
          <RetirementImpact model={props.model} disconnect={projection.state !== "authorizing" && order.includes("logout") ? actionControl("logout") : null} />
        </fieldset>
      </div>
      {props.sections.map(section => <div key={section.id} id={section.id} data-credential-section={section.id} className="credential-pane" role="region" aria-label={section.label} tabIndex={-1}>{section.content}</div>)}
    </Card>
  );
}

function LinkedKeys(props: { readonly model: CredentialsPageModel }) {
  const linked = props.model.linkedKeys;
  if (!linked) return null;
  return (
    <section className="workspace-section account-linked-keys" data-linked-keys={linked.total}>
      <h2>{formatNumber(linked.total)} 个关联密钥</h2>
      <InventoryPages base={props.model.canonicalUrl} page={linked.page.page} hasNext={linked.page.hasNext} field="page" label="关联密钥" anchor="credential-keys" />
      {linked.page.rows.length === 0 ? <p className="empty" data-empty={linked.total ? "page" : "none"}>{linked.total ? "这一页没有密钥。" : "没有密钥使用这个连接。"}</p> : (
        <ul className="linked-key-list" aria-label="关联密钥">
          {linked.page.rows.map((key) => {
            const clients = productAccessLabels(key.bound_grants).join(" · ");
            const href = adminHref("people", { person: key.user_id, key: key.id });
            const identity = <><span className="linked-key-identity"><strong>{presentText(personLabel({ id: key.user_id, email: key.user_email }))}</strong><span><code>{presentText(key.key_prefix)}</code> · {presentText(clients)}</span></span><span className="key-state">{keyStateLabel(key, key.user_status ? { status: key.user_status } : undefined, props.model.nowMs)}</span></>;
            return (
              <li key={key.id} data-linked-key={key.id}>
                <TaskLink className="linked-key-link" href={href}>{identity}</TaskLink>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function DefaultAccounts({model}: {readonly model: CredentialsPageModel}) {
  return <section id={SECTION.issuanceDefaults} tabIndex={-1} data-default-boundary="true" className="account-defaults" aria-label="新密钥默认连接">
    <header className="task-card-head"><div><h2>新密钥默认连接</h2><p className="caption">只影响新密钥，现有绑定保持不变。</p></div><InfoPopover id="issuance-default-help" label="默认连接的影响" iconOnly><p>更改默认只影响新密钥。现有密钥继续使用原绑定，替换密钥复制原绑定。</p><p>Grok 与 xAI API 分别设置。使用 xAI 默认连接前，账号还需取得该连接的访问权限。</p></InfoPopover></header>
    {model.issuanceDefaults === null ? <p data-read-state="unavailable" role="alert">新密钥默认连接暂时无法读取。<a href={model.canonicalUrl}>重新读取默认连接</a></p> : <div data-issuance-defaults="true">{(Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).map(surface=>{
      const grant = PRODUCT_ACCESS[surface].grant;
      const row = model.issuanceDefaults!.find(row => row.surface_grant === grant);
      const source = surfaceSource(grant);
      const options = model.credentials.filter(credential => credential.capability_source === source);
      const current = options.find(credential => credential.id === row?.credential_id);
      const name = PRODUCT_ACCESS[surface].label;
      const params = new URL(model.canonicalUrl, "https://dashboard.invalid").searchParams;
      const formId = `default-${surface}`;
      const warning: Confirmation = {primary: `更改 ${name} 的新密钥默认连接？${surface === "xai" ? "新密钥需获准使用所选连接。" : ""}`, details: `现有密钥保持原绑定，更换的密钥复制原绑定。${surface === "xai" ? "请在「成员与服务」查看账号是否已获准使用新连接。" : ""}`};
      return <div className="credential-default-row" key={surface} data-default-surface={surface === "codex" ? source : surface}><Label htmlFor={`${formId}-credential`}>{name}<span className="sr-only"> 新密钥默认连接</span></Label>
        <form id={formId} className="credential-default-form" method="post" action={`/admin/ui/credential-defaults/${surface}`} data-action="credential-default" {...confirmationAttributes(warning)} data-confirm-credential="">
          <ReturnFields query={params.get("q") ?? ""} page={params.get("page") ?? "1"}/>
          <input type="hidden" name="confirm" value="1"/>
          <NativeSelect id={`${formId}-credential`} name="credential_id" defaultValue={current?.id ?? ""} required disabled={!options.some(credential=>credential.defaultEligible)}>
            <NativeSelectOption value="" disabled>{row?.credential_id ? "当前连接无法读取" : "未设置 · 请选择连接"}</NativeSelectOption>
            {options.map(credential => <NativeSelectOption key={credential.key} value={credential.id} disabled={!credential.defaultEligible} data-admission-state={credential.projection.admissionState ?? undefined}>{presentText(credential.label)} · {credential.projection.statusLabel}{credential.projection.admissionState === "paused" ? " · 已暂停" : ""}{disambiguation(credential,options)}</NativeSelectOption>)}
          </NativeSelect>
          <ConfirmationFallback message={warning.primary} details={warning.details}/>
          {!options.some(credential=>credential.defaultEligible) ? <span className="record-subline">请先添加一个兼容的上游连接</span> : null}
        </form>
        <Button type="submit" form={formId} variant="outline" aria-label={`保存 ${name} 默认连接`} disabled={!options.some(credential=>credential.defaultEligible)}>保存</Button></div>;
    })}</div>}
  </section>;
}

export function CredentialsPage({ model }: { readonly model: CredentialsPageModel }) {
  const search = new URL(model.canonicalUrl, "https://dashboard.invalid").searchParams;
  const adding = search.get("task") === "add-credential";
  const query = search.get("q") ?? "";
  const page = search.get("page") ?? "1";
  const selected = model.credentials.find((credential) => credential.key === model.selectedCredentialKey);
  const authorizing = selected?.projection.state === "authorizing";
  const matches = model.credentials.filter((credential) => `${credential.label} ${credential.id} ${capabilitySourceLabel(credential.capability_source)} ${credential.projection.statusLabel} ${credential.projection.admissionState === "paused" ? "已暂停" : ""}`.toLowerCase().includes(query.toLowerCase()));
  const parentUrl = inventoryUrl(model.canonicalUrl, { credential: null, task: null, page: null });
  const detail = adding || model.selectedCredentialKey !== null;
  const sections: { id: CredentialSection; label: string; content: React.ReactNode }[] = [];
  if (selected && !authorizing) {
    if (selected.capability_source === "chatgpt" && model.dailyUsage !== undefined) sections.push({
      id: SECTION.dailyUsage, label: "每日限额", content: <CredentialDailyUsage credentialId={selected.id} {...model.dailyUsage} query={query} page={page} />
    });
    if (model.linkedKeys) sections.push({
      id: SECTION.credentialKeys, label: "关联密钥", content: <LinkedKeys model={model} />
    });
    if (model.snapshot) sections.push({
      id: SECTION.upstreamUsage, label: "上游用量", content: <section className="account-snapshot"><AccountDossier credentialId={selected.id} snapshot={model.snapshot}/></section>
    });
  }
  return (
    <section aria-label="上游连接" className="accounts-workspace" data-view-role="credentials" data-credential-admin="true" data-auth-management="lifecycle" data-show-detail={detail ? "true" : "false"}>
      <ObjectWorkspace className="credential-object-workspace" task={<div className="credential-workspace-body">{detail ? (
        <div className="account-detail" id={SECTION.credentialDetail} tabIndex={-1} data-credential-detail={model.selectedCredentialKey ?? ""}>
          {adding ? <Card className="account-create-task"><header className="task-card-head"><h2>添加上游连接</h2><TaskClose href={`${parentUrl}#credentials-list`} label="收起添加上游连接"/></header><AddAccountIsland control={{ query, page }} /></Card> : selected ? (
            <IdentityCard credential={selected} sections={sections} query={query} page={page} cancelUrl={credentialDashboardUrl(model.canonicalUrl, selected.key)} closeHref={`${parentUrl}#credentials-list`} admission={<CredentialAdmission model={model}/>} model={model} disconnectBlock={model.retirement === null ? {reason: "impact-unread", message: "请先重新读取停用影响"} : model.retirement.live_keys.length > 0 ? {reason: "live-keys", message: "请先处理未撤销密钥绑定"} : model.retirement.default_surfaces.length > 0 ? {reason: "default-connections", message: "请先处理默认连接"} : null}/>
          ) : (
            <Card className="workspace-section" data-credential-missing=""><div className="task-card-head"><h2>没有这个连接</h2><TaskClose href={`${parentUrl}#credentials-list`} label="收起连接详情"/></div><p className="caption">这个连接已经不存在。</p></Card>
          )}
        </div>
      ) : <DefaultAccounts model={model}/>}</div>} collection={<aside id={SECTION.credentialsList} className="accounts-index" tabIndex={-1} aria-label="连接列表">
        {detail ? <Button type="button" variant="ghost" hidden className="credential-catalog-toggle" data-credential-catalog-toggle="" data-catalog-initial-open={query ? "true" : "false"} aria-controls="credential-catalog" aria-expanded="false" disabled={authorizing}><span>{selected ? presentText(selected.label) : adding ? "正在添加上游连接" : "选择连接"}</span><span>切换<Icon name="expand"/></span></Button> : null}
        <div id="credential-catalog" className="credential-catalog">
        <div className="accounts-toolbar">
          {authorizing ? <Button variant="outline" disabled><Icon name="plus" />添加上游连接</Button> : <Button asChild variant={model.credentials.length ? "outline" : "default"}><TaskLink href={inventoryUrl(parentUrl, { task: "add-credential" }, "credential-detail")}><Icon name="plus" />添加上游连接</TaskLink></Button>}
        </div>
        {detail && !authorizing && <TaskLink className="action-link credential-defaults-link" href={`${parentUrl}#issuance-defaults`}>新密钥默认连接<Icon name="arrow"/></TaskLink>}
        {authorizing ? <p role="status" className="caption">请先完成或取消当前授权。连接列表与其他设置暂时只读。</p> : null}
        <fieldset className="oauth-task-controls" disabled={authorizing}><InventorySearchView control={{...inventorySearchControl(model.canonicalUrl, "q", "page", "搜索连接", "credentials-list"),...(authorizing ? {clearHref:null} : {})}} /></fieldset>
        {query ? <p className="inventory-scope">{`${formatNumber(matches.length)} / ${formatNumber(model.credentials.length)} 个连接`}</p> : null}
        <ul className="account-list" aria-label="上游连接">
          {matches.length === 0 ? <li><p className="empty" data-empty={model.credentials.length ? "filter" : "none"}>{model.credentials.length ? "没有匹配的连接。" : "还没有上游连接。"}</p></li> : matches.map((credential) => {
            const defaultLabels = (Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).filter(surface =>
              credential.capability_source === surfaceSource(PRODUCT_ACCESS[surface].grant) && model.issuanceDefaults?.some(row =>
                row.surface_grant === PRODUCT_ACCESS[surface].grant && row.credential_id === credential.id))
              .map(surface => PRODUCT_ACCESS[surface].label);
            const identity = <><span className="account-identity"><strong>{presentText(credential.label)}</strong><small>{capabilitySourceLabel(credential.capability_source)}{disambiguation(credential,model.credentials)}{credential.capability_source === "chatgpt" ? <span data-credential-admission="" hidden={credential.projection.admissionState !== "paused"}> · 已暂停接收请求</span> : null}</small>{defaultLabels.length > 0 && <small>默认：{defaultLabels.join("、")}</small>}</span><Badge data-credential-status="" className={`account-state tone-${statusToneForState(credential.projection.state)}`}>{presentText(credential.projection.statusLabel)}</Badge></>;
            return (
            <li key={credential.key} data-credential-key={credential.key}>
              {authorizing ? <span className="account-link" aria-disabled="true" aria-current={credential.key === model.selectedCredentialKey ? "true" : undefined}>{identity}</span> : <TaskLink className="account-link" href={`${credentialDashboardUrl(model.canonicalUrl, credential.key)}#credential-detail`} current={credential.key === model.selectedCredentialKey}>{identity}</TaskLink>}
            </li>
          );})}
        </ul>
        </div>
      </aside>}/>
    </section>
  );
}
