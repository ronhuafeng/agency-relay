import { useState } from "react";
import { Label } from "./components/label";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { Button } from "./components/button";
import { useEnhanced } from "./use-enhanced";
import { readUsageSeries, type UsageSeriesControl } from "./usage-series";
import { formatNumber } from "../format";

export interface UsageComparisonControl {
  readonly id: string;
  readonly range?: UsageSeriesControl["range"];
  readonly series: readonly UsageSeriesControl[];
  readonly initialMetric?: "count" | "tokens";
  readonly days?: readonly {readonly day: string; readonly current: boolean}[];
}
export function readUsageComparison(value: unknown): UsageComparisonControl | null {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string" || !("series" in value) || !Array.isArray(value.series)) return null;
  const initialMetric = "initialMetric" in value ? value.initialMetric : undefined;
  if (initialMetric !== undefined && initialMetric !== "count" && initialMetric !== "tokens") return null;
  const series: UsageSeriesControl[] = [];
  for (const item of value.series) {
    const control = readUsageSeries(item);
    if (!control) return null;
    series.push(control);
  }
  const range = readComparisonRange(value);
  if (range === null) return null;
  const days = readComparisonDays(value);
  if (!days) return null;
  if (!series.length) return {id: value.id, range, series, days, initialMetric};
  const first = value.series[0];
  const decoded = first && readUsageSeries({...first, range});
  return decoded ? {id: value.id, range: decoded.range, series, initialMetric} : null;
}
function readComparisonRange(value: object): UsageSeriesControl["range"] | null | undefined {
  if (!("range" in value) || value.range === undefined) return undefined;
  const item = value.range;
  if (!item || typeof item !== "object" || !("key" in item) || (item.key !== "1d" && item.key !== "7d" && item.key !== "30d") || !("href1" in item) || typeof item.href1 !== "string" || !("href7" in item) || typeof item.href7 !== "string" || !("href30" in item) || typeof item.href30 !== "string") return null;
  return {key: item.key, href1: item.href1, href7: item.href7, href30: item.href30};
}
function readComparisonDays(value: object): UsageComparisonControl["days"] | null {
  if (!("days" in value) || value.days === undefined) return [];
  if (!Array.isArray(value.days)) return null;
  const days: {day: string; current: boolean}[] = [];
  for (const row of value.days) {
    if (!row || typeof row !== "object" || typeof row.day !== "string" || typeof row.current !== "boolean") return null;
    days.push({day: row.day, current: row.current});
  }
  return days;
}
type Metric = "count" | "tokens" | "starts";
const metricLabels: Record<Metric, string> = {count: "请求（次）", tokens: "已记录令牌", starts: "媒体开始（次）"};
function valueOf(row: UsageSeriesControl["rows"][number], metric: Metric): number | null {
  return metric === "starts" ? row.count : row[metric] ?? null;
}
function dayLabel(row: UsageSeriesControl["rows"][number]): string {
  return `${row.day} UTC${row.current ? " · 未结束" : ""}`;
}
function pointValue(row: UsageSeriesControl["rows"][number], metric: Metric): string {
  if (metric === "tokens" && row.count === 0) return "没有请求记录";
  if (metric === "tokens" && row.values[2]) return row.values[2];
  const value = valueOf(row, metric);
  return value === null ? "未记录" : formatNumber(value);
}
function pointLabel(series: UsageSeriesControl, row: UsageSeriesControl["rows"][number], metric: Metric): string {
  return `${series.title} · ${dayLabel(row)} · ${metricLabels[metric]}：${pointValue(row, metric)}`;
}
/** Band and stack coordinates belong to the chart; categorical colors come from DTCG. */
export function UsageComparison({control}: {readonly control: UsageComparisonControl}) {
  const enhanced = useEnhanced();
  const responses = control.series.some(series => !series.capability);
  const media = control.series.some(series => Boolean(series.capability));
  const metrics: Metric[] = [...(responses ? ["count", "tokens"] as const : []), ...(media ? ["starts"] as const : [])];
  const [selectedMetric, setMetric] = useState<Metric>(control.initialMetric ?? "tokens");
  const metric: Metric = metrics.includes(selectedMetric) ? selectedMetric : "starts";
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [inspectedDay, setInspectedDay] = useState<string | null>(null);
  const days = control.series[0]?.rows ?? control.days ?? [];
  const inspectedIndex = days.findIndex(row => row.day === inspectedDay);
  const compatible = control.series.filter(series => metric === "starts" ? !!series.capability : !series.capability);
  const visible = compatible.filter(series => !hidden.includes(series.id));
  const tokenDays = metric === "tokens"
    ? visible.flatMap(series => series.rows.filter(day => day.count > 0)) : [];
  const showUnknownKey = tokenDays.some(day => day.tokens === null);
  const showZeroKey = tokenDays.some(day => day.tokens === 0);
  const colors = new Map(control.series.map((series, index) => [series.id, index % 6 + 1]));
  const dayValues = days.map((_, index) => visible.map(series => valueOf(series.rows[index], metric)));
  const samples = dayValues.flat().map(value => value ?? 0);
  const peak = samples.length ? Math.max(...samples) : 0;
  const targetStep = Math.max(1, peak / 4);
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const step = magnitude * [1, 2, 5, 10].find(multiple => multiple >= targetStep / magnitude)!;
  const maximum = Math.max(2, Math.ceil(peak / step)) * step;
  const ticks = Array.from({length: maximum / step + 1}, (_, index) => maximum - index * step);
  const band = 600 / days.length;
  const y = (value: number) => 142 - value * 134 / maximum;
  const tickAt = (index: number, count: number) => Array.from({length: Math.min(count, days.length)}, (_, tick) => Math.round(tick * (days.length - 1) / Math.max(1, Math.min(count, days.length) - 1))).includes(index);
  return <section className="usage-comparison" aria-label="用量比较">
    <div className="usage-chart-legend" aria-label="显示的服务">{control.series.map(series => <div key={series.id} className={compatible.includes(series) ? "usage-legend-item" : "sr-only"} aria-hidden={!compatible.includes(series) || undefined} data-trend-plan={series.plan} data-trend-capability={series.capability}>
      {compatible.includes(series) ? <Button type="button" variant="ghost" disabled={!enhanced} aria-pressed={!hidden.includes(series.id)} onClick={() => setHidden(hidden.includes(series.id) ? hidden.filter(id => id !== series.id) : [...hidden, series.id])}><svg viewBox="0 0 12 12" className="usage-series-swatch" aria-hidden="true"><rect width="12" height="12" data-series-color={colors.get(series.id)}/></svg>{series.title}</Button> : <span>{series.title}</span>}
      <dl className="sr-only usage-metrics">{series.metrics.map(metric => <div key={metric.label}><dt>{metric.label}</dt><dd>{metric.value}</dd></div>)}</dl>
    </div>)}{control.range ? <nav className="ranges usage-legend-range" aria-label="UTC 时间范围"><a href={control.range.href1} data-dashboard-link="" aria-current={control.range.key === "1d" ? "true" : undefined}>1 天</a><a href={control.range.href7} data-dashboard-link="" aria-current={control.range.key === "7d" ? "true" : undefined}>7 天</a><a href={control.range.href30} data-dashboard-link="" aria-current={control.range.key === "30d" ? "true" : undefined}>30 天</a></nav> : null}</div>
    {control.initialMetric && metrics.length > 1 ? <div className="usage-chart-context flex items-center gap-2">
      <Label htmlFor={`${control.id}-metric`}>图表指标</Label>
      <div className="w-fit"><NativeSelect id={`${control.id}-metric`} disabled={!enhanced} value={metric} onChange={event => {
        const next = metrics.find(value => value === event.currentTarget.value);
        if (next) { setMetric(next); setInspectedDay(null); }
      }}>{metrics.map(value => <NativeSelectOption key={value} value={value}>{metricLabels[value]}</NativeSelectOption>)}</NativeSelect></div>
      <span>UTC</span>
    </div> : <p className="usage-chart-context">{metricLabels[metric]} · UTC</p>}
    {days.length && visible.length ? <div className="usage-chart-frame" onKeyDown={event => {
      if (event.key === "Escape") setInspectedDay(null);
    }}>
      <div className="usage-chart-y" aria-hidden="true">{ticks.map(tick => <span key={tick}>{formatNumber(tick)}</span>)}</div>
      <div className="usage-chart-body"><svg className="usage-bar-plot" viewBox="0 0 600 150" preserveAspectRatio="none" role="group" aria-label={`分组柱状图 · ${metricLabels[metric]}`}>
        {ticks.map(tick => <path key={tick} className="usage-chart-grid" d={`M0 ${y(tick)} H600`}/>)}
        {days.map((dayRow, dayIndex) => {
          return <g key={dayRow.day} data-chart-day={dayRow.day} data-inspected={dayRow.day === inspectedDay || undefined}
            onClick={() => setInspectedDay(dayRow.day)} onFocus={() => setInspectedDay(dayRow.day)}>
            <rect aria-hidden="true" className="usage-day-hit" x={dayIndex * band} y="8" width={band} height="134"/>
            {visible.map((series, seriesIndex) => {
              const row = series.rows[dayIndex];
              const value = valueOf(row, metric);
              const measuredZero = metric === "tokens" && row.count > 0 && value === 0;
              const noRequests = metric === "tokens" && row.count === 0;
              const top = value ?? 0;
              const barWidth = band * .8 / visible.length;
              const left = dayIndex * band + band * .1 + seriesIndex * barWidth;
              return <g key={series.id} data-chart-series={series.id} data-daily-plan={series.plan} data-daily-capability={series.capability}>
                {value === null ? <rect className={noRequests ? "usage-day-hit" : "usage-unknown-mark"} x={left} y="134" width={Math.max(.5, barWidth - 1)} height="8" tabIndex={0} role="img" aria-label={pointLabel(series, row, metric)}/> : <rect className="usage-chart-bar" data-series-color={colors.get(series.id)} x={left} y={measuredZero ? y(0) - 1 : y(top)} width={Math.max(.5, barWidth - 1)} height={measuredZero ? 2 : y(0) - y(top)} tabIndex={0} role="img" aria-label={pointLabel(series, row, metric)}><title>{pointLabel(series, row, metric)}</title></rect>}
              </g>;
            })}
          </g>;
        })}
      </svg><div className="usage-chart-x" aria-hidden="true">{days.map((row, index) => <span key={row.day} data-tick-wide={tickAt(index,8)} data-tick-medium={tickAt(index,4)} data-tick-compact={tickAt(index,3)}><svg className="usage-day-tick" viewBox="0 0 12 6" width="12" height="6" focusable="false"><polygon points="3,1 9,1 11,5 1,5"/><polygon points="2,0 8,0 10,4 0,4"/></svg><span>{row.day.slice(5)}</span></span>)}</div></div>
      {inspectedIndex >= 0 ? <section className="usage-day-detail" aria-label="当日用量">
        <strong>{dayLabel(days[inspectedIndex])}</strong>
        <dl>{visible.map(series => <div key={series.id}>
          <dt>{series.title}</dt><dd>{pointValue(series.rows[inspectedIndex], metric)}</dd>
        </div>)}</dl>
      </section> : null}
    </div> : <p role="status">{days.length ? "选择上方服务以显示比较。" : "此范围暂无用量记录。"}</p>}
    {(showUnknownKey || showZeroKey) && <p className="caption" data-usage-marker-key="">
      {showZeroKey && "彩色短线表示已记录 0 个令牌。"}{showUnknownKey && "虚线框表示有请求，但未记录令牌。"}
    </p>}

  </section>;
}
