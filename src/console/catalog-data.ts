import { CATALOG, CATALOG_OPERATIONS, operationById, type CatalogOperation, type CapabilityEvidence } from "../catalog/catalog";
import {
  readConnectionTest, readOperationRecords, readServiceDenials, readUpstreamSources,
  type ConnectionTest, type OperationRecord, type RecordScope, type ServiceDenial, type UpstreamSource
} from "../catalog/records";
import { capabilitySourceLabel, credentialServes, isCapabilitySource, type CapabilitySource, type CredentialStatus } from "../auth/credential-policy";
import type { ConsolePrincipal } from "../auth/principal";
import { effectiveEgress, policySnapshot, type Policy } from "../egress/settings";
import { executionPlanById, PROVIDER_RELAY_PROFILES, surfaceGrant, surfaceOf, type SurfaceId } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import { readSubjects } from "./timeline-rows";
import { serviceLabel } from "./client-setup";
import { probeConnections } from "../verification/service";
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import { PROBE_OUTCOME } from "./attention-copy";
import { connectionTestAccess, connectionTestFact, type ConnectionTestAccess } from "./connections-data";
import { rowFilterMatches } from "./client/filters";
import { humanStatusLabel, projectStoredState } from "./auth-management";
import { denialReason } from "./denial-reasons";
import { outcomeReason } from "./request-outcome";
import { planOkEvidence } from "./plan-labels";
import { formatRecentInstant } from "./format";
import type { AdminQuery } from "./admin-location";

/**
 * The operation catalog pages. The administrator's directory names every capability with the services
 * that offer it; a capability, an upstream origin or a filter opens a list of operations, each with
 * its latest record through the chosen connection, and an operation has its own page. A member reads
 * one service their live keys reach at a time: what still works now, and their own records. The
 * loaders decide the scope and write every address, so the components hold no policy.
 */

/** The latest-record states the page filters by; "HTTP 已接受" counts as a success. */
export type RecordState = "ok" | "failed" | "none";
export type Tone = "ok" | "bad" | "warn" | "no";

export interface RecordView { state: RecordState; tone: Tone; label: string; at: string | null }

export interface CatalogOperationRow {
  id: string;
  name: string;
  /** "POST /backend-api/codex/responses", or the reference of an operation without a plan. */
  path: string;
  /** What sets the operation apart from an ordinary charged HTTP one: WebSocket, 不计额度, 仅限个人连接. */
  marks: string[];
  evidence: string | null;
  record: RecordView;
  service: string;
  /** The operation's page; null for an operation without a plan. */
  href: string | null;
}

export interface CatalogCapabilityEntry {
  id: string;
  name: string;
  href: string;
  /** "xAI API，Codex 仅限个人连接"; null where the group already names the one service, or the chosen connection serves no other. */
  services: string | null;
  /** Operations whose own latest record is a failure: a later success of another one does not hide it. */
  failed: number;
}

/** `note`: what holds for every capability of the group. */
interface CatalogGroupView { id: string; name: string; note: string | null; capabilities: CatalogCapabilityEntry[] }

export interface CatalogSourceRow {
  id: UpstreamId;
  label: string;
  host: string;
  /** The origin's operations. */
  href: string;
  operations: number;
  egress: string;
  /** Who switched it and when; null while the default applies. */
  selection: string | null;
  /** The latest test through each egress that has one. */
  tests: Array<{ egress: UpstreamEgress; tone: Tone; label: string; at: string }>;
  requests: { total: number; failed: number };
  seq: number;
  /** Switch HTTP to the other egress, or restore the default; null while the proxy it needs is not ready. */
  change: { action: "switch" | "restore"; egress: UpstreamEgress; label: string; confirmation: string } | null;
}

export interface ConnectionHeader {
  value: string;
  label: string;
  /** The connection's own page, where it is reconnected and its keys are listed. */
  href: string;
  /** Whether it takes requests now; when it does not, `retest` says why. */
  serves: boolean;
  /** An expired authorization or a retirement while the connection still serves. */
  status: string | null;
  /** The latest test as the connection pages state it; null before any. `cause`: what failed or is needed. */
  test: { outcome: string; current: boolean; at: string; egress: string; cause: string | null } | null;
  /** The surface the reader's retest reads through, or why the reader cannot run one. */
  retest: ConnectionTestAccess;
}

/** One service's refusals today, by reason. */
export interface ServiceRefusal { service: string; reasons: Array<{ reason: string; count: number }> }

export interface CatalogOperationPage {
  id: string;
  name: string;
  service: string;
  /** WebSocket or MCP; null for HTTP, which the method already says. */
  protocol: string | null;
  route: string;
  otherRoutes: string[];
  /** The lists above the page: where it was opened from, then its capability. */
  trail: Array<{ label: string; href: string }>;
  /** The chosen connection the records are read through; null for every connection. */
  connection: string | null;
  records: {
    days: number;
    total: number;
    /** "HTTP 已接受" for a plan that settles at the response headers. */
    ok: { label: string; count: number; at: string } | null;
    /** `latest`: nothing succeeded since. */
    failed: { count: number; at: string; reason: string; latest: boolean } | null;
    /** Counted for the whole service: an admission check refuses a key before an operation is reached. */
    refused: { at: string; today: number; reason: string } | null;
  };
  success: string;
  needs: { key: string; connection: string; credit: string; aliases: string[]; source: string; references: Array<{ from: string; text: string }> };
  evidence: string;
  timelineHref: string;
  /** Null for an operation with several plans: the request list reads one plan at a time. */
  requestsHref: string | null;
}

