import { UsageComparisonIsland } from "./islands";
import type { UsageSeriesControl } from "./usage-series";
import type { MediaUsageDailyPoint, UsageDailyPoint, UsageDailyResult } from "../../usage/types";
import { executionPlanPresentation } from "../../plans/execution-plans";
import { formatNumber, formatUsdTicks, formatUsageSeconds } from "../format";
import type { UsageTrendRange } from "../usage-query";
import type { ReactNode } from "react";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent, EmptyMedia } from "./components/empty";
import { Icon } from "./icon";
export interface UsageTrendsModel {
  range: UsageTrendRange;
  daily: UsageDailyResult;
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

function RangeTotals({daily}: {daily: UsageDailyResult}) {
  const {requests, total_tokens, token_measurements} = sum(zeroResponses, daily.responses);
  const models = daily.responses.reduce((count, row) => count + (row.model_measurements ?? 0), 0);
  const {started_jobs, completed_jobs} = sum(zeroMedia, daily.media);
  return <section className="usage-totals" aria-label="范围合计">
    <dl>
      {daily.responses.length > 0 && <>
        <div><dt>请求次数</dt><dd>
          <span>{number(requests)}</span>
          {models < requests && <span className="usage-coverage">已知模型 {number(models)}/{number(requests)} 次请求</span>}
        </dd></div>
        <div><dt>已记录令牌</dt><dd>
          <span>{token_measurements ? number(total_tokens) : "未记录"}</span>
          {token_measurements < requests && <span className="usage-coverage">覆盖 {number(token_measurements)}/{number(requests)} 次请求</span>}
        </dd></div>
      </>}
      {daily.media.length > 0 && <div><dt>媒体开始</dt><dd>{number(started_jobs)}</dd></div>}
      {!daily.responses.length && <div><dt>媒体完成</dt><dd>{number(completed_jobs)}</dd></div>}
    </dl>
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
  const presentation = executionPlanPresentation(plan);
  const rows = range.days.map(day => source.find(row => row.day === day) ?? {...zeroResponses, day, route_profile_id: plan});
  const totals = sum(zeroResponses, source);
  return {
    summary: {count: totals.requests, value: totals.total_tokens, recorded: totals.token_measurements, opportunities: totals.requests, unit: "次请求"},
    id: `trend-data-${plan}`, plan, title: presentation.usageLabel,
    metrics: [
      {label: "请求", value: number(totals.requests)},
      {label: "失败", value: number(totals.error_requests)},
      {label: "令牌", value: measured(totals.total_tokens, totals.token_measurements, totals.requests)}
    ],
    columns: ["请求", "失败", "令牌 · 覆盖"],
    rows: rows.map(row => ({day: row.day, current: row.day === range.to, count: row.requests, failure: row.error_requests, tokens: row.token_measurements > 0 ? row.total_tokens : null, values: [number(row.requests), number(row.error_requests), measured(row.total_tokens, row.token_measurements, row.requests)]}))
  };
}
const capabilityLabels = {image_generation: "生成图像", image_edit: "编辑图像", video_generation: "生成视频", video_edit: "编辑视频", video_extension: "延长视频"};
function mediaSeries(plan: string, capability: MediaUsageDailyPoint["capability"], source: readonly MediaUsageDailyPoint[], range: UsageTrendRange): ReportSeries {
  const presentation = executionPlanPresentation(plan);
  const video = capability.startsWith("video");
  const opportunities = (row: typeof zeroMedia) => video ? row.completed_jobs + row.failed_jobs + row.expired_jobs : row.started_jobs;
  const rows = range.days.map(day => source.find(row => row.day === day) ?? {...zeroMedia, day, route_profile_id: plan, capability});
  const totals = sum(zeroMedia, source); const denominator = opportunities(totals);
  const measurement = (value: number, coverage: number, count: number, money = false, unit = "") => measured(value, coverage, count, money, unit, video ? "次终态" : "次请求");
  return {
    summary: {count: totals.started_jobs, value: totals.outputs, recorded: totals.output_measurements, opportunities: denominator, unit: video ? "次终态" : "次请求"},
    id: `trend-data-${plan}-${capability}`, plan, capability, title: `${presentation.clientLabel} · ${capabilityLabels[capability]}`,
    metrics: [
      {label: "开始", value: number(totals.started_jobs)},
      {label: "完成 / 失败 / 过期", value: `${number(totals.completed_jobs)} / ${number(totals.failed_jobs)} / ${number(totals.expired_jobs)}`},
      {label: "输出", value: measurement(totals.outputs, totals.output_measurements, denominator)},
      ...(video ? [{label: "时长", value: measurement(totals.video_seconds, totals.duration_measurements, denominator, false, " 秒")}] : [])
    ],
    columns: ["开始", "完成 / 失败 / 过期", "输出 · 覆盖", ...(video ? ["秒 · 覆盖"] : [])],
    rows: rows.map(row => ({day: row.day, current: row.day === range.to, count: row.started_jobs, failure: row.failed_jobs, values: [number(row.started_jobs), `${number(row.completed_jobs)} / ${number(row.failed_jobs)} / ${number(row.expired_jobs)}`, measurement(row.outputs, row.output_measurements, opportunities(row)), ...(video ? [measurement(row.video_seconds, row.duration_measurements, opportunities(row), false, " 秒")] : [])]}))
  };
}
export function UsageTrends({model, emptyAction, className = "", visibleSummary = false}: {model: UsageTrendsModel; visibleSummary?: boolean; emptyAction?: ReactNode; className?: string}) {
  const {daily, range} = model;
  const filtered = Boolean(model.search || model.filterLabel);
  const plans = [...new Set(daily.responses.map(row => row.route_profile_id))];
  const mediaGroups = [...new Map(daily.media.map(row => [`${row.route_profile_id}:${row.capability}`, {plan: row.route_profile_id, capability: row.capability}])).values()];
  const series = [...plans.map(plan => responseSeries(plan, daily.responses.filter(row => row.route_profile_id === plan), range)),
    ...mediaGroups.map(({plan, capability}) => mediaSeries(plan, capability, daily.media.filter(row => row.route_profile_id === plan && row.capability === capability), range))];
  const labels: Record<string, string> = {"codex.responses": "Codex · Responses", "codex.responses_compact": "Codex · Compact", "codex.historical.responses": "Codex · 历史"};
  const distinctSeries = series.map(item => series.filter(other => other.title === item.title).length > 1 ? {...item, title: labels[item.plan] ?? `${item.title} · ${item.plan}`} : item);
  return <section id="usage-trends" tabIndex={-1} className={`usage-trends view-stack ${className}`} aria-label="按日用量趋势" data-usage-range-label={`${range.from} 至 ${range.to} UTC`} data-usage-search={model.search ?? ""}>
    <h2 className="sr-only">{model.scopeLabel}</h2>{model.filterLabel && !visibleSummary ? <p className="usage-filter-context">{model.filterLabel}</p> : null}
    {distinctSeries.length ? <>
      <div className="usage-plot">
        {visibleSummary && <RangeTotals daily={daily}/>}
        <UsageComparisonIsland control={{id: "usage-comparison", initialMetric: model.initialMetric,
          series: distinctSeries.map(({summary: _summary, ...chart}) => chart)}}/>
      </div>
      {visibleSummary && <ServiceBreakdown series={distinctSeries}/>}
    </> : <div className="usage-empty-panel">
      <Empty role="status" data-trend-empty=""><EmptyHeader>{emptyAction ? <EmptyMedia variant="icon"><Icon name="credentials"/></EmptyMedia> : null}<EmptyTitle>{emptyAction ? "添加上游连接，开始使用" : filtered ? "没有匹配的用量记录" : "暂无用量记录"}</EmptyTitle><EmptyDescription>{emptyAction ? "添加上游连接后，为成员配置密钥。用量会显示在这里。" : filtered ? `${range.from} 至 ${range.to} UTC 的记录中没有匹配项。请调整筛选条件或时间范围。` : `${range.from} 至 ${range.to} UTC 没有用量记录。`}</EmptyDescription></EmptyHeader>{emptyAction ? <EmptyContent>{emptyAction}</EmptyContent> : null}</Empty>
    </div>}

  </section>;
}
