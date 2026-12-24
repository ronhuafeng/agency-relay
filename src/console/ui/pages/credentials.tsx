import { Fragment, type ReactNode } from "react";
import { ObjectCrumb, ObjectHead } from "../object-head";
import type { ConsoleCredentialsModel } from "../../dashboard-data";
import type { AuthManagementAction, AuthManagementProjection, StatusTone } from "../../auth-management";
import { actionButtonLabel, operatorHintForState, statusToneForState } from "../../auth-management";
import { attentionCopy, connectionTestWord, PROBE_OUTCOME } from "../../attention-copy";
import { PRODUCT_ACCESS, productAccessLabels, type ProductAccessId } from "../../client-setup";
import { connectionServices, type ConnectionDetailFacts, type ConnectionSummary, type ConnectionTestFact } from "../../connections-data";
import { formatNumber, formatOperatorInstant, formatRecentInstant, personLabel, presentText } from "../../format";
import { TIMELINE_WINDOW_LABEL } from "../../timeline-location";
import { keyStateWord } from "../../key-label";
import { keyLifecycle } from "../../../auth/key-state";
import type { RetirementPreview } from "../../../auth/credential-defaults";
import { CAPABILITY_SOURCES, capabilitySourceLabel, surfaceSource, type CapabilitySource } from "../../../auth/credential-policy";
import { AccountDossier } from "../account-dossier";
import { CredentialDailyUsage, DailyLimitReached, UPSTREAM_USAGE_PAUSED } from "../credential-daily-usage";
import { TaskEditorIsland } from "../islands";
import { Button } from "../components/button";
import { Label } from "../components/label";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { Switch } from "../components/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table";
import { ConfirmationFallback, Field, ReturnField, confirmationAttributes, type Confirmation } from "../fields";
import { Icon } from "../icon";
import { InventoryPages } from "../inventory";
import { StateWord, EXCEPTION_GLYPH, type Tone } from "../state-word";
import { accountHref, adminHref, credentialDashboardUrl, credentialHref, inventoryUrl } from "../href";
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
  return <template data-state-glyphs="">{Object.entries(EXCEPTION_GLYPH).map(([tone, glyph]) => <span key={tone} data-glyph={tone}><Icon name={glyph} /></span>)}</template>;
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

function TestResult({ id, test, now }: { readonly id?: string; readonly test: ConnectionTestFact | null; readonly now: Date }) {
  if (!test) return <span id={id} className="two-line"><StateWord tone="no" label="尚未测试" /></span>;
  const word = connectionTestWord(test);
  const reason = test.outcome !== "success" && test.outcome !== "running" && word.label !== "需要条件" ? PROBE_OUTCOME[test.outcome] ?? test.outcome : null;
  return <span id={id} className="two-line" data-connection-test-outcome={test.outcome} data-connection-test-current={test.current ? "true" : "false"}>
    <StateWord {...word} />
    <span className="caption">{formatRecentInstant(test.at, now)}{reason ? ` · ${reason}` : ""}</span>
  </span>;
}

/* ---------- The list ---------- */