/** The record filter above the directory and above what a filter matches, with the text search beside it. */
export interface CatalogFilterBar {
  q: string;
  states: Array<{ state: RecordState | "all"; count: number; href: string; current: boolean }>;
  /** The page without its text and record filters; null when neither is set. */
  clearHref: string | null;
}

/** The list the address names. */
export type CatalogList =
  | { kind: "directory"; filters: CatalogFilterBar; groups: CatalogGroupView[]; totals: CatalogTotals }
  | { kind: "matches"; filters: CatalogFilterBar; rows: CatalogOperationRow[]; services: boolean; totals: CatalogTotals }
  /** `identity`: what holds for every row. `services`: the rows are of several. */
  | { kind: "capability"; name: string; identity: string | null; parentHref: string; rows: CatalogOperationRow[]; services: boolean; totals: CatalogTotals }
  | { kind: "source"; name: string; identity: string; parentHref: string; timelineHref: string; rows: CatalogOperationRow[]; services: boolean; totals: CatalogTotals }
  | { kind: "sources"; rows: CatalogSourceRow[]; proxyReady: boolean }
  | { kind: "operation"; operation: CatalogOperationPage };

/** Connected and unconnected operations of the list; `coverageHref` lists or leaves out the unconnected. */
export interface CatalogTotals { connected: number; unconnected: number; coverage: boolean; coverageHref: string }

export interface CatalogPageModel {
  scope: "admin";
  /** The object the page shows, for the document title; null for the directory and the filters. */
  title: string | null;
  /** The page's own address, which every form on it returns to. */
  href: string;
  tabs: { capability: string; source: string };
  /** The connections by provider. */
  connections: Array<{ provider: string; options: Array<{ value: string; label: string }> }>;
  /** The fields a change of connection keeps. */
  keep: Record<string, string>;
  connection: ConnectionHeader | null;
  /** What the address names and does not exist. */
  missing: Array<"connection" | "capability" | "operation">;
  /** Today's refusals of the services the list holds. */
  refusals: ServiceRefusal[];
  list: CatalogList;
  actions: { test: string; egress: string; egressTest: string };
}

type CatalogPageFields = Partial<Record<"credential" | "by" | "capability" | "source" | "q" | "state" | "op" | "coverage", string | null>>;

/** The addresses and form actions of one reader's catalog. */
interface CatalogLinks {
  page: (fields: CatalogPageFields) => string;
  timeline: (subject: string) => string;
  requests: (planId: string) => string;
  connection: (credential: string) => string;
  actions: CatalogPageModel["actions"];
}

/** What a member's live keys can do with one service's operations now, and why not when they cannot. */
interface CatalogAccess {
  /** The member home's service reason code, or `personal-required` for an operation only a personal subscription serves. */
  code: string;
  tone: Tone; label: string; cause: string | null;
}

/** One service a member's live keys reach, with the access facts of the member's home. */
export interface MemberCatalogService {
  id: SurfaceId;
  /** Operations that charge credit. */
  charged: CatalogAccess;
  /** Operations that charge nothing. */
  free: CatalogAccess;
  /** Why the member's own subscription does not serve the operations only it can; null when it does. */
  personalBlocked: CatalogAccess | null;
  /** A live key reaches the service through a team connection, never named to the member. */
  team: boolean;
  /** The member's own subscriptions a live key uses, by the names the member sees. */
  personal: readonly string[];
}

const EVIDENCE: Record<CapabilityEvidence, string> = { tested: "已实测", untested: "未实测", exploring: "探索中" };
const PROTOCOL: Record<NonNullable<CatalogOperation["protocol"]>, string> = { http: "HTTP", websocket: "WebSocket", mcp: "MCP" };
export const EGRESS: Record<UpstreamEgress, string> = { proxy: "代理", direct: "直连" };
const NO_RECORD: RecordView = { state: "none", tone: "no", label: "尚无记录", at: null };

/** The surfaces a connection of this provider serves. */
function surfacesOf(source: CapabilitySource): SurfaceId[] {
  return Object.values(PROVIDER_RELAY_PROFILES).filter(profile => profile.credentialSlot === source).map(profile => profile.id);
}

const when = (at: string, now: Date) => formatRecentInstant(at, now, "");

function mergeRecords(operation: CatalogOperation, records: ReadonlyMap<string, OperationRecord>): OperationRecord | null {
  const parts = operation.planIds.flatMap(id => records.get(id) ?? []);
  if (!parts.length) return null;
  const latest = <T>(values: T[], at: (value: T) => string) => values.reduce<T | null>((best, value) => best === null || at(value) > at(best) ? value : best, null);
  return {
    total: parts.reduce((sum, part) => sum + part.total, 0),
    failed: parts.reduce((sum, part) => sum + part.failed, 0),
    lastOk: latest(parts.flatMap(part => part.lastOk ?? []), value => value),
    lastError: latest(parts.flatMap(part => part.lastError ?? []), value => value.at)
  };
}

/**
 * An operation's latest record. A refusal is counted per service, never per operation, so it is
 * stated beside the service and not here.
 */
function recordOf(operation: CatalogOperation, record: OperationRecord | null, now: Date): RecordView {
  if (!operation.connected || !record) return NO_RECORD;
  const ok = record.lastOk, error = record.lastError?.at ?? null;
  if (error && (!ok || error > ok)) return { state: "failed", tone: "bad", label: `最近失败 ${when(error, now)}`, at: error };
  // An operation's plans all settle at the same point.
  return planOkEvidence(operation.planIds[0]!) === "http_acceptance"
    ? { state: "ok", tone: "no", label: `HTTP 已接受 ${when(ok!, now)}`, at: ok }
    : { state: "ok", tone: "ok", label: `最近成功 ${when(ok!, now)}`, at: ok };
}

