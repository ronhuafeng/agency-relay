import { operationOfPlan } from "../../catalog/catalog";
import { surfaceSource } from "../../auth/credential-policy";
import { SURFACE_IDS, surfaceGrant, type SurfaceId } from "../../plans/execution-plans";
import type { MediaUsageSummaryRow, UsageSummaryRow } from "../../usage/types";
import { serviceLabel } from "../client-setup";
import { personLabel, presentText } from "../format";
import { planLabels } from "../plan-labels";
import { usageCost, type CostBasis } from "../usage-cost";

export const CAPABILITY_NAMES: Readonly<Record<MediaUsageSummaryRow["capability"], string>> = {
  image_generation: "生成图像", video_generation: "生成视频", image_edit: "编辑图像", video_edit: "编辑视频", video_extension: "延长视频"
};

/** What a row and a subtotal both state. Counts without a measurement stay beside the sum they are missing from. */
export interface UsageMeasures {
  requests: number;
  failures: number;
  tokens: number;
  tokenRecords: number;
  tasks: number;
  completedTasks: number;
  failedTasks: number;
  expiredTasks: number;
  /** Amounts per basis, present once a record of that basis is counted. */
  costs: Partial<Record<CostBasis, { ticks: number; records: number }>>;
  unpricedRequests: number;
  unpricedTasks: number;
}

export interface UsageRecord extends UsageMeasures {
  readonly id: string;
  readonly plan: string;
  readonly service: SurfaceId;
  /** The provider authority the usage belongs to; xAI's shared team is its own. */
  readonly authority: string;
  readonly title: string;
  /** Absent for a row whose model the provider did not report. */
  readonly model: string | null;
  /** The operation, where it is not the service's own model response or media task. */
  readonly operation: string | null;
  readonly owner: string;
  readonly ownerId: string;
  /** The connection's name; a member's own subscription has no other identity here. */
  readonly connection: string;
  readonly connectionId: string;
  readonly row: UsageSummaryRow | MediaUsageSummaryRow;
}

/** How a response and a completed media task differ in what they can record. */
export const isMediaRow = (row: UsageSummaryRow | MediaUsageSummaryRow): row is MediaUsageSummaryRow => "capability" in row;

/** A name shared by several objects is followed by the end of the id that tells them apart. */
function distinctNames(entries: readonly (readonly [id: string, name: string])[]): (id: string, name: string) => string {
  const ids = new Map<string, Set<string>>();
  for (const [id, name] of entries) ids.set(name, (ids.get(name) ?? new Set()).add(id));
  return (id, name) => (ids.get(name)?.size ?? 0) > 1 ? `${name} · …${id.slice(-8)}` : name;
}

const personal = (row: UsageSummaryRow | MediaUsageSummaryRow) => !row.credential_id;

