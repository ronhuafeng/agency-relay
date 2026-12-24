import { McpToolsIsland } from "../islands";
import { Fragment } from "react";
import { unread, type MemberCapability, MemberCatalogOperation, MemberCatalogPageModel, MemberCatalogRow } from "../../catalog-data";
import { formatNumber } from "../../format";
import { useMemberScope } from "../../member-scope";
import { CapabilityBand, CatalogNote, ClearFilter, LatestRecord, OperationName, OperationSearch } from "../catalog-parts";
import { Button } from "../components/button";
import { Crumb } from "../crumb";
import { PageHead } from "../page-parts";
import { PageTabs } from "../page-tabs";
import { StateWord } from "../state-word";

type Access = MemberCatalogOperation["access"];
/** Why the member's keys cannot call it. An allowance of 0 says so, not what else it leaves usable. */
function Reason({ access, service }: { readonly access: Access; readonly service: string }) {
  const text = access.code === "zero" ? `${service} ${access.label}` : access.cause ?? access.label;
  // A date stays on one line.
  return text.split(/(\d{4}-\d{2}-\d{2})/).map((part, index) => index % 2 ? <span key={index} className="nowrap">{part}</span> : part);
}

/** What stops the service, once, with what can still be called. */
function Stopped({ catalog }: { readonly catalog: MemberCatalogPageModel }) {
  const { stopped, service } = catalog;
  if (!stopped) return null;
  const { access, free, action } = stopped;
  const allowance = access.code === "exhausted" || access.code === "zero";
  return <CatalogNote tone={access.tone} data-access={access.code}><span>{allowance ? null : unread(access) ? `${service} 的状态暂时无法读取` : `${service} 现在不能调用：`}{unread(access) ? null : <Reason access={access} service={service} />}。{allowance && free.length ? <>现在还能调用不计额度的{free.map(({ name, href }, index) => <Fragment key={name}>{index ? index === free.length - 1 ? "和" : "、" : null}<a href={href} data-dashboard-link="" data-task-link="">{name}</a></Fragment>)}{access.code === "exhausted" ? "，" : "。"}</> : null}
    {access.code === "exhausted" ? "需要更多额度请联系管理员。" : null}
    {action ? <a href={action.href} data-link="service-action">{action.label}</a> : null}</span></CatalogNote>;
}

function Capability({ entry }: { readonly entry: MemberCapability }) {
  return <li><a href={entry.href} data-dashboard-link="" data-task-link="" data-capability={entry.id} data-access={entry.access}>
    <span className={entry.blocked ? "quiet" : undefined}>{entry.name}</span>
    {entry.free ? <span className="sub">不计额度</span> : null}
    {entry.failed ? <StateWord tone="bad" label={entry.failed} data-record-state="failed" /> : null}
  </a></li>;
}

/** Every capability of the service, those only a personal subscription serves last. */
function Index({ catalog }: { readonly catalog: MemberCatalogPageModel }) {
  const { personal } = catalog;
  return <section className="sheet catalog-index" aria-label={`${catalog.service} 的操作`} data-catalog-surface={catalog.surface} data-listed={catalog.listed}>
    {catalog.groups.map(group => <CapabilityBand key={group.id} id={group.id} name={group.name}>{group.capabilities.map(entry => <Capability key={entry.id} entry={entry} />)}</CapabilityBand>)}
    {personal ? <CapabilityBand id="personal" name={personal.access?.code === "personal-required" ? personal.access.label : "仅限个人订阅"} note={<>
      {personal.access?.code === "personal-required" ? null : <p className="sub">要用经个人订阅的密钥</p>}
      {personal.access?.code === "personal-reauth" ? <StateWord tone={personal.access.tone} label={personal.access.label} /> : null}
      {personal.action ? <a className="link catalog-band-link" href={personal.action.href} data-link="personal-action">{personal.action.label}</a> : null}
      {catalog.showHref ? <a className="link catalog-band-link" href={catalog.showHref} data-dashboard-link="" data-task-link="" data-show="reachable">只看能调用的</a> : null}
    </>}>{personal.capabilities.map(entry => <Capability key={entry.id} entry={entry} />)}</CapabilityBand> : null}
    {catalog.hidden && catalog.showHref ? <p className="sheet-foot"><span>另有 {formatNumber(catalog.hidden)} 个操作需要个人 ChatGPT 订阅。</span><a className="link" href={catalog.showHref} data-dashboard-link="" data-task-link="" data-show="all">显示全部</a></p> : null}
  </section>;
}

/** The operations the search finds, with the member's own records. */
function Found({ catalog, rows, own }: { readonly catalog: MemberCatalogPageModel; readonly rows: readonly MemberCatalogRow[]; readonly own: string }) {
  return <section className="sheet" aria-label="符合查找的操作" data-catalog-surface={catalog.surface}>
    {rows.length ? <table className="ledger catalog-found">
      <thead><tr><th scope="col">操作</th><th scope="col">{own}最近的记录</th><th scope="col" className="num">近 {catalog.days} 天的请求</th></tr></thead>
      <tbody>{rows.map(row => <tr key={row.id} data-operation={row.id} data-access={row.access}>
        <th scope="row"><OperationName name={row.name} path={row.path} marks={row.marks} href={row.href} blocked={row.blocked} /></th>
        <td data-phone={row.record.at ? "wide" : "hide"}><LatestRecord record={row.record} /></td>
        <td className="num" data-label={row.requests ? `近 ${catalog.days} 天的请求` : undefined}>{row.requests ? formatNumber(row.requests) : null}</td>
      </tr>)}</tbody>
    </table> : <div className="sheet-body"><p data-empty="operations">没有符合筛选的操作。</p></div>}
  </section>;
}

