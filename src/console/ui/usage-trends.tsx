import type { ReactNode } from "react";
import { UsageComparisonIsland } from "./islands";
import { coverageData, type UsageSeriesControl } from "./usage-series";
import type { MediaUsageDailyPoint, UsageDailyPoint, UsageDailyResult } from "../../usage/types";
import { planLabels } from "../plan-labels";
import { formatNumber, formatUsdTicks, formatUsageSeconds } from "../format";
import type { UsageTrendRange } from "../../usage/usage-query";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from "./components/empty";
import { SECTION } from "../sections";
export interface UsageTrendsModel {
  range: UsageTrendRange;
  daily: UsageDailyResult;
  baseline?: {requests:number;tokens:number;model_measurements:number}|null;
  scopeLabel: string;
  initialMetric?: "count" | "tokens";
  filterLabel?: string;
  navigationUrl?: string;
  search?: string;
}
const number = formatNumber;
function measured(value: number, coverage: number, denominator: number, money = false, unit = "", opportunities = "次请求"): string {
  if (coverage === 0) return `${money ? "未提供" : "未记录"} · 覆盖 0/${number(denominator)}`;
  return `${money ? formatUsdTicks(value) : unit ? formatUsageSeconds(value) : number(value)} · 已记录 ${number(coverage)}/${number(denominator)} ${opportunities}`;
}
const zeroResponses = {requests: 0, ok_requests: 0, error_requests: 0, input_tokens: 0, cached_input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, total_tokens: 0, token_measurements: 0, provider_cost_usd_ticks: 0, cost_measurements: 0, api_equivalent_usd_ticks: 0, api_equivalent_measurements: 0};
const zeroMedia = {started_jobs: 0, completed_jobs: 0, failed_jobs: 0, expired_jobs: 0, outputs: 0, video_seconds: 0, output_measurements: 0, duration_measurements: 0, provider_cost_usd_ticks: 0, cost_measurements: 0};
/** These are complete SQL aggregates, never the displayed 100/250 detail rows. */
function sum<T extends Record<string, number>>(zero: T, rows: readonly T[]): T {
  const result = {...zero};
  for (const field of Object.keys(zero) as (keyof T)[]) result[field] = rows.reduce<number>((total, row) => total + row[field], 0) as T[keyof T];
  return result;
}
// Keep the service summary on the server. The chart receives only its own
// series, so a change of metric or legend selection cannot change report totals.
type ReportSeries = UsageSeriesControl & {
  summary: {count: number; value: number; recorded: number; opportunities: number; unit: string};
};

function CoverageNotice({model}: {model: UsageTrendsModel}) {
  const {daily, baseline}=model;
  const {requests,token_measurements}=sum(zeroResponses,daily.responses);
  const known=daily.responses.reduce((n,row)=>n+(row.model_measurements??0),0);
  const gaps=(total:number,models:number,tokens:number) => [
    models<total && `${number(total-models)} 次未记录模型`,
    tokens<total && `${number(total-tokens)} 次未记录令牌`
  ].filter(Boolean).join("，");
  const current=gaps(requests,known,token_measurements);
  const before=baseline && gaps(baseline.requests,baseline.model_measurements,baseline.tokens);
  if (!current && !before && baseline!==null) return null;
  return <aside className="measurement-gap" aria-label="计量完整性" data-unrecorded-models={requests-known} data-unrecorded-tokens={requests-token_measurements}
    data-baseline-requests={baseline?.requests} data-baseline-unrecorded-models={baseline ? baseline.requests-baseline.model_measurements : undefined}>
    {current && <div><strong>计量不完整</strong>　{current}。合计仅含已记录值。</div>}
    {before && baseline && <div>筛选前共 {number(baseline.requests)} 次请求，{before}。按模型搜索可能遗漏请求。</div>}
    {baseline===null && <div>无法核对筛选前的计量覆盖范围。</div>}
  </aside>;
}

function RangeTotals({daily, className = "usage-totals", children}: {daily: UsageDailyResult; className?: string; children?: ReactNode}) {
  const {requests, error_requests, total_tokens, token_measurements} = sum(zeroResponses, daily.responses);
  const {started_jobs, completed_jobs,failed_jobs} = sum(zeroMedia, daily.media);
  return <section className={className} aria-label="范围合计">
    <dl>
      {daily.responses.length > 0 && <>
        <div data-metric="requests"><dt>Responses 请求</dt><dd>{number(requests)}</dd></div>
        <div data-metric="failures"><dt>失败请求</dt><dd data-tone={error_requests ? "bad" : undefined}>{number(error_requests)}</dd></div>
        <div data-metric="tokens" {...coverageData({recorded: token_measurements, total: requests})}><dt>已记录令牌</dt><dd>{token_measurements ? number(total_tokens) : "未记录"}</dd></div>
      </>}
      {daily.media.length > 0 && <>
        <div data-metric="starts"><dt>媒体开始</dt><dd>{number(started_jobs)}</dd></div>
        <div data-metric="completions"><dt>媒体完成</dt><dd>{number(completed_jobs)}</dd></div>
        <div data-metric="media_failures"><dt>媒体失败</dt><dd>{number(failed_jobs)}</dd></div>
      </>}
    </dl>
    {children}
  </section>;
}