function ConnectionRows({ model, now }: { readonly model: CredentialsPageModel; readonly now: Date }) {
  const facts = model.connections?.connections;
  return <Table className="stacked-table connection-table" scrollLabel="共享连接，可横向滚动">
    <TableHeader><TableRow>{["连接", "状态", "服务", "绑定", "最近成功请求", "连接测试"].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{model.credentials.map(connection => {
      const summary = facts?.[connection.id];
      const caption = stateCaption(connection, summary, now);
      return <TableRow key={connection.key} data-credential-key={connection.key}>
        <TableCell><span className="two-line">
          <a href={credentialDashboardUrl(model.canonicalUrl, connection.key)} data-dashboard-link="" data-task-link="" data-row-link="narrow">{presentText(connection.label)}</a>
          <span className="caption">{kindLabel(connection.capability_source)}{disambiguation(connection, model.credentials)}</span>
        </span></TableCell>
        <TableCell data-label="状态"><span className="two-line"><ConnectionState projection={connection.projection} /><PausedMark connection={connection} />{model.connections?.dailyLimitReached.includes(connection.id) ? <DailyLimitReached /> : null}{caption ? <span className="caption">{caption}</span> : null}</span></TableCell>
        <TableCell data-label="服务">{servicesLabel(connection.capability_source)}</TableCell>
        <TableCell data-label="绑定">{summary ? <span className="two-line"><span>{formatNumber(summary.keys)} 把密钥</span><span className="caption">{formatNumber(summary.users)} 个账号</span></span> : <span className="caption">暂时无法读取</span>}</TableCell>
        <TableCell data-label="最近成功请求">{summary ? summary.lastOk ? formatRecentInstant(summary.lastOk, now) : <span className="caption">30 天内没有</span> : <span className="caption">暂时无法读取</span>}</TableCell>
        <TableCell data-label="连接测试">{summary ? <TestResult test={summary.test} now={now} /> : <span className="caption">暂时无法读取</span>}</TableCell>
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
      const warning: Confirmation = { primary: `更改 ${name} 的新密钥默认连接？${surface === "xai" ? "新密钥需获准使用所选连接。" : ""}`, details: `现有密钥保持原绑定，更换的密钥复制原绑定。${surface === "xai" ? "请在「成员与服务」查看账号是否已获准使用新连接。" : ""}` };
      const state = !current ? { tone: "bad" as const, label: row?.credential_id ? "当前连接无法读取" : "未设置" }
        : unserved.has(PRODUCT_ACCESS[surface].id) ? { tone: "bad" as const, label: current.projection.admissionState === "paused" ? "已暂停接收请求" : current.projection.statusLabel }
        : { tone: TONE[statusToneForState(current.projection.state)], label: current.projection.statusLabel };
      return <li key={surface} data-default-surface={surface === "codex" ? "chatgpt" : surface}>
        <strong>{name}</strong>
        {current ? <a href={credentialDashboardUrl(model.canonicalUrl, current.key)} data-dashboard-link="">{presentText(current.label)}{disambiguation(current, options)}</a> : <span className="caption">没有默认连接</span>}
        <StateWord {...state} />
        <TaskEditorIsland control={{
          id: `default-${surface}`, label: "更改", accessibleLabel: `更改 ${name} 的新密钥默认连接`, submitLabel: `保存 ${name} 默认连接`,
          action: `/admin/ui/credential-defaults/${surface}`, dataAction: "credential-default", fields: [], hidden: { return: model.canonicalUrl, confirm: "1" },
          confirmation: warning.primary, confirmationDetails: warning.details, confirmCredential: true,
          blocked: options.some(credential => credential.defaultEligible) ? undefined : options.some(credential => !["retiring", "revoked"].includes(credential.projection.state)) ? "现有连接都不可用，请先恢复其中一条。" : "请先添加一个兼容的上游连接。",
          select: { id: `default-${surface}-credential`, name: "credential_id", label: `${name} 新密钥的默认连接`, required: true, value: current?.id ?? "", options: [
            ...(current ? [] : [{ value: "", label: row?.credential_id ? "当前连接无法读取" : "未设置 · 请选择连接", disabled: true }]),
            ...options.map(credential => ({ value: credential.id, disabled: !credential.defaultEligible, state: credential.projection.admissionState ?? undefined,
              label: `${presentText(credential.label)} · ${credential.projection.statusLabel}${credential.projection.admissionState === "paused" ? " · 已暂停" : ""}${disambiguation(credential, options)}` }))
          ] }
        }} />
      </li>;
    })}
  </ul>;
}

function ConnectionList({ model, now }: { readonly model: CredentialsPageModel; readonly now: Date }) {
  return <>
    <div className="page-grid">
      <section className="sheet span-12" id={SECTION.credentialsList} tabIndex={-1} aria-labelledby="connections-title">
        <div className="sheet-head"><h2 id="connections-title">共享连接</h2>
          <Button asChild variant={model.credentials.length ? "outline" : "default"}><a href={inventoryUrl(model.canonicalUrl, { task: "add-credential" })} data-dashboard-link="" data-task-link=""><Icon name="plus" />添加上游连接</a></Button></div>
        {model.connections === null && model.credentials.length ? <p className="sheet-pad" role="alert" data-read-state="unavailable">绑定、请求和连接测试暂时无法读取。<a href={model.canonicalUrl} data-dashboard-link="">重新读取</a></p> : null}
        {model.credentials.length ? <ConnectionRows model={model} now={now} /> : <p className="sheet-pad" data-empty="none">还没有上游连接。添加一条连接后，新密钥才能使用对应的服务。</p>}
      </section>
      <section className="sheet span-12" id={SECTION.issuanceDefaults} tabIndex={-1} aria-labelledby="defaults-title">
        <div className="sheet-head"><h2 id="defaults-title">新密钥的默认连接</h2><span className="caption">只影响之后创建的密钥；已有密钥保持原来的绑定</span></div>
        <DefaultRows model={model} />
        <p className="connection-note"><Icon name="attention" /><span>xAI API 的请求由团队内所有获授权的账号共用同一个上游身份，账号之间不隔离。授予 xAI 连接权限前请确认这一点。</span></p>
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
  if (retirement === null) return { reason: "impact-unread", message: "影响暂时无法读取" };
  if (retirement.live_keys.length > 0) return { reason: "live-keys", message: "先迁移或撤销全部密钥" };
  if (retirement.default_surfaces.length > 0) return { reason: "default-connections", message: "先更改默认连接" };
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
      const confirm = connection.projection.reauthReplacesActive ? `重新连接 ${provider} · ${connection.label}？这会替换保存的授权，密钥绑定不变。` : undefined;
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
  return <div className="connection-authorizing" data-authorizing="true" data-oauth-session={projection.sessionId}>
    <p role="status">请在浏览器中完成登录，然后粘贴回调地址并保存。切换页面或取消后需重新发起授权，回调地址不会保留。</p>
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

/** Whether a ChatGPT connection accepts new requests: one switch, its impact in the confirmation. */
function Admission({ connection, retirement, returnHref, canonicalUrl }: { readonly connection: Connection; readonly retirement: RetirementPreview | null; readonly returnHref: string; readonly canonicalUrl: string }) {
  if (connection.capability_source !== "chatgpt" || connection.projection.admissionState === null) return null;
  const paused = connection.projection.admissionState === "paused";
  const blocked = !retirement ? "影响暂时无法读取"
    : ["revoked", "absent"].includes(connection.projection.state) ? (paused ? "已暂停，重新连接不会解除" : "连接后可更改")
    : retirement.status === "retiring" ? "退役中，不能更改" : null;
  const count = retirement ? new Set(retirement.live_keys.map(key => key.id)).size : null;
  const impact = retirement ? `${count} 个未撤销密钥、${retirement.live_keys.length} 项绑定使用此连接。${retirement.default_surfaces.length ? paused ? "默认连接保留。" : "默认连接保留，但暂停期间新密钥不能使用它。" : ""}` : "";
  const confirmation: Confirmation = {
    primary: `${paused ? "恢复" : "暂停"}接收 ChatGPT · ${connection.label}（${connection.id}）的请求？${paused ? "" : "后续上游请求将被拒绝。"}`,
    details: `${impact}${paused ? "只解除这个暂停，连接、授权和额度检查仍然生效。" : "不会自动切换到其他连接。已接受的请求和外部任务继续。"}`
  };
  const controlId = `credential-admission-${encodeURIComponent(connection.id)}`;
  return <div data-connection-fact="admission">
    <dt><Label htmlFor={controlId}>接收新请求</Label></dt>
    <dd><form className="connection-admission" method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/${paused ? "resume" : "pause"}`} data-action={`chatgpt-${paused ? "resume" : "pause"}`} data-credential-admission-form="" data-admission-state={connection.projection.admissionState} {...(retirement ? { "data-impact-keys": count ?? 0, "data-impact-bindings": retirement.live_keys.length, "data-impact-defaults": retirement.default_surfaces.length } : {})} {...confirmationAttributes(confirmation)}>
      <ReturnField href={returnHref} />
      <input type="hidden" name="confirm" value="1" />
      <Switch id={controlId} type="submit" checked={!paused} disabled={blocked !== null} aria-label={`ChatGPT · ${connection.label}：允许新请求`} data-confirm-label={paused ? "恢复接收请求" : "暂停接收请求"} />
      <span>{blocked ?? (paused ? "已暂停" : "接收中")}</span>
      {blocked ? null : <ConfirmationFallback message={confirmation.primary} details={confirmation.details} />}
      <span className="caption" data-credential-admission-changed="" hidden>是否接收请求已变化，请先查看当前状态。</span>
      <a className="text-link" data-credential-admission-read="" data-dashboard-link="" data-task-link="" href={canonicalUrl} hidden>查看当前状态</a>
    </form></dd>
  </div>;
}

/** Today's daily usage limit; its rules are on the 每日用量 tab. */
function DailyLimit({ usage, href }: { readonly usage: NonNullable<CredentialsPageModel["dailyUsage"]>; readonly href: string }) {
  const limit = usage.settings?.limit;
  const used = usage.settings?.usedPercent;
  const state = !usage.settings ? "暂时无法读取" : !limit ? "未启用" : `${limit.percent}%${used === null || used === undefined ? "" : ` · 已用 ${used}%`}`;
  return <div data-connection-fact="daily-limit">
    <dt>每日上限</dt>
    <dd><span>{state}</span>{usage.settings?.reached ? <DailyLimitReached /> : null}<a href={href} data-dashboard-link="">设置</a></dd>
  </div>;
}

function ConnectionTest({ connection, facts, now }: { readonly connection: Connection; readonly facts: ConnectionDetailFacts; readonly now: Date }) {
  const test = facts.summary.test;
  const target = facts.testTarget;
  if (!target && !test) return null;
  const note = !target ? null
    : facts.testBlocked ? facts.testBlocked
    : connection.capability_source === "chatgpt" && target.egress === "direct" ? "直连测试可能被上游记为异常登录" : null;
  return <div data-connection-test-row="">
    <dt>连接测试</dt>
    <dd className="connection-test">
      <TestResult id="connection-test-result" test={test} now={now} />
      {target && !facts.testBlocked ? <Button type="button" variant="outline" hidden id="connection-test" aria-describedby="connection-test-result" data-connection-test="" data-connection={connection.id} data-capability-source={connection.capability_source}>测试<span className="sr-only">连接</span></Button> : null}
      {note ? <span className="caption connection-test-note">{note}</span> : null}
      <span className="caption connection-test-note" role="status" data-connection-test-status="" hidden />
    </dd>
  </div>;
}

/** The head's facts: whether it serves now and what identifies it, in one grid. A kind's missing facts are absent. */
function HeadFacts({ model, connection, facts, now }: { readonly model: CredentialsPageModel; readonly connection: Connection; readonly facts: ConnectionDetailFacts | null; readonly now: Date }) {
  const projection = connection.projection;
  return <dl className="connection-facts" data-connection-facts="">
    <Admission connection={connection} retirement={model.retirement} returnHref={model.canonicalUrl} canonicalUrl={credentialDashboardUrl(model.canonicalUrl, connection.key)} />
    {connection.capability_source === "chatgpt" && model.dailyUsage !== undefined ? <DailyLimit usage={model.dailyUsage} href={credentialHref(connection.capability_source, connection.id, "usage")} /> : null}
    {facts ? <ConnectionTest connection={connection} facts={facts} now={now} /> : null}
    <div data-credential-expiry="" hidden={!projection.expiresAt}><dt>{projection.state === "expired" ? "已过期" : "到期"}</dt><dd>{projection.expiresAt ? formatOperatorInstant(projection.expiresAt) : ""}</dd></div>
    {projection.email ? <div data-connection-fact="upstream-account"><dt>上游账号</dt><dd>{presentText(projection.email)}</dd></div> : null}
    <div data-credential-last-refresh="" hidden={!projection.lastRefreshAt}><dt>上次刷新</dt><dd>{projection.lastRefreshAt ? formatOperatorInstant(projection.lastRefreshAt) : ""}</dd></div>
    {facts ? <div data-connection-fact="last-ok"><dt>上次成功请求</dt><dd>{facts.summary.lastOk ? formatRecentInstant(facts.summary.lastOk, now) : "30 天内没有"}</dd></div> : null}
    <div data-connection-fact="id"><dt>标识</dt><dd data-runtime-snippet=""><code className="technical">{presentText(connection.id)}</code><Button type="button" variant="ghost" size="icon" data-runtime-copy="" aria-label="复制标识" hidden><Icon name="copy" /></Button><span role="status" className="caption" /></dd></div>
  </dl>;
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
  const all = [...projection.primaryActions, ...projection.secondaryActions];
  // Disconnect ends the connection's impact, so it waits with the keys it would strand; the hook still names every action.
  const actions = all.filter(action => action !== "logout");
  return <ObjectHead className="connection-head" titleId="connection-title" name={presentText(connection.label)}
    state={<span className="connection-status"><ConnectionState projection={projection} /><PausedMark connection={connection} /></span>}
    meta={`${capabilitySourceLabel(connection.capability_source)} · 共享`}
    actions={authorizing ? null : <div className="connection-actions" id={SECTION.connectionManagement} role="group" aria-label="维护连接" data-mgmt-actions={all.join(" ")}>
      {actions.map(action => <MaintenanceAction key={action} action={action} connection={connection} routes={routes} returnHref={returnHref} primary={projection.primaryActions.includes(action)} />)}
    </div>}>
    {copy?.detail ? <p className="connection-reason" data-tone={tone === "bad" || tone === "warn" ? tone : undefined}>{copy.detail}</p> : null}
    <p className="connection-hint" data-operator-hint="true" data-credential-hint="" role="status" hidden={!hint}>{hint}</p>
    <a className="text-link" data-credential-read-current="" data-dashboard-link="" data-task-link="" href={cancelUrl} hidden>查看当前连接</a>
    {authorizing ? <AuthorizingStrip connection={connection} routes={routes} cancelUrl={cancelUrl} returnHref={returnHref} /> : <HeadFacts model={model} connection={connection} facts={facts} now={now} />}
    {connection.capability_source === "grok" ? <p className="connection-note"><Icon name="attention" /><span>这条连接同时用于 xAI API。xAI API 的请求由团队内所有获授权的账号共用同一个上游身份，账号之间不隔离。</span></p> : null}
  </ObjectHead>;
}

function Migration({ connection, retirement, returnHref }: { readonly connection: Connection; readonly retirement: RetirementPreview; readonly returnHref: string }) {
  const keys = [...retirement.live_keys.reduce((map, binding) => {
    const key = map.get(binding.id);
    if (key) key.grants.push(binding.surface_grant);
    else map.set(binding.id, { ...binding, account: personLabel(binding), grants: [binding.surface_grant] });
    return map;
  }, new Map<string, RetirementPreview["live_keys"][number] & { account: string; grants: string[] }>()).values()];
  if (!retirement.compatible_replacements.length) return <span className="caption">没有可替代的连接，要迁移先添加一条</span>;
  const warning: Confirmation = { primary: `迁移「${connection.label}」的所选项目？旧连接将进入退役阶段。`, details: "所选绑定和默认连接之后改用替代连接。旧连接不能再用于新绑定，未选的项目保持不变。服务商持有的文件、响应、任务和历史不会迁移。完成后还需单独断开旧连接。" };
  return <details className="connection-migration">
    <Button asChild variant="outline"><summary data-credential-migration-heading="">迁移到其他连接</summary></Button>
    <form method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/migrate`} data-action="credential-migrate" data-approval-heading="本次迁移" {...confirmationAttributes(warning)} data-confirm-credential="">
      <ReturnField href={returnHref} /><input type="hidden" name="confirm" value="1" />
      <Label htmlFor="retirement-replacement">替代连接</Label>
      <NativeSelect id="retirement-replacement" name="replacement_credential_id" defaultValue="" required>
        <NativeSelectOption value="" disabled>请选择兼容连接</NativeSelectOption>
        {retirement.compatible_replacements.map(replacement => <NativeSelectOption key={replacement.id} value={replacement.id}>{presentText(replacement.label)}{disambiguation(replacement, retirement.compatible_replacements)}</NativeSelectOption>)}
      </NativeSelect>
      {keys.length + retirement.default_surfaces.length > 1 ? <Label className="connection-choice" data-migration-all="" hidden><input type="checkbox" />全选</Label> : null}
      {keys.length ? <fieldset>
        <legend>要迁移的密钥绑定</legend>
        {keys.map(key => <Label key={key.id} className="connection-choice">
          <input type="checkbox" name="key_ids" value={key.id} data-migration-choice={`密钥 ${presentText(key.name)}（${presentText(key.account)}）· ${key.key_prefix} · ${productAccessLabels(key.grants).join("、")}`} />
          <span className="two-line"><span>{presentText(key.name)} · {presentText(key.account)}</span><span className="caption"><code className="technical">{presentText(key.key_prefix)}</code> · {productAccessLabels(key.grants).join("、")}</span></span>
        </Label>)}
      </fieldset> : null}
      {retirement.default_surfaces.length ? <fieldset><legend>新密钥的默认连接</legend>{retirement.default_surfaces.map(surface => <Label key={surface} className="connection-choice"><input type="checkbox" name="default_surfaces" data-migration-choice={`新密钥默认连接 · ${productAccessLabels([surface])[0]}`} value={surfaceOf(surface)} /><span>{productAccessLabels([surface])[0]}</span></Label>)}</fieldset> : null}
      {retirement.shared_provider_authority ? <p className="caption">迁移 xAI 密钥前，请在「成员与服务」为每个密钥的账号授予替代连接的权限；现有团队资源保留在原连接。</p> : null}
      <ConfirmationFallback message={warning.primary} details={"请核对上面已勾选的密钥和默认连接。" + warning.details} />
      <div><Button type="submit">迁移所选项目</Button></div>
    </form>
  </details>;
}

/** Whom the connection affects, in one strip: live keys, their accounts, the defaults it holds and what it serves. */
function ImpactStats({ model, connection, facts }: { readonly model: CredentialsPageModel; readonly connection: Connection; readonly facts: ConnectionDetailFacts }) {
  const retirement = model.retirement;
  const defaults = retirement?.default_surfaces ?? [];
  const operations = facts.operations.reduce((total, entry) => total + entry.count, 0);
  return <section className="sheet connection-stats" aria-label="影响" data-retirement={retirement ? "true" : "unavailable"}>
    <div data-impact="keys"><strong>{formatNumber(facts.summary.keys)}</strong><span className="caption">把有效密钥</span></div>
    <div data-impact="accounts"><strong>{formatNumber(facts.summary.users)}</strong><span className="caption">个账号 · {formatNumber(facts.accounts.members)} 成员 · {formatNumber(facts.accounts.services)} 服务账号</span></div>
    <div data-impact="defaults"><strong>{retirement === null ? "—" : defaults.length ? productAccessLabels(defaults).join("、") : "无"}</strong>
      <span className="caption">{retirement === null ? "默认连接暂时无法读取" : "新密钥的默认连接"} · <a href={listHref(SECTION.issuanceDefaults)} data-dashboard-link="">更改</a></span></div>
    <div data-impact="operations"><strong><a href={adminHref("catalog", { credential: connection.key })} data-dashboard-link="">{formatNumber(operations)}</a></strong>
      <span className="caption">个操作使用此类连接{facts.operations.length > 1 ? ` · ${facts.operations.map(entry => `${PRODUCT_ACCESS[entry.service].label} ${formatNumber(entry.count)}`).join(" · ")}` : ""}</span></div>
    {facts.xaiAccounts ? <div className="connection-xai" data-impact="xai"><strong>{formatNumber(facts.xaiAccounts.length)}</strong>
      <span className="caption">个账号有 xAI 权限{facts.xaiAccounts.length ? <>：{facts.xaiAccounts.map((account, index) => <Fragment key={account.id}>{index ? "、" : ""}<a href={accountHref(account.id, "access")} data-dashboard-link="">{presentText(account.label)}</a></Fragment>)}</> : null}</span></div> : null}
  </section>;
}

/** The keys bound to the connection, with the two tasks that end their binding here: migration, then disconnect. */
function BoundKeys({ model, connection }: { readonly model: CredentialsPageModel; readonly connection: Connection }) {
  const linked = model.linkedKeys;
  const retirement = model.retirement;
  const returnHref = model.canonicalUrl;
  const projection = connection.projection;
  const defaults = retirement?.default_surfaces ?? [];
  const migrating = retirement !== null && retirement.status !== "revoked" && (retirement.live_keys.length > 0 || defaults.length > 0);
  const disconnectable = [...projection.primaryActions, ...projection.secondaryActions].includes("logout");
  const block = disconnectBlock(retirement);
  const routes = credentialRoutes(connection);
  const unauthorized = projection.state === "absent";
  const confirm = `断开 ${capabilitySourceLabel(connection.capability_source)} · ${connection.label}？${unauthorized ? "它从未完成授权，也没有服务过密钥。断开后不再列入「待处理」，仍可重新连接。" : "断开后清除保存的凭据，不能再用于新绑定。"}`;
  const cleanupWarning: Confirmation = { primary: `重试清理 ${connection.label} 的旧凭据？`, details: "此操作不会恢复连接或更改密钥绑定。" };
  const now = new Date(model.nowMs);
  const paged = linked !== null && (linked.page.page > 1 || linked.page.hasNext);
  const liveKeys = retirement ? new Set(retirement.live_keys.map(key => key.id)).size : 0;
  return <section className="sheet connection-keys" id={SECTION.credentialKeys} tabIndex={-1} aria-labelledby="bound-keys-title" data-linked-keys={linked?.total}>
    <div className="connection-keys-head">
      <h2 id="bound-keys-title">绑定的密钥</h2>
      {migrating && retirement ? <Migration connection={connection} retirement={retirement} returnHref={returnHref} /> : null}
      {disconnectable ? <div className="connection-keys-actions">
        <form className="inline-form" method="post" action={routes.logout} data-action={routes.logoutAction} data-confirmation={confirm}>
          <ReturnField href={returnHref} />
          {block ? null : <ConfirmationFallback message={confirm} />}
          <input type="hidden" name="confirm" value="1" />
          {unauthorized ? <input type="hidden" name="never_authorized" value="1" /> : null}
          <Button type="submit" variant="danger" disabled={block !== null} title={block?.message} data-disconnect-block={block?.reason}>{actionButtonLabel("logout")}</Button>
        </form>
        {block ? <span className="caption" {...(migrating ? { "data-retirement-block": "true", "data-live-keys": liveKeys, "data-default-connections": defaults.length } : {})}>{block.message}</span> : null}
      </div> : null}
    </div>
    {retirement === null ? <p className="sheet-pad" data-read-state="unavailable">迁移与断开的影响暂时无法读取。<a href={model.canonicalUrl} data-dashboard-link="">重新读取</a></p> : null}
    {retirement?.status === "retiring" ? <p className="sheet-pad" role="status">已停止接受新绑定。{retirement.live_keys.length ? "保留的旧绑定可继续使用原连接，直到迁移、撤销或断开。" : null}</p> : null}
    {retirement?.status === "revoked" && retirement.token_cleanup === "cleared" ? <p className="sheet-pad" role="status" data-token-cleanup="cleared">连接已断开，旧凭据已清理。</p> : null}
    {retirement?.status === "revoked" && retirement.token_cleanup !== "cleared" ? <form className="board-form connection-cleanup" method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/cleanup`} data-action="credential-cleanup" {...confirmationAttributes(cleanupWarning)}>
      <ReturnField href={returnHref} /><input type="hidden" name="confirm" value="1" />
      <p>{retirement.token_cleanup === "failed" ? "连接已断开，旧凭据清理待处理。重试仅清理旧凭据。" : "连接已断开。当时未记录清理结果，可重新确认旧凭据清理。"}</p>
      <ConfirmationFallback message={cleanupWarning.primary} details={cleanupWarning.details} />
      <div><Button type="submit" variant="outline">重试清理</Button></div>
    </form> : null}
    {linked === null ? null : linked.page.rows.length === 0 ? <p className="sheet-pad caption" data-empty={linked.total ? "page" : "none"}>{linked.total ? "这一页没有密钥。" : "没有密钥使用这个连接。"}</p>
      : <Table className="stacked-table connection-key-table" aria-label="绑定的密钥" scrollLabel="绑定的密钥，可横向滚动">
        <TableHeader><TableRow>{["密钥", "账号", "服务", "最近使用", "状态"].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{linked.page.rows.map(key => {
          const word = keyStateWord(keyLifecycle(key, key.user_status, model.nowMs), key.expires_at, model.nowMs);
          return <TableRow key={key.id} data-linked-key={key.id}>
            <TableCell><span className="two-line"><a href={adminHref("people", { person: key.user_id, key: key.id })} data-dashboard-link="" data-task-link="" data-row-link="narrow">{presentText(key.name)}</a><span className="caption"><code className="technical">{presentText(key.key_prefix)}</code></span></span></TableCell>
            <TableCell data-label="账号">{presentText(personLabel({ account_kind: key.user_account_kind, email: key.user_email, display_name: key.user_display_name }))}{key.user_account_kind === "service" ? <span className="caption"> 服务账号</span> : null}</TableCell>
            <TableCell data-label="服务">{presentText(productAccessLabels(key.bound_grants).join(" · "))}</TableCell>
            <TableCell data-label="最近使用">{key.last_used_at ? formatRecentInstant(key.last_used_at, now) : <span className="caption">未使用</span>}</TableCell>
            <TableCell data-label="状态"><span className="caption" data-key-state={word.hook}>{word.label}</span></TableCell>
          </TableRow>;
        })}</TableBody>
      </Table>}
    {linked && paged ? <div className="sheet-foot"><span className="caption">共 {formatNumber(linked.total)} 把</span><InventoryPages base={model.canonicalUrl} page={linked.page.page} hasNext={linked.page.hasNext} field="page" label="绑定的密钥" anchor={SECTION.credentialKeys} /></div> : null}
  </section>;
}

const dayOf = (iso: string, now: Date) => {
  const day = iso.slice(0, 10), today = now.toISOString().slice(0, 10);
  return day === today ? "今天" : day.slice(0, 4) === today.slice(0, 4) ? day.slice(5) : day;
};

/** The latest records, one row each: a day's requests as one row with its share of the busiest day, every change and test as its own. */
function Timeline({ connection, timeline, now }: { readonly connection: Connection; readonly timeline: NonNullable<ConnectionDetailFacts["timeline"]>; readonly now: Date }) {
  const subject = `credential:${connection.id}`;
  const rows = timeline.days.flatMap(day => day.rows.map((row, index) => ({ row, day: dayOf(row.at, now), first: index === 0 })));
  const busiest = Math.max(1, ...rows.map(({ row }) => row.requests?.total ?? 0));
  const services = connectionServices(connection.capability_source).length;
  return <section className="sheet connection-timeline" aria-labelledby="timeline-title">
    <div className="sheet-head"><h2 id="timeline-title">{timeline.window === "all" ? TIMELINE_WINDOW_LABEL.all : `近 ${TIMELINE_WINDOW_LABEL[timeline.window]}`}</h2><a className="text-link" href={adminHref("timeline", { subject })} data-dashboard-link="">完整时间线<Icon name="arrow" /></a></div>
    {rows.length === 0 ? <p className="timeline-empty" data-empty="none">最近 7 天没有这条连接的记录。</p> : <ol className="connection-records">
      {rows.map(({ row, day, first }) => <li key={row.key} data-record-kind={row.kind} data-action={row.action ?? undefined}>
        <span className="connection-record-day">{first ? day : <span className="sr-only">{day}</span>}</span>
        {row.requests ? <span className="connection-record-body">
          <span className="connection-record-count"><strong>{formatNumber(row.requests.total)}</strong> 次请求</span>
          <span className="connection-record-bar" aria-hidden="true"><span style={{ width: `${Math.max(2, Math.round(row.requests.total / busiest * 100))}%` }} /></span>
          {row.requests.failed > 0 ? <StateWord tone="warn" label={`${formatNumber(row.requests.failed)} 失败`} /> : null}
          <span className="caption">{row.time}{services > 1 && row.caption ? ` · ${row.caption}` : ""}</span>
        </span> : <span className="connection-record-body">
          <strong className="connection-record-title">{row.title}</strong>
          <span className="caption">{row.time}{row.caption ? ` · ${row.caption}` : ""}</span>
          {row.status && row.status.tone !== "ok" ? <StateWord {...row.status} /> : null}
        </span>}
        {row.link ? <a className="connection-record-link" href={row.link.href} data-dashboard-link="" aria-label={`${day} ${row.link.label}`}><Icon name="forward" /></a> : <span />}
      </li>)}
    </ol>}
  </section>;
}

function Crumb({ label }: { readonly label: string }) {
  return <ObjectCrumb root={{ label: "上游连接", href: listHref() }} trail={[{ label }]} closes />;
}

/** One connection: its state, facts and actions above tabs that each hold one task region. While it
 * is being authorized the page is that task alone, because any other page of it ends the sign-in. */
function ConnectionPage({ model, connection, now }: { readonly model: CredentialsPageModel; readonly connection: Connection; readonly now: Date }) {
  const facts = model.connection;
  const returnHref = model.canonicalUrl;
  const projection = connection.projection;
  const authorizing = projection.state === "authorizing";
  const chatgpt = connection.capability_source === "chatgpt";
  const tabs = ([["impact", "影响范围"], ["usage", "每日用量"], ["limits", "上游用量"], ["timeline", "时间线"]] as const)
    .filter(([id]) => id !== "usage" && id !== "limits" || chatgpt)
    .map(([id, label]) => ({ id, label, href: credentialHref(connection.capability_source, connection.id, id) }));
  // A tab this kind of connection does not have opens its default tab.
  const section: PageSection<"credentials"> = tabs.some(tab => tab.id === model.section) ? model.section : "impact";
  return <div className="connection-page object-page" id={SECTION.credentialDetail} tabIndex={-1}
    data-credential-detail={connection.key} data-credential-key={connection.key} data-capability-source={connection.capability_source}
    data-credential-id={connection.id} data-credential-retrieve="oauth" data-mgmt-state={projection.state} data-oauth-pending={authorizing ? "true" : undefined}>
    <Crumb label={presentText(connection.label)} />
    <ConnectionHead model={model} connection={connection} facts={facts} now={now} />
    {facts && !authorizing ? <PageTabs label="连接" current={section} tabs={tabs}>
      {section === "impact" ? <div className="page-stack">
        <ImpactStats model={model} connection={connection} facts={facts} />
        <BoundKeys model={model} connection={connection} />
      </div> : null}
      {section === "usage" && model.dailyUsage !== undefined ? <CredentialDailyUsage credentialId={connection.id} {...model.dailyUsage} paused={projection.admissionState === "paused"} returnHref={returnHref} /> : null}
      {section === "limits" ? model.snapshot ? <AccountDossier credentialId={connection.id} snapshot={model.snapshot} retryHref={returnHref} />
        : <section className="sheet" aria-label="上游用量"><p className="sheet-pad" data-read-state="paused">{UPSTREAM_USAGE_PAUSED}</p></section> : null}
      {section === "timeline" && facts.timeline ? <Timeline connection={connection} timeline={facts.timeline} now={now} /> : null}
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
    <section className="sheet" aria-labelledby="add-title"><div className="sheet-head"><h1 id="add-title">添加上游连接</h1></div>
      <form className="board-form sheet-pad connection-create" method="post" action="/admin/ui/credentials" data-action="credential-create" autoComplete="off" data-dashboard-draft="credential">
        <div className="radix-field"><Label htmlFor="connection-kind">连接类型</Label>
          <NativeSelect id="connection-kind" name="capability_source">{CAPABILITY_SOURCES.map(source => <NativeSelectOption key={source} value={source}>{capabilitySourceLabel(source)}</NativeSelectOption>)}</NativeSelect></div>
        <Field control={{ label: "名称", name: "label", required: true, maxLength: 64, pattern: ".*\\S.*", autoComplete: "off", placeholder: "团队或负责人" }} />
        <div><Button type="submit">添加上游连接</Button></div>
      </form></section>
  </div>;
  else if (model.selectedCredentialKey !== null && !selected) content = <div className="connection-page object-page" id={SECTION.credentialDetail} tabIndex={-1}>
    <Crumb label="没有这个连接" />
    <section className="sheet" data-credential-missing="" aria-labelledby="missing-title"><div className="sheet-head"><h2 id="missing-title">没有这个连接</h2></div><p className="sheet-pad">这个连接已经不存在，或者它不是共享连接。<a href={listHref()} data-dashboard-link="">返回上游连接</a></p></section>
  </div>;
  else content = selected ? <ConnectionPage model={model} connection={selected} now={now} /> : <ConnectionList model={model} now={now} />;
  return <div className="connections" data-view-role="credentials" data-credential-admin="true" data-auth-management="lifecycle"><GlyphTemplate />{content}</div>;
}