function routeText(operation: CatalogOperation, route: CatalogOperation["routes"][number]): string {
  return `${operation.protocol === "websocket" ? "GET" : route.method} ${route.path}`;
}

function operationPath(operation: CatalogOperation): string {
  const [route] = operation.routes;
  return route ? routeText(operation, route) : operation.references[0]?.text ?? "";
}

function filterText(operation: CatalogOperation, capability: string): string {
  return [operation.name, operation.id, capability, serviceLabel(operation.surface),
    ...(operation.protocol === "mcp" ? ["MCP Connector Operation 发现工具 应用与工具 initialize notifications/initialized tools/list tools/call"] : []), ...operation.routes.flatMap(route => [route.path, ...route.aliases]), ...operation.references.map(reference => reference.text)]
    .join(" ").normalize("NFKC").toLocaleLowerCase();
}

/** Each egress's latest finished test of an origin; without a ready proxy only the direct one can be repeated. */
function egressTests(row: UpstreamSource, now: Date): CatalogSourceRow["tests"] {
  return (["proxy", "direct"] as const).flatMap(egress => {
    const test = row.tests[egress];
    if (!test) return [];
    const reached = test.outcome === "reached";
    return [{
      egress, tone: reached ? "ok" as const : "bad" as const, at: when(test.at, now),
      label: reached ? `${EGRESS[egress]}可达` : [`${EGRESS[egress]}：${PROBE_OUTCOME[test.outcome] ?? "未通过"}`, test.status ? `上游 ${test.status}` : ""].filter(Boolean).join("，")
    }];
  });
}

/** The day of a change, or its time when that is today. */
const dayOf = (at: string, now: Date) => at.slice(0, 10) === now.toISOString().slice(0, 10) ? when(at, now) : when(at, now).slice(0, -6);

function connectionHeader(connection: SharedConnection, test: ConnectionTest | null, policy: Policy, choices: Parameters<typeof connectionTestAccess>[1], href: string, now: Date): ConnectionHeader {
  const fact = connectionTestFact(test, { source: connection.source, generation: connection.updatedAt }, policy, now);
  const state = projectStoredState(connection.status, connection.expiresAt, now.getTime());
  const serves = credentialServes(connection.status) && connection.admission === "enabled";
  const passed = !fact || fact.outcome === "success" || fact.outcome === "running";
  return {
    value: `${connection.source}:${connection.id}`, label: connection.label, href, serves,
    status: serves && state !== "active" && state !== "expiring_soon" ? humanStatusLabel(state) : null,
    test: fact && test ? {
      outcome: fact.outcome, current: fact.current, at: formatRecentInstant(test.at, now), egress: EGRESS[test.egress],
      cause: passed ? null : [PROBE_OUTCOME[fact.outcome] ?? fact.outcome, test.status ? `上游 ${test.status}` : ""].filter(Boolean).join("，")
    } : null,
    retest: connectionTestAccess(connection, choices)
  };
}

interface SharedConnection {
  id: string; source: CapabilitySource; label: string; status: CredentialStatus; admission: "enabled" | "paused"; expiresAt: string | null; updatedAt: string;
}

/** The connections an administrator reads the catalog through: every shared one not disconnected. */
async function readConnections(env: Env): Promise<SharedConnection[]> {
  return (await env.DB.prepare(`SELECT id, capability_source AS source, label, status, admission_state AS admission, expires_at AS expiresAt, updated_at AS updatedAt
    FROM credentials WHERE kind = 'shared' AND status <> 'revoked' ORDER BY capability_source, label, id`).all<SharedConnection>()).results;
}

const PERSONAL_ONLY = "仅限个人连接";
const capabilityById = new Map(CATALOG.flatMap(group => group.capabilities.map(entry => [entry.id, entry] as const)));
const servicesOf = (operations: readonly CatalogOperation[]): string[] => [...new Set(operations.map(operation => serviceLabel(operation.surface)))];

/** The services that offer a capability; one that only a personal connection serves there says so. */
function serviceLine(operations: readonly CatalogOperation[]): string {
  const surfaces = [...new Set(operations.map(operation => operation.surface))];
  const personal = surfaces.filter(surface => operations.every(operation => operation.surface !== surface || operation.personalOnly === true));
  const shared = surfaces.filter(surface => !personal.includes(surface)).map(serviceLabel).join("、");
  return [shared, ...personal.map(surface => `${serviceLabel(surface)} ${PERSONAL_ONLY}`)].filter(Boolean).join("，");
}