function ServiceBreakdown({series}: {series: readonly ReportSeries[]}) {
  return <dl className="usage-breakdown" aria-label="按服务计量">
    {series.map(({id, title, capability, summary}) => <div key={id}>
      <dt>{title}</dt>
      <dd>{capability ? "开始" : "请求"} <strong>{number(summary.count)}</strong></dd>
      <dd>{capability ? "输出" : "令牌"} <strong>{summary.recorded ? number(summary.value) : "未记录"}</strong>
        {summary.recorded < summary.opportunities && <span>覆盖 {number(summary.recorded)}/{number(summary.opportunities)} {summary.unit}</span>}
      </dd>
    </div>)}
  </dl>;
}

function responseSeries(plan: string, source: readonly UsageDailyPoint[], range: UsageTrendRange): ReportSeries {
  const presentation = planLabels(plan);
  const rows = range.days.map(day => source.find(row => row.day === day) ?? {...zeroResponses, day, plan_id: plan});
  const totals = sum(zeroResponses, source);
  return {
    summary: {count: totals.requests, value: totals.total_tokens, recorded: totals.token_measurements, opportunities: totals.requests, unit: "次请求"},
    id: `trend-data-${plan}`, plan, title: presentation.usageLabel,
    metrics: [
      {key: "requests", label: "请求", value: number(totals.requests)},
      {key: "failures", label: "失败", value: number(totals.error_requests)},
      {key: "tokens", label: "令牌", value: measured(totals.total_tokens, totals.token_measurements, totals.requests), coverage: {recorded: totals.token_measurements, total: totals.requests}}
    ],
    columns: ["请求", "失败", "令牌 · 覆盖"],
    rows: rows.map(row => ({day: row.day, current: row.day === range.to, count: row.requests, failure: row.error_requests, tokens: row.token_measurements > 0 ? row.total_tokens : null, values: [number(row.requests), number(row.error_requests), measured(row.total_tokens, row.token_measurements, row.requests)]}))
  };
}
const capabilityLabels = {image_generation: "生成图像", image_edit: "编辑图像", video_generation: "生成视频", video_edit: "编辑视频", video_extension: "延长视频"};
function mediaSeries(plan: string, capability: MediaUsageDailyPoint["capability"], source: readonly MediaUsageDailyPoint[], range: UsageTrendRange): ReportSeries {
  const presentation = planLabels(plan);
  const video = capability.startsWith("video");
  const opportunities = (row: typeof zeroMedia) => video ? row.completed_jobs + row.failed_jobs + row.expired_jobs : row.started_jobs;
  const rows = range.days.map(day => source.find(row => row.day === day) ?? {...zeroMedia, day, plan_id: plan, capability});
  const totals = sum(zeroMedia, source); const denominator = opportunities(totals);
  const measurement = (value: number, coverage: number, count: number, money = false, unit = "") => measured(value, coverage, count, money, unit, video ? "次终态" : "次请求");
  return {
    summary: {count: totals.started_jobs, value: totals.outputs, recorded: totals.output_measurements, opportunities: denominator, unit: video ? "次终态" : "次请求"},
    id: `trend-data-${plan}-${capability}`, plan, capability, title: `${presentation.clientLabel} · ${capabilityLabels[capability]}`,
    metrics: [
      {key: "starts", label: "开始", value: number(totals.started_jobs)},
      {key: "outcomes", label: "完成 / 失败 / 过期", value: `${number(totals.completed_jobs)} / ${number(totals.failed_jobs)} / ${number(totals.expired_jobs)}`},
      {key: "outputs", label: "输出", value: measurement(totals.outputs, totals.output_measurements, denominator), coverage: {recorded: totals.output_measurements, total: denominator}},
      ...(video ? [{key: "duration", label: "时长", value: measurement(totals.video_seconds, totals.duration_measurements, denominator, false, " 秒"), coverage: {recorded: totals.duration_measurements, total: denominator}}] : [])
    ],
    columns: ["开始", "完成 / 失败 / 过期", "输出 · 覆盖", ...(video ? ["秒 · 覆盖"] : [])],
    rows: rows.map(row => ({day: row.day, current: row.day === range.to, count: row.started_jobs, failure: row.failed_jobs, values: [number(row.started_jobs), `${number(row.completed_jobs)} / ${number(row.failed_jobs)} / ${number(row.expired_jobs)}`, measurement(row.outputs, row.output_measurements, opportunities(row)), ...(video ? [measurement(row.video_seconds, row.duration_measurements, opportunities(row), false, " 秒")] : [])]}))
  };
}
/** What every tab of the organization report shares: how completely the range was measured, and its
 * totals. The ledger holds Responses requests and media tasks only, so its request count is lower
 * than the request log's; the caption says so and leads to the log for the same dates. */
