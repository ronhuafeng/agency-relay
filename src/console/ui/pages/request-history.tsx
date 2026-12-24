import { formatNumber, formatRecentInstant } from "../../format";
import { COMPLETION_SAMPLE_MINIMUM, type CompletionBucketPoint, type CompletionTimeModel } from "../../completion-time";
import { REQUEST_OPERATIONS, requestCredentialKey, type RequestHistoryModel, type RequestListModel } from "../../request-history";
import { recentRequestDays } from "../../request-period";
import type { RequestSummary } from "../../request-summary";
import { denialReason } from "../../denial-reasons";
import { operationOfPlan } from "../../../catalog/catalog";
import { accountHref, adminHref, inventoryUrl } from "../href";
import { Button } from "../components/button";
import { DashLink } from "../chrome";
import { RequestFiltersIsland } from "../islands";
import { Crumb } from "../crumb";
import { AccountName, Filters, PageHead, Segment } from "../page-parts";
import { ChargeFact, Fact, LatencyFact, OutcomeNote, recordIdentity, RequestOperation, RequestRow, TokenFact } from "../request-parts";
import { failureRate, RequestTrend } from "../request-trend";
import { Icon } from "../icon";
import { SECTION } from "../../sections";

/** The read-only diagnosis every recorded request points to. */
const REQUEST_DIAGNOSIS_URL = "https://github.com/ronhuafeng/agency-relay/blob/main/docs/operate/debug-transport.md";

type RecordModel = Extract<RequestHistoryModel, { state: "record" }>;
type Changes = Parameters<typeof inventoryUrl>[1];

function Unreadable({ retryHref }: { readonly retryHref: string }) {
  return <p className="note" role="alert" data-read-state="unavailable">暂时无法读取。<a href={retryHref}>重新读取</a></p>;
}

function RequestRecordPage({ record, charge, connection, listUrl }: RecordModel) {
  const credentialKey = requestCredentialKey(record);
  return <>
    <Crumb steps={[{ label: "请求记录", href: `${listUrl}#request-${record.id}`, closes: true }]} />
    <PageHead title={record.operation} identity={<time dateTime={record.at}>{recordIdentity(record)}</time>} />
    <OutcomeNote record={record} />
    <section className="sheet" aria-label="这次请求" data-request-detail={record.id}>
      <div className="sheet-body"><dl className="facts wide">
        <Fact label="账号"><a className="link" href={accountHref(record.userId)}><AccountName>{record.account}</AccountName></a></Fact>
        <Fact label="密钥"><a className="link" href={adminHref("people", { person: record.userId, key: record.keyId })}>{record.keyName}</a></Fact>
        <Fact label="上游连接">{credentialKey ? <a className="link" href={adminHref("credentials", { credential: credentialKey })}>{connection ?? record.credentialId}</a> : "个人连接"}</Fact>
        <LatencyFact record={record} />
        <TokenFact record={record} detailed />
        <ChargeFact charge={charge} />
        {record.costTicks === null ? null : <Fact label="上游金额（ticks）" fact="upstream-cost" state={String(record.costTicks)}>{formatNumber(record.costTicks)}，上游报告值，不是账单</Fact>}
      </dl></div>
      <p className="sheet-foot"><span>HTTP 状态不能证明客户端拿到了完整结果，需在客户端核对。</span><a className="link" href={REQUEST_DIAGNOSIS_URL}>诊断说明</a></p>
    </section>
    <section className="sheet" aria-labelledby="request-identifiers">
      <div className="sheet-head"><h2 id="request-identifiers">标识</h2>{record.requestId ? <DashLink className="link" href={adminHref("requests", { audit_request_type: "correlation", audit_request: record.requestId })}>同一请求 ID 的记录</DashLink> : null}</div>
      <div className="sheet-body"><dl className="pairs request-identifiers">
        <dt>记录 ID</dt><dd className="mono">{record.id}</dd>
        <dt>请求 ID</dt>{record.requestId ? <dd className="mono">{record.requestId}</dd> : <dd className="quiet">没有记录可安全展示的标识</dd>}
        {record.errorCode ? <><dt>错误码</dt><dd className="mono">{record.errorCode}</dd></> : null}
        <dt>接口</dt><dd className="mono">{record.method} {record.path}</dd>
        <dt>执行计划</dt><dd className="mono">{record.plan}</dd>
        <dt>账号</dt><dd className="mono">{record.userId}</dd>
        <dt>密钥</dt><dd className="mono">{record.keyId}</dd>
        {record.credentialId ? <><dt>上游连接</dt><dd className="mono">{record.credentialId}</dd></> : null}
      </dl></div>
      <p className="sheet-foot">标识是请求发生时记录的，名称、方法和路径按当前目录显示。</p>
    </section>
  </>;
}

