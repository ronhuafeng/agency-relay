/** The one range of the organization's request records page, in UTC days. */
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import type { RequestHistoryQuery } from "./request-history-query";

const DAY_MS = 86_400_000;
const utcDay = (millis: number) => new Date(millis).toISOString().slice(0, 10);
const dayMillis = (day: string) => Date.parse(`${day}T00:00:00.000Z`);
const DEFAULT_DAYS = 7;
/** Retention cuts inside a day, so the oldest retained records are on the day before the last 30. */
const PERIOD_DAYS_MAX = REQUEST_RETENTION_DAYS + 1;

/** The last `days` UTC days up to today, as the page's date fields. */
export function recentRequestDays(days: number, now: Date): { audit_from: string; audit_to: string } {
  return { audit_from: utcDay(now.getTime() - (days - 1) * DAY_MS), audit_to: utcDay(now.getTime()) };
}

/** The inclusive UTC days the list, its counts, the daily strip, the completion times and the refusals all cover. */
export interface RequestPeriod { readonly from: string; readonly to: string }

/**
 * The chosen dates, the last 7 days without any. A chosen range never runs past today or past what
 * retention can hold. An identifier names its records wherever they are, so a lookup without dates
 * has no period.
 */
export function requestPeriod(query: Pick<RequestHistoryQuery, "from" | "to" | "request">, now: Date): RequestPeriod | null {
  if (query.request && !query.from && !query.to) return null;
  const today = utcDay(now.getTime());
  const to = query.to && (query.to <= today || query.from > today) ? query.to : query.from > today ? query.from : today;
  const earliest = utcDay(dayMillis(to) - (PERIOD_DAYS_MAX - 1) * DAY_MS);
  const from = query.from || utcDay(dayMillis(to) - (DEFAULT_DAYS - 1) * DAY_MS);
  return { from: from < earliest ? earliest : from, to };
}

export function periodDays({ from, to }: RequestPeriod): string[] {
  const days: string[] = [];
  for (let at = dayMillis(from); at <= dayMillis(to); at += DAY_MS) days.push(utcDay(at));
  return days;
}
