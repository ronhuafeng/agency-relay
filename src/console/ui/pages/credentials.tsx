import type { ConsoleCredentialsModel } from "../../dashboard-data";
import { attentionCopy } from "../../attention-copy";
import { statusToneForState } from "../../auth-management";
import { PRODUCT_ACCESS, type ProductAccessId } from "../../client-setup";
import type { ConnectionSummary } from "../../connections-data";
import { byUrgency, connectionExceptions, defaultOutcome, kindLabel, serviceList, sinceLine, stateCondition, type ConnectionException } from "../../connection-copy";
import { formatNumber, formatRecentInstant, presentText, spaceMixed } from "../../format";
import { CAPABILITY_SOURCES, capabilitySourceLabel, surfaceSource } from "../../../auth/credential-policy";
import { SECTION } from "../../sections";
import { ConnectionPage, ConnectionState, disambiguation, GlyphTemplate, TONE, type Connection } from "../connection-detail";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { DashLink, TaskLink } from "../chrome";
import { ConfirmationFallback, ReturnField, confirmationAttributes, type Confirmation } from "../fields";
import { adminHref, credentialDashboardUrl, inventoryUrl } from "../href";
import { Crumb } from "../crumb";
import { PageHead } from "../page-parts";
import { StateWord } from "../state-word";

/**
 * 上游连接: whether each shared connection serves and whom it affects, exceptions first, then
 * whether a new key can use each service. A connection's own page is ui/connection-detail.tsx.
 */

const NEW_CONNECTION = "add-credential";
const listHref = adminHref("credentials");

/* ---------- The connections ---------- */

interface ListedConnection {
  readonly connection: Connection;
  readonly summary: ConnectionSummary | undefined;
  readonly exceptions: readonly ConnectionException[];
}

/** Exceptions first, in the order 待处理 uses; a disconnected connection last. */
function listed(model: ConsoleCredentialsModel, now: Date): ListedConnection[] {
  const urgency = ({ summary, exceptions }: ListedConnection) => {
    const state = stateCondition(summary);
    return [...(state ? [{ tone: attentionCopy(state, now).tone, since: state.since }] : []), ...exceptions].sort(byUrgency)[0];
  };
  return model.credentials.map(connection => {
    const summary = model.connections?.connections[connection.id];
    return { connection, summary, exceptions: connectionExceptions(summary, model.connections?.dailyLimitReached.includes(connection.id) ?? false, now) };
  }).sort((a, b) => {
    const first = urgency(a), second = urgency(b);
    if (first && second) return byUrgency(first, second);
    if (first || second) return first ? -1 : 1;
    return Number(a.connection.projection.state === "revoked") - Number(b.connection.projection.state === "revoked");
  });
}

const EXCEPTION_HOOK: Record<ConnectionException["kind"], Readonly<Record<string, string>>> = {
  paused: {}, refresh_failing: {}, limit: { "data-daily-limit-reached": "" }, test: { "data-connection-test-failed": "" }
};

/**
 * What the connection does now. Only what differs from serving speaks, so 已连接 steps aside for
 * another exception. The status push replaces the state word, shows or hides the pause and drops
 * the times it no longer knows.
 */
function States({ connection, summary, exceptions, now }: ListedConnection & { readonly now: Date }) {
  const state = stateCondition(summary);
  const tone = TONE[statusToneForState(connection.projection.state)];
  const pause = exceptions.find(item => item.kind === "paused");
  const since = sinceLine(state, now);
  const lines = [
    { key: "state", tone, since: state?.since ?? null, node: <div key="state" data-credential-state="" hidden={tone === "ok" && exceptions.length > 0}>
      <ConnectionState projection={connection.projection} />{since ? <p className="sub" data-credential-since="">{since}</p> : null}</div> },
    ...exceptions.filter(item => item !== pause).map(item => ({ key: item.kind, tone: item.tone, since: item.since, node: <Exception key={item.kind} item={item} /> })),
    // Always present for ChatGPT, so a pushed pause has a place to appear.
    ...(connection.capability_source === "chatgpt" ? [{ key: "paused", tone: "bad" as const, since: pause?.since ?? null, node: <div key="paused" data-credential-admission="" hidden={connection.projection.admissionState !== "paused"}>
      <StateWord tone="bad" label="已暂停接收请求" />{pause?.detail ? <p className="sub" data-credential-since="">{pause.detail}</p> : null}</div> }] : [])
  ];
  const urgent = (line: typeof lines[number]) => ({ tone: line.tone === "bad" ? "bad" as const : "warn" as const, since: line.since });
  return <div className="connection-states">{lines.sort((a, b) => byUrgency(urgent(a), urgent(b))).map(line => line.node)}</div>;
}

