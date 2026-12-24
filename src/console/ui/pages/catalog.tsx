import type { ReactNode } from "react";
import type { CatalogCapabilityEntry, CatalogFilterBar, CatalogOperationPage, CatalogOperationRow, CatalogPageModel, CatalogSourceRow, CatalogTotals, ConnectionHeader } from "../../catalog-data";
import { POLICY_BOUND_MS } from "../../../egress/settings";
import { formatNumber, spaceMixed } from "../../format";
import { CapabilityBand, CatalogNote, ClearFilter, LatestRecord, OperationName, OperationSearch } from "../catalog-parts";
import { Button } from "../components/button";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { ConfirmationFallback, confirmationAttributes } from "../fields";
import { Crumb } from "../crumb";
import { Filters, PageHead } from "../page-parts";
import { PageTabs } from "../page-tabs";
import { StateWord, type Tone } from "../state-word";

const EGRESS_SETTLE_SECONDS = POLICY_BOUND_MS / 1000;
const RECORD_FILTER = { all: "全部", ok: "最近成功", failed: "最近失败", none: "尚无记录" } as const;
const MISSING = {
  connection: "没有这条连接，或它已断开。下面是全部连接的记录。",
  capability: "没有这项能力。",
  operation: "没有这个已接入的操作。"
} as const;

/** The text that follows a name in a sentence, spaced from it where Chinese meets Latin. */
const after = (name: string, text: string): string => spaceMixed(name.slice(-1) + text).slice(1);

/** Today's refusals of the services listed below, each with its reasons. */
function Refusals({ catalog }: { readonly catalog: CatalogPageModel }) {
  if (!catalog.refusals.length) return null;
  // The first count says what is counted.
  const services = catalog.refusals.map(({ service, reasons }, first) => `${service} ${reasons.map(({ reason, count }, index) => `至少 ${formatNumber(count)} 次${first + index ? "" : "请求"}因${reason}`).join("、")}被拒`);
  return <CatalogNote tone="warn" data-refusals=""><span>今天 {services.join("，")}。</span></CatalogNote>;
}

/** The latest connection test in one sentence, after the connection's name. */
function testSentence({ test }: ConnectionHeader): string {
  if (!test) return "还没有连接测试记录。";
  if (test.outcome === "running") return `的连接测试在 ${test.at} 开始，还没有结果。`;
  if (!test.current) return `的连接测试在 ${test.at} ${test.cause === null ? "通过" : `未通过（${test.cause}）`}，之后连接、出口或路由已变化，这个结果已过时。`;
  if (test.cause === null) return `的连接测试在 ${test.at} 通过，经${test.egress}出口。`;
  return test.outcome === "conditions" ? `的连接测试在 ${test.at} 需要条件，经${test.egress}出口。请检查授权或额度。`
    : `的连接测试在 ${test.at} 未通过：${test.cause}，经${test.egress}出口。`;
}

/** Whether the test facts are an exception, which stands under the head, or the expected state, which stands at the list's foot. */
function connectionTone(connection: ConnectionHeader): Tone | null {
  const { test } = connection;
  if (!connection.serves || test?.current && test.cause !== null && test.outcome !== "conditions") return "bad";
  if (connection.status || test?.current && test.outcome === "conditions") return "warn";
  return test && !test.current && test.outcome !== "running" ? "no" : null;
}

/** The chosen connection with its latest test, and the retest or why it cannot run. */
function ConnectionTest({ catalog, connection }: { readonly catalog: CatalogPageModel; readonly connection: ConnectionHeader }) {
  const { label, test, retest, status, serves } = connection;
  const blocked = "blocked" in retest ? retest.blocked : null;
  const link = <a className="link" href={connection.href} data-dashboard-link="" data-link="connection">{label}</a>;
  // What stops the connection, or ends its authorization, comes before its last test.
  const state = !serves && blocked ? blocked : status;
  const tested = test || serves ? testSentence(connection) : "";
  return <>
    <span data-connection-test-outcome={test?.outcome ?? "none"} data-connection-test-current={test?.current ? "true" : "false"}>
      {link}{state ? <span data-connection-status="">{after(label, `${state}。`)}{tested ? `它${tested}` : ""}</span> : after(label, tested)}
      {blocked === null ? "测试不计额度。" : null}{blocked && serves ? <span data-retest="blocked">{blocked}。</span> : null}
    </span>
    {"surface" in retest ? <form method="post" action={catalog.actions.test} data-action="connection-test">
      <input type="hidden" name="credential" value={connection.value} />
      <input type="hidden" name="surface" value={retest.surface} />
      <input type="hidden" name="return" value={catalog.href} />
      <button type="submit" className="link">{test ? "重新测试" : "测试连接"}</button>
    </form> : null}
  </>;
}

