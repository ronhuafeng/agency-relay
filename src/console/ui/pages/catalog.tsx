import { Fragment } from "react";
import type {
  CatalogCapabilityRow, CatalogOperationRow, CatalogPageModel, CatalogSourceRow, MemberCatalogPageModel, MemberCatalogRow, RecordState, RecordView, Tone
} from "../../catalog-data";
import { POLICY_BOUND_MS } from "../../../egress/settings";
import { formatNumber } from "../../format";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Label } from "../components/label";
import { NativeSelect, NativeSelectOption } from "../components/native-select";
import { ConfirmationFallback, confirmationAttributes } from "../fields";
import { Icon, type IconName } from "../icon";
import { StateWord } from "../timeline-list";
import { MemberPageHead } from "./member-home";
import { useMemberScope } from "../../member-scope";

const EGRESS_SETTLE_SECONDS = POLICY_BOUND_MS / 1000;
const STATE_LABEL: Record<RecordState | "all", string> = { all: "全部", ok: "最近成功", failed: "最近失败", denied: "被拒", none: "尚无记录" };
const TONE_ICON: Partial<Record<Tone, IconName>> = { ok: "check", bad: "close", warn: "revoke" };

/** A state word; the word carries the meaning, the glyph and color repeat it. */
function Word({ tone, label }: { readonly tone: Tone; readonly label: string }) {
  const icon = TONE_ICON[tone];
  return <span className="state-word" data-tone={tone}>{icon ? <Icon name={icon} /> : null}{label}</span>;
}

function Record({ record }: { readonly record: RecordView }) {
  return <span data-record-state={record.state}><Word tone={record.tone} label={record.label} /></span>;
}

/** The hidden fields that keep the page's other choices when one form changes its own. */
function Keep({ fields, omit }: { readonly fields: Record<string, string | null>; readonly omit: readonly string[] }) {
  return <>{Object.entries(fields).map(([name, value]) => value === null || omit.includes(name) ? null : <input key={name} type="hidden" name={name} value={value} />)}</>;
}

function ConnectionSelect({ catalog, id }: { readonly catalog: CatalogPageModel; readonly id: string }) {
  return <div className="catalog-field">
    <Label htmlFor={id}>{catalog.by === "source" ? "最近记录取自" : "连接"}</Label>
    <NativeSelect id={id} name="credential" defaultValue={catalog.connection?.value ?? ""}>
      <NativeSelectOption value="">全部连接</NativeSelectOption>
      {catalog.connections.map(choice => <NativeSelectOption key={choice.value} value={choice.value}>{choice.label}</NativeSelectOption>)}
    </NativeSelect>
  </div>;
}

function Scope({ catalog }: { readonly catalog: CatalogPageModel }) {
  const { connection, actions } = catalog;
  return <section className="sheet span-12" aria-label="范围">
    <div className="sheet-pad catalog-scope">
      <form method="get" action="/admin" data-dashboard-search="" className="catalog-scope-form" aria-label="选择连接">
        <input type="hidden" name="view" value="catalog" />
        <Keep fields={{ ...catalog.fields, q: catalog.q || null }} omit={["credential", "op"]} />
        <ConnectionSelect catalog={catalog} id="catalog-connection" />
        <Button type="submit" variant="outline">查看</Button>
      </form>
      {connection ? <div className="catalog-test" data-connection-test={connection.test.label}>
        <span className="caption">连接测试 · 用免费的模型目录读取走一遍真实准入</span>
        <span className="catalog-test-result"><Word tone={connection.test.tone} label={connection.test.label} /><span className="caption">{connection.test.detail}</span></span>
        {connection.status ? <span className="caption" data-connection-status="">连接{connection.status}</span> : null}
      </div> : <p className="caption catalog-test">选择一条连接，查看它的连接测试和经它的最近记录。</p>}
      {connection && actions ? "surface" in connection.retest
        ? <form method="post" action={actions.test} data-action="connection-test">
          <input type="hidden" name="credential" value={connection.value} />
          <input type="hidden" name="surface" value={connection.retest.surface} />
          <input type="hidden" name="return" value={catalog.href} />
          <Button type="submit" variant="outline">重新测试</Button>
        </form>
        : <p className="caption catalog-retest-blocked" data-retest="blocked">{connection.retest.blocked}</p> : null}
    </div>
    {catalog.denials.length ? <ul className="catalog-denials" aria-label="被拒">{catalog.denials.map(line => <li key={line}><Word tone="warn" label={line} /></li>)}</ul> : null}
  </section>;
}

