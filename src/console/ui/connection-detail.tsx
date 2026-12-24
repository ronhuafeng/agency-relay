import { Fragment, type ReactNode } from "react";
import type { ConsoleCredentialsModel } from "../dashboard-data";
import type { PageSection } from "../admin-location";
import { actionButtonLabel, authorizationEvidence, operatorHintForState, statusToneForState, type AuthManagementAction, type AuthManagementProjection, type StatusTone } from "../auth-management";
import { PRODUCT_ACCESS, productAccessLabels } from "../client-setup";
import { connectionServices, type ConnectionDetailFacts } from "../connections-data";
import { byUrgency, connectionNote, DAILY_LIMIT_REACHED, kindLabel, requestEvidence, type ConnectionNote } from "../connection-copy";
import { formatNumber, formatRecentInstant, personLabel, presentText, spaceMixed } from "../format";
import { keyStateWord } from "../key-label";
import { keyLifecycle } from "../../auth/key-state";
import type { RetirementPreview } from "../../auth/credential-defaults";
import { capabilitySourceLabel } from "../../auth/credential-policy";
import { surfaceOf } from "../../plans/execution-plans";
import { SECTION } from "../sections";
import { AccountDossier } from "./account-dossier";
import { ActionMenu, ActionMenuItem } from "./components/action-menu";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { CredentialDailyUsage, UPSTREAM_USAGE_PAUSED } from "./credential-daily-usage";
import { DashLink, TaskLink } from "./chrome";
import { ConfirmationFallback, ReturnField, confirmationAttributes, type Confirmation } from "./fields";
import { accountHref, adminHref, credentialDashboardUrl, credentialHref, inventoryUrl } from "./href";
import { Icon } from "./icon";
import { InventoryPages } from "./inventory";
import { ObjectTimeline } from "./object-timeline";
import { Crumb } from "./crumb";
import { AccountName, PageHead } from "./page-parts";
import { PageTabs } from "./page-tabs";
import { EXCEPTION_GLYPH, StateWord, type Tone } from "./state-word";

/**
 * One connection: whether it serves and who is affected by touching it. The head holds its name,
 * its repair or its test, and 管理 with every other action; notes appear only for what differs from
 * serving. Every task posts to the same credential endpoints as before.
 */

export type Connection = ConsoleCredentialsModel["credentials"][number];
export const TONE: Record<StatusTone, Tone> = { ok: "ok", warn: "warn", bad: "bad", neutral: "no" };

/** Keeps identical labels apart, even if two ids share their suffix; empty for a label of its own. */
export function disambiguation(credential: { id: string; label: string }, credentials: readonly { id: string; label: string }[]): string {
  const others = credentials.filter(item => item.id !== credential.id && presentText(item.label) === presentText(credential.label));
  if (!others.length) return "";
  const suffix = credential.id.slice(-6);
  return others.some(other => other.id.endsWith(suffix)) ? credential.id : suffix;
}

/**
 * A connection's state word. The status push replaces the label and tone in place; the glyph for
 * a new tone comes from the page's glyph template.
 */
export function ConnectionState({ projection }: { readonly projection: AuthManagementProjection }) {
  return <StateWord tone={TONE[statusToneForState(projection.state)]} data-credential-tone="" label={<span data-credential-status="">{presentText(projection.statusLabel)}</span>} />;
}

export function GlyphTemplate() {
  return <template data-state-glyphs="">{Object.entries(EXCEPTION_GLYPH).map(([tone, glyph]) => <span key={tone} data-glyph={tone}><Icon name={glyph} /></span>)}</template>;
}

/* ---------- The head ---------- */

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

/** Whether anything can be moved away, and why it cannot be moved now. Null: nothing depends on it. */
function migration(connection: Connection, retirement: RetirementPreview | null, connections: readonly Connection[]): { readonly blocked: string | null } | null {
  if (retirement === null) return { blocked: "影响暂时无法读取" };
  if (retirement.status === "revoked" || !retirement.live_keys.length && !retirement.default_surfaces.length) return null;
  if (retirement.compatible_replacements.length) return { blocked: null };
  const others = connections.some(other => other !== connection && other.capability_source === connection.capability_source && !["retiring", "revoked"].includes(other.projection.state));
  return { blocked: others ? `其他 ${kindLabel(connection.capability_source)}现在都不可用，先恢复一条` : `没有其他 ${kindLabel(connection.capability_source)}，先添加一条` };
}

