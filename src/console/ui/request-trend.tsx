import { formatNumber } from "../format";
import { DashLink } from "./chrome";

export interface DailyRequestCount { readonly day: string; readonly observed: number; readonly failed: number }
/** The request list of a span of UTC days, optionally only its explicit failures. */
export type RequestTrendHref = (filters: { readonly from: string; readonly to: string; readonly failed?: boolean }) => string;

export function failureRate(errors: number, count: number): string {
  if (!count) return "—";
  const rounded = Number((errors * 100 / count).toFixed(1));
  if (errors > 0 && rounded === 0) return "<0.1%";
  if (errors < count && rounded === 100) return ">99.9%";
  return `${rounded}%`;
}

/**
 * Retained requests and their explicit failures per UTC day: the totals, then one bar per day.
 * Every figure opens the request list of its day or days.
 */
export function RequestTrend({ days: range, rows, href, totals = true }: {
  readonly days: readonly string[];
  readonly rows: readonly DailyRequestCount[];
  readonly href: RequestTrendHref;
  readonly totals?: boolean;
}) {
  const days = range.map(day => rows.find(row => row.day === day) ?? { day, observed: 0, failed: 0 });
  const observed = days.reduce((total, day) => total + day.observed, 0);
  const failed = days.reduce((total, day) => total + day.failed, 0);
  const peak = Math.max(1, ...days.map(day => day.observed));
  const from = range[0]!, to = range.at(-1)!;
  return <>
    {totals ? <div className="incident-summary">
      <DashLink href={href({ from, to })}>保留记录 <strong>{formatNumber(observed)}</strong></DashLink>
      <DashLink data-tone={failed ? "bad" : undefined} href={href({ from, to, failed: true })}>明确失败 <strong>{formatNumber(failed)}</strong></DashLink>
      <span title="明确失败数除以保留记录数">失败率 <strong>{failureRate(failed, observed)}</strong></span>
    </div> : null}
    <div className="daily-viewport">
      {days.length > 1 && <span className="daily-scroll-hint">共 {days.length} 天 · 左右滑动查看其他日期</span>}
      <div className="daily-plot" role="region" aria-label="每日保留记录及明确失败" tabIndex={0}><div className="daily-series">{days.map(day => {
        return <div key={day.day} className="daily-column" data-request-day={day.day}>
          <DashLink className="daily-day" href={href({ from: day.day, to: day.day })} aria-label={`${day.day} 的全部 ${day.observed} 条保留记录`}>
            <span className="daily-track"><svg viewBox="0 0 36 100" preserveAspectRatio="none" aria-hidden="true">
              <rect x="0" width="36" y={100 - day.observed * 100 / peak} height={day.observed * 100 / peak}/>
              <rect className="daily-failed" x="0" width="36" y={100 - day.failed * 100 / peak} height={day.failed * 100 / peak}/>
            </svg></span><strong>{day.day.slice(5)}</strong><span>{formatNumber(day.observed)} 条</span>
          </DashLink>
          {/* A day without records has no failures to open; "0 条" above already says so. */}
          {day.observed > 0 && <DashLink className="daily-errors" href={href({ from: day.day, to: day.day, failed: true })} aria-label={`${day.day} 的 ${day.failed} 次明确失败，失败率 ${failureRate(day.failed, day.observed)}`}>
            <span>{formatNumber(day.failed)} 次失败</span> <span>{failureRate(day.failed, day.observed)}</span>
          </DashLink>}
        </div>;
      })}</div></div>
    </div>
  </>;
}