function Exception({ item }: { readonly item: ConnectionException }) {
  return <div data-connection-exception={item.kind}><StateWord tone={item.tone} label={item.label} {...EXCEPTION_HOOK[item.kind]} />{item.detail ? <p className="sub">{item.detail}</p> : null}</div>;
}

/** The one repair a row offers: the action 待处理 names for a connection that needs an administrator to sign in. */
function repair(summary: ConnectionSummary | undefined, now: Date) {
  const state = stateCondition(summary);
  return state && state.condition !== "retiring" ? attentionCopy(state, now).action?.label ?? null : null;
}

function Connections({ model, now, primary }: { readonly model: ConsoleCredentialsModel; readonly now: Date; /** Whether the first repair is the page's one filled action. */ readonly primary: boolean }) {
  const rows = listed(model, now);
  const first = rows.find(row => repair(row.summary, now));
  return <section className="sheet" id={SECTION.credentialsList} tabIndex={-1} aria-label="上游连接">
    <table className="ledger connection-ledger">
      <thead><tr><th scope="col">连接</th><th scope="col">状态</th><th scope="col">最近成功请求</th><th scope="col" className="num">有效密钥</th><th scope="col" className="num">账号</th><th scope="col" aria-label="操作" /></tr></thead>
      <tbody>{rows.map(row => {
        const { connection, summary } = row;
        const name = presentText(connection.label), short = disambiguation(connection, model.credentials);
        const action = repair(summary, now);
        const broken = TONE[statusToneForState(connection.projection.state)] === "bad";
        return <tr key={connection.key} data-credential-key={connection.key} data-rendered-state={connection.projection.state}>
          <th scope="row"><TaskLink className="name" data-row-link="narrow" href={credentialDashboardUrl(model.canonicalUrl, connection.key)}>{name}</TaskLink>
            <p className="sub">{kindLabel(connection.capability_source)}，用于 {serviceList(connection.capability_source)}{short ? `，标识 ${short}` : ""}</p></th>
          <td data-phone="lead"><States {...row} now={now} /></td>
          {summary ? <>
            <td className={broken || !summary.lastOk ? "quiet" : undefined} data-label="最近成功请求" data-fact="last-ok">{summary.lastOk ? formatRecentInstant(summary.lastOk, now) : "30 天内没有"}</td>
            <td className={summary.keys ? "num" : "num quiet"} data-label="有效密钥" data-fact="keys">{formatNumber(summary.keys)}</td>
            <td className={summary.users ? "num" : "num quiet"} data-label="账号" data-fact="users">{formatNumber(summary.users)}</td>
          </> : <td className="quiet" colSpan={3} data-phone="wide" data-read-state="unavailable">暂时无法读取</td>}
          <td className="act">{action ? <Button asChild variant={primary && row === first ? "default" : "outline"}><TaskLink href={credentialDashboardUrl(model.canonicalUrl, connection.key)} data-credential-repair="" ariaLabel={spaceMixed(`${action}${name}`)}>{action}</TaskLink></Button> : null}</td>
        </tr>;
      })}</tbody>
    </table>
    {model.connections === null ? <p className="sheet-foot" role="alert" data-read-state="unavailable"><span>异常原因、请求和绑定的密钥暂时无法读取。<DashLink className="link" href={model.canonicalUrl}>重新读取</DashLink></span></p> : null}
    {model.credentials.some(connection => connection.capability_source === "grok" && connection.projection.state !== "revoked")
      ? <p className="sheet-foot">获得 xAI 连接权限的账号在 xAI API 上共用同一个上游身份，互不隔离。</p> : null}
  </section>;
}

/* ---------- The new-key defaults ---------- */

const SURFACES = Object.keys(PRODUCT_ACCESS) as ProductAccessId[];

/** One service's default as its row needs it: the connections it could use and whether another one can be chosen now. */
function defaultRow(model: ConsoleCredentialsModel, surface: ProductAccessId) {
  const { id, grant, label } = PRODUCT_ACCESS[surface];
  const source = surfaceSource(grant);
  const selected = model.issuanceDefaults!.find(row => row.surface_grant === grant)?.credential_id ?? null;
  const options = model.credentials.filter(connection => connection.capability_source === source);
  const current = options.find(connection => connection.id === selected);
  const usable = current !== undefined && current.defaultEligible && !model.connections?.unservedDefaults.includes(id);
  return {
    surface, name: label, source, options, current, task: `default-${surface}` as const,
    changeable: options.some(connection => connection.defaultEligible && connection !== current),
    outcome: defaultOutcome(source, options.map(({ id, label, defaultEligible, projection }) => ({ id, label, defaultEligible, state: projection.state, statusLabel: projection.statusLabel, paused: projection.admissionState === "paused" })), selected, usable, surface === "xai")
  };
}
type DefaultRow = ReturnType<typeof defaultRow>;