interface HeadContext {
  readonly connection: Connection;
  readonly routes: CredentialRoutes;
  /** The page without a task, where a result returns. */
  readonly base: string;
}

/** Starts an authorization: the first one, or a new one that replaces the stored one. */
function authorization({ connection, routes, base }: HeadContext, action: "connect" | "reauth", submit: ReactNode) {
  const confirm = action === "reauth" && connection.projection.reauthReplacesActive ? `重新连接 ${capabilitySourceLabel(connection.capability_source)} · ${connection.label}？这会替换保存的授权，密钥绑定不变。` : undefined;
  return <form method="post" action={routes.start} data-action={routes.startAction} data-confirmation={confirm}><ReturnField href={base} />{confirm ? <ConfirmationFallback message={confirm} /> : null}{submit}</form>;
}

/** Pauses or resumes new requests to a ChatGPT connection. The confirmation names what depends on it. */
function admission({ connection, base }: HeadContext, retirement: RetirementPreview | null, blocked: string | null, submit: ReactNode) {
  const paused = connection.projection.admissionState === "paused";
  const count = retirement ? new Set(retirement.live_keys.map(key => key.id)).size : null;
  const impact = retirement ? `${count} 个未撤销密钥、${retirement.live_keys.length} 项绑定使用此连接。${retirement.default_surfaces.length ? paused ? "默认连接保留。" : "默认连接保留，但暂停期间新密钥不能使用它。" : ""}` : "";
  const confirmation: Confirmation = {
    primary: `${paused ? "恢复" : "暂停"}接收 ChatGPT · ${connection.label}（${connection.id}）的请求？${paused ? "" : "后续上游请求将被拒绝。"}`,
    details: `${impact}${paused ? "只解除这个暂停，连接、授权和额度检查仍然生效。" : "不会自动切换到其他连接。已接受的请求和外部任务继续。"}`
  };
  return <form method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/${paused ? "resume" : "pause"}`} data-action={`chatgpt-${paused ? "resume" : "pause"}`} data-credential-admission-form="" data-admission-state={connection.projection.admissionState}
    {...(retirement ? { "data-impact-keys": count ?? 0, "data-impact-bindings": retirement.live_keys.length, "data-impact-defaults": retirement.default_surfaces.length } : {})} {...confirmationAttributes(confirmation)}>
    <ReturnField href={base} /><input type="hidden" name="confirm" value="1" />
    {blocked === null ? <ConfirmationFallback message={confirmation.primary} details={confirmation.details} /> : null}
    {submit}
  </form>;
}

/** Why the request admission of a ChatGPT connection cannot change now. */
function admissionBlock(connection: Connection, retirement: RetirementPreview | null): string | null {
  const paused = connection.projection.admissionState === "paused";
  if (!retirement) return "影响暂时无法读取";
  if (["revoked", "absent"].includes(connection.projection.state)) return paused ? "已暂停，重新连接不会解除" : "连接后可更改";
  return retirement.status === "retiring" ? "退役中，不能更改" : null;
}

const ADMISSION_LABEL = { paused: "恢复接收请求", enabled: "暂停接收请求" } as const;

function HeadActions({ context, model, facts, migrating }: { readonly context: HeadContext; readonly model: ConsoleCredentialsModel; readonly facts: ConnectionDetailFacts; readonly migrating: boolean }) {
  const { connection, routes, base } = context;
  const { projection, capability_source: source } = connection;
  const { retirement } = model;
  const offered: readonly AuthManagementAction[] = [...projection.primaryActions, ...projection.secondaryActions];
  // An expired authorization may still be refreshable, so its refresh comes first; signing in again stands beside it.
  const expired = projection.state === "expired";
  const refresh = (submit: ReactNode) => <form method="post" action={routes.refresh} data-action={routes.refreshAction} data-credential-refresh=""><input type="hidden" name="confirm" value="1" /><ReturnField href={base} />{submit}</form>;
  // Signing in joins it exactly when the connection does not serve without one of them.
  const signIn = offered.includes("connect") ? "connect" : offered.includes("reauth") && ["reauth_required", "expired"].includes(projection.state) ? "reauth" : null;
  const admissionState = projection.admissionState;
  const blockedAdmission = admissionBlock(connection, retirement);
  const resumes = admissionState === "paused" && blockedAdmission === null;
  const move = migration(connection, retirement, model.credentials);
  const block = disconnectBlock(retirement);
  const unauthorized = projection.state === "absent";
  const disconnect = `断开 ${capabilitySourceLabel(source)} · ${connection.label}？${unauthorized ? "它从未完成授权，也没有服务过密钥。断开后不再列入「待处理」，仍可重新连接。" : "断开后清除保存的凭据，不能再用于新绑定。"}`;
  const name = presentText(connection.label);
  const lead = migrating ? "outline" : "default";
  return <>
    {expired ? refresh(<Button type="submit" variant={lead}>{actionButtonLabel("refresh")}</Button>) : null}
    {signIn ? authorization(context, signIn, <Button type="submit" variant={expired ? "outline" : lead}>{actionButtonLabel(signIn)}</Button>) : null}
    {resumes ? admission(context, retirement, null, <Button type="submit" variant={signIn ? "outline" : lead}>{ADMISSION_LABEL.paused}</Button>) : null}
    {facts.testTarget && !facts.testBlocked ? <Button type="button" variant="outline" hidden id="connection-test" aria-describedby="connection-evidence" data-connection-test="" data-connection={connection.id} data-capability-source={source}>测试连接</Button> : null}
    <ActionMenu id="connection-actions" name={name}>
      {offered.includes("refresh") && !expired ? refresh(<ActionMenuItem icon="refresh">{actionButtonLabel("refresh")}</ActionMenuItem>) : null}
      {offered.includes("reauth") && !signIn ? authorization(context, "reauth", <ActionMenuItem icon="credentials">{actionButtonLabel("reauth")}</ActionMenuItem>) : null}
      {admissionState && !resumes ? admission(context, retirement, blockedAdmission, <ActionMenuItem icon="unavailable" blocked={blockedAdmission}>{ADMISSION_LABEL[admissionState]}</ActionMenuItem>) : null}
      <div className="connection-id" data-runtime-snippet="">
        <button type="button" data-slot="dropdown-menu-item" data-runtime-copy="" hidden><Icon name="copy" /><span>复制标识<small><code className="mono">{connection.id}</code></small></span></button>
        <p className="sub">标识 <span className="mono">{connection.id}</span></p>
        <span role="status" className="sub" />
      </div>
      {move ? <ActionMenuItem icon="arrow" href={inventoryUrl(base, { section: null, page: null, task: "migrate-credential" })} blocked={move.blocked}>迁移到其他连接</ActionMenuItem> : null}
      {offered.includes("logout") ? <form method="post" action={routes.logout} data-action={routes.logoutAction} data-confirmation={disconnect} data-disconnect-block={block?.reason}>
        <ReturnField href={base} />{block ? null : <ConfirmationFallback message={disconnect} />}<input type="hidden" name="confirm" value="1" />
        {unauthorized ? <input type="hidden" name="never_authorized" value="1" /> : null}
        <ActionMenuItem icon="revoke" danger={block === null} blocked={block?.message}>{actionButtonLabel("logout")}</ActionMenuItem>
      </form> : null}
    </ActionMenu>
  </>;
}

/** What stops or threatens the connection now, worst first; empty while it simply serves. */
function notes(connection: Connection, facts: ConnectionDetailFacts, model: ConsoleCredentialsModel, now: Date): Array<ConnectionNote & { readonly kind: string }> {
  const source = connection.capability_source;
  // A retiring connection still serves its keys, and members' personal connections serve Codex.
  const only = source !== "chatgpt" && !model.credentials.some(other => other !== connection && other.capability_source === source && other.projection.state !== "revoked");
  const conditions = facts.summary.conditions.map(item => ({ ...connectionNote(item, { source, only, keys: facts.summary.keys }, now), kind: item.condition as string, since: item.since }));
  const limit = model.dailyUsage?.settings?.reached ? [{ tone: DAILY_LIMIT_REACHED.tone, text: `${DAILY_LIMIT_REACHED.label}，${DAILY_LIMIT_REACHED.detail}。`, kind: "daily_limit", since: null }] : [];
  return [...conditions, ...limit].sort(byUrgency);
}

function ConnectionNotes({ connection, facts, model, base, now }: { readonly connection: Connection; readonly facts: ConnectionDetailFacts; readonly model: ConsoleCredentialsModel; readonly base: string; readonly now: Date }) {
  const { projection } = connection;
  const authorizing = projection.state === "authorizing";
  const items = notes(connection, facts, model, now);
  const failing = items.some(item => item.kind === "refresh_failing");
  const waits = projection.state === "absent" ? "完成授权"
    : ["active", "expiring_soon", "expired", "retiring"].includes(projection.state) && projection.admissionState !== "paused" ? null : "恢复";
  // The page states that signing in is under way; its evidence would describe the authorization being replaced.
  return <div className="connection-notes" data-credential-refresh-failing={failing ? "" : undefined}>
    {authorizing ? null : items.map(item => <p key={item.kind} className={`note ${item.tone}`} data-connection-note={item.kind}
      {...(item.kind === "paused" ? { "data-credential-admission": "" } : item.kind === "daily_limit" ? { "data-daily-limit-reached": "" } : { "data-credential-reason": "" })}>
      <Icon name={EXCEPTION_GLYPH[item.tone]!} /><span>{item.text}</span></p>)}
    {projection.admissionState && !authorizing && !items.some(item => item.kind === "paused") ? <p className="note bad" data-credential-admission="" hidden={projection.admissionState !== "paused"}><Icon name="close" /><span>已暂停接收请求。</span></p> : null}
    {/* The status push writes here when the connection no longer is what this page was read as. */}
    <p className="note" data-credential-live="" hidden={!authorizing || !operatorHintForState(projection.state)}>{authorizing ? null : <ConnectionState projection={projection} />}<span data-credential-hint="" role="status" hidden={!operatorHintForState(projection.state)}>{operatorHintForState(projection.state)}</span><TaskLink className="link" data-credential-read-current="" href={base} hidden>查看当前连接</TaskLink></p>
    {authorizing ? null : <p className="note" data-credential-admission-changed="" role="status" hidden>是否接收请求已变化，请先<TaskLink data-credential-admission-read="" href={base}>查看当前状态</TaskLink>。</p>}
    {authorizing ? null : <p className="quiet" id="connection-evidence" data-connection-evidence="" hidden={projection.state === "revoked"} data-last-ok={facts.summary.lastOk ?? undefined}
      data-connection-test-outcome={facts.summary.test?.outcome} data-connection-test-current={facts.summary.test ? String(facts.summary.test.current) : undefined}>
      {requestEvidence(facts, waits, now)}<span data-credential-authorization="">{authorizationEvidence(projection, !failing, now)}</span>
      {connection.capability_source === "chatgpt" && facts.testTarget?.egress === "direct" && !facts.testBlocked ? <span data-direct-test="">现在经直连出口测试，可能被上游记为异常登录。</span> : null}
    </p>}
    <p className="quiet" role="status" data-connection-test-status="" hidden />
  </div>;
}

function Authorizing({ connection, routes, base }: HeadContext) {
  const projection = connection.projection;
  if (!projection.authorizeUrl || !projection.sessionId) return null;
  const placeholder = connection.capability_source === "chatgpt" ? "http://localhost:1455/auth/callback?code=…&state=…" : "http://127.0.0.1:56121/callback?code=…&state=…";
  return <section className="sheet" aria-labelledby="authorizing-title" data-authorizing="true" data-oauth-session={projection.sessionId}>
    <div className="sheet-head"><h2 id="authorizing-title">{presentText(projection.statusLabel)}</h2></div>
    <div className="sheet-body">
      <p role="status">请在浏览器中完成登录，然后粘贴回调地址并保存。切换页面或取消后需重新发起授权，回调地址不会保留。</p>
      <div><Button asChild><a href={projection.authorizeUrl} data-oauth-open="true" target="_blank" rel="noopener noreferrer">{actionButtonLabel("continue_authorize")}</a></Button></div>
      <form className="connection-form" method="post" action={routes.complete} data-action={routes.completeAction}>
        <ReturnField href={base} /><input type="hidden" name="confirm" value="1" /><input type="hidden" name="session_id" value={projection.sessionId} />
        <div className="field"><label htmlFor="connection-callback">回调地址</label><Input id="connection-callback" name="callback_url" type="url" required autoComplete="off" autoFocus placeholder={placeholder} /></div>
        <div className="connection-form-actions"><Button type="submit" variant="outline">{actionButtonLabel("save_redirect")}</Button>
          <Button asChild variant="ghost"><TaskLink href={base} action="oauth-cancel">{actionButtonLabel("cancel")}</TaskLink></Button></div>
      </form>
    </div>
  </section>;
}

/* ---------- The migration task ---------- */

/** "account 的 key", spaced as one phrase; a mailbox still breaks before its domain. */
function BindingName({ account, name }: { readonly account: string; readonly name: string }) {
  const lead = spaceMixed(`${account}的`), whole = spaceMixed(`${account}的${name}`);
  return <><AccountName>{lead}</AccountName>{whole.slice(lead.length)}</>;
}

function Migration({ connection, retirement, base }: { readonly connection: Connection; readonly retirement: RetirementPreview; readonly base: string }) {
  const keys = [...retirement.live_keys.reduce((map, binding) => {
    const key = map.get(binding.id);
    if (key) key.grants.push(binding.surface_grant);
    else map.set(binding.id, { ...binding, account: personLabel(binding), grants: [binding.surface_grant] });
    return map;
  }, new Map<string, RetirementPreview["live_keys"][number] & { account: string; grants: string[] }>()).values()];
  const warning: Confirmation = { primary: `迁移「${connection.label}」的所选项目？旧连接将进入退役阶段。`, details: "所选绑定和默认连接之后改用替代连接。旧连接不能再用于新绑定，未选的项目保持不变。服务商持有的文件、响应、任务和历史不会迁移。完成后还需单独断开旧连接。" };
  return <section className="sheet" aria-labelledby="migration-title">
    <div className="sheet-head"><h2 id="migration-title" data-credential-migration-heading="">迁移到其他连接</h2></div>
    <form className="sheet-body connection-form" method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/migrate`} data-action="credential-migrate" data-approval-heading="本次迁移" {...confirmationAttributes(warning)} data-confirm-credential="">
      <ReturnField href={base} /><input type="hidden" name="confirm" value="1" />
      <p>选中的项目改用替代连接，这条连接随后开始退役，全部迁走后还要单独断开。</p>
      <div className="field"><label htmlFor="retirement-replacement">替代连接</label>
        <NativeSelect id="retirement-replacement" name="replacement_credential_id" defaultValue="" required autoFocus>
          <NativeSelectOption value="" disabled>请选择兼容连接</NativeSelectOption>
          {retirement.compatible_replacements.map(replacement => {
            const short = disambiguation(replacement, retirement.compatible_replacements);
            return <NativeSelectOption key={replacement.id} value={replacement.id}>{presentText(replacement.label)}{short ? `（${short}）` : ""}</NativeSelectOption>;
          })}
        </NativeSelect></div>
      {keys.length + retirement.default_surfaces.length > 1 ? <label className="connection-choice" data-migration-all="" hidden><input type="checkbox" />全选</label> : null}
      {keys.length ? <fieldset className="connection-choices"><legend>要迁移的密钥绑定</legend>
        {keys.map(key => <label key={key.id} className="connection-choice">
          <input type="checkbox" name="key_ids" value={key.id} data-migration-choice={`密钥 ${presentText(key.name)}（${presentText(key.account)}）· ${key.key_prefix} · ${productAccessLabels(key.grants).join("、")}`} />
          <span><BindingName account={presentText(key.account)} name={presentText(key.name)} /><span className="sub"><span className="mono">{presentText(key.key_prefix)}</span>，{productAccessLabels(key.grants).join("、")}</span></span>
        </label>)}
      </fieldset> : null}
      {retirement.default_surfaces.length ? <fieldset className="connection-choices"><legend>新密钥的默认连接</legend>
        {retirement.default_surfaces.map(surface => <label key={surface} className="connection-choice"><input type="checkbox" name="default_surfaces" data-migration-choice={`新密钥默认连接 · ${productAccessLabels([surface])[0]}`} value={surfaceOf(surface)} /><span>{productAccessLabels([surface])[0]}</span></label>)}
      </fieldset> : null}
      {retirement.shared_provider_authority ? <p className="quiet">迁移 xAI 密钥前，请在「成员与服务」为每个密钥的账号授予替代连接的权限；现有团队资源保留在原连接。</p> : null}
      <ConfirmationFallback message={warning.primary} details={"请核对上面已勾选的密钥和默认连接。" + warning.details} />
      <div className="connection-form-actions"><Button type="submit">迁移所选项目</Button><Button asChild variant="ghost"><DashLink href={base} data-task-close="">取消</DashLink></Button></div>
    </form>
  </section>;
}