export async function loadCatalogPage(env: Env, principal: Pick<ConsolePrincipal, "id" | "role">, query: AdminQuery, now: Date, links: CatalogLinks): Promise<CatalogPageModel> {
  const q = query.q ?? "";
  const state = (query.state ?? null) as RecordState | null;
  const coverage = query.coverage === "all";
  const source = (query.source ?? null) as UpstreamId | null;
  const capability = query.capability ? capabilityById.get(query.capability) ?? null : null;
  const operation = query.op ? operationById(query.op) : undefined;
  const selected = operation?.connected ? operation : null;

  const connections = await readConnections(env);
  const requested = query.credential ?? null;
  const provider = requested?.slice(0, requested.indexOf(":")) ?? "";
  const chosen = requested === null || !isCapabilitySource(provider) ? null
    : connections.find(row => row.source === provider && row.id === requested.slice(provider.length + 1)) ?? null;
  const scope: RecordScope = chosen ? { credentialId: chosen.id } : { organization: true };
  const surfaces = chosen ? surfacesOf(chosen.source) : null;
  // The page's own fields, without what does not exist.
  const fields: CatalogPageFields = {
    credential: chosen && requested, by: query.by ?? null, capability: capability?.id ?? null, source, q: q || null, state, coverage: coverage ? "all" : null, op: selected?.id ?? null
  };
  const here = (changes: CatalogPageFields = {}) => links.page({ ...fields, ...changes });
  /** Another list through the same connection. */
  const list = (changes: CatalogPageFields = {}) => links.page({ credential: fields.credential, coverage: fields.coverage, ...changes });

  const [records, denials, test, policy, sources, choices] = await Promise.all([
    readOperationRecords(env, scope, now, REQUEST_RETENTION_DAYS),
    readServiceDenials(env, scope, now, REQUEST_RETENTION_DAYS),
    chosen ? readConnectionTest(env, chosen.id) : null,
    policySnapshot(env.DB, true),
    query.by === "source" ? readUpstreamSources(env, now) : null,
    chosen ? probeConnections(env, principal, now) : []
  ]);

  // What the connection serves: a chosen connection is a shared one, which never serves an operation that needs a personal connection.
  const inScope = CATALOG_OPERATIONS.filter(operation => (!chosen || operation.personalOnly !== true) && (!surfaces || surfaces.includes(operation.surface)));
  const recordFor = (operation: CatalogOperation) => recordOf(operation, mergeRecords(operation, records), now);
  const rowOf = (operation: CatalogOperation): CatalogOperationRow => ({
    id: operation.id, name: operation.name, path: operationPath(operation),
    marks: [
      ...(operation.protocol && operation.protocol !== "http" ? [PROTOCOL[operation.protocol]] : []),
      ...(operation.connected ? operation.chargesCredit ? [] : ["不计额度"] : ["尚未接入"]),
      ...(operation.personalOnly ? [PERSONAL_ONLY] : [])
    ],
    evidence: operation.evidence ? EVIDENCE[operation.evidence] : null, record: recordFor(operation), service: serviceLabel(operation.surface),
    href: operation.connected ? here({ capability: null, op: operation.id }) : null
  });
  const totalsOf = (operations: readonly CatalogOperation[]): CatalogTotals => {
    const connected = operations.filter(operation => operation.connected).length;
    return { connected, unconnected: operations.length - connected, coverage, coverageHref: here({ coverage: coverage ? null : "all" }) };
  };
  const listed = (operation: CatalogOperation) => coverage || operation.connected;

  let view: CatalogList;
  let shown: readonly CatalogOperation[];
  if (selected) {
    view = { kind: "operation", operation: operationPage(selected, chosen?.label ?? null, records, denials, policy, now, links, source
      ? [{ label: "接口目录", href: list({ by: "source" }) }, { label: UPSTREAMS[source].label, href: here({ op: null }) }]
      : [{ label: "接口目录", href: here({ op: null }) }, { label: capabilityById.get(selected.capabilityId)!.name, href: list({ capability: selected.capabilityId }) }]) };
    // The refusals of its service are a row of its records.
    shown = [];
  } else if (sources) {
    view = { kind: "sources", rows: await sourceRows(env, sources, now, id => list({ source: id })), proxyReady: sources.every(row => row.proxyReady) };
    shown = [];
  } else if (capability) {
    const operations = inScope.filter(operation => operation.capabilityId === capability.id);
    shown = operations.filter(listed);
    const services = servicesOf(shown);
    const identity = [services.length === 1 ? services[0]! : "", shown.length && shown.every(operation => operation.personalOnly) ? PERSONAL_ONLY : ""].filter(Boolean).join("，");
    view = { kind: "capability", name: capability.name, identity: identity || null, parentHref: list(), rows: shown.map(rowOf), services: services.length > 1, totals: totalsOf(operations) };
  } else if (source) {
    const operations = inScope.filter(operation => operation.upstream === source);
    shown = operations.filter(listed);
    const services = servicesOf(shown), { label, origin } = UPSTREAMS[source];
    view = {
      kind: "source", name: label, parentHref: list({ by: "source" }), timelineHref: links.timeline(`upstream:${source}`),
      identity: [new URL(origin).host, `HTTP 出口为${EGRESS[effectiveEgress(policy, origin, false)]}`, ...(services.length === 1 ? services : [])].join("，"),
      rows: shown.map(rowOf), services: services.length > 1, totals: totalsOf(operations)
    };
  } else {
    // The counts follow the text; the record filter narrows what they count.
    const needle = q.normalize("NFKC").toLocaleLowerCase();
    const found = !needle ? inScope : inScope.filter(operation => rowFilterMatches(filterText(operation, capabilityById.get(operation.capabilityId)!.name), operation.routes.map(route => route.path), needle));
    const matched = found.filter(listed);
    const counts = { all: matched.length, ok: 0, failed: 0, none: 0 };
    for (const operation of matched) counts[recordFor(operation).state]++;
    const current = state ?? "all";
    const filters: CatalogFilterBar = {
      q, clearHref: needle || state ? here({ q: null, state: null }) : null,
      states: (["all", "ok", "failed", "none"] as const).filter(id => id === "all" || id === current || counts[id])
        .map(id => ({ state: id, count: counts[id], href: here({ state: id === "all" ? null : id }), current: id === current }))
    };
    const inState = (operation: CatalogOperation) => !state || recordFor(operation).state === state;
    shown = matched.filter(inState);
    const services = !surfaces || surfaces.length > 1, totals = totalsOf(found.filter(inState));
    view = needle || state ? { kind: "matches", filters, rows: shown.map(rowOf), services, totals }
      : { kind: "directory", filters, groups: directory(shown, services, operation => recordFor(operation).state === "failed", id => list({ capability: id })), totals };
  }

  const services = new Set(servicesOf(shown));
  const refusals = [...denials].sort((a, b) => today(b) - today(a)).map(denial => ({
    service: serviceLabel(surfaceOf(denial.surfaceGrant)), reasons: denial.today.map(({ reason, count }) => ({ reason: denialReason(reason), count }))
  })).filter(refusal => refusal.reasons.length && services.has(refusal.service));
  const providers = [...new Set(connections.map(row => row.source))];
  return {
    scope: "admin", href: here(), list: view, refusals, actions: links.actions,
    title: view.kind === "operation" ? `${view.operation.name} · ${view.operation.service}` : view.kind === "capability" || view.kind === "source" ? view.name : null,
    tabs: { capability: list(), source: list({ by: "source" }) },
    connections: providers.map(id => ({ provider: capabilitySourceLabel(id), options: connections.filter(row => row.source === id).map(row => ({ value: `${row.source}:${row.id}`, label: row.label })) })),
    keep: Object.fromEntries((["capability", "source", "state", "coverage"] as const).flatMap(name => fields[name] ? [[name, fields[name]!]] : [])),
    connection: chosen ? connectionHeader(chosen, test, policy, choices, links.connection(`${chosen.source}:${chosen.id}`), now) : null,
    missing: [
      ...(requested !== null && !chosen ? ["connection" as const] : []), ...(query.capability && !capability ? ["capability" as const] : []),
      ...(query.op && !selected ? ["operation" as const] : [])
    ]
  };
}

