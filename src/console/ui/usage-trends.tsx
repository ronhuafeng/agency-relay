import type { ReactNode } from "react";
import type { MediaUsageDailyPoint, UsageDailyPoint, UsageDailyResult } from "../../usage/types";
import type { UsageTrendRange } from "../../usage/usage-query";
import { SURFACE_IDS } from "../../plans/execution-plans";
import { serviceLabel } from "../client-setup";
import { formatNumber, formatUsageSeconds } from "../format";
import { planLabels } from "../plan-labels";
import type { ConsoleSection } from "../sections";
import { usageHref } from "./href";
import { Segment } from "./page-parts";
import type { UsageSeries } from "./usage-comparison";
import { CAPABILITY_NAMES } from "./usage-records";
import { coverageData, taskOutcomes } from "./usage-report";

const number = formatNumber;
const RESPONSE_FIELDS = ["requests", "error_requests", "total_tokens", "token_measurements"] as const;
const MEDIA_FIELDS = ["started_jobs", "completed_jobs", "failed_jobs", "expired_jobs", "outputs", "output_measurements", "video_seconds", "duration_measurements"] as const;
/** These are complete SQL aggregates, never the bounded detail rows. */
function sum<F extends string>(fields: readonly F[], rows: readonly { readonly [K in F]?: number }[]): Record<F, number> {
  return Object.fromEntries(fields.map(field => [field, rows.reduce((total, row) => total + (row[field] ?? 0), 0)])) as Record<F, number>;
}

/** The dates a report covers. Navigation names them when a later read fails and these stay on screen. */
export function UsageDates({ range, search }: { readonly range: UsageTrendRange; readonly search: string }) {
  return <span className="quiet" data-usage-range-label={`${range.from} 至 ${range.to} UTC`} data-usage-search={search}>
    <time dateTime={range.from}>{range.from}</time>{range.from === range.to ? null : <> 至 <time dateTime={range.to}>{range.to}</time></>}（UTC）</span>;
}

/** The current range has no anchor: at its own address that link would only scroll, and could not call off a slower choice. */
export function UsageRange({ range, href, anchor = "" }: { readonly range: UsageTrendRange; readonly href: string; readonly anchor?: ConsoleSection | "" }) {
  return <Segment label="时间范围" options={([1, 7, 30] as const).map(days =>
    ({ label: `${days} 天`, href: usageHref(href, { range: `${days}d` }, range.key === `${days}d` ? "" : anchor), current: range.key === `${days}d` }))} />;
}

function Figure({ metric, value, small, data, children }: { readonly metric: string; readonly value: string; readonly small: boolean; readonly data?: Readonly<Record<string, number>>; readonly children: ReactNode }) {
  return <div className={small ? "figure small" : "figure"} data-metric={metric} {...data}><strong>{value}</strong><span>{children}</span></div>;
}
/** The totals of the range. What a total is missing stands under it; a complete one says nothing. */
export function UsageFigures({ daily, small = false }: { readonly daily: UsageDailyResult; readonly small?: boolean }) {
  const { requests, error_requests: failures, total_tokens: tokens, token_measurements: recorded } = sum(RESPONSE_FIELDS, daily.responses);
  const noModel = requests - sum(["model_measurements"], daily.responses).model_measurements;
  const { started_jobs: tasks, completed_jobs: completed, failed_jobs: failed, expired_jobs: expired } = sum(MEDIA_FIELDS, daily.media);
  const outcomes = taskOutcomes(tasks, completed, failed, expired);
  return <div className="figures" role="group" aria-label="范围合计">
    {daily.responses.length ? <>
      <Figure metric="requests" value={number(requests)} small={small} data={{ "data-failures": failures }}>次模型响应请求{failures ? `，其中 ${number(failures)} 次失败` : ""}</Figure>
      <Figure metric="tokens" value={recorded ? number(tokens) : "未记录"} small={small} data={{ ...coverageData(recorded, requests), "data-unrecorded-models": noModel }}>
        {recorded ? "已记录令牌" : "令牌"}{recorded < requests ? `，${number(requests - recorded)} 次请求${recorded ? "" : "都"}没有记录` : ""}{noModel ? `，${number(noModel)} 次没有记录模型` : ""}</Figure>
    </> : null}
    {daily.media.length ? <Figure metric="tasks" value={number(tasks)} small={small}>个图像和视频任务{outcomes ? `，${outcomes}` : ""}</Figure> : null}
  </div>;
}