/** A disconnected connection whose stored credential is not confirmed to be gone. */
function Cleanup({ connection, retirement, base }: { readonly connection: Connection; readonly retirement: RetirementPreview; readonly base: string }) {
  const warning: Confirmation = { primary: `重试清理 ${connection.label} 的旧凭据？`, details: "此操作不会恢复连接或更改密钥绑定。" };
  const failed = retirement.token_cleanup === "failed";
  return <section className="sheet" aria-labelledby="cleanup-title" data-token-cleanup={retirement.token_cleanup}>
    <div className="sheet-head"><h2 id="cleanup-title">{failed ? "旧凭据还没有清理完" : "旧凭据的清理结果没有记录"}</h2></div>
    <form className="sheet-body connection-form" method="post" action={`/admin/ui/credentials/${encodeURIComponent(connection.id)}/cleanup`} data-action="credential-cleanup" {...confirmationAttributes(warning)}>
      <ReturnField href={base} /><input type="hidden" name="confirm" value="1" />
      <p>{failed ? "连接已经断开。重试只清理旧凭据。" : "连接已经断开。可以重新确认一次清理。"}</p>
      <ConfirmationFallback message={warning.primary} details={warning.details} />
      <div><Button type="submit" variant="outline">重试清理</Button></div>
    </form>
  </section>;
}