export function UsageOverview({model, requestsHref}: {model: UsageTrendsModel; requestsHref: string | null}) {
  const {daily} = model;
  const scope = <p className="caption">只计已放行的 Responses 请求和图像、视频任务，失败的也计。其他操作和被拒的请求在{requestsHref ? <a data-dashboard-link="" href={requestsHref}>请求记录</a> : "请求记录"}。</p>;
  return <>
    <CoverageNotice model={model}/>
    {daily.responses.length || daily.media.length ? <RangeTotals daily={daily} className="sheet usage-totals">{scope}</RangeTotals> : scope}
  </>;
}

export function UsageTrends({model, visibleSummary = false, sheets = false}: {model: UsageTrendsModel; visibleSummary?: boolean; sheets?: boolean}) {
  const {daily, range} = model;
  const filtered = Boolean(model.search || model.filterLabel);
  const plans = [...new Set(daily.responses.map(row => row.plan_id))];
  const mediaGroups = [...new Map(daily.media.map(row => [`${row.plan_id}:${row.capability}`, {plan: row.plan_id, capability: row.capability}])).values()];
  const series = [...plans.map(plan => responseSeries(plan, daily.responses.filter(row => row.plan_id === plan), range)),
    ...mediaGroups.map(({plan, capability}) => mediaSeries(plan, capability, daily.media.filter(row => row.plan_id === plan && row.capability === capability), range))];
  const labels: Record<string, string> = {"codex.responses": "Codex · Responses", "codex.responses_compact": "Codex · Compact"};
  const distinctSeries = series.map(item => series.filter(other => other.title === item.title).length > 1 ? {...item, title: labels[item.plan] ?? `${item.title} · ${item.plan}`} : item);
  const single=(visibleSummary || sheets) && range.key==="1d" && distinctSeries.length===1 ? distinctSeries[0] : undefined;
  const chart = single ? <details className="day-summary">
          <summary>{single.title} · 当日计量明细</summary>
          <dl className="usage-facts">{single.metrics.map(metric=><div key={metric.key} data-metric={metric.key} {...coverageData(metric.coverage)}><dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}</dl>
          {single.costHelp && <p className="caption">{single.costHelp}</p>}
        </details> : <UsageComparisonIsland control={{id: "usage-comparison", initialMetric: model.initialMetric,
          series: distinctSeries.map(({summary: _summary, ...chart}) => chart)}}/>;
  const empty = <Empty role="status" data-trend-empty={filtered ? "filter" : "none"}><EmptyHeader><EmptyTitle>{filtered ? "没有匹配的用量记录" : "暂无用量记录"}</EmptyTitle><EmptyDescription>{filtered ? `${range.from} 至 ${range.to} UTC 的记录中没有匹配项。请调整筛选条件或时间范围。` : `${range.from} 至 ${range.to} UTC 没有用量记录。`}</EmptyDescription></EmptyHeader></Empty>;
  const attributes = {id: SECTION.usageTrends, tabIndex: -1, "data-usage-range-label": `${range.from} 至 ${range.to} UTC`, "data-usage-search": model.search ?? ""};
  // The organization report lays the same facts out as sheets: the per-service chart on its 按服务
  // tab, with coverage and totals above the tabs (UsageOverview).
  if (sheets) return <section {...attributes} className="sheet usage-trends" aria-labelledby="usage-services-title">
      <h2 className="sr-only" id="usage-services-title">按服务</h2>
      {distinctSeries.length ? <>
        <div className="sheet-pad usage-plot">{chart}</div>
        {distinctSeries.length>1 && <ServiceBreakdown series={[...distinctSeries].sort((a,b)=>b.summary.count-a.summary.count)}/>}
      </> : <div className="sheet-pad">{empty}</div>}
    </section>;
  return <section {...attributes} className="usage-trends view-stack" aria-label="按日用量趋势">
    <h2 className="sr-only">{model.scopeLabel}</h2>{model.filterLabel && !visibleSummary ? <p className="usage-filter-context">{model.filterLabel}</p> : null}
    {visibleSummary && <CoverageNotice model={model}/>}
    {distinctSeries.length ? <>
      <div className="usage-plot">
        {visibleSummary && <RangeTotals daily={daily}/>}
        {chart}
      </div>
      {visibleSummary && distinctSeries.length>1 && <ServiceBreakdown series={[...distinctSeries].sort((a,b)=>b.summary.count-a.summary.count)}/> }
    </> : <div className="usage-empty-panel">{empty}</div>}

  </section>;
}