function MissingRecord({ listUrl, retentionDays }: Extract<RequestHistoryModel, { state: "missing" }>) {
  return <>
    <Crumb steps={[{ label: "请求记录", href: listUrl, closes: true }]} />
    <PageHead title="没有这条请求记录" />
    <p className="note" data-request-missing="">{`记录只保留 ${retentionDays} 天，也可能没有采集到。查不到记录不代表没有发生请求，也不能据此判断重新调用会不会重复执行。`}</p>
  </>;
}

const seconds = (ms: number) => (ms / 1000).toFixed(ms >= 10_000 ? 1 : 2);

/** How long the successful requests of one Responses operation took, by the tokens they generated. */
function CompletionTimes({ model, retryHref, today }: { readonly model: NonNullable<CompletionTimeModel>; readonly retryHref: string; readonly today: string }) {
  const window = model.state === "ready" ? model.window : null;
  const latest = window && new Date(Date.parse(window.end) - 1).toISOString().slice(0, 10) === today;
  return <section className="sheet request-completion" aria-labelledby="request-completion-title" data-completion-chart="" data-completion-state={model.state} data-completion-minimum={COMPLETION_SAMPLE_MINIMUM}
    data-completion-capped={window ? String(window.capped) : undefined} data-completion-window-start={window?.start} data-completion-window-end={window?.end}>
    <div className="sheet-head"><h2 id="request-completion-title">完成时间</h2>{window ? <span className="quiet">{!window.capped ? "所选日期的成功请求" : latest ? "最近 48 小时的成功请求" : "所选日期最后 48 小时的成功请求"}</span> : null}</div>
    {model.state === "unavailable" ? <div className="sheet-body"><Unreadable retryHref={retryHref} /></div> : <>
      <div className="sheet-body"><CompletionTable buckets={model.buckets} /></div>
      <p className="sheet-foot">生成令牌含推理。耗时含约 3 秒的首事件下限，不是纯输出时间。</p>
    </>}
  </section>;
}

function CompletionTable({ buckets }: { readonly buckets: readonly CompletionBucketPoint[] }) {
  const scale = Math.max(1, ...buckets.map(bucket => bucket.p90Ms ?? 0));
  const at = (ms: number) => `${ms * 100 / scale}%`;
  return <table className="request-completion-table"><thead><tr><th scope="col">生成令牌</th><th scope="col">次数</th><th scope="col">p25–p75</th><th scope="col">p50</th><th scope="col">p90</th></tr></thead>
    <tbody>{buckets.map(({ id, label, count, p25Ms, p50Ms, p75Ms, p90Ms }) => {
      const sampled = p25Ms !== null && p50Ms !== null && p75Ms !== null && p90Ms !== null;
      return <tr key={id} data-completion-bucket={id} data-completion-sample={sampled ? "ready" : "insufficient"} data-completion-count={count}
        data-p25={p25Ms ?? undefined} data-p50={p50Ms ?? undefined} data-p75={p75Ms ?? undefined} data-p90={p90Ms ?? undefined}>
        <th scope="row">{label}</th><td className={sampled ? undefined : "quiet"}>{formatNumber(count)}</td>
        {sampled ? <>
          <td><span className="request-range" role="img" aria-label={`p25 ${seconds(p25Ms)} 秒，p75 ${seconds(p75Ms)} 秒`}>
            <span data-mark="tail" style={{ left: at(p75Ms), width: at(p90Ms - p75Ms) }} />
            <span data-mark="box" style={{ left: at(p25Ms), width: at(p75Ms - p25Ms) }} />
            <span data-mark="median" style={{ left: at(p50Ms) }} />
          </span></td>
          <td>{seconds(p50Ms)} 秒</td><td>{seconds(p90Ms)} 秒</td>
        </> : <><td className="quiet nowrap">样本不足</td><td /><td /></>}
      </tr>;
    })}</tbody></table>;
}