/* ---------- 影响范围 ---------- */

/** "今天 05:42", "12-23 22:51": the column's heading says that times are UTC. */
const lastUse = (value: string, now: Date) => `${value.slice(0, 10) === now.toISOString().slice(0, 10) ? "今天 " : ""}${formatRecentInstant(value, now, "")}`;

type LinkedKey = NonNullable<ConsoleCredentialsModel["linkedKeys"]>["page"]["rows"][number];

function KeyRow({ item, services, prefix, nowMs }: { readonly item: LinkedKey; readonly services: boolean; /** Another key of the account on this page has the same name. */ readonly prefix: boolean; readonly nowMs: number }) {
  const word = keyStateWord(keyLifecycle(item, item.user_status, nowMs), item.expires_at, nowMs);
  const ended = word.hook === "revoked" || word.hook === "expired";
  const expiry = item.expires_at.slice(0, 10);
  const now = new Date(nowMs);
  return <tr data-linked-key={item.id}>
    <th scope="row"><DashLink className={ended ? "name quiet" : "name"} href={accountHref(item.user_id)}><AccountName>{presentText(personLabel({ account_kind: item.user_account_kind, email: item.user_email, display_name: item.user_display_name }))}</AccountName></DashLink>{item.user_account_kind === "service" ? <p className="sub">服务账号</p> : null}</th>
    <td data-label="密钥"><TaskLink className="link" data-row-link="narrow" href={adminHref("people", { person: item.user_id, key: item.id })}>{presentText(item.name)}</TaskLink>{prefix ? <p className="sub mono">{presentText(item.key_prefix)}</p> : null}</td>
    {services ? <td data-label="服务">{presentText(productAccessLabels(item.bound_grants).join("、"))}</td> : null}
    <td className={item.last_used_at ? undefined : "quiet"} data-label={services ? "密钥最近使用（UTC）" : "最近使用（UTC）"}>{item.last_used_at ? lastUse(item.last_used_at, now) : "尚未使用"}</td>
    <td className={word.tone === "ok" || word.tone === "warn" ? undefined : "quiet"} data-key-state={word.hook} data-label={word.tone === "warn" ? undefined : "到期"} data-phone={word.tone === "warn" ? "wide" : undefined}>
      {word.tone === "ok" ? expiry : word.tone === "warn" ? <StateWord tone="warn" label={`${word.label}，${expiry}`} /> : word.hook === "paused" ? `${expiry}，账号已停用` : `${word.label}，${expiry}`}</td>
  </tr>;
}

