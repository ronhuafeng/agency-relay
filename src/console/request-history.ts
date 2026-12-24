/** The organization's request records page: one retained record, or the list its filters select. */
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import { executionPlanById, listExecutionPlans, surfaceOf } from "../plans/execution-plans";
import { operationOfPlan } from "../catalog/catalog";
import { serviceLabel } from "./client-setup";
import { adminHref, inventoryUrl } from "./ui/href";
import { getCredential } from "../auth/credentials";
import type { RequestHistoryQuery } from "./request-history-query";
import { requestPeriod, type RequestPeriod } from "./request-period";
import { readCompletionTime, type CompletionTimeModel } from "./completion-time";
import { readRequestFilterChoices, readRequestSummary, type RequestFilterChoices, type RequestSummary } from "./request-summary";
import { readRequestRecord, readRequestRecords, type OpenedRequest, type RequestRecord, type RequestRecordFilters, type RequestRecordPage } from "./request-records";

export interface RequestListModel {
  state: "list";
  query: RequestHistoryQuery;
  /** The page's own location, without an open record. */
  listUrl: string;
  retentionDays: number;
  /** Null when an identifier is looked up wherever it is. */
  period: RequestPeriod | null;
  /** Null on the refusals, which have no records. */
  records: RequestRecordPage | null;
  /** Null when an identifier is looked up: its records are not a sample of anything. */
  summary: RequestSummary | null;
  completion: CompletionTimeModel;
  choices: RequestFilterChoices;
}

export type RequestHistoryModel =
  | RequestListModel
  | ({ state: "record"; listUrl: string; /** The shared connection's name; null when it is personal or no longer known. */ connection: string | null } & OpenedRequest)
  | { state: "missing"; listUrl: string; retentionDays: number };

/** Every operation a request can be recorded under, by service. One name covers several methods only
 * for a tool session, whose method then tells its plans apart. */
export const REQUEST_OPERATIONS: ReadonlyArray<{ readonly id: string; readonly label: string }> = (() => {
  const named = listExecutionPlans().map(plan => ({ plan, label: `${serviceLabel(surfaceOf(plan.surfaceGrant))}，${operationOfPlan(plan.id)!.name}` }));
  return named.map(({ plan, label }) => ({ id: plan.id, label: named.some(other => other.plan !== plan && other.label === label) ? `${label}（${plan.method}）` : label }));
})();

/** The page's filters as the record reader takes them. */
function historyFilters(query: RequestHistoryQuery, period: RequestPeriod | null): RequestRecordFilters {
  return {
    from: period?.from, to: period?.to, plans: query.plan ? [query.plan] : undefined, user: query.user, key: query.key, credential: query.credential,
    result: query.result === "ok" || query.result === "error" ? query.result : undefined,
    request: query.request, correlationOnly: query.requestType === "correlation", cursor: query.cursor, direction: query.direction
  };
}

/** `canonicalUrl` is the page's own location. */
export async function readRequestHistory(env: Env, query: RequestHistoryQuery, canonicalUrl: string, now: Date): Promise<RequestHistoryModel> {
  const listUrl = inventoryUrl(canonicalUrl, { record: null });
  if (query.record) {
    const opened = await readRequestRecord(env, {}, query.record);
    if (!opened) return { state: "missing", listUrl, retentionDays: REQUEST_RETENTION_DAYS };
    const { credentialId, plan } = opened.record;
    const connection = credentialId ? await getCredential(env, executionPlanById(plan)!.credentialSlot, credentialId).catch(() => null) : null;
    return { state: "record", listUrl, ...opened, connection: connection?.label ?? null };
  }
  const period = requestPeriod(query, now);
  const [records, completion, summary, choices] = await Promise.all([
    query.result === "denied" ? null : readRequestRecords(env, {}, historyFilters(query, period)),
    readCompletionTime(env, query, period, now),
    period && !query.request ? readRequestSummary(env, query, period) : null,
    readRequestFilterChoices(env, query)
  ]);
  return { state: "list", query, listUrl, retentionDays: REQUEST_RETENTION_DAYS, period, records, completion, summary, choices };
}

/** The `source:id` that names a record's shared connection in an address. */
export function requestCredentialKey(record: RequestRecord): string | null {
  return record.credentialId ? `${executionPlanById(record.plan)!.credentialSlot}:${record.credentialId}` : null;
}

/** Records whose client correlation or record number is `id`, for the organization search. */
export async function findRequestRecords(env: Env, id: string): Promise<Array<RequestRecord & { href: string }>> {
  const listUrl = adminHref("requests", { audit_request: id });
  return (await readRequestRecords(env, {}, { request: id })).rows
    .map(row => ({ ...row, href: inventoryUrl(listUrl, { record: row.id }) }));
}
