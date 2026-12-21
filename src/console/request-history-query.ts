/** The request-history page grammar. Pure: also validates console return targets. */
import { isSafePublicId, isUtcDay } from "./public-id";

export const REQUEST_HISTORY_FIELDS = ["record", "audit_from", "audit_to", "audit_plan", "audit_user", "audit_key", "audit_credential", "audit_result", "audit_request", "audit_request_type", "audit_record_id", "audit_cursor", "audit_direction"] as const;
const safeId = (value: unknown): string | null => typeof value === "string" && isSafePublicId(value) ? value : null;

export interface RequestHistoryQuery {
  record: string | null;
  from: string;
  to: string;
  plan: string;
  user: string;
  /** One key, by its ID. */
  key: string;
  /** One shared connection, by its ID. */
  credential: string;
  result: string;
  request: string;
  requestType: "" | "correlation";
  recordId: string;
  cursor: { at: string; id: string } | null;
  direction: "older" | "newer";
}

export class RequestHistoryDateRangeError extends Error {
  constructor(readonly query: RequestHistoryQuery) { super("invalid request history date order"); }
}

/** Called before any read, including the enclosing dashboard's canonical URL. */
export function parseRequestHistoryQuery(url: URL): RequestHistoryQuery {
  for (const field of REQUEST_HISTORY_FIELDS) {
    if (url.searchParams.getAll(field).length > 1 || url.searchParams.has(field) && url.searchParams.get("view") !== "requests") throw new Error("invalid request history query");
  }
  const get = (field: string) => url.searchParams.get(field)?.trim() ?? "";
  const from = get("audit_from"), to = get("audit_to"), plan = get("audit_plan"), user = get("audit_user"), result = get("audit_result"), request = get("audit_request"), record = get("record");
  const key = get("audit_key"), credential = get("audit_credential");
  const recordId = get("audit_record_id");
  if (recordId && !safeId(recordId)) throw new Error("invalid audit record identifier");
  const requestType = get("audit_request_type");
  if (requestType !== "" && requestType !== "correlation") throw new Error("invalid request identifier type");
  for (const date of [from, to]) if (date && !isUtcDay(date)) throw new Error("invalid request history date");
  if (plan && !safeId(plan) || key && !safeId(key) || credential && !safeId(credential) || record && !safeId(record) || request && !safeId(request) || user.length > 254 || /[\u0000-\u0020\u007f]/.test(user) || !["", "ok", "error", "unknown"].includes(result)) throw new Error("invalid request history filter");
  const direction = get("audit_direction") || "older";
  if (direction !== "older" && direction !== "newer") throw new Error("invalid request history direction");
  let cursor: RequestHistoryQuery["cursor"] = null;
  const raw = get("audit_cursor");
  if (raw) {
    if (raw.length > 300 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error("invalid request history cursor");
    let decoded: unknown;
    try { decoded = JSON.parse(atob(raw.replaceAll("-", "+").replaceAll("_", "/"))); } catch { throw new Error("invalid request history cursor"); }
    if (!Array.isArray(decoded) || decoded.length !== 2 || typeof decoded[0] !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(decoded[0]) || !Number.isFinite(Date.parse(decoded[0])) || new Date(decoded[0]).toISOString() !== decoded[0] || !safeId(decoded[1])) throw new Error("invalid request history cursor");
    cursor = { at: decoded[0], id: decoded[1] };
  } else if (url.searchParams.has("audit_direction")) throw new Error("missing request history cursor");
  const query: RequestHistoryQuery = { record: record || null, from, to, plan, user, key, credential, result, request, requestType, recordId, cursor, direction };
  if (from && to && from > to) throw new RequestHistoryDateRangeError(query);
  return query;
}

