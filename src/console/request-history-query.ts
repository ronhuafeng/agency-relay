/** The request-history page grammar. Pure: the organization page grammar reads it once. */
import { canonicalMailbox } from "../auth/mailbox";
import { isSafePublicId, isUtcDay } from "./public-id";

export const REQUEST_HISTORY_FIELDS = ["record", "audit_from", "audit_to", "audit_plan", "audit_user", "audit_key", "audit_credential", "audit_result", "audit_request", "audit_request_type", "audit_cursor", "audit_direction"] as const;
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
  /** `denied`: the refusals of the range, which have no records. */
  result: "" | "ok" | "error" | "denied";
  /** A client correlation or a record number; with `requestType`, a client correlation only. */
  request: string;
  requestType: "" | "correlation";
  /** The record the page continues from, in `direction`. */
  cursor: string | null;
  direction: "older" | "newer";
}

export class RequestHistoryDateRangeError extends Error {
  constructor(readonly query: RequestHistoryQuery) { super("invalid request history date order"); }
}

/** The page's filters; the organization page grammar has already refused a repeated or foreign field. */
export function parseRequestHistoryQuery(url: URL): RequestHistoryQuery {
  const get = (field: string) => url.searchParams.get(field)?.trim() ?? "";
  const from = get("audit_from"), to = get("audit_to"), plan = get("audit_plan"), user = get("audit_user"), result = get("audit_result"), request = get("audit_request"), record = get("record");
  const key = get("audit_key"), credential = get("audit_credential");
  const requestType = get("audit_request_type");
  if (requestType !== "" && requestType !== "correlation") throw new Error("invalid request identifier type");
  for (const date of [from, to]) if (date && !isUtcDay(date)) throw new Error("invalid request history date");
  if (plan && !safeId(plan) || key && !safeId(key) || credential && !safeId(credential) || record && !safeId(record) || request && !safeId(request) || user.length > 254 || /[\u0000-\u001f\u007f]/.test(user)) throw new Error("invalid request history filter");
  // A refused request was not admitted, so it has no identifier to look up.
  if (result !== "" && result !== "ok" && result !== "error" && (result !== "denied" || request)) throw new Error("invalid request result filter");
  const direction = get("audit_direction") || "older";
  if (direction !== "older" && direction !== "newer") throw new Error("invalid request history direction");
  const cursor = get("audit_cursor");
  if (cursor && !safeId(cursor)) throw new Error("invalid request history cursor");
  if (!cursor && url.searchParams.has("audit_direction")) throw new Error("missing request history cursor");
  const query: RequestHistoryQuery = { record: record || null, from, to, plan, user: canonicalMailbox(user) ?? user, key, credential, result, request, requestType, cursor: cursor || null, direction };
  if (from && to && from > to) throw new RequestHistoryDateRangeError(query);
  return query;
}