/** "4 个成员和 1 个服务账号绑定了 6 把密钥". */
function boundTitle({ summary, accounts }: ConnectionDetailFacts): string {
  if (!summary.keys) return "没有有效密钥绑定它";
  const who = [accounts.members ? `${formatNumber(accounts.members)} 个成员` : "", accounts.services ? `${formatNumber(accounts.services)} 个服务账号` : ""].filter(Boolean).join("和 ");
  return `${who}绑定了 ${formatNumber(summary.keys)} 把密钥`;
}

/** What must happen before the connection can be disconnected. */
function precondition(connection: Connection, retirement: RetirementPreview, live: number, connections: readonly Connection[]): string {
  const keys = retirement.live_keys.length > 0, defaults = retirement.default_surfaces.length > 0;
  if (!keys && !defaults) return "没有密钥或默认设置依赖它，可以断开。";
  // A key that expired without being revoked still has to be moved or revoked, though the title does not count it.
  const count = new Set(retirement.live_keys.map(key => key.id)).size;
  const steps = [!keys ? "" : count === live ? "迁移或撤销这些密钥" : `迁移或撤销 ${formatNumber(count)} 把没有撤销的密钥（包括已过期的）`, defaults ? "更改默认连接" : ""].filter(Boolean).join("，并");
  const blocked = migration(connection, retirement, connections)?.blocked;
  return `断开前要先${steps}。${!blocked ? "" : blocked.startsWith("没有") ? `没有其他 ${kindLabel(connection.capability_source)}可以接替，要先添加。` : `${blocked}。`}`;
}

