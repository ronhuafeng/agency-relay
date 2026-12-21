import type { ReactNode } from "react";
import { formatNumber, formatRecentInstant } from "../../format";
import type { CompletionBucketPoint, CompletionTimeModel, CompletionWindow } from "../../completion-time";
import { COMPLETION_BUCKETS, COMPLETION_SAMPLE_MINIMUM } from "../../completion-time";
import type { RequestHistoryModel, RequestHistoryRecord } from "../../request-history";
import type { RequestFilterChoices, RequestSummary } from "../../request-summary";
import { denialReason } from "../../denial-reasons";
import { planLabels } from "../../plan-labels";
import { operationOfPlan } from "../../../catalog/catalog";
import { inventoryUrl, adminHref } from "../href";
import { InfoPopover } from "../components/info-popover";
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "../components/table";
import { RequestFiltersIsland } from "../islands";
import { TaskClose } from "../task-workspace";
import { RequestScope } from "../request-filters";
import { PathSegments } from "../path-segments";
import { RequestTrend } from "../request-trend";
import { StateWord } from "../timeline-list";
import { Icon } from "../icon";
import { SECTION } from "../../sections";

/** The read-only diagnosis every recorded request points to. */
const REQUEST_DIAGNOSIS_URL = "https://github.com/ronhuafeng/agency-relay/blob/main/docs/operate/debug-transport.md";
const DAY_MS = 86_400_000;

type Tone = "ok" | "bad" | "warn" | "no";
/** A record's result in the recent-record words: success, HTTP accepted, failure, unrecognized. */
function result(row: RequestHistoryRecord): { tone: Tone; label: string } {
  if (row.status === "ok") return row.accepted
    ? { tone: "no", label: `HTTP 已接受${row.upstreamStatus ? ` · ${row.upstreamStatus}` : ""}` }
    : { tone: "ok", label: `成功${row.upstreamStatus ? ` · ${row.upstreamStatus}` : ""}` };
  if (row.status === "error") return { tone: "bad", label: `失败${row.upstreamStatus ? ` · 上游 ${row.upstreamStatus}` : ""}` };
  return { tone: "warn", label: "未识别" };
}
const duration = (ms: number | null) => ms === null ? "未记录" : ms < 1000 ? `${formatNumber(ms)} ms` : `${(ms / 1000).toFixed(1)} 秒`;
const accountLabel = (row: RequestHistoryRecord) => row.serviceName ?? row.currentEmail ?? row.userId ?? "未记录";

/** `fact` and `state` are optional stable hooks (`data-fact`, `data-fact-state`); label and value are copy. */
function Fact({ label, fact, state, children }: { readonly label: string; readonly fact?: string; readonly state?: string; readonly children: ReactNode }) {
  return <div data-fact={fact} data-fact-state={state}><dt>{label}</dt><dd>{children}</dd></div>;
}