function Failing({ rows, retryHref, href }: { readonly rows: RequestSummary["failing"]; readonly retryHref: string; readonly href: (plan: string) => string }) {
  const name = (plan: string) => operationOfPlan(plan)?.name ?? plan;
  // Two services can have an operation of one name, so a repeated name is given with its service.
  const label = (plan: string) => rows!.some(row => row.plan !== plan && name(row.plan) === name(plan)) ? operationLabel(plan) : name(plan);
  return <section className="sheet request-failing" aria-labelledby="request-failing-title">
    <div className="sheet-head"><h2 id="request-failing-title">失败最多的操作</h2></div>
    {rows === null ? <div className="sheet-body"><Unreadable retryHref={retryHref} /></div>
      : <ul className="rows">{rows.map(row => <li key={row.plan} data-failing-plan={row.plan}><DashLink href={href(row.plan)}>
        <span>{label(row.plan)}</span><span className="link nowrap">{formatNumber(row.total)} 次中失败 {formatNumber(row.failed)} 次</span>
      </DashLink></li>)}</ul>}
  </section>;
}

const operationLabel = (plan: string) => REQUEST_OPERATIONS.find(item => item.id === plan)?.label ?? plan;

/** The timeline window that covers the days from `first`, read back from now. */
function timelineWindow(first: string, now: Date): "1d" | "7d" | "30d" {
  return (["1d", "7d"] as const).find(window => first >= recentRequestDays(Number.parseInt(window), now).audit_from) ?? "30d";
}

function Refusals({ model, now, retryHref }: { readonly model: RequestListModel; readonly now: Date; readonly retryHref: string }) {
  const { query, choices } = model, denials = model.summary!.denials;
  const subject = query.key ? `api_key:${query.key}` : query.user && choices.user ? `user:${choices.user.id}` : query.credential ? `credential:${query.credential}` : null;
  return <section className="sheet" aria-label="被拒" data-denial-summary={denials === null ? "unavailable" : denials.total ? "denied" : "none"} data-denials={denials?.total}>
    {denials === null ? <div className="sheet-body"><Unreadable retryHref={retryHref} /></div>
      : !denials.reasons.length ? <p className="sheet-body quiet" role="status" data-request-empty={choices.userMissing ? "account" : "denied"}>{choices.userMissing ? "没有这个账号。" : "所选时段没有被拒的请求。"}</p>
      : <table className="ledger request-refusals" aria-label="被拒的原因">
        <thead><tr><th scope="col">原因</th><th scope="col" className="num">次数</th><th scope="col" className="num">密钥</th><th scope="col">最近一次</th></tr></thead>
        <tbody>{denials.reasons.map(row => <tr key={row.reason} data-denial-reason={row.reason}>
          <th scope="row" className="name">{denialReason(row.reason)}</th>
          <td className="num" data-label="次数">至少 {formatNumber(row.count)}</td>
          <td className="num" data-label="密钥">{formatNumber(row.keys)}</td>
          <td data-label="最近一次"><time dateTime={row.lastAt}>{formatRecentInstant(row.lastAt, now)}</time></td>
        </tr>)}</tbody>
      </table>}
    <p className="sheet-foot"><span>{query.plan ? "拒绝按服务计数，这里包含这个服务的所有操作。" : ""}被拒的请求没有放行，所以没有记录 ID。计数可能有遗漏，所以次数是下限。</span>
      <DashLink className="link" href={adminHref("timeline", { subject, kind_filter: "denials", window: timelineWindow(model.period!.from, now) })}>时间线</DashLink></p>
  </section>;
}

