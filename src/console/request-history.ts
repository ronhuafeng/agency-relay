/** The organization's request history page: retained request records under the page's filters. */
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import { executionPlanById, listExecutionPlans } from "../plans/execution-plans";
import { planLabels } from "./plan-labels";
import { adminHref, inventoryUrl } from "./ui/href";
import type { RequestHistoryQuery } from "./request-history-query";
import type { RequestCharge } from "./request-outcome";
import { readRequestRecords, type RequestRecord, type RequestRecordFilters } from "./request-records";

const plans = listExecutionPlans();

export interface RequestHistoryRecord extends RequestRecord {
  href: string;
  /** The plan's usage label. */
  service: string;
  /** The `source:id` of the shared connection. */
  credentialKey: string | null;
}

export interface RequestHistoryModel {
  query: RequestHistoryQuery; listUrl: string; retentionDays: number;
  rows: RequestHistoryRecord[]; detail: RequestHistoryRecord | null;
  charge: RequestCharge;
  previousUrl: string | null; nextUrl: string | null;
  services: Array<{ id: string; label: string }>;
}

export function requestHistoryFilterOptions(): Pick<RequestHistoryModel, "retentionDays" | "services"> {
  return {retentionDays: REQUEST_RETENTION_DAYS,
    services: plans.map(plan => ({id: plan.id, label: `${planLabels(plan.id).usageLabel} · ${plan.method} ${plan.path}`}))};
}

function historyRecord(record: RequestRecord, listUrl: string): RequestHistoryRecord {
  return { ...record, href: inventoryUrl(listUrl, { record: record.id }, "request-detail"), service: planLabels(record.plan).usageLabel,
    credentialKey: record.credentialId ? `${executionPlanById(record.plan)!.credentialSlot}:${record.credentialId}` : null };
}

/** The page's filters as the record reader takes them. A connection filter lists every result. */
function historyFilters(query: RequestHistoryQuery): RequestRecordFilters {
  return {
    from: query.from, to: query.to, plans: query.plan ? [query.plan] : undefined, user: query.user, key: query.key, credential: query.credential,
    result: !query.credential && (query.result === "ok" || query.result === "error") ? query.result : undefined,
    request: query.request, correlationOnly: query.requestType === "correlation", recordId: query.recordId,
    record: query.record, cursor: query.cursor, direction: query.direction
  };
}

/** `canonicalUrl` is the page's own location. */
export async function readRequestHistory(env: Env, query: RequestHistoryQuery, canonicalUrl: string): Promise<RequestHistoryModel> {
  const listUrl = inventoryUrl(canonicalUrl, { record: null });
  const page = await readRequestRecords(env, {}, historyFilters(query));
  const pageUrl = (cursor: string, direction: "older" | "newer") => inventoryUrl(listUrl, { audit_cursor: cursor, audit_direction: direction });
  return {
    query, listUrl, ...requestHistoryFilterOptions(),
    rows: page.rows.map(row => historyRecord(row, listUrl)), detail: page.detail ? historyRecord(page.detail, listUrl) : null, charge: page.charge,
    previousUrl: page.newer ? pageUrl(page.newer, "newer") : null, nextUrl: page.older ? pageUrl(page.older, "older") : null
  };
}

/** Records whose client correlation or record number is `id`, for the organization search. */
export async function findRequestRecords(env: Env, id: string): Promise<RequestHistoryRecord[]> {
  const listUrl = adminHref("requests", { audit_request: id });
  return (await readRequestRecords(env, {}, { request: id })).rows.map(row => historyRecord(row, listUrl));
}