function RequestDetail({ row, model, connection }: { readonly row: RequestHistoryRecord; readonly model: RequestHistoryModel; readonly connection: string | null }) {
  const outcome = result(row);
  return <aside className="sheet span-4 request-detail" id={SECTION.requestDetail} tabIndex={-1} data-request-detail={row.id} aria-labelledby="request-detail-title">
    <div className="sheet-head"><h2 id="request-detail-title">{row.operation} · {outcome.label.split(" · ")[0]}</h2><TaskClose href={`${model.listUrl}#request-history`} label="收起请求详情"/></div>
    <div className="sheet-pad">
      <dl className="fact-list request-facts">
        <Fact label="记录 ID"><span className="technical">{row.id}</span></Fact>
        <Fact label="时间"><time dateTime={row.at}>{row.at.slice(0, 10)} {row.at.slice(11, 19)} UTC</time></Fact>
        <Fact label="账号">{row.userId ? <a href={adminHref("people",{kind:"everyone",person:row.userId},"person-detail")}>{accountLabel(row)}</a> : accountLabel(row)}</Fact>
        <Fact label="密钥">{row.keyId && row.userId ? <a href={adminHref("people",{kind:"everyone",person:row.userId,key:row.keyId},"key-detail")}>{row.currentKeyName ?? row.keyId}</a> : row.currentKeyName ?? "未记录"}</Fact>
        <Fact label="操作"><span className="two-line"><span>{row.operation}</span><code className="technical">{row.catalogMethod ? `${row.catalogMethod} ` : ""}{row.path ? <PathSegments path={row.path}/> : "路径未记录"}</code></span></Fact>
        <Fact label="连接">{row.credentialKey ? <a href={adminHref("credentials",{credential:row.credentialKey},"credential-detail")}>{connection ?? row.credentialId}</a> : row.credentialId ?? "个人连接或未记录"}</Fact>
        <Fact label="结果"><StateWord {...outcome} /></Fact>
        <Fact label="耗时" fact="latency" state={row.latencyMs === null ? "unrecorded" : String(row.latencyMs)}>{duration(row.latencyMs)}</Fact>
        <Fact label="总令牌">{row.tokens === null ? "未记录" : formatNumber(row.tokens)}</Fact>
      </dl>
      {row.status === "ok" ? null : <section aria-label="处理结果" className="request-outcome" data-error-code={row.errorCode ?? undefined} data-outcome-reason={row.reasonKind}>
        <p>{row.reason}</p>
      </section>}
    </div>
    <div className="sheet-head"><h3>本次请求的证据</h3></div>
    <div className="sheet-pad"><dl className="fact-list request-facts" aria-label="本次请求的证据">
      <Fact label="准入计次" fact="admission" state={model.detailAdmission === "unavailable" ? "unavailable" : model.detailAdmission ? `charged:${model.detailAdmission.credit_charge}` : "none"}>{model.detailAdmission === "unavailable" ? "暂时无法读取回执" : model.detailAdmission ? `${formatNumber(model.detailAdmission.credit_charge)} credits · 放行即计` : "未读到计次回执"}</Fact>
      <Fact label="上游 HTTP" fact="upstream-status" state={row.upstreamStatus === null ? "unrecorded" : String(row.upstreamStatus)}>{row.upstreamStatus ?? "未记录"}</Fact>
      <Fact label="Relay 终态" fact="relay-result" state={row.status === "ok" || row.status === "error" ? row.status : "unrecognized"}>{row.status === "ok" ? "记录成功" : row.status === "error" ? "记录失败" : "未识别"}</Fact>
      <Fact label="客户端结果" fact="client-result" state="client-check">需在客户端核对</Fact>
    </dl></div>
    <div className="sheet-head"><h3>前后</h3></div>
    <ul className="value-rows request-detail-links">
      {row.credentialId && row.credentialKey ? <li><a href={adminHref("timeline",{subject:`credential:${row.credentialId}`})} data-dashboard-link="">这条连接的时间线</a><Icon name="arrow"/></li> : null}
      {row.userId ? <li><a href={adminHref("timeline",{subject:`user:${row.userId}`})} data-dashboard-link="">这个账号的时间线</a><Icon name="arrow"/></li> : null}
      {row.userId ? <li><a href={adminHref("requests",{audit_user:row.userId},"request-history")}>此账号的全部请求</a><Icon name="arrow"/></li> : null}
      {row.requestId ? <li><a href={adminHref("requests",{audit_request_type:"correlation",audit_request:row.requestId},"request-history")}>同一关联编号的请求</a><Icon name="arrow"/></li> : null}
    </ul>
    <div className="sheet-foot">
      <a className="text-link" href={REQUEST_DIAGNOSIS_URL}>只读诊断说明</a>
      <InfoPopover id="request-detail-fields" label="记录字段与当前标签">
      <p>HTTP 状态不单独证明 SSE 终止成功或 WebSocket 会话完成；未记录时也不能判断提供商是否被调用。计量缺失或观测失败不单独证明客户任务失败。</p>
      <p>检查入口显示当前状态。记录未保存阶段耗时、终止事件或完整账本，当前标签也不是历史快照。</p>
      <dl className="usage-facts">
        <Fact label="内部审计记录 ID">{row.id}</Fact>
        <Fact label="请求关联标识">{row.requestId ?? "未记录可安全展示的标识"}（不能当作唯一记录 ID）</Fact>
        <Fact label="Execution Plan">{row.plan ?? "未记录可安全展示的标识"}</Fact>
        <Fact label="规范路径（记录）">{row.path ? <PathSegments path={row.path}/> : "未记录可安全展示的规范路径"}</Fact>
        <Fact label="请求方法（记录）" fact="method" state="unrecorded">未记录</Fact>
        <Fact label="当前目录方法">{row.catalogMethod ?? "当前目录无此项"}（当前标签，非历史快照）</Fact>
        <Fact label="服务名称">{row.service}（当前目录标签）</Fact>
        <Fact label="账号标识（记录）">{row.userId ?? "未记录"}</Fact>
        <Fact label={row.serviceName ? "当前服务账号名称" : "当前邮箱"}>{row.serviceName ?? row.currentEmail ?? "对象已删除或标签不可用"}（非历史快照）</Fact>
        <Fact label="密钥标识（记录）">{row.keyId ?? "未记录"}</Fact>
        <Fact label="当前密钥名称">{row.currentKeyName ?? "对象已删除或标签不可用"}（非历史快照）</Fact>
        <Fact label="上游凭据标识">{row.credentialId ?? "未记录"}</Fact>
        <Fact label="安全错误码">{row.errorCode ?? (row.unrecognizedError ? "未识别，不展示原始值" : "未记录")}</Fact>
        <Fact label="输入／缓存令牌">{row.inputTokens === null ? "未记录" : formatNumber(row.inputTokens)} / {row.cachedTokens === null ? "未记录" : formatNumber(row.cachedTokens)}</Fact>
        <Fact label="输出／推理令牌">{row.outputTokens === null ? "未记录" : formatNumber(row.outputTokens)} / {row.reasoningTokens === null ? "未记录" : formatNumber(row.reasoningTokens)}</Fact>
        <Fact label="上游金额原始值（ticks）">{row.costTicks === null ? "未记录" : formatNumber(row.costTicks)}（上游报告值，不是账单）</Fact>
      </dl>
    </InfoPopover></div>
  </aside>;
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(ms >= 10_000 ? 1 : 2).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}
function windowCopy(window: CompletionWindow): string {
  if (window.source === "recent") return "未选择日期，此图使用最近 24 个 UTC 小时。";
  if (window.source === "from") return "只选择了开始日期，此图从该日 00:00 UTC 起计算 48 小时。";
  if (window.source === "to") return "只选择了结束日期，此图计算到该日结束为止的 48 小时。";
  if (window.capped) return "所选 UTC 日期超过 48 小时。此图只显示其中最近的 48 小时，表格仍使用所选日期。";
  return "此图使用所选 UTC 日期内的成功记录。";
}
function CompletionChart({ model, retryHref }: { readonly model: CompletionTimeModel; readonly retryHref: string }) {
  const ready = model.state === "ready" ? model : null;
  return <section className="completion-chart" aria-label="完成时间" data-completion-chart="" data-completion-state={model.state} data-completion-reason={model.state === "not-applicable" ? model.reason : undefined} data-completion-minimum={COMPLETION_SAMPLE_MINIMUM} data-completion-window={ready?.window.source} data-completion-capped={ready ? String(ready.window.capped) : undefined} data-completion-window-start={ready?.window.start} data-completion-window-end={ready?.window.end} data-completion-plotted={ready ? String(ready.buckets.some(bucket => bucket.sufficient)) : undefined}>
    <header className="completion-chart-head"><h2>完成时间</h2>{ready && <p className="completion-chart-note">纵轴是记录耗时（秒），包含约 3 秒的首事件下限，不是纯输出时间。横轴是生成令牌（输出 + 推理）。</p>}</header>
    {model.state === "needs-plan" ? <p className="completion-chart-note">选择一条 Responses 路由后显示耗时分布。</p> : null}
    {model.state === "not-applicable" ? <p className="completion-chart-note">{model.reason === "request" ? "按精确请求标识筛选时不计算。" : "结果筛选为失败或未识别时不计算。"}</p> : null}
    {model.state === "unavailable" ? <p role="alert">暂时无法读取。<a href={retryHref}>重新读取</a></p> : null}
    {ready ? <><p className="completion-chart-note">{windowCopy(ready.window)}</p><CompletionPlot buckets={ready.buckets} /></> : null}
  </section>;
}
function CompletionPlot({ buckets }: { readonly buckets: readonly CompletionBucketPoint[] }) {
  const plotted = buckets.filter(bucket => bucket.sufficient && bucket.p90Ms !== null);
  const scale = Math.max(1, ...plotted.map(bucket => bucket.p90Ms ?? 0));
  const plotWidth = 360;
  const plotHeight = 96;
  const column = plotWidth / COMPLETION_BUCKETS.length;
  const yOf = (ms: number) => plotHeight * (1 - ms / scale);
  return <>
    {plotted.length ? <div className="completion-chart-frame"><div className="completion-chart-y" aria-hidden="true"><span>{seconds(scale)} 秒</span><span>{seconds(scale / 2)} 秒</span><span>0 秒</span></div><div><svg className="completion-plot" viewBox={`0 0 ${plotWidth} ${plotHeight}`} preserveAspectRatio="none" aria-hidden="true">
      {[0, 0.5, 1].map(fraction => <line key={fraction} className="completion-grid" x1={0} x2={plotWidth} y1={plotHeight * fraction} y2={plotHeight * fraction} />)}
      {buckets.map((bucket, index) => {
        if (!bucket.sufficient || bucket.p25Ms === null || bucket.p50Ms === null || bucket.p75Ms === null || bucket.p90Ms === null) return null;
        const x = column * index + column / 2;
        const y25 = yOf(bucket.p25Ms), y75 = yOf(bucket.p75Ms), y50 = yOf(bucket.p50Ms), y90 = yOf(bucket.p90Ms);
        return <g key={bucket.id}><line className="completion-extent" x1={x} x2={x} y1={y75} y2={y90} /><rect className="completion-interval" x={x - 9} y={Math.min(y25, y75)} width={18} height={Math.max(2, Math.abs(y25 - y75))} /><line className="completion-median" x1={x - 16} x2={x + 16} y1={y50} y2={y50} /></g>;
      })}
    </svg></div></div> : null}
    <div className="completion-chart-x" data-completion-aligned={plotted.length ? "plot" : "full"}>{buckets.map(bucket => <div key={bucket.id} data-completion-bucket={bucket.id} data-completion-sample={bucket.sufficient ? "ready" : "insufficient"} data-completion-count={bucket.count} data-p25={bucket.p25Ms ?? undefined} data-p50={bucket.p50Ms ?? undefined} data-p75={bucket.p75Ms ?? undefined} data-p90={bucket.p90Ms ?? undefined}><span>{bucket.label}</span><span>{bucket.count} 条{bucket.sufficient ? "" : "，样本不足"}</span>{bucket.sufficient && bucket.p25Ms !== null && bucket.p50Ms !== null && bucket.p75Ms !== null && bucket.p90Ms !== null ? <span className="sr-only">{`p25 ${seconds(bucket.p25Ms)} 秒，p50 ${seconds(bucket.p50Ms)} 秒，p75 ${seconds(bucket.p75Ms)} 秒，p90 ${seconds(bucket.p90Ms)} 秒`}</span> : <span className="sr-only">未绘制</span>}</div>)}</div>
    {plotted.length ? <ul className="completion-legend" aria-hidden="true"><li><span className="completion-interval-sample" />p25–p75</li><li><span className="completion-median-sample" />p50</li><li><span className="completion-extent-sample" />至 p90</li></ul> : null}
  </>;
}
const utcDay = (millis: number) => new Date(millis).toISOString().slice(0, 10);
const PERIODS = [[1, "1 天"], [7, "7 天"], [30, "30 天"]] as const;
const RESULTS = [["", "全部", "all"], ["ok", "成功", "ok"], ["error", "失败", "error"], ["unknown", "未识别", "unknown"]] as const;