/** Requests by count and then tokens, then image and video tasks by count: the order every list shows. */
export function usageRecords(rows: readonly UsageSummaryRow[], mediaRows: readonly MediaUsageSummaryRow[]): UsageRecord[] {
  const all = [...rows, ...mediaRows];
  const ownerName = distinctNames(all.map(row => [row.user_id, presentText(personLabel(row))]));
  const connectionName = distinctNames(all.filter(row => !personal(row)).map(row => [row.credential_id!, row.credential_label!]));
  const identity = (row: UsageSummaryRow | MediaUsageSummaryRow) => {
    const service = planLabels(row.plan_id).profile;
    return {
      plan: row.plan_id, service, authority: service === "xai" ? "xai" : surfaceSource(surfaceGrant(service)),
      owner: ownerName(row.user_id, presentText(personLabel(row))), ownerId: row.user_id,
      connection: personal(row) ? "个人连接" : connectionName(row.credential_id!, row.credential_label!), connectionId: row.credential_id ?? "",
      row
    };
  };
  const cost = (row: UsageSummaryRow | MediaUsageSummaryRow) => usageCost(row.plan_id, row);
  return [
    ...[...rows].sort((a, b) => b.requests - a.requests || b.total_tokens - a.total_tokens).map((row, index): UsageRecord => {
      const amount = cost(row), base = identity(row), model = row.response_model === "N/A" ? null : row.response_model;
      return {
        ...base, id: `responses-${index}`, title: model === null ? "模型未记录" : presentText(model), model,
        operation: row.plan_id === `${base.service}.responses` ? null : operationOfPlan(row.plan_id)?.name ?? row.plan_id,
        requests: row.requests, failures: row.error_requests, tokens: row.total_tokens, tokenRecords: row.token_measurements,
        tasks: 0, completedTasks: 0, failedTasks: 0, expiredTasks: 0, unpricedTasks: 0,
        costs: amount ? { [amount.basis]: { ticks: amount.ticks, records: amount.measurements } } : {},
        unpricedRequests: amount ? row.requests - amount.measurements : 0
      };
    }),
    ...[...mediaRows].sort((a, b) => b.started_jobs - a.started_jobs).map((row, index): UsageRecord => {
      const amount = cost(row);
      return {
        ...identity(row), id: `media-${index}`, title: CAPABILITY_NAMES[row.capability], model: null, operation: null,
        requests: 0, failures: 0, tokens: 0, tokenRecords: 0, unpricedRequests: 0,
        tasks: row.started_jobs, completedTasks: row.completed_jobs, failedTasks: row.failed_jobs, expiredTasks: row.expired_jobs,
        costs: amount ? { [amount.basis]: { ticks: amount.ticks, records: amount.measurements } } : {},
        // Only a completed task has a cost to measure.
        unpricedTasks: amount ? row.completed_jobs - amount.measurements : 0
      };
    })
  ];
}

const COUNTS = ["requests", "failures", "tokens", "tokenRecords", "tasks", "completedTasks", "failedTasks", "expiredTasks", "unpricedRequests", "unpricedTasks"] as const;

function subtotal(records: readonly UsageRecord[]): UsageMeasures {
  const costs: UsageMeasures["costs"] = {};
  for (const record of records) for (const [basis, amount] of Object.entries(record.costs) as [CostBasis, { ticks: number; records: number }][]) {
    const sum = costs[basis] ?? { ticks: 0, records: 0 };
    costs[basis] = { ticks: sum.ticks + amount.ticks, records: sum.records + amount.records };
  }
  return { ...Object.fromEntries(COUNTS.map(field => [field, records.reduce((total, record) => total + record[field], 0)])), costs } as UsageMeasures;
}

export type UsageGrouping = "user" | "credential" | "model";
export interface UsageGroup { readonly key: string; readonly name: string; readonly records: readonly UsageRecord[]; readonly measures: UsageMeasures }

/** The same records under one of their three identities, the busiest first. */
export function groupUsage(records: readonly UsageRecord[], by: UsageGrouping): UsageGroup[] {
  const groups = new Map<string, { name: string; records: UsageRecord[] }>();
  for (const record of records) {
    const [key, name] = by === "user" ? [record.ownerId, record.owner]
      : by === "model" ? [JSON.stringify([record.service, record.title]), record.title]
      : [JSON.stringify([record.authority, record.connectionId]), record.connection];
    const group = groups.get(key) ?? { name, records: [] };
    group.records.push(record);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => ({ key, ...group, measures: subtotal(group.records) }))
    .sort((a, b) => b.measures.requests - a.measures.requests || b.measures.tasks - a.measures.tasks || b.measures.tokens - a.measures.tokens);
}

/** The services whose amounts a list holds, by what those amounts are. */
export function costServices(records: readonly UsageRecord[], basis: CostBasis): string[] {
  const services = new Set(records.filter(record => record.costs[basis]).map(record => record.service));
  return SURFACE_IDS.filter(service => services.has(service)).map(serviceLabel);
}