const RESULT = { ok: "成功", accepted: "被上游接受（HTTP 已接受）", failed: "失败" } as const;

function OperationPage({ operation, own }: { readonly operation: MemberCatalogOperation; readonly own: string }) {
  const scope = useMemberScope();
  const { access, action, needs, latest } = operation;
  const result = latest ? `${own}最近一次请求在 ${latest.at} ${RESULT[latest.state]}` : "";
  return <article className="catalog-operation" data-selected-operation={operation.id} data-access={access.code}>
    <Crumb steps={[{ label: scope.title("接口"), href: operation.closeHref, closes: true }]} />
    <PageHead title={operation.name} identity={operation.service} actions={action ? <Button asChild><a href={action.href} data-link="operation-action">{action.label}</a></Button> : null} />
    {access.code === "metadata-ready" ? null : <CatalogNote tone={access.tone} data-access={access.code}><span>{unread(access) ? "状态暂时无法读取，不能确认现在能否调用" : <>现在不能调用：<Reason access={access} service={operation.service} /></>}。{access.code === "exhausted" ? "需要更多额度请联系管理员。" : null}</span></CatalogNote>}
    {operation.mcp ? <McpToolsIsland choices={operation.mcp}/> : null}
    <section className="sheet" aria-labelledby="operation-example">
      <div className="sheet-head"><h2 id="operation-example">调用示例</h2></div>
      <div className="sheet-body catalog-example">
        <pre className="code" data-example=""><code>{operation.example.join("\n")}</code></pre>
        <dl className="facts wide">
          <div><dt>密钥</dt><dd>{needs.key}</dd></div>
          <div><dt>使用的连接</dt><dd>{needs.connection}{needs.personal.map(name => <span key={name} className="sub">{name}</span>)}</dd></div>
          <div><dt>额度</dt><dd>{needs.credit}</dd></div>
          {needs.otherRoutes.length ? <div><dt>其他方法</dt><dd className="mono">{needs.otherRoutes.map(route => <span key={route}>{route}</span>)}</dd></div> : null}
          {needs.aliases.length ? <div><dt>也接受的路径</dt><dd className="mono">{needs.aliases.map(alias => <span key={alias}>{alias}</span>)}</dd></div> : null}
        </dl>
      </div>
    </section>
    <section className="sheet" aria-label={own ? "我的请求" : "请求"}>
      <div className="rows"><div data-record-state={latest?.state ?? "none"}><div className="grow">
        {latest ? <><p>{latest.state === "failed" ? <StateWord tone="bad" label={result} /> : result}</p><p className="sub">近 {operation.days} 天共 {formatNumber(latest.requests)} 次</p></>
          : <p className="quiet">近 {operation.days} 天没有请求</p>}
      </div>{latest ? <a className="link" href={operation.requestsHref} data-dashboard-link="" data-link="operation-requests">{scope.view("requests")}</a> : null}</div></div>
      <p className="sheet-foot">{operation.success}</p>
    </section>
  </article>;
}

/** The member's catalog: what their live keys can call on one service now, and each operation's call example with their own latest record. */
export function MemberCatalogPage({ catalog }: { readonly catalog: MemberCatalogPageModel }) {
  const scope = useMemberScope(), account = Boolean(scope.service);
  const own = account ? "" : "我";
  if (catalog.operation) return <OperationPage operation={catalog.operation} own={own} />;
  if (catalog.surface === null) return <>
    {account ? <Crumb /> : null}
    <PageHead title="还没有可调用的操作" identity={scope.service?.display_name} />
    <section className="sheet" aria-label="没有有效的密钥" data-empty="services"><div className="sheet-body">
      <p>{account ? "这个服务账号" : "你"}没有有效的密钥。有了密钥后，这里会列出它能调用的操作。</p>
      <div><Button asChild><a href={catalog.keysHref}>前往密钥与客户端</a></Button></div>
    </div></section>
  </>;
  return <>
    {account ? <Crumb /> : null}
    <PageHead title={scope.title("接口")} identity={account ? "服务账号" : null} actions={<form method="get" action={catalog.search.action} data-dashboard-search="" role="search" aria-label="查找操作" className="catalog-find">
      {Object.entries(catalog.search.fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <OperationSearch q={catalog.q} placeholder="操作名或路径" /><ClearFilter href={catalog.search.clearHref} />
    </form>} />
    <PageTabs label="服务" current={catalog.surface} tabs={catalog.services} />
    {catalog.surfaceMissing ? <p className="note" role="alert" data-empty="service">{account ? "这个服务账号" : "你"}的有效密钥不含这个服务。下面是 {catalog.service} 的操作。</p> : null}
    {catalog.operationMissing ? <p className="note" role="alert" data-empty="operation">{catalog.service} 没有这个已接入的操作。</p> : null}
    <Stopped catalog={catalog} />
    {catalog.rows ? <Found catalog={catalog} rows={catalog.rows} own={own} /> : <Index catalog={catalog} />}
  </>;
}