/** The timeline window that covers the summary's days, read back from now. */
function timelineWindow(first: string, now: Date): "1d" | "7d" | "30d" {
  const days = (Date.parse(`${utcDay(now.getTime())}T00:00:00.000Z`) - Date.parse(`${first}T00:00:00.000Z`)) / DAY_MS + 1;
  return days <= 1 ? "1d" : days <= 7 ? "7d" : "30d";
}

function DenialSummary({ summary, query, now }: { readonly summary: RequestSummary; readonly query: RequestHistoryModel["query"]; readonly now: Date }) {
  const { denials, period } = summary;
  const subject = query.key ? `api_key:${query.key}` : query.credential ? `credential:${query.credential}` : null;
  const timeline = adminHref("timeline", { subject, kind_filter: "denials", window: timelineWindow(period.days[0]!, now) });
  return <aside className="sheet span-4 request-denials" aria-labelledby="request-denials-title" data-denial-summary={!summary.denialsApplicable ? "not-applicable" : denials === null ? "unavailable" : denials.total ? "denied" : "none"}>
    <div className="sheet-head"><h2 id="request-denials-title">被拒</h2>{summary.denialsApplicable && denials?.total ? <a className="text-link" href={timeline} data-dashboard-link="">时间线<Icon name="arrow"/></a> : null}</div>
    {!summary.denialsApplicable ? <p className="sheet-pad caption">被拒只按原因计数，没有记录编号；按编号查找时不汇总。</p>
      : denials === null ? <p className="sheet-pad" role="alert">被拒汇总暂时无法读取。</p>
      : <>
        <div className="sheet-pad">
          <strong className="request-denials-total" data-denials={denials.total}>{denials.total ? `至少 ${formatNumber(denials.total)} 次` : "0 次"}</strong>
          <p className="caption">{denials.total ? "这些请求在放行前被拒，不在请求列表里。同一实例的重复被拒合并计数，所以是下限。" : "所选时段没有被拒的请求。被拒的请求不在请求列表里。"}</p>
        </div>
        {denials.reasons.length ? <ul className="value-rows">{denials.reasons.map(row => <li key={row.reason} data-denial-reason={row.reason}>
          <span className="two-line"><span>{denialReason(row.reason)}</span><span className="caption">{formatNumber(row.keys)} 把密钥 · 最近 {formatRecentInstant(row.lastAt, now)}</span></span>
          <span className="request-denials-count">至少 {formatNumber(row.count)}</span>
        </li>)}</ul> : null}
      </>}
  </aside>;
}