function RequestList({ model, now, retryHref }: { readonly model: RequestListModel; readonly now: Date; readonly retryHref: string }) {
  const { query: q, period, summary, completion, choices } = model;
  const list = (changes: Changes) => inventoryUrl(model.listUrl, { audit_cursor: null, audit_direction: null, ...changes }, SECTION.requestHistory);
  const today = now.toISOString().slice(0, 10);
  const trend = summary?.trend ?? null;
  const observed = trend?.reduce((total, day) => total + day.observed, 0) ?? 0, failed = trend?.reduce((total, day) => total + day.failed, 0) ?? 0;
  // The trend counts every account and connection, so under one of them its sums are not the list's.
  const counted = trend !== null && !summary!.partial;
  const refused = summary?.denials ? `${summary.denials.total ? "至少 " : ""}${formatNumber(summary.denials.total)}` : null;
  const results = [
    { id: "all", label: "已放行", value: null, count: counted ? formatNumber(observed) : null },
    { id: "ok", label: "成功", value: "ok", count: counted ? formatNumber(observed - failed) : null },
    { id: "error", label: "失败", value: "error", count: counted ? formatNumber(failed) : null },
    // A refused request has no identifier to look up.
    ...(summary ? [{ id: "denied", label: "被拒", value: "denied", count: refused }] : [])
  ].map(({ value, ...choice }) => ({ ...choice, href: list({ audit_result: value }), current: (q.result || null) === value }));
  const ranges = [1, 7, 30].map(days => {
    const dates = recentRequestDays(days, now);
    // 7 days is the range of an address without dates.
    return { id: `${days}d`, label: `${days} 天`, href: list(days === 7 ? { audit_from: null, audit_to: null } : dates), current: period !== null && period.from === dates.audit_from && period.to === dates.audit_to };
  });
  const connections = new Map(choices.connections.map(item => [item.id, item.name]));
  const applied: Array<{ field: string; label: string; value: string; clear: Changes }> = [
    ...(q.requestType ? [{ field: "request", label: "请求 ID", value: q.request, clear: { audit_request: null, audit_request_type: null } }] : []),
    ...(q.user ? [{ field: "user", label: "账号", value: choices.user?.label ?? q.user, clear: { audit_user: null, audit_key: null } }] : []),
    ...(q.key ? [{ field: "key", label: "密钥", value: choices.keys.find(key => key.id === q.key)?.label ?? q.key, clear: { audit_key: null } }] : []),
    ...(q.credential ? [{ field: "credential", label: "上游连接", value: connections.get(q.credential) ?? q.credential, clear: { audit_credential: null } }] : []),
    ...(q.plan ? [{ field: "plan", label: "操作", value: operationLabel(q.plan), clear: { audit_plan: null } }] : []),
    ...((q.from || q.to) && period && !ranges.some(range => range.current) ? [{ field: "dates", label: "日期", value: period.from === period.to ? period.from : `${period.from} 至 ${period.to}`, clear: { audit_from: null, audit_to: null } }] : [])
  ];
  const denied = q.result === "denied";
  const narrowed = Boolean(q.from || q.to || q.plan || q.user || q.key || q.credential || q.result || q.request);
  return <>
    <RequestFiltersIsland control={{
      action: new URL(model.listUrl, "https://console.invalid").pathname, query: { ...q, from: period?.from ?? "", to: period?.to ?? "" }, narrowed,
      operations: REQUEST_OPERATIONS, connections: choices.connections.map(({ id, label }) => ({ id, label })), keys: choices.keys
    }} />
    <div className="toolbar" id={SECTION.requestHistory} tabIndex={-1} data-request-range={period ? `${period.from}/${period.to}` : "all"}>
      <Filters label="结果" options={results} />
      {q.request && !period ? null : <div className="end"><Segment label="时间范围" options={ranges} /></div>}
    </div>
    {applied.length ? <div className="toolbar request-applied">{applied.map(({ field, label, value, clear }) =>
      <Button key={field} asChild variant="outline"><DashLink href={list(clear)} data-applied-filter={field} aria-label={`取消${label}筛选：${value}`}><span>{label} {value}</span><Icon name="close" /></DashLink></Button>)}</div> : null}
    {denied ? <Refusals model={model} now={now} retryHref={retryHref} /> : <>
      {summary && !choices.userMissing && (trend === null || observed) ? <div className="request-charts">
        <section className="sheet request-trend" aria-labelledby="request-trend-title" data-trend-scope={summary.partial ? "partial" : "full"}>
          <div className="sheet-head"><h2 id="request-trend-title">每天的请求</h2>{observed ? <span className="quiet">{summary.partial ? "包含所有账号和连接，" : ""}失败率 {failureRate(failed, observed)}</span> : null}</div>
          {trend === null ? <div className="sheet-body"><Unreadable retryHref={retryHref} /></div> : <RequestTrend days={trend} tall={completion !== null} href={day => list({ audit_from: day, audit_to: day })} />}
        </section>
        {completion ? <CompletionTimes model={completion} retryHref={retryHref} today={today} />
          : summary.failing === null || summary.failing.length ? <Failing rows={summary.failing} retryHref={retryHref} href={plan => list({ audit_plan: plan, audit_result: "error" })} /> : null}
      </div> : null}
      <Records model={model} connections={connections} narrowed={narrowed} latestHref={list({})} />
    </>}
  </>;
}