export type UsageBaseline = { readonly requests: number; readonly model_measurements: number } | null | undefined;
/** A model search cannot match requests whose model was never recorded: say how many there are, or that it could not be read. */
export function SearchCaution({ baseline }: { readonly baseline: UsageBaseline }) {
  if (baseline === undefined) return null;
  if (baseline === null) return <p className="note" data-usage-baseline="unknown">无法核对筛选前的计量覆盖范围。</p>;
  const missing = baseline.requests - baseline.model_measurements;
  return missing ? <p className="note" data-usage-baseline="partial" data-baseline-requests={baseline.requests} data-baseline-unrecorded-models={missing}>
    筛选前共 {number(baseline.requests)} 次请求，{number(missing)} 次没有记录模型，按模型搜索可能遗漏请求。</p> : null;
}

/** One series per service. */
function serviceSeries(daily: readonly UsageDailyPoint[], range: UsageTrendRange): UsageSeries[] {
  return SURFACE_IDS.flatMap((service, index): UsageSeries[] => {
    const rows = daily.filter(row => planLabels(row.plan_id).profile === service);
    if (!rows.length) return [];
    const { requests, error_requests: failures, total_tokens: tokens, token_measurements: recorded } = sum(RESPONSE_FIELDS, rows);
    const failed = failures ? `其中 ${number(failures)} 次失败` : undefined;
    return [{
      id: service, kind: "service", name: serviceLabel(service), color: index + 1,
      days: range.days.map(day => {
        const total = sum(RESPONSE_FIELDS, rows.filter(row => row.day === day));
        return { count: total.requests, failures: total.error_requests, recorded: total.token_measurements, tokens: total.token_measurements ? total.total_tokens : null };
      }),
      requests, recorded, opportunities: requests,
      totals: {
        requests: { value: `${number(requests)} 次请求`, missing: failed },
        tokens: { value: recorded ? `${number(tokens)} 令牌` : "未记录", note: [`${number(requests)} 次请求`, failed].filter(Boolean).join("，"),
          missing: recorded && recorded < requests ? `${number(requests - recorded)} 次没有记录` : undefined }
      }
    }];
  });
}

/** One series per kind of image and video task, with the services that ran it. */
function taskSeries(daily: readonly MediaUsageDailyPoint[], range: UsageTrendRange): UsageSeries[] {
  return (Object.keys(CAPABILITY_NAMES) as MediaUsageDailyPoint["capability"][]).flatMap((capability, index): UsageSeries[] => {
    const rows = daily.filter(row => row.capability === capability);
    if (!rows.length) return [];
    const { started_jobs: tasks, completed_jobs: completed, failed_jobs: failed, expired_jobs: expired, outputs, output_measurements: outputRecords, video_seconds: seconds, duration_measurements: durationRecords } = sum(MEDIA_FIELDS, rows);
    const measured = (value: string, records: number, what: string) => records ? `${value}${records < completed ? `（${number(completed - records)} 个任务没有记录）` : ""}` : `${what}未记录`;
    return [{
      id: capability, kind: "task", name: CAPABILITY_NAMES[capability], color: index + 1,
      days: range.days.map(day => ({ count: sum(["started_jobs"], rows.filter(row => row.day === day)).started_jobs, failures: 0, recorded: 0, tokens: null })),
      requests: tasks, recorded: outputRecords, opportunities: completed,
      totals: { tasks: {
        value: [`${number(tasks)} 个任务`, failed && `${number(failed)} 个失败`, expired && `${number(expired)} 个过期`].filter(Boolean).join("，"),
        note: SURFACE_IDS.flatMap(service => {
          const own = rows.filter(row => planLabels(row.plan_id).profile === service);
          return own.length ? [`${serviceLabel(service)} ${number(sum(["started_jobs"], own).started_jobs)} 个`] : [];
        }).join("，"),
        missing: completed ? [measured(`${number(outputs)} 个输出`, outputRecords, "输出"), capability.startsWith("video") && measured(formatUsageSeconds(seconds), durationRecords, "时长")].filter(Boolean).join("，") : undefined
      } }
    }];
  });
}

export function usageSeries(daily: UsageDailyResult, range: UsageTrendRange): UsageSeries[] {
  return [...serviceSeries(daily.responses, range), ...taskSeries(daily.media, range)];
}
export const chartDays = (range: UsageTrendRange) => range.days.map(day => ({ day, current: day === range.to }));