function TrendSheet({ summary, href, failingHref }: {
  readonly summary: RequestSummary;
  readonly href: Parameters<typeof RequestTrend>[0]["href"];
  readonly failingHref: (plan: string) => string;
}) {
  const { period, trend, failing } = summary;
  const first = period.days[0]!, last = period.days.at(-1)!;
  return <section className="sheet span-8 request-trend" aria-labelledby="request-trend-title" data-trend-scope={summary.partial ? "partial" : "full"}>
    <div className="sheet-head"><h2 id="request-trend-title">请求趋势</h2><span className="caption">{first === last ? first : `${first} 至 ${last}`} UTC{period.source === "recent" ? " · 最近 7 天" : period.capped ? " · 所选日期的最近 30 天" : ""}</span></div>
    <div className="sheet-pad">
      {trend === null ? <p role="alert" data-read-state="unavailable">请求趋势暂时无法读取。</p> : <RequestTrend days={period.days} rows={trend} href={href}/>}
      {summary.partial ? <p className="caption">趋势只按日期和服务统计，不含账号、密钥和连接筛选。</p> : null}
    </div>
    {failing?.length ? <>
      <div className="sheet-head"><h3>失败最多</h3></div>
      <ul className="value-rows">{failing.map(row => <li key={row.plan}>
        <a href={failingHref(row.plan)} data-dashboard-link="">{operationOfPlan(row.plan)?.name ?? planLabels(row.plan).usageLabel}</a>
        <span className="caption">{formatNumber(row.failed)} 次失败 / {formatNumber(row.total)} 条</span>
      </li>)}</ul>
    </> : null}
  </section>;
}