function EgressActions({ source, catalog }: { readonly source: CatalogSourceRow; readonly catalog: CatalogPageModel }) {
  const actions = catalog.actions;
  if (!actions) return null;
  return <div className="catalog-actions">
    <form method="post" action={actions.egressTest} data-action="egress-test">
      <input type="hidden" name="upstream" value={source.id} />
      <input type="hidden" name="return" value={catalog.href} />
      <Button type="submit" variant="outline" size="sm">测试出口</Button>
    </form>
    {source.change ? <form method="post" action={actions.egress} data-action="egress-change"
      {...confirmationAttributes({ primary: source.change.confirmation, details: `${EGRESS_SETTLE_SECONDS} 秒内对所有 HTTP 请求生效；WebSocket 始终直连。之后可以再切换或恢复默认。` })}>
      <input type="hidden" name="upstream" value={source.id} />
      <input type="hidden" name="change" value={source.change.action} />
      <input type="hidden" name="egress" value={source.change.egress} />
      <input type="hidden" name="seq" value={String(source.seq)} />
      <input type="hidden" name="confirm" value="1" />
      <input type="hidden" name="return" value={catalog.href} />
      <ConfirmationFallback message={source.change.confirmation} />
      <Button type="submit" variant="outline" size="sm">{source.change.label}</Button>
    </form> : <span className="caption">代理未就绪，不能切换</span>}
  </div>;
}