/** What needs saying before the list: what the address does not find, the refusals, and a connection that is not ready or not proven. */
function Notes({ catalog }: { readonly catalog: CatalogPageModel }) {
  const { connection } = catalog;
  const tone = connection && connectionTone(connection);
  return <>
    {catalog.missing.map(what => <p key={what} className="note" role="alert" data-empty={what}>{MISSING[what]}</p>)}
    <Refusals catalog={catalog} />
    {connection && tone ? <CatalogNote tone={tone}><ConnectionTest catalog={catalog} connection={connection} /></CatalogNote> : null}
  </>;
}

/** The connection the records are read through. Choosing one submits the form; without the client its button does. */
function ConnectionChoice({ catalog }: { readonly catalog: CatalogPageModel }) {
  const option = ({ value, label }: { readonly value: string; readonly label: string }) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>;
  return <>
    <NativeSelect name="credential" aria-label="按连接查看记录" defaultValue={catalog.connection?.value ?? ""} autoComplete="off">
      <NativeSelectOption value="">全部连接</NativeSelectOption>
      {catalog.connections.length > 1 ? catalog.connections.map(({ provider, options }) => <optgroup key={provider} label={provider}>{options.map(option)}</optgroup>) : catalog.connections.flatMap(({ options }) => options.map(option))}
    </NativeSelect>
    <noscript><Button type="submit" variant="outline">筛选</Button></noscript>
  </>;
}

function CatalogForm({ catalog, label, children }: { readonly catalog: CatalogPageModel; readonly label: string; readonly children: ReactNode }) {
  return <form method="get" action="/admin" data-dashboard-search="" data-submit-on-change="" role="search" aria-label={label} className="catalog-form">
    <input type="hidden" name="view" value="catalog" />
    {Object.entries(catalog.keep).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    {children}
  </form>;
}

function Toolbar({ catalog, filters }: { readonly catalog: CatalogPageModel; readonly filters: CatalogFilterBar }) {
  return <div className="toolbar catalog-toolbar">
    <Filters label="最近记录" options={filters.states.map(({ state, count, href, current }) => ({ id: state, label: RECORD_FILTER[state], count: formatNumber(count), href, current }))} />
    <CatalogForm catalog={catalog} label="查找操作">
      <OperationSearch q={filters.q} placeholder="操作名、路径或别名" /><ConnectionChoice catalog={catalog} /><ClearFilter href={filters.clearHref} />
    </CatalogForm>
  </div>;
}

/** The foot of a list: how much of the upstream the directory covers, or that a list has more to show, then the chosen connection's test while it needs no attention. */
function ListFoot({ catalog, totals }: { readonly catalog: CatalogPageModel; readonly totals: CatalogTotals }) {
  const { connection } = catalog;
  const whole = catalog.list.kind === "directory";
  return <>
    {whole || totals.unconnected ? <div className="sheet-foot"><span data-connected={totals.connected}>{whole && connection ? spaceMixed(`${connection.label}提供 ${formatNumber(totals.connected)} 个操作`) : `${formatNumber(totals.connected)} 个操作已接入`}{totals.unconnected ? `，${whole && connection ? "另有 " : ""}${formatNumber(totals.unconnected)} 个尚未接入` : ""}。</span>
      {totals.unconnected ? <a className="link" href={totals.coverageHref} data-dashboard-link="">{totals.coverage ? "只看已接入的" : "显示尚未接入的"}</a> : null}</div> : null}
    {connection && connectionTone(connection) === null ? <div className="sheet-foot"><ConnectionTest catalog={catalog} connection={connection} /></div> : null}
  </>;
}

function CapabilityEntry({ entry }: { readonly entry: CatalogCapabilityEntry }) {
  return <li><a href={entry.href} data-dashboard-link="" data-task-link="" data-capability={entry.id}>
    <span>{entry.name}</span>
    {entry.services ? <span className="sub">{entry.services}</span> : null}
    {entry.failed ? <StateWord tone="bad" label={`${formatNumber(entry.failed)} 个操作最近失败`} data-failed={entry.failed} /> : null}
  </a></li>;
}

function OperationLedger({ rows, services }: { readonly rows: readonly CatalogOperationRow[]; readonly services: boolean }) {
  return <table className="ledger catalog-operations" data-services={services ? "" : undefined}>
    <thead><tr><th scope="col">操作</th>{services ? <th scope="col">服务</th> : null}<th scope="col">能力实测</th><th scope="col">最近记录</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.id} data-operation={row.id}>
      <th scope="row"><OperationName name={row.name} path={row.path} marks={row.marks} href={row.href} /></th>
      {services ? <td data-label="服务">{row.service}</td> : null}
      <td data-label={row.evidence ? "能力实测" : undefined} data-phone={row.evidence ? undefined : "hide"}><span className="quiet">{row.evidence}</span></td>
      <td data-phone={row.record.at ? "wide" : "hide"}><LatestRecord record={row.record} /></td>
    </tr>)}</tbody>
  </table>;
}