/** The row's editor: the select stands in the 默认连接 cell and belongs to the form in the last one. */
function DefaultSelect({ row, form }: { readonly row: DefaultRow; readonly form: string }) {
  const { options, current } = row;
  const value = (current?.defaultEligible ? current : options.find(option => option.defaultEligible))?.id;
  return <NativeSelect id={`${form}-credential`} name="credential_id" form={form} aria-label={`${row.name} 新密钥的默认连接`} required defaultValue={value}>
    {options.filter(option => option === current || option.projection.state !== "revoked").map(option => {
      const short = disambiguation(option, options);
      const state = option.projection.admissionState === "paused" ? "已暂停" : option.defaultEligible ? "" : option.projection.statusLabel;
      const note = [short, state].filter(Boolean).join("，");
      return <NativeSelectOption key={option.id} value={option.id} disabled={!option.defaultEligible} data-option-state={option.projection.admissionState ?? undefined}>{presentText(option.label)}{note ? `（${note}）` : ""}</NativeSelectOption>;
    })}
  </NativeSelect>;
}

function DefaultForm({ row, form, cancelHref }: { readonly row: DefaultRow; readonly form: string; readonly cancelHref: string }) {
  const xai = row.surface === "xai";
  const warning: Confirmation = {
    primary: `更改 ${row.name} 的新密钥默认连接？${xai ? "新密钥需获准使用所选连接。" : ""}`,
    details: `现有密钥保持原绑定，更换的密钥复制原绑定。${xai ? "请在「成员与服务」查看账号是否已获准使用新连接。" : ""}`
  };
  return <form id={form} className="connection-default-form" method="post" action={`/admin/ui/credential-defaults/${row.surface}`} data-action="credential-default" data-confirm-credential="" {...confirmationAttributes(warning)}>
    <ReturnField href={cancelHref} /><input type="hidden" name="confirm" value="1" />
    <ConfirmationFallback message={warning.primary} details={warning.details} />
    <Button type="submit" aria-label={`保存 ${row.name} 默认连接`}>保存</Button>
    <Button asChild variant="ghost"><TaskLink href={`${cancelHref}#${SECTION.issuanceDefaults}`} data-task-close="">取消</TaskLink></Button>
  </form>;
}

/** The service whose default is being changed: the address names it and another connection can be chosen. */
function editedDefault(model: ConsoleCredentialsModel, task: string | null): DefaultRow | undefined {
  if (model.issuanceDefaults === null) return undefined;
  return SURFACES.map(surface => defaultRow(model, surface)).find(row => row.task === task && row.changeable);
}

function Defaults({ model, edited }: { readonly model: ConsoleCredentialsModel; readonly edited: DefaultRow | undefined }) {
  const base = inventoryUrl(model.canonicalUrl, { task: null });
  const rows = model.issuanceDefaults === null ? null : SURFACES.map(surface => defaultRow(model, surface));
  const editable = rows?.some(row => row.changeable) ?? false;
  return <section className="sheet" id={SECTION.issuanceDefaults} tabIndex={-1} aria-labelledby="defaults-title">
    <div className="sheet-head"><h2 id="defaults-title">新密钥的默认连接</h2></div>
    {rows === null ? <p className="sheet-body" data-read-state="unavailable" role="alert"><span>新密钥的默认连接暂时无法读取。<DashLink className="link" href={model.canonicalUrl}>重新读取</DashLink></span></p> : <>
      <table className="ledger connection-defaults" data-issuance-defaults="true" data-editable={editable ? "" : undefined}>
        <thead><tr><th scope="col">服务</th><th scope="col">默认连接</th><th scope="col">新密钥能否使用</th>{editable ? <th scope="col" aria-label="操作" /> : null}</tr></thead>
        <tbody>{rows.map(row => {
          const { current, outcome } = row;
          const editing = row.surface === edited?.surface, form = `default-${row.surface}`;
          const short = current ? disambiguation(current, row.options) : "";
          return <tr key={row.surface} data-default-surface={row.surface === "codex" ? "chatgpt" : row.surface} data-default-usable={outcome.usable ? "true" : "false"}>
            <th scope="row" className="name">{row.name}</th>
            <td className={current || editing ? undefined : "quiet"} data-phone="lead">{editing ? <DefaultSelect row={row} form={form} />
              : current ? <><TaskLink className="link" href={credentialDashboardUrl(base, current.key)}>{presentText(current.label)}</TaskLink>{short ? <p className="sub">标识 {short}</p> : null}</> : "未设置"}</td>
            <td data-phone="wide">{outcome.usable ? <StateWord tone="ok" label={outcome.text ?? "可以使用"} /> : <><StateWord tone="bad" label="不能使用" />
              {outcome.text || outcome.add ? <p className="sub">{outcome.text}{outcome.add ? <>{outcome.text ? "，" : ""}先<TaskLink className="link" data-default-add="" href={inventoryUrl(base, { task: NEW_CONNECTION })}>添加一条 {kindLabel(row.source)}</TaskLink></> : null}</p> : null}</>}</td>
            {editable ? <td className="act" data-phone={editing ? undefined : "top"}>{editing ? <DefaultForm row={row} form={form} cancelHref={base} />
              : row.changeable ? <TaskLink className="link" href={`${inventoryUrl(base, { task: row.task })}#${form}-credential`} ariaLabel={`更改 ${row.name} 的新密钥默认连接`}>更改</TaskLink> : null}</td> : null}
          </tr>;
        })}</tbody>
      </table>
      <p className="sheet-foot">更改默认连接只影响之后创建的密钥，已有密钥保持原来的连接，更换后也一样。有另一条可用的连接时才能更改。</p>
    </>}
  </section>;
}

