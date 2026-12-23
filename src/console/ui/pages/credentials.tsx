import { Fragment, type ReactNode } from "react";
import { ObjectCrumb, ObjectHead } from "../object-head";
import type { ConsoleCredentialsModel } from "../../dashboard-data";
import type { AuthManagementAction, AuthManagementProjection, StatusTone } from "../../auth-management";
import { actionButtonLabel, operatorHintForState, statusToneForState } from "../../auth-management";
import { attentionCopy, PROBE_OUTCOME } from "../../attention-copy";
import { PRODUCT_ACCESS, productAccessLabels, type ProductAccessId } from "../../client-setup";
import { connectionServices, connectionTestWord, type ConnectionDetailFacts, type ConnectionSummary, type ConnectionTestFact } from "../../connections-data";
import { formatNumber, formatOperatorInstant, formatRecentInstant, personLabel, presentText } from "../../format";
import { keyStateWord } from "../../key-label";
import { keyLifecycle } from "../../../auth/key-state";
import type { RetirementPreview } from "../../../auth/credential-defaults";
import { capabilitySourceLabel, surfaceSource, type CapabilitySource } from "../../../auth/credential-policy";
import { AccountDossier } from "../account-dossier";
import { CredentialDailyUsage } from "../credential-daily-usage";
import { AddAccountIsland } from "../islands";
import { Button } from "../components/button";
import { InfoPopover } from "../components/info-popover";
import { Label } from "../components/label";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { Switch } from "../components/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { ConfirmationFallback, Field, ReturnField, confirmationAttributes, type Confirmation } from "../fields";
import { Icon } from "../icon";
import { InventoryPages } from "../inventory";
import { StateWord, TONE_GLYPH, type Tone } from "../state-word";
import { TimelineList } from "../timeline-list";
import { accountHref, adminHref, credentialDashboardUrl, credentialHref } from "../href";
import { PageTabs } from "../page-tabs";
import type { PageSection } from "../../admin-location";
import { SECTION } from "../../sections";
import { surfaceOf } from "../../../plans/execution-plans";

/**
 * 上游连接: the list answers whether each shared connection is serving and whom it affects, and
 * holds each service's new-key default. A connection's page is its state, its actions, its impact
 * and its timeline. Every task posts to the same credential endpoints as before.
 */

type CredentialsPageModel = ConsoleCredentialsModel;
type Connection = CredentialsPageModel["credentials"][number];
const TONE: Record<StatusTone, Tone> = { ok: "ok", warn: "warn", bad: "bad", neutral: "no" };

// Keep identical labels distinguishable even if two ids share their suffix.
function disambiguation(credential: { id: string; label: string }, credentials: readonly { id: string; label: string }[]) {
  const others = credentials.filter(item => item.id !== credential.id && presentText(item.label) === presentText(credential.label));
  if (!others.length) return "";
  const suffix = credential.id.slice(-6);
  return " · " + (others.some(other => other.id.endsWith(suffix)) ? credential.id : suffix);
}

const kindLabel = (source: CapabilitySource) => `${capabilitySourceLabel(source)} 连接`;
const servicesLabel = (source: CapabilitySource) => connectionServices(source).map(service => PRODUCT_ACCESS[service].label).join("、");
const listHref = (anchor: "" | typeof SECTION.issuanceDefaults = "") => adminHref("credentials", {}, anchor);

/**
 * A connection's state word. The status push replaces the label and tone in place; the glyph for
 * a new tone comes from the page's glyph template.
 */
function ConnectionState({ projection }: { readonly projection: AuthManagementProjection }) {
  const tone = TONE[statusToneForState(projection.state)];
  return <StateWord tone={tone} data-credential-tone="" label={<span data-credential-status="">{presentText(projection.statusLabel)}</span>} />;
}

function GlyphTemplate() {
  return <template data-state-glyphs="">{(Object.keys(TONE_GLYPH) as Tone[]).map(tone => <span key={tone} data-glyph={tone}><Icon name={TONE_GLYPH[tone]} /></span>)}</template>;
}

function PausedMark({ connection }: { readonly connection: Connection }) {
  if (connection.capability_source !== "chatgpt") return null;
  return <StateWord tone="bad" label="已暂停接收请求" data-credential-admission="" hidden={connection.projection.admissionState !== "paused"} />;
}

/** Since when the connection's leading condition holds, or when it last refreshed while it serves. */
function stateCaption(connection: Connection, summary: ConnectionSummary | undefined, now: Date): string | null {
  const since = summary?.conditions.find(item => item.since)?.since;
  if (since) return `自 ${formatRecentInstant(since, now)}`;
  return connection.projection.lastRefreshAt ? `上次刷新 ${formatRecentInstant(connection.projection.lastRefreshAt, now)}` : null;
}

function TestResult({ test, now }: { readonly test: ConnectionTestFact | null; readonly now: Date }) {
  if (!test) return <span className="two-line"><StateWord tone="no" label="尚未测试" /></span>;
  const word = connectionTestWord(test);
  const reason = test.outcome !== "success" && test.outcome !== "running" && word.label !== "需要条件" ? PROBE_OUTCOME[test.outcome] ?? test.outcome : null;
  return <span className="two-line" data-connection-test-outcome={test.outcome} data-connection-test-current={test.current ? "true" : "false"}>
    <StateWord {...word} />
    <span className="caption">{formatRecentInstant(test.at, now)}{reason ? ` · ${reason}` : ""}</span>
  </span>;
}

/* ---------- The list ---------- */

