import { useState, type KeyboardEvent } from "react";
import { formatNumber } from "../format";
import { useEnhanced } from "./use-enhanced";

export type UsageMetric = "tokens" | "requests" | "tasks";
interface SeriesTotal { readonly value: string; readonly note?: string; readonly missing?: string }
/** One service's responses, or one kind of image and video task. `color` belongs to the service or kind, not to its rank. */
export interface UsageSeries {
  readonly id: string;
  readonly kind: "service" | "task";
  readonly name: string;
  readonly color: number;
  readonly days: readonly { readonly count: number; readonly failures: number; readonly recorded: number; readonly tokens: number | null }[];
  /** Requests, or tasks started. */
  readonly requests: number;
  /** How many of the requests recorded tokens, or of the completed tasks their output. */
  readonly recorded: number;
  readonly opportunities: number;
  readonly totals: { readonly [M in UsageMetric]?: SeriesTotal };
  /** The page lists this series as several rows, so its key carries their total. */
  readonly split?: boolean;
}
export interface UsageComparisonControl {
  readonly id: string;
  readonly initialMetric: "requests" | "tokens";
  readonly days: readonly { readonly day: string; readonly current: boolean }[];
  readonly series: readonly UsageSeries[];
  /** The organization's sheet, whose foot names what is counted; without it the chart belongs to the sheet around it. */
  readonly sheet?: { readonly id: string; readonly requestsHref: string | null };
}

const METRIC_NAMES: Record<UsageMetric, string> = { tokens: "令牌", requests: "请求", tasks: "图像和视频任务" };
type Day = UsageSeries["days"][number];
const valueOf = (day: Day, metric: UsageMetric): number => metric === "tokens" ? day.tokens ?? 0 : day.count;

/** Everything one day's bar stands for, in a sentence. */
function daySentence({ day, current }: UsageComparisonControl["days"][number], index: number, metric: UsageMetric, series: readonly UsageSeries[]): string {
  const date = current ? `${day}（到目前为止）` : `${day} `;
  const active = series.map(item => ({ name: item.name, ...item.days[index]! })).filter(item => item.count > 0);
  const total = active.reduce((sum, item) => sum + (metric === "tokens" ? item.tokens ?? 0 : item.count), 0);
  const count = formatNumber(active.reduce((sum, item) => sum + item.count, 0));
  if (metric === "tasks") return active.length ? `${date}开始了 ${count} 个任务：${active.map(item => `${item.name} ${formatNumber(item.count)} 个`).join("，")}。` : `${date}没有开始任务。`;
  if (!active.length) return `${date}没有请求。`;
  if (metric === "requests") return `${date}有 ${count} 次请求：${active.map(item => `${item.name} ${formatNumber(item.count)} 次${item.failures ? `（${formatNumber(item.failures)} 次失败）` : ""}`).join("，")}。`;
  if (active.every(item => item.tokens === null)) return `${date}有 ${count} 次请求，没有记录令牌。`;
  return `${date}记录了 ${formatNumber(total)} 令牌：${active.map(item => item.tokens === null ? `${item.name} 未记录（${formatNumber(item.count)} 次请求）`
    : `${item.name} ${formatNumber(item.tokens)}${item.recorded < item.count ? `（${formatNumber(item.count)} 次请求中 ${formatNumber(item.recorded)} 次有记录）` : ""}`).join("，")}。`;
}

/** Three or four gridlines on a round step. */
function axis(peak: number): number[] {
  const target = Math.max(1, peak / 3), magnitude = 10 ** Math.floor(Math.log10(target));
  const step = magnitude * [1, 2, 5, 10].find(multiple => multiple >= target / magnitude)!;
  const count = Math.max(2, Math.ceil(peak / step));
  return Array.from({ length: count + 1 }, (_, index) => (count - index) * step);
}

/** Days next to each other share one label. */
function runs(days: readonly boolean[]): { start: number; end: number }[] {
  return days.flatMap((marked, start) => !marked || days[start - 1] ? [] : [{ start, end: (index => index < 0 ? days.length : index)(days.indexOf(false, start)) }]);
}