/* ---------- The page ---------- */

function CreateConnection({ base }: { readonly base: string }) {
  return <section className="sheet" aria-labelledby="add-title">
    <div className="sheet-head"><h2 id="add-title">添加上游连接</h2></div>
    <form className="sheet-body connection-form" method="post" action="/admin/ui/credentials" data-action="credential-create" autoComplete="off" data-dashboard-draft="credential">
      <div className="field"><label htmlFor="connection-kind">连接类型</label>
        <NativeSelect id="connection-kind" name="capability_source" aria-describedby="connection-kind-hint">{CAPABILITY_SOURCES.map(source => <NativeSelectOption key={source} value={source}>{capabilitySourceLabel(source)}</NativeSelectOption>)}</NativeSelect>
        <p className="hint" id="connection-kind-hint">{CAPABILITY_SOURCES.map(source => `${kindLabel(source)}用于 ${serviceList(source)}`).join("，")}。</p></div>
      <div className="field"><label htmlFor="connection-label">名称</label>
        <Input id="connection-label" type="text" name="label" required maxLength={64} pattern=".*\S.*" autoComplete="off" placeholder="团队或负责人" /></div>
      <div className="connection-form-actions"><Button type="submit">添加上游连接</Button><Button asChild variant="ghost"><DashLink href={base} data-task-close="">取消</DashLink></Button></div>
    </form>
  </section>;
}

function ConnectionList({ model, task, now }: { readonly model: ConsoleCredentialsModel; readonly task: string | null; readonly now: Date }) {
  const base = inventoryUrl(model.canonicalUrl, { task: null });
  const creating = task === NEW_CONNECTION;
  const add = (variant: "default" | "outline") => <Button asChild variant={variant}><TaskLink href={inventoryUrl(base, { task: NEW_CONNECTION })}>添加上游连接</TaskLink></Button>;
  if (!model.credentials.length) return <>
    <PageHead title="还没有上游连接" />
    {creating ? <CreateConnection base={base} /> : <section className="sheet" id={SECTION.credentialsList} tabIndex={-1} aria-label="添加上游连接" data-empty="none">
      <div className="sheet-body"><p>添加一条连接后，新密钥才能使用对应的服务：Codex 使用 ChatGPT 连接，Grok 和 xAI API 使用 Grok 连接。</p><div>{add("default")}</div></div>
    </section>}
  </>;
  const edited = editedDefault(model, task);
  return <>
    <PageHead title="上游连接" actions={creating ? null : add("outline")} />
    {creating ? <CreateConnection base={base} /> : null}
    <Connections model={model} now={now} primary={!creating && !edited} />
    <Defaults model={model} edited={edited} />
  </>;
}

export function CredentialsPage({ model }: { readonly model: ConsoleCredentialsModel }) {
  const now = new Date(model.nowMs);
  const task = new URL(model.canonicalUrl, "https://dashboard.invalid").searchParams.get("task");
  const selected = model.credentials.find(credential => credential.key === model.selectedCredentialKey);
  return <div className="connections" data-view-role="credentials" data-credential-admin="true" data-auth-management="lifecycle">
    <GlyphTemplate />
    {selected && model.connection ? <ConnectionPage model={model} connection={selected} facts={model.connection} migrating={task === "migrate-credential"} now={now} />
      : model.selectedCredentialKey === null ? <ConnectionList model={model} task={task} now={now} />
      : <div className="connection-page" id={SECTION.credentialDetail} tabIndex={-1} data-credential-missing="">
        <Crumb steps={[{ label: "上游连接", href: listHref, closes: true }]} />
        <PageHead title="没有这个连接" />
        <p>地址可能有误，或者它不是共享连接。</p>
        <div><Button asChild><DashLink href={listHref}>返回上游连接</DashLink></Button></div>
      </div>}
  </div>;
}
