/** Completion-time intervals for the request-records page. One bounded aggregate, no raw rows. */
import { listExecutionPlans } from "../plans/execution-plans";
import type { RequestHistoryQuery } from "./request-history-query";
import type { RequestPeriod } from "./request-period";
import { nextUtcDayStart, utcDayStart } from "../records";

const MAX_WINDOW_MS = 48 * 60 * 60 * 1000;
export const COMPLETION_SAMPLE_MINIMUM = 5;

export const COMPLETION_BUCKETS = [
  { id: 0, label: "少于 200" },
  { id: 1, label: "200–999" },
  { id: 2, label: "1,000–3,999" },
  { id: 3, label: "4,000 以上" }
] as const;

type CompletionBucketId = (typeof COMPLETION_BUCKETS)[number]["id"];

export interface CompletionWindow {
  start: string;
  end: string;
  /** The range is longer than the window, which holds its latest 48 hours. */
  capped: boolean;
}

export interface CompletionBucketPoint {
  id: CompletionBucketId;
  label: string;
  count: number;
  sufficient: boolean;
  p25Ms: number | null;
  p50Ms: number | null;
  p75Ms: number | null;
  p90Ms: number | null;
}

/** Null: the list holds no successful Responses requests of one operation to measure. */
export type CompletionTimeModel =
  | null
  | { state: "unavailable" }
  | { state: "ready"; window: CompletionWindow; buckets: readonly CompletionBucketPoint[] };

function applicable(query: Pick<RequestHistoryQuery, "plan" | "result" | "request">): boolean {
  return (query.result === "" || query.result === "ok") && !query.request
    && listExecutionPlans().find(plan => plan.id === query.plan)?.usageObserver === "responses";
}

/** The range's own days, or the latest 48 hours of a longer one. A range that includes today ends now,
 * so its latest 48 hours are the ones just past. */
function completionWindow(period: RequestPeriod, now: Date): CompletionWindow {
  const start = Date.parse(utcDayStart(period.from)), lastDayEnd = Date.parse(nextUtcDayStart(period.to));
  const capped = lastDayEnd - start > MAX_WINDOW_MS, end = Math.max(start, Math.min(lastDayEnd, now.getTime()));
  return { start: new Date(capped ? end - MAX_WINDOW_MS : start).toISOString(), end: new Date(end).toISOString(), capped };
}

const aggregate = (userFilter: boolean, keyFilter: boolean, credentialFilter: boolean) => `WITH measured AS (
  SELECT CASE
    WHEN COALESCE(request_audit.output_tokens, 0) + COALESCE(request_audit.reasoning_tokens, 0) < 200 THEN 0
    WHEN COALESCE(request_audit.output_tokens, 0) + COALESCE(request_audit.reasoning_tokens, 0) < 1000 THEN 1
    WHEN COALESCE(request_audit.output_tokens, 0) + COALESCE(request_audit.reasoning_tokens, 0) < 4000 THEN 2
    ELSE 3
  END AS completion_bucket, request_audit.latency_ms AS latency_ms
  FROM request_audit
  LEFT JOIN users ON users.id = request_audit.user_id
  WHERE request_audit.status = 'ok'
    AND request_audit.latency_ms IS NOT NULL
    AND request_audit.latency_ms >= 0
    AND (request_audit.output_tokens IS NOT NULL OR request_audit.reasoning_tokens IS NOT NULL)
    AND COALESCE(request_audit.output_tokens, 0) >= 0
    AND COALESCE(request_audit.reasoning_tokens, 0) >= 0
    AND request_audit.plan_id = ?
    AND request_audit.created_at >= ?
    AND request_audit.created_at < ?
    ${userFilter ? "AND (request_audit.user_id = ? OR users.email = ?)" : ""}
    ${keyFilter ? "AND request_audit.key_id = ?" : ""}
    ${credentialFilter ? "AND request_audit.credential_id = ?" : ""}
), ranked AS (
  SELECT completion_bucket, latency_ms,
    ROW_NUMBER() OVER (PARTITION BY completion_bucket ORDER BY latency_ms) AS rank,
    COUNT(*) OVER (PARTITION BY completion_bucket) AS sample_count
  FROM measured
)
SELECT completion_bucket, sample_count,
  MAX(CASE WHEN rank = ((25 * sample_count + 99) / 100) THEN latency_ms END) AS p25_ms,
  MAX(CASE WHEN rank = ((50 * sample_count + 99) / 100) THEN latency_ms END) AS p50_ms,
  MAX(CASE WHEN rank = ((75 * sample_count + 99) / 100) THEN latency_ms END) AS p75_ms,
  MAX(CASE WHEN rank = ((90 * sample_count + 99) / 100) THEN latency_ms END) AS p90_ms
FROM ranked
GROUP BY completion_bucket, sample_count`;

function safeInteger(value: unknown): number | null {
  if (typeof value === "bigint" && value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function bucketsFrom(rows: readonly Record<string, unknown>[]): readonly CompletionBucketPoint[] {
  const byId = new Map<number, CompletionBucketPoint>();
  for (const row of rows) {
    const id = safeInteger(row.completion_bucket);
    const count = safeInteger(row.sample_count);
    if (id === null || count === null || id > 3 || byId.has(id) || count < 1) throw new Error("invalid completion aggregate");
    const label = COMPLETION_BUCKETS[id]?.label;
    if (!label) throw new Error("invalid completion aggregate");
    const sufficient = count >= COMPLETION_SAMPLE_MINIMUM;
    const percentile = (field: string) => {
      const value = row[field] === null ? null : safeInteger(row[field]);
      if (!sufficient) return null;
      if (value === null) throw new Error("invalid completion aggregate");
      return value;
    };
    const point: CompletionBucketPoint = {
      id: id as CompletionBucketId, label, count, sufficient,
      p25Ms: percentile("p25_ms"), p50Ms: percentile("p50_ms"), p75Ms: percentile("p75_ms"), p90Ms: percentile("p90_ms")
    };
    if (point.sufficient && !(point.p25Ms! <= point.p50Ms! && point.p50Ms! <= point.p75Ms! && point.p75Ms! <= point.p90Ms!)) {
      throw new Error("invalid completion aggregate");
    }
    byId.set(id, point);
  }
  return COMPLETION_BUCKETS.map(bucket => byId.get(bucket.id) ?? {
    id: bucket.id, label: bucket.label, count: 0, sufficient: false, p25Ms: null, p50Ms: null, p75Ms: null, p90Ms: null
  });
}

export async function readCompletionTime(env: Env, query: RequestHistoryQuery, period: RequestPeriod | null, now: Date): Promise<CompletionTimeModel> {
  if (!period || !applicable(query)) return null;
  const window = completionWindow(period, now);
  try {
    const values: unknown[] = [query.plan, window.start, window.end];
    if (query.user) values.push(query.user, query.user);
    if (query.key) values.push(query.key);
    if (query.credential) values.push(query.credential);
    const result = await env.DB.prepare(aggregate(query.user !== "", query.key !== "", query.credential !== "")).bind(...values).all<Record<string, unknown>>();
    return { state: "ready", window, buckets: bucketsFrom(result.results ?? []) };
  } catch {
    console.error(JSON.stringify({ event: "completion_time_read_failed" }));
    return { state: "unavailable" };
  }
}
