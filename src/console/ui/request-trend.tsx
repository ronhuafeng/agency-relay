import { formatNumber } from "../format";
import type { DailyRequests } from "../request-summary";
import { DashLink } from "./chrome";

export function failureRate(errors: number, count: number): string {
  const rounded = Number((errors * 100 / count).toFixed(1));
  if (errors > 0 && rounded === 0) return "<0.1%";
  if (errors < count && rounded === 100) return ">99.9%";
  return `${rounded}%`;
}

/** Up to a week every day carries its numbers; a longer strip labels one day in seven, counted back from the last. */
const LABELLED_DAYS = 7;
/** The tallest bar and the shortest one that still shows, in px. */
const HEIGHT = { short: 54, tall: 90 } as const, SHORTEST = 6;

/** One bar per UTC day, its explicit failures at the foot; each day opens its requests. */
export function RequestTrend({ days, href, tall }: { readonly days: readonly DailyRequests[]; readonly href: (day: string) => string; readonly tall: boolean }) {
  const peak = Math.max(1, ...days.map(day => day.observed));
  const height = (count: number) => count ? Math.max(SHORTEST, Math.round(count * HEIGHT[tall ? "tall" : "short"] / peak)) : 0;
  const dense = days.length > LABELLED_DAYS;
  return <ul className="request-days" data-dense={dense ? "" : undefined} data-tall={tall ? "" : undefined}>{days.map(({ day, observed, failed }, index) => {
    const label = day.slice(5), text = `${label}，${formatNumber(observed)} 次请求${failed ? `，${formatNumber(failed)} 次失败` : ""}`;
    return <li key={day} data-request-day={day}>
      <DashLink href={href(day)} aria-label={text} title={dense ? text : undefined}>
        {dense ? null : <span className="request-day-count">{formatNumber(observed)}</span>}
        <span className="request-bar">
          {observed > failed ? <span style={{ height: `${height(observed - failed)}px` }} /> : null}
          {failed ? <span data-failed="" style={{ height: `${height(failed)}px` }} /> : null}
        </span>
        {!dense || (days.length - 1 - index) % LABELLED_DAYS === 0 ? <span className="sub nowrap">{label}</span> : null}
      </DashLink>
      {dense ? null : <p className="sub nowrap">{failed ? `失败 ${formatNumber(failed)}` : null}</p>}
    </li>;
  })}</ul>;
}