function Records({ model, connections, narrowed, latestHref }: { readonly model: RequestListModel; readonly connections: ReadonlyMap<string, string>; readonly narrowed: boolean; readonly latestHref: string }) {
  const { query: q, choices, listUrl } = model, { rows, older, newer } = model.records!;
  const page = (cursor: string, direction: "older" | "newer") => inventoryUrl(listUrl, { audit_cursor: cursor, audit_direction: direction }, SECTION.requestHistory);
  const latest = <DashLink className="link" href={latestHref}>最新一页</DashLink>;
  const empty = q.cursor ? "position" : choices.userMissing ? "account" : narrowed ? "filter" : "none";
  return <section className="sheet" aria-label="请求">
    {rows.length ? <table className="ledger request-ledger" aria-label="保留的请求记录">
      <thead><tr><th scope="col">时间（UTC）</th><th scope="col">账号与密钥</th><th scope="col">操作</th><th scope="col">结果</th><th scope="col" className="num">耗时</th></tr></thead>
      <tbody>{rows.map(row => <RequestRow key={row.id} row={row} href={inventoryUrl(listUrl, { record: row.id })}>
        <td className="request-account"><AccountName>{row.account}</AccountName><p className="sub">{row.keyName}</p></td>
        <RequestOperation row={row} via={row.credentialId ? connections.get(row.credentialId) ?? row.credentialId : "个人连接"} />
      </RequestRow>)}</tbody>
    </table> : <p className="sheet-body quiet" role="status" data-request-empty={empty}>{
      empty === "position" ? <span>这个分页位置已失效。{latest}</span>
        : empty === "account" ? "没有这个账号。"
        : empty === "filter" ? "没有符合条件的请求。查不到记录不代表没有发生请求。"
        : "最近 7 天没有请求记录。查不到记录不代表没有发生请求。"}</p>}
    <div className="sheet-foot"><span>{`记录保留 ${model.retentionDays} 天，不含提示词和响应内容。`}</span>
      {rows.length && (newer || older || q.cursor) ? <nav className="request-pagination" aria-label="请求记录分页">
        {newer ? <DashLink className="link" href={page(newer, "newer")}>较新记录</DashLink> : null}
        {older ? <DashLink className="link" href={page(older, "older")}>更早的请求</DashLink> : null}
        {q.cursor ? latest : null}
      </nav> : null}</div>
  </section>;
}

export function RequestHistory({ model, now, retryHref }: { readonly model: RequestHistoryModel; readonly now: Date; readonly retryHref: string }) {
  switch (model.state) {
    case "record": return <RequestRecordPage {...model} />;
    case "missing": return <MissingRecord {...model} />;
    case "list": return <RequestList model={model} now={now} retryHref={retryHref} />;
  }
}
