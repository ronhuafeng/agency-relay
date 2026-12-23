import type { ConsoleRead } from "./read-recovery";
import { outcomeDayHours } from "../catalog/records";
import { readAttention, type Attention } from "./attention";
import type { DashboardRange } from "./admin-location";
import { loadTimelinePage } from "./timeline-data";
import type { TimelineDay } from "./timeline-rows";

/** The administrator's inbox: what needs action now, then a line of request totals and the latest changes. */
export interface InboxModel {
  /** Null when the checks could not be read: nothing is known, so nothing is clear. */
  attention: Attention | null;
  /** Requests in the selected range; null when the totals could not be read. */
  requests: { admitted: number; failed: number; denied: number } | null;
  /** Null when the latest changes could not be read. */
  changes: TimelineDay[] | null;
}

const RECENT_CHANGES = 4;

export async function loadInbox(env: Env, range: DashboardRange, now: Date, trace: ConsoleRead): Promise<InboxModel> {
  // Each section stands alone: an overload gets the document's one retry, then only its section is unread.
  const section = <T>(name: string, read: () => Promise<T>) =>
    trace.readOnly("view", read).catch((error: unknown) => { trace.degraded(name, error); return null; });
  const [attention, requests, changes] = await Promise.all([
    section("attention", () => readAttention(env, { role: "admin" }, now)),
    section("request_totals", () => readRequestTotals(env, range)),
    section("timeline", async () => (await loadTimelinePage(env, { role: "admin" }, { window: "all", limit: RECENT_CHANGES }, now)).days)
  ]);
  return { attention, requests, changes };
}

/** Admitted real requests and their explicit failures from the hourly outcomes; refusals from the denial ledger. */
async function readRequestTotals(env: Env, range: DashboardRange) {
  const { from, to } = range.trend;
  const [audit, denials] = await Promise.all([
    env.DB.prepare(`SELECT COALESCE(SUM(requests), 0) AS admitted, COALESCE(SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END), 0) AS failed
      FROM request_outcomes_hourly WHERE hour >= ? AND hour < ?`).bind(...outcomeDayHours(from, to)).first<{ admitted: number; failed: number }>(),
    env.DB.prepare("SELECT COALESCE(SUM(denials), 0) AS denied FROM admission_denials WHERE day >= ? AND day <= ?").bind(from, to).first<{ denied: number }>()
  ]);
  return { admitted: audit?.admitted ?? 0, failed: audit?.failed ?? 0, denied: denials?.denied ?? 0 };
}