export function RequestHistory({ model, completion, summary, choices, now, retryHref }: {
  readonly model: RequestHistoryModel; readonly completion: CompletionTimeModel; readonly summary: RequestSummary;
  readonly choices: RequestFilterChoices; readonly now: Date; readonly retryHref: string;
}) {
  const q = model.query;
  const list = (changes: Parameters<typeof inventoryUrl>[1], anchor: "request-history" | "" = "request-history") => inventoryUrl(model.listUrl, { audit_cursor: null, audit_direction: null, ...changes }, anchor);
  const today = utcDay(now.getTime());
  const connections = new Map(choices.connections.map(item => [item.id, item.name]));
  const filtered = Boolean(q.from || q.to || q.plan || q.user || q.key || q.credential || q.result || q.request || q.recordId);
  const counts = summary.results;
  const selected = Boolean(q.record);
  return <>
    <div className="request-head">
      <p className="page-intro">已放行的每一次请求{model.retentionDays === null ? "" : `，保留 ${model.retentionDays} 天`}。不保存提示词和响应内容。</p>
      <nav className="segmented" aria-label="时段">{PERIODS.map(([size, label]) => {
        const from = utcDay(now.getTime() - (size - 1) * DAY_MS);
        return <a key={size} href={list({ audit_from: from, audit_to: today })} data-dashboard-link="" aria-current={q.from === from && q.to === today ? "true" : undefined}>{label}</a>;
      })}</nav>
    </div>
    <div className="page-grid request-page">
      <div className="span-12 request-filter-sheet">
        <RequestFiltersIsland control={{action:new URL(model.listUrl, "https://console.invalid").pathname,query:q,services:model.services,retentionDays:model.retentionDays,connections:choices.connections,keys:choices.keys}} />
      </div>
      <TrendSheet summary={summary} href={({ from, to, failed }) => list({ audit_from: from, audit_to: to, audit_result: failed ? "error" : null })}
        failingHref={plan => list({ audit_plan: plan, audit_result: "error", audit_from: summary.period.days[0]!, audit_to: summary.period.days.at(-1)! })}/>
      <DenialSummary summary={summary} query={q} now={now}/>
      <div className="span-12 request-results">
        <nav className="chip-group" aria-label="结果">{RESULTS.map(([value, label, key]) =>
          <a key={key} href={list({ audit_result: value || null })} data-dashboard-link="" data-result-filter={key} aria-current={q.result === value ? "true" : undefined}>{label}{counts ? <b>{formatNumber(counts[key])}</b> : null}</a>)}</nav>
        {counts ? null : <span className="caption">按账号、密钥、连接或编号筛选时不显示计数。</span>}
      </div>
      {q.result !== "error" ? <div className="span-12"><CompletionChart model={completion} retryHref={retryHref} /></div> : null}
      <section className={`sheet ${selected ? "span-8" : "span-12"} request-collection`} aria-label="请求">
        <Table className="request-table" scrollLabel="保留的请求记录" role="table" aria-label="保留的请求记录"><colgroup><col className="request-time-column"/><col className="request-person-column"/><col className="request-operation-column"/><col className="request-result-column"/><col className="request-latency-column"/><col className="request-inspect-column"/></colgroup>
          <TableHeader role="rowgroup"><TableRow role="row"><TableHead scope="col">时间 · UTC</TableHead><TableHead scope="col">账号 · 密钥</TableHead><TableHead scope="col">操作</TableHead><TableHead scope="col">结果</TableHead><TableHead scope="col" className="number">耗时</TableHead><TableHead scope="col"><span className="sr-only">查看</span></TableHead></TableRow></TableHeader>
          <TableBody role="rowgroup">{model.rows.map(row => {
            const connection = row.credentialId ? connections.get(row.credentialId) : undefined;
            return <TableRow role="row" key={row.id} data-request-record={row.id} data-state={row.id === q.record ? "selected" : undefined}>
              <TableCell role="cell"><time dateTime={row.at} title={row.at}><span>{row.at.slice(11, 19)}</span><span>{row.at.slice(0, 10)}</span></time></TableCell>
              <TableCell role="cell"><span className="two-line"><span>{row.userId ? <a href={adminHref("people",{kind:"everyone",person:row.userId},"person-detail")}>{accountLabel(row)}</a> : accountLabel(row)}</span><span className="caption">{row.currentKeyName ?? row.keyId ?? "密钥未记录"}</span></span></TableCell>
              <TableCell role="cell"><span className="two-line"><span>{row.operation}</span><span className="caption">{[row.service, connection].filter(Boolean).join(" · ")}</span></span></TableCell>
              <TableCell role="cell"><StateWord {...result(row)}/></TableCell>
              <TableCell role="cell" className="number">{duration(row.latencyMs)}</TableCell>
              <TableCell role="cell"><a className="text-link request-record-link" data-dashboard-link="" data-task-link="" href={row.href} aria-label={`查看请求 ${row.id}`}>查看</a></TableCell>
            </TableRow>;
          })}</TableBody></Table>
        {!model.rows.length ? <p role="status" data-request-empty={filtered ? "filter" : "none"}>{filtered ? "没有符合筛选的保留记录。仅凭这次查询无法判断重新调用是否会重复执行。可以清除筛选查看其他记录。" : "没有保留的请求记录。不代表没有发生请求。"}</p> : null}
        <div className="sheet-foot">
          <span className="caption">{model.rows.length ? `显示 ${formatNumber(model.rows.length)} 条，按时间从新到旧。` : "按时间从新到旧。"}</span>
          {model.previousUrl || model.nextUrl || q.cursor ? <nav aria-label="请求记录分页" className="request-pagination">
            {model.previousUrl ? <a className="text-link" data-dashboard-link="" href={`${model.previousUrl}#request-history`}>较新记录</a> : null}
            {model.nextUrl ? <a className="text-link" data-dashboard-link="" href={`${model.nextUrl}#request-history`}>更早的请求</a> : null}
            {q.cursor ? <a className="text-link" data-dashboard-link="" href={`${inventoryUrl(model.listUrl, { audit_cursor: null, audit_direction: null })}#request-history`}>最新一页</a> : null}
          </nav> : null}
        </div>
      </section>
      {q.record ? model.detail ? <RequestDetail row={model.detail} model={model} connection={model.detail.credentialId ? connections.get(model.detail.credentialId) ?? null : null}/>
        : <aside className="sheet span-4 request-detail" id={SECTION.requestDetail} tabIndex={-1} role="status" data-request-missing="">
          <div className="sheet-head"><h2>未找到保留记录</h2><TaskClose href={`${model.listUrl}#request-history`} label="收起请求详情"/></div>
          <div className="sheet-pad"><p>这条内部记录可能未采集、已清理或不可用。查不到记录不代表没有发生请求。</p><p>仅凭这次查询无法判断重新调用是否会重复执行。</p><RequestScope retentionDays={model.retentionDays} id="request-missing-scope"/></div>
        </aside> : null}
    </div>
  </>;
}
