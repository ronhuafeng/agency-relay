/** The personal console page grammar. Pure: the page and console return targets
 * accept exactly the locations it accepts, and memberLocationHref writes them back. */
import { isMemberView, MEMBER_KEY_TASKS, MEMBER_VIEWS, memberViewExists, type MemberField, type MemberKeyTask, type MemberView } from "./member-href";
import { PRODUCT_ACCESS, type ProductAccessId } from "./client-setup";
import { isOperationId, isSafePublicId, isUtcDay } from "./public-id";
import { isInstallationId, isRuntimeMemberSection, type RuntimeMemberSection } from "./runtime-location";
import { MEMBER_TIMELINE_KINDS, MEMBER_TIMELINE_WINDOWS, type MemberTimelineKind, type MemberTimelineWindow } from "./timeline-location";
import { parseUsageSearch, parseUsageTrendRange, type UsageTrendRange } from "../usage/usage-query";

/** Field values exactly as a canonical location is written; an absent field is not part of it.
 * A default (`window=7d`) is written as its absence. */
export type MemberQuery = {
  readonly [F in MemberField]?: F extends "client" | "surface" ? ProductAccessId : F extends "task" ? MemberKeyTask : F extends "kind" ? MemberTimelineKind
    : F extends "window" ? MemberTimelineWindow : F extends "result" ? "ok" | "error" : F extends "show" ? "all"
    : F extends "section" ? RuntimeMemberSection : F extends "range" ? UsageTrendRange["key"] : string
};

export interface MemberLocation {
  readonly view: MemberView;
  readonly query: MemberQuery;
  /** Present exactly on the usage page. */
  readonly trend: UsageTrendRange | null;
}

/** `missing`: no such page (404). `invalid`: malformed page state (400).
 * `range`: a usage page outside the supported recent ranges (400). */
type MemberLocationError = "missing" | "invalid" | "range";

const has = <T extends string>(values: readonly T[], value: string): value is T => (values as readonly string[]).includes(value);

/** `url` is an organization console path (`area=me`) or, with `service`, the
 * scoped service path. Without `area`, only the bare landing page is personal. */
export function parseMemberLocation(url: URL, service: boolean, now: Date): MemberLocation | MemberLocationError {
  const params = url.searchParams;
  if (!service && !params.has("area")) return [...params.keys()].length ? "missing" : {view: "home", query: {}, trend: null};
  if (service && params.has("area") || params.getAll("area").some(value => value !== "me")) return "missing";
  const requested = params.get("view") ?? "home";
  if (params.getAll("view").length > 1 || !isMemberView(requested)) return "missing";
  const view = requested;
  if (!memberViewExists(view, service)) return "missing";
  const fields: readonly string[] = MEMBER_VIEWS[view].fields;
  if ([...params.keys()].some(field => field !== "view" && field !== "area" && !fields.includes(field))
    || [...params.keys()].some(field => params.getAll(field).length !== 1)) return view === "integrations" ? "missing" : "invalid";
  // Surrounding space is not part of a value, and an empty field is an absent one.
  const value = (field: MemberField): string | null => params.get(field)?.trim() || null;
  const key = value("key"), task = value("task"), client = value("client"), connection = value("connection");
  const kind = value("kind"), window = value("window"), entry = value("entry");
  const result = value("result"), day = value("day"), request = value("request"), record = value("record"), before = value("before");
  const surface = value("surface"), show = value("show"), op = value("op");
  const installation = value("installation"), section = value("section");
  if (installation !== null && !isInstallationId(installation)
    || section !== null && (installation === null || !isRuntimeMemberSection(section))) return "missing";
  if (key !== null && !isSafePublicId(key)
    || task !== null && (!has(MEMBER_KEY_TASKS, task) || task !== "setup" && (key === null || client !== null))
    // Beside a key, a client is the one its configuration is written for.
    || client !== null && (!Object.hasOwn(PRODUCT_ACCESS, client) || key !== null && task !== "setup")
    || connection !== null && (service || client !== "codex" || key !== null || task !== null || !/^personal_[a-f0-9-]{36}$/.test(connection))
    || kind !== null && !has(MEMBER_TIMELINE_KINDS, kind)
    || window !== null && !has(MEMBER_TIMELINE_WINDOWS, window)
    || entry !== null && !/^[A-Za-z0-9_:.-]{1,160}$/.test(entry)
    || result !== null && result !== "ok" && result !== "error"
    || day !== null && !isUtcDay(day)
    || [request, record, before].some(id => id !== null && !isSafePublicId(id))
    || surface !== null && !Object.hasOwn(PRODUCT_ACCESS, surface)
    || show !== null && show !== "all"
    || op !== null && !isOperationId(op)) return "invalid";
  let trend: UsageTrendRange | null = null, search = "";
  if (view === "usage") {
    try { trend = parseUsageTrendRange(url, now); search = parseUsageSearch(url); } catch { return "range"; }
  }
  if (view === "catalog") {
    try { search = parseUsageSearch(url); } catch { return "invalid"; }
  }
  const query: Record<string, string> = {};
  for (const field of fields as readonly MemberField[]) {
    const given = value(field);
    if (given !== null) query[field] = given;
  }
  if (query.window === "7d") delete query.window;
  if (search) query.q = search; else delete query.q;
  if (trend) query.range = trend.key;
  return {view, query: query as MemberQuery, trend};
}