function Sources({ catalog, sources }: { readonly catalog: CatalogPageModel; readonly sources: readonly CatalogSourceRow[] }) {
  return <section className="sheet span-12" aria-labelledby="catalog-sources">
    <div className="sheet-head"><h2 id="catalog-sources">上游来源与出口</h2></div>
    {/* Wide at every width: the scroller is a named, focusable region so the keyboard can reach its columns. */}
    <div className="catalog-scroll" role="region" aria-label="上游来源" tabIndex={0}>
      <table className="catalog-table">
        <thead><tr><th scope="col">来源</th><th scope="col" className="numeric">操作</th><th scope="col">当前出口</th><th scope="col">出口测试 · 代理</th><th scope="col">出口测试 · 直连</th><th scope="col">近 24 小时请求</th><th scope="col">出口操作</th></tr></thead>
        <tbody>{sources.map(source => <tr key={source.id} data-source={source.id}>
          <th scope="row"><span className="two-line"><a href={source.timelineHref} data-dashboard-link="">{source.label}</a><span className="technical caption">{source.origin}</span></span></th>
          <td className="numeric">{formatNumber(source.operations)}</td>
          <td data-egress={source.egress}><span className="two-line"><span>{source.egress}</span><span className="caption">{source.selection}</span></span></td>
          <td data-egress-test="proxy"><Word {...source.tests.proxy} /></td>
          <td data-egress-test="direct"><Word {...source.tests.direct} /></td>
          <td data-requests="">{source.requests ?? <span className="caption">尚无记录</span>}</td>
          <td><EgressActions source={source} catalog={catalog} /></td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="sheet-foot"><span className="caption">{`出口测试只检查来源是否可达，不使用任何连接。切换需要确认，${EGRESS_SETTLE_SECONDS} 秒内生效，只影响 HTTP；WebSocket 始终直连。`}</span></div>
  </section>;
}

function Filters({ catalog }: { readonly catalog: CatalogPageModel }) {
  const source = catalog.by === "source";
  return <div className="catalog-filters span-12">
    <form method="get" action="/admin" data-dashboard-search="" role="search" aria-label="筛选操作" className="catalog-search">
      <input type="hidden" name="view" value="catalog" />
      <Keep fields={catalog.fields} omit={source ? ["credential", "op"] : ["op"]} />
      <div className="catalog-field catalog-query">
        <Label htmlFor="catalog-q">筛选操作</Label>
        {/* No form-state restore: after Back the box must show the filter the page applies, not text typed before leaving. */}
        <Input id="catalog-q" type="search" name="q" defaultValue={catalog.q} maxLength={256} placeholder="操作名、路径或别名" autoComplete="off" />
      </div>
      {source ? <ConnectionSelect catalog={catalog} id="catalog-connection" /> : null}
      <Button type="submit" variant="outline">筛选</Button>
    </form>
    <nav className="chip-group" aria-label="最近记录">
      {(["all", "ok", "failed", "denied", "none"] as const).map(state => <a key={state} href={catalog.stateHrefs[state]} data-dashboard-link="" data-state-filter={state}
        aria-current={(catalog.state ?? "all") === state ? "true" : undefined}>{STATE_LABEL[state]} <b>{formatNumber(catalog.counts[state])}</b></a>)}
    </nav>
  </div>;
}

function OperationRow({ row, source }: { readonly row: CatalogOperationRow; readonly source: boolean }) {
  return <li className="catalog-row" data-operation={row.id} data-row="operation" aria-current={row.selected ? "true" : undefined}>
    <span className="catalog-name two-line">
      {row.href ? <a href={row.href} data-dashboard-link="">{row.name}</a> : <span>{row.name}</span>}
      <span className="technical caption">{row.service ? `${row.service} · ` : ""}{row.path}</span>
    </span>
    {source ? <span className="catalog-cell"><span className="catalog-label">能力：</span>{row.capability}</span> : null}
    <span className="catalog-cell">{row.protocol ? <><span className="catalog-label">协议：</span>{row.protocol}</> : <span className="caption">尚未接入</span>}</span>
    <span className="catalog-cell numeric">{row.credit === null ? null : <><span className="catalog-label">计额度：</span>{row.credit}</>}</span>
    <span className="catalog-cell">{row.evidence ? <><span className="catalog-label">能力实测：</span>{row.evidence}</> : null}{row.personalOnly ? <span className="caption catalog-personal">仅限个人连接</span> : null}</span>
    <span className="catalog-cell catalog-record"><Record record={row.record} /></span>
  </li>;
}

function Capability({ capability }: { readonly capability: CatalogCapabilityRow }) {
  const count = `${formatNumber(capability.operations.length)} 个操作${capability.personalOnly ? " · 仅限个人连接" : ""}`;
  return <details className="catalog-capability" data-capability={capability.id} open={capability.open}>
    <summary className="catalog-row" data-row="capability">
      <span className="catalog-name catalog-toggle"><Icon name="expand" /><span className="two-line"><strong>{capability.name}</strong><span className="caption">{count}</span></span></span>
      <span className="catalog-cell" /><span className="catalog-cell" />
      <span className="catalog-cell">{capability.evidence ? <><span className="catalog-label">能力实测：</span>{capability.evidence}</> : null}</span>
      <span className="catalog-cell catalog-record"><Record record={capability.record} /></span>
    </summary>
    <ul className="catalog-operations">{capability.operations.map(row => <OperationRow key={row.id} row={row} source={false} />)}</ul>
  </details>;
}

function Columns({ catalog, source }: { readonly catalog: CatalogPageModel; readonly source: boolean }) {
  return <div className="catalog-row catalog-columns" data-source-columns={source ? "true" : undefined} aria-hidden="true">
    <span>操作</span>{source ? <span>能力</span> : null}<span>协议</span><span className="numeric">计额度</span><span>能力实测</span><span>最近记录 · {catalog.recordScope}</span>
  </div>;
}

function Operations({ catalog }: { readonly catalog: CatalogPageModel }) {
  const source = catalog.by === "source";
  const empty = source ? !catalog.sourceGroups.length : !catalog.groups.length;
  const connected = catalog.connection ? `${catalog.connection.label} 可用的 ${formatNumber(catalog.totals.connected)} 个已接入操作。` : `Relay 已接入 ${formatNumber(catalog.totals.connected)} 个操作。`;
  return <section className={`sheet ${catalog.selection ? "span-8" : "span-12"} catalog-list`} aria-label={source ? "按来源的操作" : "操作"} data-catalog-by={catalog.by}>
    {empty ? <p className="timeline-empty" data-empty="operations">没有符合筛选的操作。</p> : <>
      <Columns catalog={catalog} source={source} />
      {source ? catalog.sourceGroups.map(group => <details key={group.id} className="catalog-capability" data-source={group.id} open={group.open}>
        <summary className="catalog-group-title catalog-toggle"><Icon name="expand" /><span>{group.label} · {formatNumber(group.operations.length)} 个操作{group.egress ? ` · ${group.egress}` : ""}</span></summary>
        <ul className="catalog-operations" data-columns="source">{group.operations.map(row => <OperationRow key={row.id} row={row} source />)}</ul>
      </details>)
        : catalog.groups.map(group => <section key={group.id} aria-labelledby={`catalog-group-${group.id}`} data-group={group.id}>
          <h3 className="catalog-group-title" id={`catalog-group-${group.id}`}>{group.name} · {formatNumber(group.capabilities.length)} 项能力</h3>
          {group.capabilities.map(capability => <Capability key={capability.id} capability={capability} />)}
        </section>)}
    </>}
    <div className="sheet-foot">
      <span className="caption">{connected}{catalog.totals.unconnected ? `另有 ${formatNumber(catalog.totals.unconnected)} 个上游操作尚未接入。` : ""}</span>
      {catalog.totals.unconnected ? <a className="text-link" href={catalog.coverageHref} data-dashboard-link="">{catalog.coverage ? "只看已接入的" : "显示尚未接入的"}</a> : null}
    </div>
  </section>;
}

function Selection({ catalog }: { readonly catalog: CatalogPageModel }) {
  const selection = catalog.selection!;
  return <aside className="sheet span-4 catalog-selection" aria-labelledby="catalog-operation" data-selected-operation={selection.id}>
    <div className="sheet-head"><h2 id="catalog-operation">{selection.name}</h2><a className="text-link" href={selection.closeHref} data-dashboard-link="">关闭</a></div>
    <div className="sheet-pad">
      {selection.routes.map(route => <p key={route} className="technical">{route}</p>)}
      <dl className="fact-list">{selection.facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd className={label === "也接受" ? "technical" : undefined}>{value}</dd></Fragment>)}
        <dt>上游参考</dt><dd className="technical">{selection.references.join("\n")}</dd>
      </dl>
    </div>
    <div className="sheet-head"><h3>{selection.scope}</h3></div>
    <div className="sheet-pad"><dl className="fact-list" data-operation-records="">{selection.records.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl></div>
    <div className="sheet-foot">
      <a className="text-link" href={selection.timelineHref} data-dashboard-link="" data-link="operation-timeline">这个操作的时间线<Icon name="arrow" /></a>
      {selection.requestsHref ? <a className="text-link" href={selection.requestsHref} data-dashboard-link="" data-link="operation-requests">请求记录<Icon name="arrow" /></a> : null}
    </div>
  </aside>;
}

/** The operation catalog: by capability or by upstream source, scoped to one connection or all. */
export function CatalogPage({ catalog }: { readonly catalog: CatalogPageModel }) {
  const source = catalog.by === "source";
  return <>
    <div className="catalog-head">
      <p className="page-intro">{source ? "按上游来源查看：请求从哪个出口离开，以及各来源的操作。" : "Relay 接受的每个操作，以及它经所选连接的最近记录。"}</p>
      <nav className="segmented" aria-label="分组方式">
        <a href={catalog.byHrefs.capability} data-dashboard-link="" aria-current={source ? undefined : "true"}>按能力</a>
        <a href={catalog.byHrefs.source} data-dashboard-link="" aria-current={source ? "true" : undefined}>按上游来源</a>
      </nav>
    </div>
    <div className="page-grid">
      {catalog.connectionMissing ? <p className="sheet sheet-pad span-12" role="alert" data-empty="connection">没有这条连接，或它已断开。下面是全部连接的记录。</p> : null}
      {catalog.selectionMissing ? <p className="sheet sheet-pad span-12" role="alert" data-empty="operation">没有这个已接入的操作。</p> : null}
      {source ? catalog.sources ? <Sources catalog={catalog} sources={catalog.sources} /> : null : <Scope catalog={catalog} />}
      <Filters catalog={catalog} />
      <Operations catalog={catalog} />
      {catalog.selection ? <Selection catalog={catalog} /> : null}
    </div>
  </>;
}

function MemberRow({ row }: { readonly row: MemberCatalogRow }) {
  return <li className="catalog-row" data-operation={row.id} data-row="operation" aria-current={row.selected ? "true" : undefined}>
    <span className="catalog-name two-line">
      <a href={row.href} data-dashboard-link="">{row.name}</a>
      <span className="technical caption">{row.path}</span>
    </span>
    <span className="catalog-cell"><span className="catalog-label">协议：</span>{row.protocol}</span>
    <span className="catalog-cell numeric"><span className="catalog-label">计额度：</span>{row.credit}</span>
    <span className="catalog-cell" data-access={row.now.code}><span className="catalog-label">现在：</span><StateWord tone={row.now.tone} label={row.now.label} /></span>
    <span className="catalog-cell catalog-record two-line"><Record record={row.record} />{row.note ? <span className="caption">{row.note}</span> : null}</span>
  </li>;
}

function MemberSelection({ catalog }: { readonly catalog: MemberCatalogPageModel }) {
  const selection = catalog.selection!;
  return <aside className="sheet span-4 catalog-selection" aria-labelledby="catalog-operation" data-selected-operation={selection.id}>
    <div className="sheet-head"><h2 id="catalog-operation">{selection.name}</h2><a className="text-link" href={selection.closeHref} data-dashboard-link="">关闭</a></div>
    <div className="sheet-pad">
      {selection.routes.map(route => <p key={route} className="technical">{route}</p>)}
      <dl className="fact-list">
        <dt>现在</dt><dd data-access={selection.now.code}><StateWord tone={selection.now.tone} label={selection.now.label} /></dd>
        {selection.facts.map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}
      </dl>
      {selection.action ? <Button asChild><a href={selection.action.href} data-link="operation-action">{selection.action.label}</a></Button> : null}
    </div>
    <div className="sheet-head"><h3>调用示例</h3></div>
    <div className="sheet-pad">
      <pre className="catalog-example" data-example=""><code>{selection.example.lines.join("\n")}</code></pre>
      <p className="caption">{selection.example.note}</p>
    </div>
    <div className="sheet-foot">
      <a className="text-link" href={selection.requestsHref} data-dashboard-link="" data-link="operation-requests">我对这个操作的请求<Icon name="arrow" /></a>
    </div>
  </aside>;
}

/** The member's catalog: the operations of one service their live keys reach, what each lets them do now and their own latest record. */
export function MemberCatalogPage({ catalog }: { readonly catalog: MemberCatalogPageModel }) {
  const service = Boolean(useMemberScope().service);
  const { totals } = catalog;
  const hidden = totals.personalOnly && !catalog.showAll && catalog.showHref;
  return <>
    <MemberPageHead section="catalog" view="catalog" intro={service ? "这个服务账号的密钥现在能调用哪些操作，以及最近调用它们的结果。" : "你的密钥现在能调用哪些操作，以及你最近调用它们的结果。"} />
    <div className="page-grid" data-catalog-scope="member">
      {catalog.surfaceMissing ? <p className="sheet sheet-pad span-12" role="alert" data-empty="service">{service ? "这个服务账号" : "你"}的有效密钥不含这个服务。下面是{totals.service}的操作。</p> : null}
      {catalog.selectionMissing ? <p className="sheet sheet-pad span-12" role="alert" data-empty="operation">{totals.service || "这个服务"}没有这个已接入的操作。</p> : null}
      {catalog.surface === null ? <section className="sheet span-12" aria-label="操作" data-empty="services">
        <p className="sheet-pad">还没有有效的密钥，所以没有可调用的操作。</p>
        <div className="sheet-foot"><span className="caption">创建一把密钥后，这里列出它能调用的操作。</span><a className="text-link" href={catalog.keysHref}>密钥与客户端<Icon name="arrow" /></a></div>
      </section> : <>
        <div className="catalog-filters span-12">
          <nav className="chip-group" aria-label="服务">
            {catalog.services.map(entry => <a key={entry.id} href={entry.href} data-dashboard-link="" data-service-tab={entry.id} aria-current={entry.current ? "true" : undefined}>{entry.label} <b>{formatNumber(entry.operations)}</b></a>)}
          </nav>
          <form method="get" action={catalog.search.action} data-dashboard-search="" role="search" aria-label="筛选操作" className="catalog-search">
            {Object.entries(catalog.search.fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
            <div className="catalog-field catalog-query">
              <Label htmlFor="catalog-q">筛选操作</Label>
              <Input id="catalog-q" type="search" name="q" defaultValue={catalog.q} maxLength={256} placeholder="操作名或路径" autoComplete="off" />
            </div>
            <Button type="submit" variant="outline">筛选</Button>
          </form>
        </div>
        <section className={`sheet ${catalog.selection ? "span-8" : "span-12"} catalog-list`} aria-label="操作" data-catalog-surface={catalog.surface}>
          {catalog.groups.length ? <>
            <div className="catalog-row catalog-columns" aria-hidden="true"><span>操作</span><span>协议</span><span className="numeric">计额度</span><span>现在</span><span>{service ? "最近的记录" : "我最近的记录"}</span></div>
            {catalog.groups.map(group => <section key={group.id} aria-labelledby={`catalog-group-${group.id}`} data-group={group.id}>
              <h3 className="catalog-group-title" id={`catalog-group-${group.id}`}>{group.name}</h3>
              <ul className="catalog-operations">{group.operations.map(row => <MemberRow key={row.id} row={row} />)}</ul>
            </section>)}
          </> : <p className="timeline-empty" data-empty="operations">没有符合筛选的操作。</p>}
          <div className="sheet-foot">
            <span className="caption" data-listed={totals.listed}>{totals.service} 下 {formatNumber(totals.operations)} 个操作{totals.personalOnly ? `，其中 ${formatNumber(totals.personalOnly)} 个需要个人订阅` : ""}。显示 {formatNumber(totals.listed)} 个。</span>
            {catalog.showHref ? <a className="text-link" href={catalog.showHref} data-dashboard-link="" data-show={hidden ? "all" : "reachable"}>{hidden ? "显示全部" : "只看能调用的"}</a> : null}
          </div>
        </section>
        {catalog.selection ? <MemberSelection catalog={catalog} /> : null}
      </>}
    </div>
  </>;
}
