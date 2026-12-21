/** The personal console page grammar. Pure: the page and console return targets
 * accept exactly the locations it accepts. */
import { isMemberView, MEMBER_VIEWS, memberViewExists, type MemberView } from "./member-href";
import type { ProductAccessId } from "./client-setup";
import { isSafePublicId, isUtcDay } from "./public-id";
import { isRuntimeMemberSection, type RuntimeMemberSection } from "./runtime-location";
import { parseUsageSearch, parseUsageTrendRange, type UsageTrendRange } from "../usage/usage-query";

/** The services a key page can preselect and the catalog can list; complete over PRODUCT_ACCESS by type. */
const CLIENTS = { codex: true, grok: true, xai: true } as const satisfies Record<ProductAccessId, true>;
/** The record kinds a member's timeline filters by, and its windows. */
export const MEMBER_TIMELINE_KINDS = ["requests", "denials", "change"] as const;
export type MemberTimelineKind = typeof MEMBER_TIMELINE_KINDS[number];
export const MEMBER_TIMELINE_WINDOWS = ["1d", "7d", "30d"] as const;
export type MemberTimelineWindow = typeof MEMBER_TIMELINE_WINDOWS[number];

export interface MemberLocation {
  view: MemberView;
  /** The selected key (settings) or the key a record list is narrowed to (records). */
  key: string | null;
  client: ProductAccessId | null;
  /** Personal Codex connection preselected for a new Codex key. */
  connection: string | null;
  kind: MemberTimelineKind | null;
  window: MemberTimelineWindow;
  /** The selected timeline entry: a change id or a refusal group. */
  entry: string | null;
  result: "ok" | "error" | null;
  /** A UTC day the request list is narrowed to. */
  day: string | null;
  /** A request (correlation) identifier the request list is narrowed to. */
  request: string | null;
  /** The selected request record. */
  record: string | null;
  /** The request list continues after this record. */
  before: string | null;
  /** The service whose operations the catalog lists. */
  surface: ProductAccessId | null;
  /** The catalog also lists operations the member's keys cannot reach without a personal subscription. */
  show: "all" | null;
  /** The selected catalog operation, or the operation the request list is narrowed to. */
  op: string | null;
  installation: string | null;
  section: RuntimeMemberSection;
  consent: string | null;
  trend: UsageTrendRange | null;
  search: string;
}

/** `missing`: no such page (404). `invalid`: malformed page state (400).
 * `range`: a usage page outside the supported recent ranges (400). */
export type MemberLocationError = "missing" | "invalid" | "range";

const has = <T extends string>(values: readonly T[], value: string): value is T => (values as readonly string[]).includes(value);

/** `url` is an organization console path (`area=me`) or, with `service`, the
 * scoped service path. Without `area`, only the bare landing page is personal. */
export function parseMemberLocation(url: URL, service: boolean, now: Date): MemberLocation | MemberLocationError {
  const query = url.searchParams;
  if (!service && !query.has("area")) return [...query.keys()].length ? "missing" : location("home");
  if (service && query.has("area") || query.getAll("area").some(value => value !== "me")) return "missing";
  const requested = query.get("view") ?? "home";
  if (query.getAll("view").length > 1 || !isMemberView(requested)) return "missing";
  const view = requested;
  if (!memberViewExists(view, service)) return "missing";
  const fields: readonly string[] = MEMBER_VIEWS[view].fields;
  if ([...query.keys()].some(field => field !== "view" && field !== "area" && !fields.includes(field))
    || [...query.keys()].some(field => query.getAll(field).length !== 1)) return view === "integrations" ? "missing" : view === "usage" ? "range" : "invalid";
  const value = (field: string): string | null => query.get(field);
  const key = value("key"), client = value("client"), connection = value("connection");
  if (key !== null && !isSafePublicId(key)) return "invalid";
  if (client !== null && !Object.hasOwn(CLIENTS, client)) return "invalid";
  if (connection !== null && (service || client !== "codex" || key !== null || !/^personal_[a-f0-9-]{36}$/.test(connection))) return "invalid";
  const kind = value("kind"), window = value("window"), entry = value("entry");
  if (kind !== null && !has(MEMBER_TIMELINE_KINDS, kind)) return "invalid";
  if (window !== null && !has(MEMBER_TIMELINE_WINDOWS, window)) return "invalid";
  if (entry !== null && !/^[A-Za-z0-9_:.-]{1,160}$/.test(entry)) return "invalid";
  const result = value("result"), day = value("day"), request = value("request"), record = value("record"), before = value("before");
  if (result !== null && result !== "ok" && result !== "error") return "invalid";
  if (day !== null && !isUtcDay(day)) return "invalid";
  if (request !== null && !isSafePublicId(request)) return "invalid";
  if (record !== null && !isSafePublicId(record)) return "invalid";
  if (before !== null && !isSafePublicId(before)) return "invalid";
  const surface = value("surface"), show = value("show"), op = value("op");
  if (surface !== null && !Object.hasOwn(CLIENTS, surface)) return "invalid";
  if (show !== null && show !== "all") return "invalid";
  if (op !== null && !/^[a-z0-9][a-z0-9_.-]{0,95}$/.test(op)) return "invalid";
  const installation = value("installation"), section = value("section"), consent = value("consent");
  if (installation !== null && !/^[a-z][a-z0-9-]{0,63}$/.test(installation)) return "missing";
  if (section !== null && (installation === null || !isRuntimeMemberSection(section))) return "missing";
  if (consent !== null && (section !== "clients" || !/^[a-f0-9-]{36}$/.test(consent))) return "invalid";
  let trend: UsageTrendRange | null = null, search = "";
  if (view === "usage") {
    try { trend = parseUsageTrendRange(url, now); search = parseUsageSearch(url); } catch { return "range"; }
  }
  if (view === "catalog") {
    try { search = parseUsageSearch(url); } catch { return "invalid"; }
  }
  return location(view, {key, client: client as ProductAccessId | null, connection, kind: kind as MemberTimelineKind | null,
    window: (window ?? "7d") as MemberTimelineWindow, entry, result: result as "ok" | "error" | null, day, request, record, before,
    surface: surface as ProductAccessId | null, show: show as "all" | null, op,
    installation, section: section === null ? "configuration" : section as RuntimeMemberSection, consent, trend, search});
}

function location(view: MemberView, facts: Partial<Omit<MemberLocation, "view">> = {}): MemberLocation {
  return {view, key: null, client: null, connection: null, kind: null, window: "7d", entry: null, result: null, day: null, request: null,
    record: null, before: null, surface: null, show: null, op: null, installation: null, section: "configuration", consent: null, trend: null, search: "", ...facts};
}