const WIDTH = 700, MARK = 2;
/** Drawn in CSS pixels vertically, so a mark keeps its height; the width stretches with the sheet. */
function DailyBars({ days, all, series, metric, height, inspected, onInspect }: {
  readonly days: UsageComparisonControl["days"]; /** Every series of the metric, which a day's sentence counts; `series` are the ones drawn. */ readonly all: readonly UsageSeries[]; readonly series: readonly UsageSeries[]; readonly metric: UsageMetric; readonly height: number;
  readonly inspected: number; readonly onInspect: (index: number) => void;
}) {
  const totals = days.map((_, index) => series.reduce((sum, item) => sum + valueOf(item.days[index]!, metric), 0));
  const ticks = axis(Math.max(0, ...totals)), maximum = ticks[0]!;
  const band = WIDTH / days.length, bar = band * (days.length > 7 ? .64 : height > 160 ? .48 : .4);
  // A day with requests of which none recorded tokens is not a day of zero tokens.
  const state = days.map((_, index) => {
    if (metric !== "tokens" || totals[index]! > 0) return null;
    const active = series.map(item => item.days[index]!).filter(day => day.count > 0);
    return !active.length ? null : active.every(day => day.tokens === null) ? "unknown" : "zero";
  });
  const labelled = days.length <= 7;
  // The chart is one Tab stop on the inspected day, or the latest; the arrow keys move between days.
  const tabStop = inspected >= 0 ? inspected : days.length - 1;
  const move = (event: KeyboardEvent<SVGGElement>, from: number) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: days.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll<SVGGElement>("[data-chart-day]")[to]?.focus();
  };
  const tickAt = (index: number, count: number) => Array.from({ length: count }, (_, tick) => Math.round(tick * (days.length - 1) / (count - 1))).includes(index);
  return <>
    <div className="usage-chart-y sub" aria-hidden="true">{ticks.map(tick => <span key={tick}>{formatNumber(tick)}</span>)}</div>
    <div className="usage-chart-plot">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} preserveAspectRatio="none" role="group" aria-label={`每日${METRIC_NAMES[metric]}柱状图`} data-usage-plot={metric}>
        {ticks.map(tick => <path key={tick} data-axis={tick === 0 ? "" : undefined} d={`M0 ${height - tick / maximum * height}H${WIDTH}`} />)}
        {days.map((day, index) => {
          let base = height;
          return <g key={day.day} data-chart-day={day.day} data-inspected={index === inspected || undefined} role="img" tabIndex={index === tabStop ? 0 : -1}
            aria-label={daySentence(day, index, metric, all)} onKeyDown={event => move(event, index)} onClick={() => onInspect(index)} onFocus={() => onInspect(index)}>
            <rect data-day-band="" x={index * band} y="0" width={band} height={height} />
            {series.map(item => {
              const value = valueOf(item.days[index]!, metric), zero = state[index] === "zero" && item.days[index]!.tokens === 0;
              if (!value && !zero) return null;
              // Stacked bars part by a hairline of the sheet; the smallest amount still shows.
              const gap = base < height && value / maximum * height > 2 * MARK ? MARK : 0;
              const size = Math.max(MARK, value / maximum * height - gap);
              base -= gap + size;
              return <rect key={item.id} data-chart-series={item.id} data-series-color={item.color} x={index * band + (band - bar) / 2} y={base} width={bar} height={size} />;
            })}
            {state[index] === "unknown" ? <rect data-unknown-mark="" x={index * band + (band - bar) / 2} y={height - 10} width={bar} height="10" /> : null}
          </g>;
        })}
      </svg>
      {labelled ? (["unknown", "zero"] as const).flatMap(kind => runs(state.map(value => value === kind)).map(({ start, end }) =>
        <span key={`${kind}-${start}`} className="sub" data-mark-label={kind} aria-hidden="true" style={{ left: `${(start + end) / 2 / days.length * 100}%` }}>{kind === "unknown" ? "未记录" : "0"}</span>)) : null}
    </div>
    <div className="usage-chart-x sub" data-days={days.length} aria-hidden="true">{days.map(({ day, current }, index) =>
      <span key={day} data-inspected={index === inspected || undefined} data-tick={labelled || tickAt(index, 4) ? "all" : tickAt(index, 7) ? "wide" : undefined}><span>{current ? "今天" : labelled ? `${Number(day.slice(8))}日` : day.slice(5)}</span></span>)}</div>
    {inspected >= 0 ? <p data-usage-day="">{daySentence(days[inspected]!, inspected, metric, all)}</p> : null}
    {!labelled && state.some(Boolean) ? <p className="sub" data-usage-marker-key="">{state.includes("unknown") ? "虚线框表示有请求，但没有记录令牌。" : ""}{state.includes("zero") ? "贴着横轴的短线表示记录到 0 个令牌或用量很小。" : ""}</p> : null}
  </>;
}