/** A service's refusals today: a lower bound, as each stored count is. */
const today = (denial: ServiceDenial): number => denial.today.reduce((sum, { count }) => sum + count, 0);

/** The capabilities by group, in catalog order. Those only a personal connection serves stand together at the end. `several`: the operations are of more than one service. */
function directory(operations: readonly CatalogOperation[], several: boolean, failed: (operation: CatalogOperation) => boolean, href: (capability: string) => string): CatalogGroupView[] {
  const groups: CatalogGroupView[] = [];
  const personal: CatalogCapabilityEntry[] = [], personalServices = new Set<string>();
  for (const group of CATALOG) {
    const capabilities: CatalogCapabilityEntry[] = [], services = new Set<string>();
    for (const { id, name } of group.capabilities) {
      const own = operations.filter(operation => operation.capabilityId === id);
      if (!own.length) continue;
      const only = own.every(operation => operation.personalOnly === true);
      for (const service of servicesOf(own)) (only ? personalServices : services).add(service);
      (only ? personal : capabilities).push({ id, name, href: href(id), services: only || !several ? null : serviceLine(own), failed: own.filter(failed).length });
    }
    // The interfaces without a plan are all of one service, which their group names once.
    const unconnected = several && capabilities.length > 0 && operations.every(operation => operation.groupId !== group.id || !operation.connected);
    if (capabilities.length) groups.push({ id: group.id, name: group.name, note: unconnected ? `都属于 ${[...services].join("、")}` : null,
      capabilities: unconnected ? capabilities.map(entry => ({ ...entry, services: null })) : capabilities });
  }
  if (personal.length) {
    const last = { id: "personal", name: PERSONAL_ONLY, note: `都属于 ${[...personalServices].join("、")}，共享连接不能调用`, capabilities: personal };
    const unconnected = groups.findIndex(group => group.id === "not_connected");
    groups.splice(unconnected < 0 ? groups.length : unconnected, 0, last);
  }
  return groups;
}

/** The upstream origins with their egress, its latest tests and the one egress change that applies. */
async function sourceRows(env: Env, sources: readonly UpstreamSource[], now: Date, href: (id: UpstreamId) => string): Promise<CatalogSourceRow[]> {
  const actors = (await readSubjects(env, sources.flatMap(row => row.selection?.actorUserId ? [["user", row.selection.actorUserId] as ["user", string]] : []))).labels;
  return sources.map(row => {
    const upstream = UPSTREAMS[row.id];
    const other: UpstreamEgress = row.egress === "proxy" ? "direct" : "proxy";
    const actor = row.selection?.actorUserId ? actors.get(`user:${row.selection.actorUserId}`) || "管理员" : "管理员";
    const change: CatalogSourceRow["change"] = row.selection !== null
      ? { action: "restore", egress: upstream.egress, label: "恢复默认", confirmation: `将 ${upstream.label} 的 HTTP 出口恢复为默认的${EGRESS[upstream.egress]}` }
      : other === "proxy" && !row.proxyReady ? null
      : { action: "switch", egress: other, label: `切换为${EGRESS[other]}`, confirmation: `将 ${upstream.label} 的 HTTP 出口切换为${EGRESS[other]}` };
    return {
      id: row.id, label: upstream.label, host: new URL(row.origin).host, href: href(row.id), operations: row.operations,
      egress: EGRESS[row.egress], selection: row.selection ? `${actor} 于 ${dayOf(row.selection.at, now)} 切换` : null,
      tests: egressTests(row, now), requests: row.requests, seq: row.seq, change
    };
  });
}