function Origin({ row, catalog }: { readonly row: CatalogSourceRow; readonly catalog: CatalogPageModel }) {
  const { change, requests } = row;
  return <tr data-source={row.id}>
    <th scope="row"><a className="name" href={row.href} data-dashboard-link="" data-task-link="" data-row-link="narrow">{row.label}</a><p className="sub">{row.host}</p></th>
    <td data-label="HTTP 出口" data-egress={row.egress} data-phone={row.selection ? "lead" : undefined}>{row.egress}{row.selection ? <p className="sub">{row.selection}</p> : null}</td>
    <td data-label="出口测试" data-phone={row.tests.length ? "lead" : undefined}>{row.tests.map(({ egress, tone, label, at }, index) => <div key={egress} className="catalog-egress-test" data-egress-test={egress} data-tone={tone}>
      <StateWord tone={tone} label={label} />{row.tests[index + 1]?.at === at ? null : <p className="sub">{at}</p>}</div>)}{row.tests.length ? null : <span className="quiet">未测试</span>}</td>
    <td className="num" data-label={requests.total ? "近 24 小时请求" : undefined} data-requests={requests.total}>{requests.total ? <>{formatNumber(requests.total)}{requests.failed ? <> <span className="sub nowrap">其中 {formatNumber(requests.failed)} 次失败</span></> : null}</> : null}</td>
    <td className="num" data-label="操作数">{formatNumber(row.operations)}</td>
    <td className="act"><div className="catalog-origin-actions">
      <form method="post" action={catalog.actions.egressTest} data-action="egress-test">
        <input type="hidden" name="upstream" value={row.id} />
        <input type="hidden" name="return" value={catalog.href} />
        <button type="submit" className="link" aria-label={`测试 ${row.label} 的出口`}>测试</button>
      </form>
      {change ? <form method="post" action={catalog.actions.egress} data-action="egress-change"
        {...confirmationAttributes({ primary: change.confirmation, details: `${change.egress === "direct" && row.id === "chatgpt" ? "直连可能被上游记为异常登录。" : ""}${EGRESS_SETTLE_SECONDS} 秒内对所有 HTTP 请求生效；WebSocket 始终直连。之后可以再切换或恢复默认。` })}>
        <input type="hidden" name="upstream" value={row.id} />
        <input type="hidden" name="change" value={change.action} />
        <input type="hidden" name="egress" value={change.egress} />
        <input type="hidden" name="seq" value={String(row.seq)} />
        <input type="hidden" name="confirm" value="1" />
        <input type="hidden" name="return" value={catalog.href} />
        <ConfirmationFallback message={change.confirmation} />
        <button type="submit" className="link" aria-label={`${row.label} ${change.label}`}>{change.label}</button>
      </form> : null}
    </div></td>
  </tr>;
}