function ConnectionRows({ model, now }: { readonly model: CredentialsPageModel; readonly now: Date }) {
  const facts = model.connections?.connections;
  return <Table className="connection-table" scrollLabel="共享连接，可横向滚动">
    <TableHeader><TableRow>{["连接", "状态", "服务", "绑定", "最近成功请求", "连接测试"].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{model.credentials.map(connection => {
      const summary = facts?.[connection.id];
      const caption = stateCaption(connection, summary, now);
      return <TableRow key={connection.key} data-credential-key={connection.key}>
        <TableCell><span className="two-line">
          <a href={credentialDashboardUrl(model.canonicalUrl, connection.key)} data-dashboard-link="" data-task-link="">{presentText(connection.label)}</a>
          <span className="caption">{kindLabel(connection.capability_source)}{disambiguation(connection, model.credentials)}</span>
        </span></TableCell>
        <TableCell><span className="two-line"><ConnectionState projection={connection.projection} /><PausedMark connection={connection} />{caption ? <span className="caption">{caption}</span> : null}</span></TableCell>
        <TableCell>{servicesLabel(connection.capability_source)}</TableCell>
        <TableCell>{summary ? <span className="two-line"><span>{formatNumber(summary.keys)} 把密钥</span><span className="caption">{formatNumber(summary.users)} 个账号</span></span> : <span className="caption">暂时无法读取</span>}</TableCell>
        <TableCell>{summary ? summary.lastOk ? formatRecentInstant(summary.lastOk, now) : <span className="caption">30 天内没有</span> : <span className="caption">暂时无法读取</span>}</TableCell>
        <TableCell>{summary ? <TestResult test={summary.test} now={now} /> : <span className="caption">暂时无法读取</span>}</TableCell>
      </TableRow>;
    })}</TableBody>
  </Table>;
}

function DefaultRows({ model }: { readonly model: CredentialsPageModel }) {
  if (model.issuanceDefaults === null) return <p className="sheet-pad" data-read-state="unavailable" role="alert">新密钥的默认连接暂时无法读取。<a href={model.canonicalUrl} data-dashboard-link="">重新读取</a></p>;
  const unserved = new Set(model.connections?.unservedDefaults ?? []);
  return <ul className="connection-defaults" data-issuance-defaults="true">
    <li className="connection-defaults-head" aria-hidden="true"><span>服务</span><span>默认连接</span><span>现在</span><span>操作</span></li>
    {(Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).map(surface => {
      const grant = PRODUCT_ACCESS[surface].grant;
      const row = model.issuanceDefaults!.find(candidate => candidate.surface_grant === grant);
      const options = model.credentials.filter(credential => credential.capability_source === surfaceSource(grant));
      const current = options.find(credential => credential.id === row?.credential_id);
      const name = PRODUCT_ACCESS[surface].label;
      const formId = `default-${surface}`;
      const eligible = options.some(credential => credential.defaultEligible);
      const warning: Confirmation = { primary: `更改 ${name} 的新密钥默认连接？${surface === "xai" ? "新密钥需获准使用所选连接。" : ""}`, details: `现有密钥保持原绑定，更换的密钥复制原绑定。${surface === "xai" ? "请在「成员与服务」查看账号是否已获准使用新连接。" : ""}` };
      const state = !current ? { tone: "bad" as const, label: row?.credential_id ? "当前连接无法读取" : "未设置" }
        : unserved.has(PRODUCT_ACCESS[surface].id) ? { tone: "bad" as const, label: current.projection.admissionState === "paused" ? "已暂停接收请求" : current.projection.statusLabel }
        : { tone: TONE[statusToneForState(current.projection.state)], label: current.projection.statusLabel };
      return <li key={surface} data-default-surface={surface === "codex" ? "chatgpt" : surface}>
        <strong>{name}</strong>
        {current ? <a href={credentialDashboardUrl(model.canonicalUrl, current.key)} data-dashboard-link="">{presentText(current.label)}{disambiguation(current, options)}</a> : <span className="caption">没有默认连接</span>}
        <StateWord {...state} />
        <details className="connection-default-change">
          <summary>更改<span className="sr-only"> {name} 的新密钥默认连接</span></summary>
          <form id={formId} method="post" action={`/admin/ui/credential-defaults/${surface}`} data-action="credential-default" {...confirmationAttributes(warning)} data-confirm-credential="">
            <input type="hidden" name="confirm" value="1" />
            <Label htmlFor={`${formId}-credential`}>{name} 新密钥的默认连接</Label>
            <NativeSelect id={`${formId}-credential`} name="credential_id" defaultValue={current?.id ?? ""} required disabled={!eligible}>
              <NativeSelectOption value="" disabled>{row?.credential_id ? "当前连接无法读取" : "未设置 · 请选择连接"}</NativeSelectOption>
              {options.map(credential => <NativeSelectOption key={credential.key} value={credential.id} disabled={!credential.defaultEligible} data-admission-state={credential.projection.admissionState ?? undefined}>{presentText(credential.label)} · {credential.projection.statusLabel}{credential.projection.admissionState === "paused" ? " · 已暂停" : ""}{disambiguation(credential, options)}</NativeSelectOption>)}
            </NativeSelect>
            {eligible ? null : <p className="caption">请先添加一个兼容的上游连接。</p>}
            <ConfirmationFallback message={warning.primary} details={warning.details} />
            <Button type="submit" variant="outline" disabled={!eligible} aria-label={`保存 ${name} 默认连接`}>保存</Button>
          </form>
        </details>
      </li>;
    })}
  </ul>;
}

function ConnectionList({ model, now }: { readonly model: CredentialsPageModel; readonly now: Date }) {
  return <>
    <div className="connections-intro">
      <p className="page-intro">Relay 用来向上游发请求的共享连接，以及新密钥默认绑定到哪一条。</p>
      <Button asChild variant={model.credentials.length ? "outline" : "default"}><a href={adminHref("credentials", { task: "add-credential" })} data-dashboard-link="" data-task-link=""><Icon name="plus" />添加上游连接</a></Button>
    </div>
    <div className="page-grid">
      <section className="sheet span-12" id={SECTION.credentialsList} tabIndex={-1} aria-labelledby="connections-title">
        <div className="sheet-head"><h2 id="connections-title">共享连接</h2></div>
        {model.connections === null && model.credentials.length ? <p className="sheet-pad" role="alert" data-read-state="unavailable">绑定、请求和连接测试暂时无法读取。<a href={model.canonicalUrl} data-dashboard-link="">重新读取</a></p> : null}
        {model.credentials.length ? <ConnectionRows model={model} now={now} /> : <p className="sheet-pad" data-empty="none">还没有上游连接。添加一条连接后，新密钥才能使用对应的服务。</p>}
        <div className="sheet-foot"><span className="caption">成员的个人订阅由本人连接和管理，不在这里列出。</span></div>
      </section>
      <section className="sheet span-12" id={SECTION.issuanceDefaults} tabIndex={-1} aria-labelledby="defaults-title">
        <div className="sheet-head"><h2 id="defaults-title">新密钥的默认连接</h2><span className="caption">只影响之后创建的密钥；已有密钥保持原来的绑定</span></div>
        <DefaultRows model={model} />
        <p className="connection-note"><Icon name="attention" /><span>xAI 的请求由团队内所有获授权的账号共用同一个上游身份，账号之间不隔离。授予 xAI 连接权限前请确认这一点。</span></p>
      </section>
    </div>
  </>;
}

/* ---------- One connection ---------- */

interface CredentialRoutes { start: string; complete: string; refresh: string; logout: string; startAction: string; completeAction: string; refreshAction: string; logoutAction: string }

function credentialRoutes(connection: Connection): CredentialRoutes {
  const path = `/admin/ui/credentials/${encodeURIComponent(connection.id)}`;
  const source = connection.capability_source;
  return {
    start: `${path}/oauth/start`, complete: `${path}/oauth/complete`, refresh: `${path}/refresh`, logout: `${path}/logout`,
    startAction: `oauth-${source}-start`, completeAction: `oauth-${source}-complete`, refreshAction: `refresh-${source}`, logoutAction: `logout-${source}`
  };
}

/** Why disconnect is unavailable; `reason` is the stable `data-disconnect-block` hook. */
type DisconnectBlock = { readonly reason: "impact-unread" | "live-keys" | "default-connections"; readonly message: string };

function disconnectBlock(retirement: RetirementPreview | null): DisconnectBlock | null {
  if (retirement === null) return { reason: "impact-unread", message: "请先重新读取断开的影响" };
  if (retirement.live_keys.length > 0) return { reason: "live-keys", message: `需先迁移或撤销 ${formatNumber(new Set(retirement.live_keys.map(key => key.id)).size)} 把密钥的绑定` };
  if (retirement.default_surfaces.length > 0) return { reason: "default-connections", message: "需先更改它作为默认连接的服务" };
  return null;
}

function MaintenanceAction({ action, connection, routes, returnHref, primary }: {
  readonly action: AuthManagementAction; readonly connection: Connection; readonly routes: CredentialRoutes; readonly returnHref: string; readonly primary: boolean;
}) {
  const variant = primary ? "default" : "outline";
  const label = actionButtonLabel(action);
  const fields = <ReturnField href={returnHref} />;
  const provider = capabilitySourceLabel(connection.capability_source);
  switch (action) {
    case "connect":
      return <form className="inline-form" method="post" action={routes.start} data-action={routes.startAction}>{fields}<Button type="submit" variant={variant}>{label}</Button></form>;
    case "reauth": {
      const confirm = connection.projection.reauthReplacesActive ? `重新连接 ${provider} · ${connection.label}？这会替换当前的上游连接。` : undefined;
      return <form className="inline-form" method="post" action={routes.start} data-action={routes.startAction} data-confirmation={confirm}>{fields}{confirm ? <ConfirmationFallback message={confirm} /> : null}<Button type="submit" variant={variant}>{label}</Button></form>;
    }
    case "refresh":
      return <form className="inline-form" method="post" action={routes.refresh} data-action={routes.refreshAction} data-credential-refresh=""><input type="hidden" name="confirm" value="1" />{fields}<Button type="submit" variant={variant}>{label}</Button></form>;
    default:
      return null;
  }
}

function AuthorizingStrip({ connection, routes, cancelUrl, returnHref }: { readonly connection: Connection; readonly routes: CredentialRoutes; readonly cancelUrl: string; readonly returnHref: string }) {
  const projection = connection.projection;
  if (!projection.authorizeUrl || !projection.sessionId) return null;
  const placeholder = connection.capability_source === "chatgpt" ? "http://localhost:1455/auth/callback?code=…&state=…" : "http://127.0.0.1:56121/callback?code=…&state=…";
  return <div className="sheet-pad connection-authorizing" data-authorizing="true" data-oauth-session={projection.sessionId}>
    <p role="status">请在浏览器中完成登录，然后粘贴回调地址并保存。切换页面、取消或收起后需重新发起授权，回调地址不会保留。</p>
    <div className="connection-actions">
      <Button asChild><a href={projection.authorizeUrl} data-oauth-open="true" target="_blank" rel="noopener noreferrer">{actionButtonLabel("continue_authorize")}</a></Button>
      <Button asChild variant="outline"><a href={cancelUrl} data-dashboard-link="" data-task-link="" data-action="oauth-cancel">{actionButtonLabel("cancel")}</a></Button>
    </div>
    <form className="board-form connection-complete" method="post" action={routes.complete} data-action={routes.completeAction}>
      <ReturnField href={returnHref} />
      <input type="hidden" name="confirm" value="1" />
      <input type="hidden" name="session_id" value={projection.sessionId} />
      <Field control={{ label: "回调地址", name: "callback_url", type: "url", required: true, autoComplete: "off", autoFocus: true, placeholder }} />
      <div><Button type="submit">{actionButtonLabel("save_redirect")}</Button></div>
    </form>
  </div>;
}

/** Whether a ChatGPT connection accepts new requests: one switch with its impact. */
function Admission({ connection, retirement, returnHref, canonicalUrl }: { readonly connection: Connection; readonly retirement: RetirementPreview | null; readonly returnHref: string; readonly canonicalUrl: string }) {
  if (connection.capability_source !== "chatgpt" || connection.projection.admissionState === null) return null;
  const paused = connection.projection.admissionState === "paused";
  const blocked = !retirement ? "暂时无法读取影响，请先查看当前状态。"
    : ["revoked", "absent"].includes(connection.projection.state) ? "连接后可更改是否接收请求，重新连接不会自动解除暂停。"
    : retirement.status === "retiring" ? "此连接正在退役，请核对剩余绑定和默认连接，再断开旧连接。" : null;
  const count = retirement ? new Set(retirement.live_keys.map(key => key.id)).size : null;
  const impact = retirement ? `${count} 个未撤销密钥、${retirement.live_keys.length} 项绑定使用此连接。${retirement.default_surfaces.length ? "当前默认连接保留；暂停期间，新密钥不能使用这个默认连接。" : ""}` : "";
  const effect = paused
    ? "只解除管理员设置的暂停，连接、授权与额度检查仍然生效。已断开或失效的凭据不会恢复。"
    : "拒绝此连接的后续上游请求，不会自动切换连接。已接受的请求或外部任务不会因此取消。";
  const confirmation: Confirmation = {
    primary: `${paused ? "恢复" : "暂停"}接收 ChatGPT · ${connection.label}（${connection.id}）的请求？${paused ? "" : "后续上游请求将被拒绝。"}`,
    details: `${impact}${paused ? effect : "不会自动切换连接。已接受的请求或外部任务不会因此取消。"}连接凭据、密钥、绑定、默认设置、额度与历史用量保留。`
  };
  const controlId = `credential-admission-${encodeURIComponent(connection.id)}`;
  return <form className="connection-row" method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/${paused ? "resume" : "pause"}`} data-action={`chatgpt-${paused ? "resume" : "pause"}`} data-credential-admission-form="" data-admission-state={connection.projection.admissionState} {...(retirement ? { "data-impact-keys": count ?? 0, "data-impact-bindings": retirement.live_keys.length, "data-impact-defaults": retirement.default_surfaces.length } : {})} {...confirmationAttributes(confirmation)}>
    <ReturnField href={returnHref} />
    <input type="hidden" name="confirm" value="1" />
    <span className="connection-row-label"><Label htmlFor={controlId}>接收新请求</Label><InfoPopover id="credential-admission-help" label="暂停接收请求的影响" iconOnly><p data-admission-impact="">{impact}</p><p>{effect}</p></InfoPopover></span>
    <span className="connection-row-value">
      <span className="caption">{blocked ?? (paused ? "已暂停；绑定它的密钥的请求被拒" : "接收中；暂停后绑定它的密钥的请求被拒")}</span>
      <Switch id={controlId} type="submit" checked={!paused} disabled={blocked !== null} aria-label={`ChatGPT · ${connection.label}：允许新请求`} data-confirm-label={paused ? "恢复接收请求" : "暂停接收请求"} />
    </span>
    {blocked ? null : <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />}
    <p className="caption" data-credential-admission-changed="" hidden>是否接收请求已变化，请先查看当前状态，再确认操作。</p>
    <a className="text-link" data-credential-admission-read="" data-dashboard-link="" data-task-link="" href={canonicalUrl} hidden={!blocked}>查看当前状态</a>
  </form>;
}

/** Today's daily usage limit in one line; the rules live on the 每日用量 tab. */
function DailyUsageRow({ usage, href }: { readonly usage: NonNullable<CredentialsPageModel["dailyUsage"]>; readonly href: string }) {
  const limit = usage.settings?.limit;
  const used = usage.settings?.usedPercent;
  const state = !usage.settings ? "暂时无法读取" : !limit ? "未启用" : `今日上限 ${limit.percent}%${used === null || used === undefined ? "" : ` · 已用 ${used}%`}`;
  return <div className="connection-row">
    <span className="connection-row-label">每日用量</span>
    <span className="connection-row-value"><span>{state}</span><a className="text-link" href={href} data-dashboard-link="">调整每日用量<Icon name="arrow" /></a></span>
  </div>;
}

function ConnectionTest({ connection, facts, now }: { readonly connection: Connection; readonly facts: ConnectionDetailFacts; readonly now: Date }) {
  const test = facts.summary.test;
  const target = facts.testTarget;
  const note = !target ? "这类连接没有可用的测试。"
    : !facts.testable ? "需要条件：用你自己的、绑定到这条连接的有效密钥才能测试。"
    : `经${target.egress === "proxy" ? "代理" : "直连"}出口读取一次免费的模型目录，不消耗额度。${connection.capability_source === "chatgpt" && target.egress === "direct" ? "直连时，上游账号可能将这次访问记录为异常登录。" : ""}`;
  return <div className="connection-row" data-connection-test-row="">
    <span className="connection-row-label">连接测试</span>
    <span className="connection-row-value">
      <TestResult test={test} now={now} />
    </span>
    <p className="caption connection-row-note">{test && !test.current && test.outcome !== "running" ? "之后连接、出口或路由有变化，结果不再代表现在。" : null}{note}</p>
    <p className="caption" role="status" data-connection-test-status="" hidden />
  </div>;
}

function ConnectionHead({ model, connection, facts, now }: { readonly model: CredentialsPageModel; readonly connection: Connection; readonly facts: ConnectionDetailFacts | null; readonly now: Date }) {
  const projection = connection.projection;
  const authorizing = projection.state === "authorizing";
  const routes = credentialRoutes(connection);
  const returnHref = model.canonicalUrl;
  const cancelUrl = credentialDashboardUrl(model.canonicalUrl, connection.key);
  const lead = facts?.summary.conditions[0];
  const copy = lead ? attentionCopy(lead, now) : null;
  const tone = TONE[statusToneForState(projection.state)];
  const hint = operatorHintForState(projection.state);
  const caption = stateCaption(connection, facts?.summary, now);
  const all = [...projection.primaryActions, ...projection.secondaryActions];
  // Disconnect sits with the connection's facts, after its impact; the hook still names every action.
  const actions = all.filter(action => action !== "logout");
  const testable = facts?.testable && facts.testTarget;
  return <ObjectHead className="connection-head" titleId="connection-title" name={presentText(connection.label)}
    state={<span className="connection-status"><ConnectionState projection={projection} /><PausedMark connection={connection} /></span>}
    meta={`${kindLabel(connection.capability_source)} · 共享`}
    actions={authorizing ? null : <div className="connection-actions" id={SECTION.connectionManagement} role="group" aria-label="维护连接" data-mgmt-actions={all.join(" ")}>
      {actions.map(action => <MaintenanceAction key={action} action={action} connection={connection} routes={routes} returnHref={returnHref} primary={projection.primaryActions.includes(action)} />)}
      {testable ? <Button type="button" variant="outline" hidden data-connection-test="" data-connection={connection.id} data-capability-source={connection.capability_source}><Icon name="probe" />测试连接</Button> : null}
    </div>}>
      <div className="connection-identity">
        {caption ? <p className="caption">{caption}</p> : null}
        {copy?.detail ? <p className="connection-reason" data-tone={tone === "bad" || tone === "warn" ? tone : undefined}>{copy.detail}</p> : null}
        <p className="connection-hint" data-operator-hint="true" data-credential-hint="" role="status" hidden={!hint}>{hint}</p>
        <dl className="connection-dates" data-credential-dates="" hidden={!(projection.expiresAt || projection.lastRefreshAt)}>
          <div data-credential-expiry="" hidden={!projection.expiresAt}><dt>{projection.state === "expired" ? "已过期" : "到期时间"}</dt><dd>{projection.expiresAt ? formatOperatorInstant(projection.expiresAt) : ""}</dd></div>
          <div data-credential-last-refresh="" hidden={!projection.lastRefreshAt}><dt>上次刷新</dt><dd>{projection.lastRefreshAt ? formatOperatorInstant(projection.lastRefreshAt) : ""}</dd></div>
        </dl>
        <a className="text-link" data-credential-read-current="" data-dashboard-link="" data-task-link="" href={cancelUrl} hidden>查看当前连接</a>
      </div>
    {authorizing ? <AuthorizingStrip connection={connection} routes={routes} cancelUrl={cancelUrl} returnHref={returnHref} /> : <div className="connection-facts">
      <Admission connection={connection} retirement={model.retirement} returnHref={returnHref} canonicalUrl={cancelUrl} />
      {connection.capability_source === "chatgpt" && model.dailyUsage !== undefined ? <DailyUsageRow usage={model.dailyUsage} href={credentialHref(connection.capability_source, connection.id, "usage")} /> : null}
      {facts ? <ConnectionTest connection={connection} facts={facts} now={now} /> : null}
    </div>}
    {connection.capability_source === "grok" ? <p className="connection-note"><Icon name="attention" /><span>这条连接同时用于 xAI。xAI 的请求由团队内所有获授权的账号共用同一个上游身份，账号之间不隔离。</span></p> : null}
  </ObjectHead>;
}

function Migration({ connection, retirement, returnHref }: { readonly connection: Connection; readonly retirement: RetirementPreview; readonly returnHref: string }) {
  const keys = [...retirement.live_keys.reduce((map, binding) => {
    const key = map.get(binding.id);
    if (key) key.grants.push(binding.surface_grant);
    else map.set(binding.id, { id: binding.id, label: binding.key_prefix, grants: [binding.surface_grant] });
    return map;
  }, new Map<string, { id: string; label: string; grants: string[] }>()).values()];
  if (!retirement.compatible_replacements.length) return <p className="caption">暂无可替换连接，请先添加兼容的上游连接。</p>;
  const warning: Confirmation = { primary: `迁移「${connection.label}」的所选项目？旧连接将进入退役阶段。`, details: "所选绑定和默认连接之后改用替代连接。旧连接不能再用于新绑定，未选的项目保持不变。服务商持有的文件、响应、任务和历史不会迁移。完成后还需单独断开旧连接。" };
  return <details className="connection-migration">
    <summary data-credential-migration-heading="">迁移绑定与默认连接</summary>
    <form method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/migrate`} data-action="credential-migrate" data-approval-heading="本次迁移" {...confirmationAttributes(warning)} data-confirm-credential="">
      <ReturnField href={returnHref} /><input type="hidden" name="confirm" value="1" />
      <Label htmlFor="retirement-replacement">替代连接</Label>
      <NativeSelect id="retirement-replacement" name="replacement_credential_id" defaultValue="" required>
        <NativeSelectOption value="" disabled>请选择兼容连接</NativeSelectOption>
        {retirement.compatible_replacements.map(replacement => <NativeSelectOption key={replacement.id} value={replacement.id}>{presentText(replacement.label)}{disambiguation(replacement, retirement.compatible_replacements)}</NativeSelectOption>)}
      </NativeSelect>
      {keys.length ? <fieldset>
        <legend>要迁移的密钥绑定</legend>
        {keys.map(key => <Label key={key.id} className="connection-choice">
          <input type="checkbox" name="key_ids" value={key.id} data-migration-choice={`密钥 ${key.label} · ${key.id} · ${productAccessLabels(key.grants).join("、")}`} />
          <span><code>{presentText(key.label)}{disambiguation(key, keys)}</code> · {productAccessLabels(key.grants).join(" · ")}</span>
        </Label>)}
      </fieldset> : null}
      {retirement.default_surfaces.length ? <fieldset><legend>新密钥的默认连接</legend>{retirement.default_surfaces.map(surface => <Label key={surface} className="connection-choice"><input type="checkbox" name="default_surfaces" data-migration-choice={`新密钥默认连接 · ${productAccessLabels([surface])[0]}`} value={surfaceOf(surface)} /><span>{productAccessLabels([surface])[0]}</span></Label>)}</fieldset> : null}
      <p className="caption">只迁移勾选的项目，迁移后需单独断开原连接。{retirement.shared_provider_authority ? "迁移 xAI 密钥前，请在「成员与服务」为每个密钥的账号授予替代连接的权限；现有团队资源保留在原连接。" : ""}</p>
      <ConfirmationFallback message={warning.primary} details={"请核对上面已勾选的密钥和默认连接。" + warning.details} />
      <div><Button type="submit">迁移所选项目</Button></div>
    </form>
  </details>;
}