/** What a recorded success shows, and that it is not the client's own success. */
function successMeaning(operation: CatalogOperation): string {
  const accepted = planOkEvidence(operation.planIds[0]!) === "http_acceptance";
  const reached = operation.protocol === "websocket" ? "WebSocket 握手已完成" : accepted ? "响应头已送达客户端" : "响应体已送达客户端";
  return `${accepted ? "HTTP 已接受" : "成功"}指${accepted && operation.protocol === "websocket" ? " " : ""}${reached}，不代表任务完成。`;
}

/** The capability evidence as one sentence: the catalog's own where it already says what was tested. */
function evidenceSentence(operation: CatalogOperation): string {
  const note = capabilityById.get(operation.capabilityId)?.notes[operation.surface];
  const word = `能力${EVIDENCE[operation.evidence ?? "untested"]}。`;
  return note ? note.includes(EVIDENCE.tested) ? note : `${word}${note}` : word;
}

/** An operation's page: its records in the page's scope, then what a call needs. */
function operationPage(operation: CatalogOperation & { connected: true }, connection: string | null, records: ReadonlyMap<string, OperationRecord>, denials: readonly ServiceDenial[],
  policy: Policy, now: Date, links: CatalogLinks, trail: CatalogOperationPage["trail"]): CatalogOperationPage {
  const plan = executionPlanById(operation.planIds[0]!)!;
  const upstream = UPSTREAMS[operation.upstream];
  const service = serviceLabel(operation.surface);
  const record = mergeRecords(operation, records);
  const denial = denials.find(entry => entry.surfaceGrant === surfaceGrant(operation.surface));
  const [route, ...otherRoutes] = operation.routes.map(entry => routeText(operation, entry));
  const failure = record?.lastError;
  return {
    id: operation.id, name: operation.name, service, protocol: operation.protocol && operation.protocol !== "http" ? PROTOCOL[operation.protocol] : null,
    route: route!, otherRoutes, trail, connection,
    records: {
      days: REQUEST_RETENTION_DAYS, total: record?.total ?? 0,
      ok: record?.lastOk ? { label: planOkEvidence(plan.id) === "http_acceptance" ? "HTTP 已接受" : "成功", count: record.total - record.failed, at: formatRecentInstant(record.lastOk, now) } : null,
      failed: record && failure ? {
        count: record.failed, at: formatRecentInstant(failure.at, now), latest: !record.lastOk || failure.at > record.lastOk,
        reason: outcomeReason({ status: "error", error_code: failure.errorCode, upstream_status: failure.upstreamStatus }).text
      } : null,
      refused: denial ? { at: formatRecentInstant(denial.at, now), today: today(denial), reason: denialReason(denial.reason) } : null
    },
    success: successMeaning(operation), evidence: evidenceSentence(operation),
    needs: {
      key: `含 ${service} 服务`,
      connection: operation.personalOnly ? "仅限个人 ChatGPT 连接" : plan.credentialSlot === "chatgpt" ? "ChatGPT 连接，共享或个人"
        : `Grok 连接${operation.surface === "xai" ? "，账号要有它的 xAI 权限" : ""}`,
      credit: creditText(operation), aliases: operation.routes.flatMap(entry => entry.aliases),
      source: `${upstream.label}，出口为${EGRESS[effectiveEgress(policy, upstream.origin, operation.protocol === "websocket")]}`,
      references: operation.references.map(({ text }) => ({ from: text.slice(0, text.indexOf(" ")), text: text.slice(text.indexOf(" ") + 1) }))
    },
    timelineHref: links.timeline(`operation:${operation.id}`), requestsHref: operation.planIds.length === 1 ? links.requests(plan.id) : null
  };
}

const creditText = (operation: CatalogOperation): string => operation.chargesCredit ? "每次放行计 1 credit" : "不计额度";

export interface MemberCatalogRow {
  id: string;
  name: string;
  path: string;
  /** What sets the operation apart: WebSocket, 不计额度, 仅限个人订阅. */
  marks: string[];
  access: string;
  /** The member's keys cannot call it now. */
  blocked: boolean;
  record: RecordView;
  /** The member's requests in the retained window. */
  requests: number;
  href: string;
}

export interface MemberCapability {
  id: string;
  name: string;
  /** Its one operation, or its operations as the filter lists them. */
  href: string;
  access: string;
  blocked: boolean;
  free: boolean;
  /** Its operations' newest failure that no later success of the same operation followed. */
  failed: string | null;
}

export interface MemberCatalogOperation {
  mcp?: import("../verification/mcp-types").McpChoice[];
  id: string;
  name: string;
  service: string;
  access: CatalogAccess;
  /** The one step that changes what the member can do with this operation, if any. */
  action: { label: string; href: string } | null;
  /** The request a client sends to the relay; the key stays in the client's environment. */
  example: string[];
  needs: { key: string; connection: string; personal: readonly string[]; credit: string; aliases: string[]; otherRoutes: string[] };
  /** The latest request of the member's keys; null without one in the retained window. */
  latest: { state: "ok" | "accepted" | "failed"; at: string; requests: number } | null;
  days: number;
  success: string;
  requestsHref: string;
  closeHref: string;
}