function Origins({ catalog, rows }: { readonly catalog: CatalogPageModel; readonly rows: readonly CatalogSourceRow[] }) {
  return <section className="sheet" id="catalog-sources" aria-label="上游来源" data-catalog-by="source">
    <table className="ledger catalog-origins">
      <thead><tr><th scope="col">来源</th><th scope="col">HTTP 出口</th><th scope="col">出口测试</th><th scope="col" className="num">近 24 小时请求</th><th scope="col" className="num">操作数</th><th scope="col" aria-label="出口操作" /></tr></thead>
      <tbody>{rows.map(row => <Origin key={row.id} row={row} catalog={catalog} />)}</tbody>
    </table>
    <p className="sheet-foot">测试分别经代理和直连检查来源是否可达，不使用任何连接。切换前需要确认，{EGRESS_SETTLE_SECONDS} 秒内对所有 HTTP 请求生效；WebSocket 始终直连。</p>
  </section>;
}

function RecordRow({ outcome, name, sub, count, at, children }: { readonly outcome: string; readonly name: string; readonly sub?: string; readonly count: string; readonly at: string; readonly children?: ReactNode }) {
  return <tr data-outcome={outcome}><th scope="row">{name}{sub ? <p className="sub">{sub}</p> : null}</th>
    <td className="num" data-label={count ? "次数" : undefined}>{count}</td><td data-label="最近一次">{at}</td><td data-phone="wide">{children}</td></tr>;
}

/** An operation: what happened to its requests, then what a call needs. */
function OperationPage({ operation }: { readonly operation: CatalogOperationPage }) {
  const { records: { days, total, ok, failed, refused }, needs } = operation;
  const via = operation.connection ? spaceMixed(`经${operation.connection}近 ${days} 天`) : `近 ${days} 天`;
  return <article className="catalog-operation" data-selected-operation={operation.id}>
    <Crumb steps={operation.trail.map(step => ({ ...step, closes: true }))} />
    <PageHead title={operation.name} identity={<>{operation.service}，{operation.protocol ? `${operation.protocol}，` : ""}<span className="mono">{operation.route}</span></>} />
    <section className="sheet" aria-labelledby="operation-records" data-operation-records={total}>
      <div className="sheet-head"><h2 id="operation-records">{total ? `${via}放行 ${formatNumber(total)} 次请求` : `${via}没有请求`}</h2></div>
      {total || refused ? <table className="ledger catalog-records">
        <thead><tr><th scope="col">结果</th><th scope="col" className="num">次数</th><th scope="col">最近一次</th><th scope="col">最近一次的原因</th></tr></thead>
        <tbody>
          {ok ? <RecordRow outcome="ok" name={ok.label} count={formatNumber(ok.count)} at={ok.at} /> : null}
          {failed ? <RecordRow outcome="failed" name="失败" count={formatNumber(failed.count)} at={failed.at}>{failed.latest ? <StateWord tone="bad" label={failed.reason} /> : failed.reason}</RecordRow> : null}
          {refused ? <RecordRow outcome="refused" name="被拒，未放行" sub={`${refused.today ? "今天，" : ""}按整个 ${operation.service} 服务统计`} count={refused.today ? `至少 ${formatNumber(refused.today)}` : ""} at={refused.at}>
            {refused.today ? <StateWord tone="warn" label={refused.reason} /> : <span className="quiet">{refused.reason}</span>}</RecordRow> : null}
        </tbody>
      </table> : null}
      <div className="sheet-foot"><span>{operation.success}</span><span className="catalog-links">
        <a className="link" href={operation.timelineHref} data-dashboard-link="" data-link="operation-timeline">时间线</a>
        {operation.requestsHref ? <a className="link" href={operation.requestsHref} data-dashboard-link="" data-link="operation-requests">请求记录</a> : null}
      </span></div>
    </section>
    <section className="sheet" aria-labelledby="operation-needs">
      <div className="sheet-head"><h2 id="operation-needs">调用条件</h2></div>
      <div className="sheet-body"><dl className="facts wide">
        <div><dt>密钥</dt><dd>{needs.key}</dd></div>
        <div><dt>上游连接</dt><dd>{needs.connection}</dd></div>
        <div><dt>额度</dt><dd>{needs.credit}</dd></div>
        {operation.otherRoutes.length ? <div><dt>其他方法</dt><dd className="mono">{operation.otherRoutes.map(route => <span key={route}>{route}</span>)}</dd></div> : null}
        {needs.aliases.length ? <div><dt>也接受的路径</dt><dd className="mono">{needs.aliases.map(alias => <span key={alias}>{alias}</span>)}</dd></div> : null}
        <div><dt>上游来源</dt><dd>{needs.source}</dd></div>
        <div><dt>上游参考</dt><dd className="mono">{needs.references.map(({ from, text }, index) => <span key={text} className="catalog-reference">{needs.references[index - 1]?.from === from ? null : <span>{from}</span>}<span>{text}</span></span>)}</dd></div>
      </dl></div>
      <p className="sheet-foot">{operation.evidence}</p>
    </section>
  </article>;
}