export function UsageComparison({ control }: { readonly control: UsageComparisonControl }) {
  const enhanced = useEnhanced();
  const { days, sheet, initialMetric } = control;
  const metrics: UsageMetric[] = [
    ...(control.series.some(series => series.kind === "service") ? [initialMetric, initialMetric === "tokens" ? "requests" as const : "tokens" as const] : []),
    ...(control.series.some(series => series.kind === "task") ? ["tasks" as const] : [])
  ];
  const [metric, setMetric] = useState<UsageMetric>(metrics[0]!);
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [inspected, setInspected] = useState(-1);
  const series = control.series.filter(item => (item.kind === "task") === (metric === "tasks"));
  const visible = series.filter(item => !hidden.includes(item.id));
  const charted = days.length > 1;
  const segment = metrics.length > 1 ? <div className="segment" role="group" aria-label="图表指标">
    {metrics.map(value => <button key={value} type="button" disabled={!enhanced} aria-pressed={value === metric} data-usage-metric={value} onClick={() => { setMetric(value); setInspected(-1); }}>{METRIC_NAMES[value]}</button>)}
  </div> : null;
  const toggle = (id: string) => setHidden(hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id]);
  const hooks = (item: UsageSeries) => ({ "data-usage-series": item.id, "data-count": item.requests, "data-recorded": item.recorded, "data-opportunities": item.opportunities });
  const swatch = (item: UsageSeries) => <i data-series-color={item.color} aria-hidden="true" />;
  const chart = charted ? <div className="usage-chart" data-chart-size={sheet ? "large" : undefined} onKeyDown={event => { if (event.key === "Escape") setInspected(-1); }}>
    {visible.length ? <DailyBars days={days} all={series} series={visible} metric={metric} height={sheet ? 200 : 160} inspected={inspected} onInspect={setInspected} />
      : <p className="quiet" role="status">选中一{metric === "tasks" ? "种任务" : "个服务"}后显示图表。</p>}
  </div> : null;
  if (!sheet) return <>
    <div className="toolbar">{segment}<div className="usage-legend end" role="group" aria-label={metric === "tasks" ? "图中的任务" : "图中的服务"}>
      {series.map(item => <button key={item.id} type="button" className="usage-key" disabled={!enhanced} aria-pressed={!hidden.includes(item.id)} onClick={() => toggle(item.id)} {...hooks(item)}>
        {swatch(item)}{item.name}{item.split ? <span className="quiet">{item.totals[metric]!.value}</span> : null}</button>)}
    </div></div>
    {chart}
  </>;
  return <>
    {segment ? <div className="toolbar">{segment}</div> : null}
    <section className="sheet" id={sheet.id} tabIndex={-1} aria-label={`每日${METRIC_NAMES[metric]}`}>
      <div className="sheet-body"><div className={charted ? "split aside usage-split" : undefined}>
        {chart}
        <ul className="rows usage-keys" aria-label={metric === "tasks" ? "各类任务的用量" : "各服务的用量"}>{series.map(item => {
          const { value, note, missing } = item.totals[metric]!;
          const content = <>{swatch(item)}<span className="name">{item.name}</span><span className="num">{value}</span>
            {note ? <span className="sub">{note}</span> : null}{missing ? <span className="sub num">{missing}</span> : null}</>;
          return <li key={item.id} {...hooks(item)}>{charted
            ? <button type="button" className="usage-key" disabled={!enhanced} aria-pressed={!hidden.includes(item.id)} onClick={() => toggle(item.id)}>{content}</button>
            : <div className="usage-key">{content}</div>}</li>;
        })}</ul>
      </div></div>
      <UsageScope requestsHref={sheet.requestsHref} />
    </section>
  </>;
}

/** The ledger counts responses and media tasks only, so its count is lower than the request log's: say so, and lead there. */
export function UsageScope({ requestsHref }: { readonly requestsHref: string | null }) {
  return <p className="sheet-foot"><span>只计已放行的模型响应请求和图像、视频任务，失败的也计。其他操作和被拒的请求在{requestsHref ? <a className="link" data-dashboard-link="" href={requestsHref}>请求记录</a> : "请求记录"}。</span></p>;
}