export interface MemberCatalogPageModel {
  scope: "member";
  q: string;
  /** The service listed, or null while no live key reaches any. */
  surface: SurfaceId | null;
  service: string;
  /** The address named a service the live keys do not reach; the first one they reach is listed. */
  surfaceMissing: boolean;
  services: Array<{ id: SurfaceId; label: string; href: string }>;
  /** The filter form: its action, the fields it keeps and the page without the filter, null when there is none. */
  search: { action: string; fields: Record<string, string>; clearHref: string | null };
  /** What stops the service's operations now, with the capabilities that still work; null while nothing does. */
  stopped: { access: CatalogAccess; free: Array<{ name: string; href: string }>; action: { label: string; href: string } | null } | null;
  groups: Array<{ id: string; name: string; capabilities: MemberCapability[] }>;
  /** The capabilities only a personal subscription serves, and why the member's does not; null when none is listed. */
  personal: { capabilities: MemberCapability[]; access: CatalogAccess | null; action: { label: string; href: string } | null } | null;
  /** The operations the filter matches; null without a filter. */
  rows: MemberCatalogRow[] | null;
  days: number;
  /** Operations the page covers, and those left out because they need a personal subscription. */
  listed: number;
  hidden: number;
  /** Lists or leaves out the operations that need a personal subscription; null when they are listed anyway. */
  showHref: string | null;
  operation: MemberCatalogOperation | null;
  operationMissing: boolean;
  keysHref: string;
}

interface MemberCatalogQuery { surface: string | null; q: string; show: "all" | null; op: string | null }

/** The addresses of one member space's catalog and the pages it links to. */
interface MemberCatalogLinks {
  page: (fields: { surface: string | null; q: string | null; show: string | null; op: string | null }) => string;
  /** The filter form's action and the fields that name the page. */
  form: { action: string; fields: Record<string, string> };
  requests: (operationId: string) => string;
  /** Personal subscriptions, or null in a service account's space: it cannot connect one. */
  credentials: string | null;
  keys: string;
}

const READY = "metadata-ready";
/** A state that could not be read is no reason to call an operation blocked. */
const UNREAD: ReadonlySet<string> = new Set(["unknown", "default-unknown", "binding-unknown"]);
export const unread = ({ code }: Pick<CatalogAccess, "code">): boolean => UNREAD.has(code);
const blocks = (access: CatalogAccess): boolean => access.code !== READY && !unread(access);

/** What the member's keys can do with one operation now. */
function accessOf(operation: CatalogOperation, service: MemberCatalogService): CatalogAccess {
  if (operation.personalOnly && !service.personal.length) return { code: "personal-required", tone: "no", label: "需要个人订阅", cause: "这个操作只能用经个人订阅的密钥" };
  return (operation.personalOnly && service.personalBlocked) || (operation.chargesCredit ? service.charged : service.free);
}

/** The step a member can take themselves about their own subscription. */
function subscriptionAction({ code }: CatalogAccess, links: MemberCatalogLinks): { label: string; href: string } | null {
  const label = code === "personal-required" ? "连接个人订阅" : code === "personal-reauth" ? "重新授权" : null;
  return label && links.credentials ? { label, href: links.credentials } : null;
}