function Impact({ model, connection, facts }: { readonly model: ConsoleCredentialsModel; readonly connection: Connection; readonly facts: ConnectionDetailFacts }) {
  const { retirement, linkedKeys: linked } = model;
  const rows = linked?.page.rows ?? [];
  const services = connectionServices(connection.capability_source).length > 1;
  const defaults = productAccessLabels(retirement?.default_surfaces ?? []);
  const revoked = connection.projection.state === "revoked";
  const operations = facts.operations.reduce((total, entry) => total + entry.count, 0);
  const reread = <DashLink className="link" href={model.canonicalUrl}>重新读取</DashLink>;
  const defaultsLink = (label: string) => <DashLink className="link" href={adminHref("credentials", {}, SECTION.issuanceDefaults)}>{label}</DashLink>;
  const xai = facts.xaiAccounts;
  return <section className="sheet" id={SECTION.credentialKeys} tabIndex={-1} aria-labelledby="impact-title" data-linked-keys={linked?.total} data-retirement={retirement ? "true" : "unavailable"}
    data-bound-keys={facts.summary.keys} data-bound-members={facts.accounts.members} data-bound-services={facts.accounts.services} data-default-services={retirement?.default_surfaces.map(surfaceOf).join(" ")}>
    <div className="sheet-head"><h2 id="impact-title">{boundTitle(facts)}</h2>
      {retirement === null ? <p role="alert" data-read-state="unavailable">默认连接、迁移和断开的影响暂时无法读取。{reread}</p>
        : defaults.length ? <p>新的 {defaults.join(" 和 ")} 密钥{facts.summary.keys ? "也" : ""}{defaultsLink("默认使用它")}。</p>
        : revoked ? null : <p>它不是任何服务的{defaultsLink("新密钥默认连接")}。</p>}
    </div>
    {rows.length ? <table className={`ledger connection-keys${services ? " connection-keys-services" : ""}`} aria-label="绑定的密钥">
      <thead><tr>{["账号", "密钥", ...(services ? ["服务", "密钥最近使用（UTC）"] : ["最近使用（UTC）"]), "到期"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(item => <KeyRow key={item.id} item={item} services={services} nowMs={model.nowMs} prefix={rows.some(other => other !== item && other.user_id === item.user_id && other.name === item.name)} />)}</tbody>
    </table> : linked?.total ? <p className="sheet-body" data-empty="page">这一页没有密钥。</p> : null}
    {linked && (linked.page.page > 1 || linked.page.hasNext) ? <div className="sheet-foot"><span>共 {formatNumber(linked.total)} 把，包括已结束的</span><InventoryPages base={model.canonicalUrl} page={linked.page.page} hasNext={linked.page.hasNext} field="page" label="绑定的密钥" anchor={SECTION.credentialKeys} /></div> : null}
    {revoked && !xai ? null : <p className="sheet-foot" data-connection-impact="">
      {xai ? <span data-xai-accounts={xai.length}>{xai.length ? <>{xai.map((account, index) => <Fragment key={account.id}>{index ? index === xai.length - 1 ? " 和 " : "、" : ""}<DashLink className="link" href={accountHref(account.id, "access")}>{presentText(account.label)}</DashLink></Fragment>)} 有这条连接的 xAI 权限，在 xAI API 上共用上游身份，互不隔离。</> : "还没有账号获得这条连接的 xAI 权限。获得权限的账号在 xAI API 上共用上游身份，互不隔离。"}</span>
        : retirement === null ? null : <span>{precondition(connection, retirement, facts.summary.keys, model.credentials)}</span>}
      {revoked ? null : <DashLink className="link" data-connection-operations={operations} href={adminHref("catalog", { credential: connection.key })}>{services
        ? `${facts.operations.map(entry => `${PRODUCT_ACCESS[entry.service].label} ${formatNumber(entry.count)} 个`).join("、")}操作` : `${formatNumber(operations)} 个可用操作`}</DashLink>}
    </p>}
  </section>;
}

/* ---------- The page ---------- */

/** While it is being authorized the page is that task alone, because any other page of it ends the sign-in. */
export function ConnectionPage({ model, connection, facts, migrating, now }: { readonly model: ConsoleCredentialsModel; readonly connection: Connection; readonly facts: ConnectionDetailFacts; readonly migrating: boolean; readonly now: Date }) {
  const { projection, capability_source: source } = connection;
  const authorizing = projection.state === "authorizing";
  const base = inventoryUrl(model.canonicalUrl, { task: null });
  const context: HeadContext = { connection, routes: credentialRoutes(connection), base };
  const { retirement } = model;
  const task = migrating && retirement !== null && migration(connection, retirement, model.credentials)?.blocked === null;
  const tabs = ([["impact", "影响范围"], ["usage", "每日用量"], ["limits", "上游用量"], ["timeline", "时间线"]] as const)
    .filter(([id]) => id !== "usage" && id !== "limits" || source === "chatgpt")
    .map(([id, label]) => ({ id, label, href: credentialHref(source, connection.id, id) }));
  // A tab this kind of connection does not have opens its default tab.
  const section: PageSection<"credentials"> = tabs.some(tab => tab.id === model.section) ? model.section : "impact";
  return <div className="connection-page" id={SECTION.credentialDetail} tabIndex={-1}
    data-credential-detail={connection.key} data-credential-key={connection.key} data-capability-source={source}
    data-credential-id={connection.id} data-credential-retrieve="oauth" data-mgmt-state={projection.state} data-rendered-state={projection.state}
    data-mgmt-actions={authorizing ? undefined : [...projection.primaryActions, ...projection.secondaryActions].join(" ")} data-oauth-pending={authorizing ? "true" : undefined}>
    <Crumb steps={[{ label: "上游连接", href: adminHref("credentials"), closes: true }]} />
    <PageHead titleId="connection-title" title={presentText(connection.label)}
      identity={`${kindLabel(source)}${projection.email ? `，上游账号 ${presentText(projection.email)}` : ""}`}
      actionsLabel="维护连接" actions={authorizing ? null : <HeadActions context={context} model={model} facts={facts} migrating={task} />} />
    <ConnectionNotes connection={connection} facts={facts} model={model} base={credentialDashboardUrl(base, connection.key)} now={now} />
    {authorizing ? <Authorizing {...context} /> : <>
      {retirement === null && projection.state === "revoked" ? <p className="note" role="status">连接已断开。</p> : null}
      {retirement?.status === "revoked" ? retirement.token_cleanup === "cleared" ? <p className="note" role="status" data-token-cleanup="cleared">连接已断开，旧凭据已清理。</p> : <Cleanup connection={connection} retirement={retirement} base={base} /> : null}
      {task ? <Migration connection={connection} retirement={retirement!} base={base} /> : null}
      <PageTabs label="连接" current={section} tabs={tabs}>
        {section === "impact" ? <Impact model={model} connection={connection} facts={facts} /> : null}
        {section === "usage" && model.dailyUsage !== undefined ? <CredentialDailyUsage credentialId={connection.id} {...model.dailyUsage} paused={projection.admissionState === "paused"} returnHref={base} now={now} /> : null}
        {section === "limits" ? model.snapshot ? <AccountDossier credentialId={connection.id} snapshot={model.snapshot} retryHref={base} now={now} />
          : <section className="sheet" aria-label="上游用量"><p className="sheet-body" data-read-state="paused">{UPSTREAM_USAGE_PAUSED}</p></section> : null}
        {section === "timeline" ? <ObjectTimeline timeline={facts.timeline} subject={`credential:${connection.id}`} retryHref={base} /> : null}
      </PageTabs>
    </>}
  </div>;
}