function Impact({ model, connection, facts }: { readonly model: CredentialsPageModel; readonly connection: Connection; readonly facts: ConnectionDetailFacts }) {
  const retirement = model.retirement;
  const returnHref = model.canonicalUrl;
  const authorizing = connection.projection.state === "authorizing";
  const defaults = retirement?.default_surfaces ?? [];
  const accounts = facts.accounts;
  const migrating = retirement !== null && retirement.status !== "revoked" && (retirement.live_keys.length > 0 || defaults.length > 0);
  const operations = facts.operations.reduce((total, entry) => total + entry.count, 0);
  const cleanupWarning: Confirmation = { primary: `重试清理 ${connection.label} 的旧凭据？`, details: "此操作不会恢复连接或更改密钥绑定。" };
  // Disconnecting ends this impact, so it waits here, beside the migration it may need first.
  const projection = connection.projection;
  const disconnectable = !authorizing && [...projection.primaryActions, ...projection.secondaryActions].includes("logout");
  const block = disconnectBlock(retirement);
  const routes = credentialRoutes(connection);
  const confirm = `断开 ${capabilitySourceLabel(connection.capability_source)} · ${connection.label}？已绑定的客户端在重新连接之前会失败。`;
  return <section className="sheet" aria-labelledby="impact-title" data-retirement={retirement ? "true" : "unavailable"}>
    <div className="sheet-head"><h2 id="impact-title">影响</h2></div>
    <ul className="value-rows">
      <li><span className="two-line"><a href={`#${SECTION.credentialKeys}`}>{formatNumber(facts.summary.keys)} 把密钥</a><span className="caption">有效，绑定到这条连接</span></span><Icon name="forward" /></li>
      <li><span className="two-line"><span>{formatNumber(facts.summary.users)} 个账号</span><span className="caption">{formatNumber(accounts.members)} 个成员、{formatNumber(accounts.services)} 个服务账号</span></span><span /></li>
      <li><span className="two-line">{retirement === null ? <span>默认连接暂时无法读取</span> : defaults.length ? <span>{productAccessLabels(defaults).join("、")} 新密钥的默认连接</span> : <span>不是任何服务的新密钥默认连接</span>}<span className="caption">{defaults.length ? "新创建的密钥会绑定到这里" : "已有绑定不受默认连接影响"}</span></span><a className="text-link" href={listHref(SECTION.issuanceDefaults)} data-dashboard-link="">更改</a></li>
      <li><span className="two-line"><a href={adminHref("catalog", { credential: connection.key })} data-dashboard-link="">{formatNumber(operations)} 个操作</a><span className="caption">{facts.operations.map(entry => `${PRODUCT_ACCESS[entry.service].label} ${formatNumber(entry.count)} 个`).join("，")}经这条连接可用</span></span><Icon name="forward" /></li>
      {facts.xaiAccounts ? <li className="connection-xai"><span className="two-line"><span>{formatNumber(facts.xaiAccounts.length)} 个账号有 xAI 权限</span>
        {facts.xaiAccounts.length ? <span className="connection-names">{facts.xaiAccounts.map((account, index) => <Fragment key={account.id}>{index ? "、" : ""}<a href={accountHref(account.id, "access")} data-dashboard-link="">{presentText(account.label)}</a></Fragment>)}</span> : <span className="caption">还没有账号获准经这条连接使用 xAI</span>}
      </span><span /></li> : null}
    </ul>
    {retirement === null ? <p className="sheet-foot" data-read-state="unavailable">迁移与断开的影响暂时无法读取。<a href={model.canonicalUrl} data-dashboard-link="">重新读取</a></p> : null}
    {!authorizing && retirement && (migrating || retirement.status === "revoked" || retirement.status === "retiring") ? <div className="sheet-pad connection-exit">
      {migrating ? <p data-retirement-block="true" data-live-keys={new Set(retirement.live_keys.map(key => key.id)).size} data-default-connections={defaults.length}>断开前需迁移或撤销这些绑定，并更改它作为默认连接的服务。</p> : null}
      {retirement.status === "retiring" ? <p role="status">已停止接受新绑定。保留的旧绑定可继续使用原连接，直到迁移、撤销或断开。</p> : null}
      {migrating ? <Migration connection={connection} retirement={retirement} returnHref={returnHref} /> : null}
      {retirement.status === "revoked" && retirement.token_cleanup === "cleared" ? <p role="status" data-token-cleanup="cleared">连接已断开，旧凭据已清理。</p> : null}
      {retirement.status === "revoked" && retirement.token_cleanup !== "cleared" ? <form className="board-form" method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/cleanup`} data-action="credential-cleanup" {...confirmationAttributes(cleanupWarning)}>
        <ReturnField href={returnHref} /><input type="hidden" name="confirm" value="1" />
        <p>{retirement.token_cleanup === "failed" ? "连接已断开，旧凭据清理待处理。重试仅清理旧凭据。" : "连接已断开。当时未记录清理结果，可重新确认旧凭据清理。"}</p>
        <ConfirmationFallback message={cleanupWarning.primary} details={cleanupWarning.details} />
        <div><Button type="submit" variant="outline">重试清理</Button></div>
      </form> : null}
    </div> : null}
    {disconnectable ? <div className="sheet-foot">
      <form className="inline-form" method="post" action={routes.logout} data-action={routes.logoutAction} data-confirmation={confirm}>
        <ReturnField href={returnHref} />
        {block ? null : <ConfirmationFallback message={confirm} />}
        <input type="hidden" name="confirm" value="1" />
        <Button type="submit" variant="outline" className="connection-disconnect" disabled={block !== null} title={block?.message} data-disconnect-block={block?.reason}>{actionButtonLabel("logout")}</Button>
      </form>
      <span className="caption">{block ? block.message : "断开后，客户端将无法通过此连接发起请求。"}</span>
    </div> : null}
  </section>;
}

function Facts({ connection, facts, now }: { readonly connection: Connection; readonly facts: ConnectionDetailFacts; readonly now: Date }) {
  const projection = connection.projection;
  const rows: Array<[string, ReactNode]> = [
    ["类型", kindLabel(connection.capability_source)],
    ["归属", "共享，由管理员管理"],
    ["服务", servicesLabel(connection.capability_source)],
    ...(projection.email ? [["上游账号", presentText(projection.email)] as [string, ReactNode]] : []),
    ["上次成功请求", facts.summary.lastOk ? formatRecentInstant(facts.summary.lastOk, now) : "30 天内没有"],
    ["创建", `${formatRecentInstant(facts.created.at, now)}${facts.created.actor ? ` · ${presentText(facts.created.actor)}` : ""}`],
    ["连接标识", <code key="id" className="technical">{presentText(connection.id)}</code>]
  ];
  return <section className="sheet" aria-labelledby="facts-title">
    <div className="sheet-head"><h2 id="facts-title">连接信息</h2></div>
    <div className="sheet-pad"><dl className="fact-list">{rows.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl></div>
  </section>;
}

function BoundKeys({ model }: { readonly model: CredentialsPageModel }) {
  const linked = model.linkedKeys;
  if (!linked) return null;
  return <section className="sheet" id={SECTION.credentialKeys} tabIndex={-1} aria-labelledby="bound-keys-title" data-linked-keys={linked.total}>
    <div className="sheet-head"><h2 id="bound-keys-title">绑定的密钥 · {formatNumber(linked.total)} 把</h2><InventoryPages base={model.canonicalUrl} page={linked.page.page} hasNext={linked.page.hasNext} field="page" label="绑定的密钥" anchor={SECTION.credentialKeys} /></div>
    {linked.page.rows.length === 0 ? <p className="sheet-pad caption" data-empty={linked.total ? "page" : "none"}>{linked.total ? "这一页没有密钥。" : "没有密钥使用这个连接。"}</p>
      : <ul className="value-rows" aria-label="绑定的密钥">{linked.page.rows.map(key => { const word = keyStateWord(keyLifecycle(key, key.user_status, model.nowMs), key.expires_at, model.nowMs); return <li key={key.id} data-linked-key={key.id}>
        <span className="two-line">
          <a href={adminHref("people", { person: key.user_id, key: key.id })} data-dashboard-link="" data-task-link="">{presentText(personLabel({ account_kind: key.user_account_kind, email: key.user_email, display_name: key.user_display_name }))}</a>
          <span className="caption"><code>{presentText(key.key_prefix)}</code> · {presentText(productAccessLabels(key.bound_grants).join(" · "))}</span>
        </span>
        <span className="caption" data-key-state={word.hook}>{word.label}</span>
      </li>; })}</ul>}
  </section>;
}

function Timeline({ connection, timeline }: { readonly connection: Connection; readonly timeline: NonNullable<ConnectionDetailFacts["timeline"]> }) {
  const subject = `credential:${connection.id}`;
  return <section className="sheet" aria-labelledby="timeline-title">
    <div className="sheet-head"><h2 id="timeline-title">时间线</h2><a className="text-link" href={adminHref("timeline", { subject })} data-dashboard-link="">完整时间线<Icon name="arrow" /></a></div>
    <TimelineList days={timeline.days} empty="最近 7 天没有这条连接的记录。" />
    <div className="sheet-foot">
      <span className="caption">{`变更长期保留；请求、被拒与连接测试保留 ${timeline.retentionDays} 天。`}</span>
      <a className="text-link" href={adminHref("timeline", { subject, window: "30d" })} data-dashboard-link="">更早的记录<Icon name="arrow" /></a>
    </div>
  </section>;
}

function Crumb({ label }: { readonly label: string }) {
  return <ObjectCrumb root={{ label: "上游连接", href: listHref() }} trail={[{ label }]} closes />;
}

/** One connection: its state, facts and actions above tabs that each hold one task region. */
function ConnectionPage({ model, connection, now }: { readonly model: CredentialsPageModel; readonly connection: Connection; readonly now: Date }) {
  const facts = model.connection;
  const returnHref = model.canonicalUrl;
  const projection = connection.projection;
  const authorizing = projection.state === "authorizing";
  const chatgpt = !authorizing && connection.capability_source === "chatgpt";
  const present = { usage: chatgpt && model.dailyUsage !== undefined, limits: chatgpt && model.snapshot !== null } as const;
  const tabs = ([["impact", "影响范围"], ["usage", "每日用量"], ["limits", "上游用量与限制"], ["facts", "连接信息"], ["timeline", "时间线"]] as const)
    .filter(([id]) => id !== "usage" && id !== "limits" || present[id])
    .map(([id, label]) => ({ id, label, href: credentialHref(connection.capability_source, connection.id, id) }));
  // A tab this connection does not have now (daily usage or limits while authorizing) opens its default tab.
  const section: PageSection<"credentials"> = tabs.some(tab => tab.id === model.section) ? model.section : "impact";
  return <div className="connection-page object-page" id={SECTION.credentialDetail} tabIndex={-1}
    data-credential-detail={connection.key} data-credential-key={connection.key} data-capability-source={connection.capability_source}
    data-credential-id={connection.id} data-credential-retrieve="oauth" data-mgmt-state={projection.state} data-oauth-pending={authorizing ? "true" : undefined}>
    <Crumb label={presentText(connection.label)} />
    <ConnectionHead model={model} connection={connection} facts={facts} now={now} />
    {facts ? <PageTabs label="连接" current={section} tabs={tabs}>
      {section === "impact" ? <div className="page-grid">
        <div className="page-stack span-4 connection-side"><Impact model={model} connection={connection} facts={facts} /></div>
        <div className="page-stack span-8 connection-main"><BoundKeys model={model} /></div>
      </div> : null}
      {section === "usage" && model.dailyUsage !== undefined ? <CredentialDailyUsage credentialId={connection.id} {...model.dailyUsage} returnHref={returnHref} /> : null}
      {section === "limits" && model.snapshot ? <AccountDossier credentialId={connection.id} snapshot={model.snapshot} /> : null}
      {section === "facts" ? <Facts connection={connection} facts={facts} now={now} /> : null}
      {section === "timeline" && facts.timeline ? <Timeline connection={connection} timeline={facts.timeline} /> : null}
    </PageTabs> : null}
  </div>;
}

export function CredentialsPage({ model }: { readonly model: CredentialsPageModel }) {
  const now = new Date(model.nowMs);
  const search = new URL(model.canonicalUrl, "https://dashboard.invalid").searchParams;
  const selected = model.credentials.find(credential => credential.key === model.selectedCredentialKey);
  let content: ReactNode;
  if (search.get("task") === "add-credential") content = <div className="connection-page object-page" id={SECTION.credentialDetail} tabIndex={-1}>
    <Crumb label="添加上游连接" />
    <section className="sheet connection-create" aria-labelledby="add-title"><div className="sheet-head"><h2 id="add-title">添加上游连接</h2></div><div className="sheet-pad"><AddAccountIsland control={{}} /></div></section>
  </div>;
  else if (model.selectedCredentialKey !== null && !selected) content = <div className="connection-page object-page" id={SECTION.credentialDetail} tabIndex={-1}>
    <Crumb label="没有这个连接" />
    <section className="sheet" data-credential-missing="" aria-labelledby="missing-title"><div className="sheet-head"><h2 id="missing-title">没有这个连接</h2></div><p className="sheet-pad">这个连接已经不存在，或者它不是共享连接。<a href={listHref()} data-dashboard-link="">返回上游连接</a></p></section>
  </div>;
  else content = selected ? <ConnectionPage model={model} connection={selected} now={now} /> : <ConnectionList model={model} now={now} />;
  return <div className="connections" data-view-role="credentials" data-credential-admin="true" data-auth-management="lifecycle"><GlyphTemplate />{content}</div>;
}

