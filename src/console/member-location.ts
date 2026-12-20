/** The personal console page grammar. Pure: the page and console return targets
 * accept exactly the locations it accepts. */
import { isMemberView, type MemberView } from "./member-href";
import { isSafePublicId } from "./public-id";
import { isRuntimeMemberSection, type RuntimeMemberSection } from "./runtime-location";
import { parseUsageSearch, parseUsageTrendRange, type UsageTrendRange } from "../usage/usage-query";

export type MemberClient = "codex" | "grok" | "xai";
const CLIENTS: readonly string[] = ["codex", "grok", "xai"] satisfies MemberClient[];

export interface MemberLocation {
  view: MemberView;
  key: string | null;
  client: MemberClient | null;
  /** Personal Codex connection preselected for a new Codex key. */
  connection: string | null;
  /** Admission receipt lookup of `key`: `recent` or one request hash. */
  receipts: string | null;
  before: string | null;
  installation: string | null;
  section: RuntimeMemberSection;
  consent: string | null;
  trend: UsageTrendRange | null;
  search: string;
}

/** `missing`: no such page (404). `invalid`: malformed page state (400).
 * `range`: a usage page outside the supported recent ranges (400). */
export type MemberLocationError = "missing" | "invalid" | "range";

/** Fields each page accepts besides `view` (and `area` outside a service scope). */
const FIELDS: Record<MemberView, readonly string[]> = {
  home: [], credits: [], credentials: [],
  keys: ["key", "client", "connection", "receipts", "before"],
  setup: ["key", "client"],
  usage: ["range", "q"],
  integrations: ["installation", "section", "consent"]
};

/** `url` is an organization console path (`area=me`) or, with `service`, the
 * scoped service path. Without `area`, only the bare landing page is personal. */
export function parseMemberLocation(url: URL, service: boolean, now: Date): MemberLocation | MemberLocationError {
  const query = url.searchParams;
  if (!service && !query.has("area")) return [...query.keys()].length ? "missing" : location("home");
  if (service && query.has("area") || query.getAll("area").some(value => value !== "me")) return "missing";
  const requested = query.get("view") ?? "home";
  if (query.getAll("view").length > 1 || !isMemberView(requested)) return "missing";
  const view = requested;
  if (service && (view === "credentials" || view === "integrations")) return "missing";
  if ([...query.keys()].some(field => field !== "view" && field !== "area" && !FIELDS[view].includes(field))
    || [...query.keys()].some(field => query.getAll(field).length !== 1)) return view === "integrations" ? "missing" : view === "usage" ? "range" : "invalid";
  const value = (field: string): string | null => query.get(field);
  const key = value("key"), client = value("client"), connection = value("connection"), receipts = value("receipts"), before = value("before");
  if (key !== null && !key.trim()) return "invalid";
  if (client !== null && (!CLIENTS.includes(client) || key !== null && view === "keys" || receipts !== null)) return "invalid";
  if (receipts !== null && (key === null || !isSafePublicId(key) || !/^(?:recent|[0-9a-f]{64})$/.test(receipts))) return "invalid";
  if (before !== null && (receipts === null || !isSafePublicId(before))) return "invalid";
  if (connection !== null && (service || client !== "codex" || !/^personal_[a-f0-9-]{36}$/.test(connection))) return "invalid";
  const installation = value("installation"), section = value("section"), consent = value("consent");
  if (installation !== null && !/^[a-z][a-z0-9-]{0,63}$/.test(installation)) return "missing";
  if (section !== null && (installation === null || !isRuntimeMemberSection(section))) return "missing";
  if (consent !== null && (section !== "clients" || !/^[a-f0-9-]{36}$/.test(consent))) return "invalid";
  let trend: UsageTrendRange | null = null, search = "";
  if (view === "usage") {
    try { trend = parseUsageTrendRange(url, now); search = parseUsageSearch(url); } catch { return "range"; }
  }
  return location(view, {key, client: client as MemberClient | null, connection, receipts, before, installation,
    section: section === null ? "configuration" : section as RuntimeMemberSection, consent, trend, search});
}

function location(view: MemberView, facts: Partial<Omit<MemberLocation, "view">> = {}): MemberLocation {
  return {view, key: null, client: null, connection: null, receipts: null, before: null, installation: null,
    section: "configuration", consent: null, trend: null, search: "", ...facts};
}