/** A member's catalog: one reachable service's capabilities, what the member can do with them now and their own latest records. */
export async function loadMemberCatalogPage(env: Env, viewer: { ownerId: string; services: readonly MemberCatalogService[] }, query: MemberCatalogQuery, now: Date, links: MemberCatalogLinks): Promise<MemberCatalogPageModel> {
  const q = query.q.trim();
  const requested = query.surface === null ? null : viewer.services.find(service => service.id === query.surface) ?? null;
  const service = requested ?? viewer.services[0] ?? null;
  const surface = service?.id ?? null;
  const showAll = query.show === "all";
  const fields = { surface: requested ? surface : null, q: q || null, show: showAll ? "all" : null, op: null as string | null };
  const here = (changes: Partial<typeof fields> = {}) => links.page({ ...fields, ...changes });
  const records = service ? await readOperationRecords(env, { userIds: [viewer.ownerId] }, now, REQUEST_RETENTION_DAYS) : new Map<string, OperationRecord>();

  // A service account can never connect a personal subscription, so its catalog leaves out what only one serves.
  const ofService = CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === surface && (links.credentials !== null || !operation.personalOnly));
  const personalOnly = ofService.filter(operation => operation.personalOnly === true).length;
  const needle = q.normalize("NFKC").toLocaleLowerCase();
  // A member whose keys reach no personal subscription sees what they can call, unless they ask for everything or search by name.
  const hides = Boolean(service && !service.personal.length && personalOnly && !needle);
  const listed = ofService.filter(operation => !(hides && !showAll && operation.personalOnly)
    && (!needle || rowFilterMatches(filterText(operation, capabilityById.get(operation.capabilityId)!.name), operation.routes.map(route => route.path), needle)));
  const recordFor = (operation: CatalogOperation) => recordOf(operation, mergeRecords(operation, records), now);

  const rows = !needle ? null : listed.map((operation): MemberCatalogRow => {
    const access = accessOf(operation, service!);
    return {
      id: operation.id, name: operation.name, path: operationPath(operation), access: access.code, blocked: blocks(access),
      marks: [
        ...(operation.protocol && operation.protocol !== "http" ? [PROTOCOL[operation.protocol]] : []),
        ...(operation.chargesCredit ? [] : ["不计额度"]), ...(operation.personalOnly ? ["仅限个人订阅"] : [])
      ],
      record: recordFor(operation), requests: mergeRecords(operation, records)?.total ?? 0, href: here({ op: operation.id })
    };
  });

  const groups: MemberCatalogPageModel["groups"] = [];
  const personal: MemberCapability[] = [];
  if (service && !needle) for (const group of CATALOG) {
    const capabilities: MemberCapability[] = [];
    for (const { id, name } of group.capabilities) {
      const operations = listed.filter(operation => operation.capabilityId === id);
      if (!operations.length) continue;
      const access = operations.map(operation => accessOf(operation, service));
      // One operation that can be called keeps its capability open.
      const best = access.find(entry => !blocks(entry)) ?? access[0]!;
      const failures = operations.map(recordFor).filter(record => record.state === "failed").sort((a, b) => b.at!.localeCompare(a.at!));
      (operations.every(operation => operation.personalOnly) ? personal : capabilities).push({
        id, name, href: operations.length === 1 ? here({ op: operations[0]!.id }) : here({ q: name }), access: best.code, blocked: blocks(best),
        free: operations.every(operation => !operation.chargesCredit), failed: failures[0]?.label ?? null
      });
    }
    if (capabilities.length) groups.push({ id: group.id, name: group.name, capabilities });
  }

  let stopped: MemberCatalogPageModel["stopped"] = null;
  if (service && service.charged.code !== READY) {
    // What charges nothing still works when only the allowance is the reason.
    const open = blocks(service.free) || service.free.code !== READY ? [] : CATALOG.flatMap(group => group.capabilities).flatMap(({ id, name }) => {
      const operations = ofService.filter(operation => operation.capabilityId === id), callable = operations.filter(operation => accessOf(operation, service).code === READY);
      return callable.length ? [{ name, href: here(operations.length === 1 ? { q: null, op: operations[0]!.id } : { q: name }) }] : [];
    });
    stopped = { access: service.charged, free: open, action: subscriptionAction(service.charged, links) };
  }
  const personalAccess = !service || !personal.length ? null : service.personal.length ? service.personalBlocked
    : { code: "personal-required", tone: "no" as const, label: "需要个人订阅", cause: null };

  // The operation is one of the listed service; another service's operation is not this page's.
  const chosen = query.op && service ? ofService.find(operation => operation.id === query.op) ?? null : null;
  const operation = chosen && service ? memberOperation(chosen, service, mergeRecords(chosen, records), now, links, here()) : null;
  if (operation?.id === "codex.personal_mcp" && links.credentials !== null) {
    operation.mcp = (await probeConnections(env,{id:viewer.ownerId,role:"user"},now))
      .filter(c => c.kind === "personal" && c.grant === "surface:codex")
      .map(({connection,label,generation}) => ({connection,label,generation}));
  }
  return {
    scope: "member", q, surface, service: surface ? serviceLabel(surface) : "", surfaceMissing: query.surface !== null && requested === null,
    services: viewer.services.map(entry => ({ id: entry.id, label: serviceLabel(entry.id), href: links.page({ surface: entry.id, q: q || null, show: null, op: null }) })),
    search: { action: links.form.action, fields: { ...links.form.fields, ...(fields.surface ? { surface: fields.surface } : {}), ...(fields.show ? { show: fields.show } : {}) }, clearHref: q ? here({ q: null }) : null },
    stopped, groups, personal: personal.length ? { capabilities: personal, access: personalAccess, action: personalAccess && subscriptionAction(personalAccess, links) } : null,
    rows, days: REQUEST_RETENTION_DAYS, listed: listed.length, hidden: hides && !showAll ? personalOnly : 0,
    showHref: hides ? here({ show: showAll ? null : "all" }) : null,
    operation,
    operationMissing: query.op !== null && chosen === null, keysHref: links.keys
  };
}

function memberOperation(operation: CatalogOperation, service: MemberCatalogService, record: OperationRecord | null, now: Date, links: MemberCatalogLinks, closeHref: string): MemberCatalogOperation {
  const access = accessOf(operation, service);
  const [route, ...otherRoutes] = operation.routes.map(entry => routeText(operation, entry));
  const label = serviceLabel(operation.surface);
  const latest = recordOf(operation, record, now);
  // A team connection is never named; the member's own subscriptions are, by the names they gave them.
  const personal = operation.surface === "codex" ? service.personal : [];
  return {
    id: operation.id, name: operation.name, service: label, access, action: subscriptionAction(access, links),
    example: [
      route!, `Host: ${PROVIDER_RELAY_PROFILES[operation.surface].hostname}`, "Authorization: Bearer $RELAY_KEY",
      // The catalog records no body format, so the example states none.
      ...(operation.protocol === "mcp" ? [
        "Content-Type: application/json", "Accept: application/json, text/event-stream", "X-OpenAI-Product-Sku: codex", "",
        JSON.stringify({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"agency-relay",version:"1"}}}, null, 2)
      ] : []),
      ...(operation.protocol === "websocket" ? ["Connection: Upgrade", "Upgrade: websocket"] : [])
    ],
    needs: {
      key: operation.personalOnly ? `经个人订阅的 ${label} 密钥` : `含 ${label} 服务即可`,
      connection: operation.personalOnly ? "个人订阅" : [service.team ? "团队连接" : "", personal.length ? "个人订阅" : ""].filter(Boolean).join("、") || "没有可用的连接",
      personal, credit: creditText(operation), aliases: operation.routes.flatMap(entry => entry.aliases), otherRoutes
    },
    latest: record && latest.at ? {
      state: latest.state === "failed" ? "failed" : latest.tone === "ok" ? "ok" : "accepted", at: formatRecentInstant(latest.at, now), requests: record.total
    } : null,
    days: REQUEST_RETENTION_DAYS, success: successMeaning(operation), requestsHref: links.requests(operation.id), closeHref
  };
}