/** The heading of the directory and what its filters match, with its two views. */
function DirectoryHead({ catalog, current }: { readonly catalog: CatalogPageModel; readonly current: "capability" | "source" }) {
  return <>
    <PageHead title="接口目录" />
    <Notes catalog={current === "source" ? { ...catalog, connection: null } : catalog} />
    <PageTabs label="接口目录" current={current} tabs={[{ id: "capability", label: "按能力", href: catalog.tabs.capability }, { id: "source", label: "按上游来源", href: catalog.tabs.source }]} />
  </>;
}

/** The operation catalog of the organization: a directory of capabilities or upstream origins, one list of operations, or one operation. */
export function CatalogPage({ catalog }: { readonly catalog: CatalogPageModel }) {
  const { list } = catalog;
  switch (list.kind) {
    case "operation": return <OperationPage operation={list.operation} />;
    case "directory": return <>
      <DirectoryHead catalog={catalog} current="capability" />
      <Toolbar catalog={catalog} filters={list.filters} />
      <section className="sheet catalog-index" aria-label="能力" data-catalog-by="capability">
        {list.groups.map(group => <CapabilityBand key={group.id} id={group.id} name={group.name} note={group.note ? <p className="sub">{group.note}</p> : null}>
          {group.capabilities.map(entry => <CapabilityEntry key={entry.id} entry={entry} />)}</CapabilityBand>)}
        <ListFoot catalog={catalog} totals={list.totals} />
      </section>
    </>;
    case "matches": return <>
      <DirectoryHead catalog={catalog} current="capability" />
      <Toolbar catalog={catalog} filters={list.filters} />
      <section className="sheet" aria-label="符合筛选的操作">
        {list.rows.length ? <OperationLedger rows={list.rows} services={list.services} /> : <div className="sheet-body"><p data-empty="operations">没有符合筛选的操作。</p></div>}
        <ListFoot catalog={catalog} totals={list.totals} />
      </section>
    </>;
    case "sources": return <>
      <DirectoryHead catalog={catalog} current="source" />
      {list.proxyReady ? null : <CatalogNote tone="warn" data-proxy="unready"><span>代理未就绪，现在不能切换为代理，也不能经代理测试。</span></CatalogNote>}
      <Origins catalog={catalog} rows={list.rows} />
    </>;
    case "capability": case "source": return <>
      <Crumb steps={[{ label: "接口目录", href: list.parentHref, closes: true }]} />
      <PageHead title={list.name} identity={list.identity} actions={<>
        {list.kind === "source" ? <Button asChild variant="ghost"><a href={list.timelineHref} data-dashboard-link="" data-link="source-timeline">时间线</a></Button> : null}
        <CatalogForm catalog={catalog} label="按连接查看"><ConnectionChoice catalog={catalog} /></CatalogForm></>} />
      <Notes catalog={catalog} />
      <section className="sheet" aria-label="操作">
        {list.rows.length ? <OperationLedger rows={list.rows} services={list.services} /> : <div className="sheet-body"><p data-empty="operations">{catalog.connection ? "这条连接不提供这里的操作。" : "没有已接入的操作。"}</p></div>}
        <ListFoot catalog={catalog} totals={list.totals} />
      </section>
    </>;
  }
}
