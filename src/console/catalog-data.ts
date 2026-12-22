import { CATALOG, CATALOG_OPERATIONS, operationById, type CatalogOperation, type CatalogSurface, type CapabilityEvidence } from "../catalog/catalog";
import {
  connectionTestCurrent, readConnectionTest, readOperationRecords, readServiceDenials, readUpstreamSources,
  type ConnectionTest, type OperationRecord, type RecordScope, type ServiceDenial, type UpstreamSource
} from "../catalog/records";
import { capabilitySourceLabel, isCapabilitySource, type CapabilitySource, type CredentialStatus } from "../auth/credential-policy";
import { humanStatusLabel, projectStoredState } from "./auth-management";
import type { ConsolePrincipal } from "../auth/principal";
import { effectiveEgress, policySnapshot, type Policy } from "../egress/settings";
import { executionPlanById, PROVIDER_RELAY_PROFILES } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamEgress, type UpstreamId } from "../plans/upstreams";
import { serviceName, readSubjects } from "../timeline/describe";
import { catalog as probeCatalog } from "../verification/catalog";
import { probeConnections } from "../verification/service";
import { rowFilterMatches } from "./client/filters";
import { denialReason } from "./denial-reasons";
import { formatNumber, formatRecentInstant } from "./format";
import type { AdminQuery } from "./admin-location";

/**
 * The operation catalog page. The administrator reads every operation Agency Relay accepts, grouped
 * by capability or by upstream source, with each operation's latest record through the chosen
 * connection. A member reads one service their live keys reach at a time: what each operation lets
 * them do now and their own latest record. The loaders decide the scope and write every address, so
 * the components hold no policy.
 */

export type CatalogBy = "capability" | "source";
/** The latest-record states the page filters by; "HTTP 已接受" counts as a success. */
export type RecordState = "ok" | "failed" | "denied" | "none";
export type Tone = "ok" | "bad" | "warn" | "no";

export interface RecordView { state: RecordState; tone: Tone; label: string; at: string | null }

export interface CatalogOperationRow {
  id: string;
  name: string;
  /** "POST /backend-api/codex/responses", or the reference of an operation without a plan. */
  path: string;
  connected: boolean;
  protocol: string | null;
  /** Credit per admitted request, null without a plan. */
  credit: 0 | 1 | null;
  personalOnly: boolean;
  evidence: string | null;
  record: RecordView;
  capability: string;
  /** The service, where the list holds more than one. */
  service: string | null;
  /** Selects the operation; null for an operation without a plan. */
  href: string | null;
  selected: boolean;
}

export interface CatalogCapabilityRow {
  id: string;
  name: string;
  personalOnly: boolean;
  evidence: string | null;
  record: RecordView;
  open: boolean;
  operations: CatalogOperationRow[];
}

export interface CatalogGroupView { id: string; name: string; capabilities: CatalogCapabilityRow[] }

export interface CatalogSourceGroup {
  id: UpstreamId | "none";
  label: string;
  /** "HTTP 经代理", "直连". */
  egress: string;
  open: boolean;
  operations: CatalogOperationRow[];
}

export interface EgressTestView { tone: Tone; label: string }

export interface CatalogSourceRow {
  id: UpstreamId;
  label: string;
  origin: string;
  operations: number;
  egress: string;
  /** "默认", or who switched it and when. */
  selection: string;
  tests: Record<UpstreamEgress, EgressTestView>;
  requests: string | null;
  timelineHref: string;
  seq: number;
  /** Switch HTTP to the other egress, or restore the default; null while the proxy is not ready. */
  change: { action: "switch" | "restore"; egress: UpstreamEgress; label: string; confirmation: string } | null;
}

export interface ConnectionChoice { value: string; label: string }

export interface ConnectionHeader {
  value: string;
  label: string;
  /** The connection's state when it does not serve requests now. */
  status: string | null;
  test: { tone: Tone; label: string; detail: string };
  /** The surface the reader's retest reads through, or why the reader cannot run one. */
  retest: { surface: CatalogSurface } | { blocked: string };
}

export interface CatalogSelection {
  id: string;
  name: string;
  routes: string[];
  facts: Array<[string, string]>;
  references: string[];
  /** The latest records of this operation in the page's scope. */
  scope: string;
  records: Array<[string, string]>;
  timelineHref: string;
  requestsHref: string | null;
  closeHref: string;
}

export interface CatalogPageModel {
  scope: "admin";
  by: CatalogBy;
  q: string;
  state: RecordState | null;
  /** Operations without a plan are listed too. */
  coverage: boolean;
  /** The page's own address and the fields every form on the page keeps. */
  href: string;
  fields: { credential: string | null; by: CatalogBy | null; state: RecordState | null; coverage: string | null; op: string | null };
  connections: ConnectionChoice[];
  connection: ConnectionHeader | null;
  /** The connection the address names does not exist (or is not the reader's). */
  connectionMissing: boolean;
  /** The scope of the record column: a connection's name, or every connection. */
  recordScope: string;
  denials: string[];
  counts: Record<RecordState | "all", number>;
  stateHrefs: Record<RecordState | "all", string>;
  byHrefs: Record<CatalogBy, string>;
  coverageHref: string;
  groups: CatalogGroupView[];
  sourceGroups: CatalogSourceGroup[];
  /** Upstream sources with their egress and its actions: the administrator's source view only. */
  sources: CatalogSourceRow[] | null;
  totals: { listed: number; connected: number; unconnected: number };
  selection: CatalogSelection | null;
  selectionMissing: boolean;
  actions: { test: string; egress: string; egressTest: string } | null;
}

export type CatalogPageFields = Partial<Record<"credential" | "by" | "q" | "state" | "op" | "coverage", string | null>>;

/** The addresses and form actions of one reader's catalog. */
export interface CatalogLinks {
  page: (fields: CatalogPageFields) => string;
  timeline: (subject: string) => string;
  requests: (planId: string) => string | null;
  actions: CatalogPageModel["actions"];
}

/** What a member's live keys can do with one service's operations now, and why not when they cannot. */
export interface CatalogAccess {
  /** The member home's service reason code, or `personal-required` for an operation only a personal subscription serves. */
  code: string;
  tone: Tone; label: string; cause: string | null;
}

/** One service a member's live keys reach, with the access facts of the member's home. */
export interface MemberCatalogService {
  id: CatalogSurface;
  /** Operations that charge credit. */
  charged: CatalogAccess;
  /** Operations that charge nothing. */
  free: CatalogAccess;
  /** A live key reaches the service through a team connection, never named to the member. */
  team: boolean;
  /** The member's own subscriptions a live key uses, by the names the member sees. */
  personal: readonly string[];
  personalReauth: boolean;
}

export type CatalogViewer =
  | { role: "admin"; principal: Pick<ConsolePrincipal, "id" | "role"> }
  /** A member's own space or a delegated service account's: `ownerId` owns the keys and records. */
  | { role: "member"; ownerId: string; services: readonly MemberCatalogService[] };

const EVIDENCE: Record<CapabilityEvidence, string> = { tested: "已实测", untested: "未实测", exploring: "探索中" };
const PROTOCOL: Record<NonNullable<CatalogOperation["protocol"]>, string> = { http: "HTTP", websocket: "WebSocket", mcp: "MCP" };
const EGRESS: Record<UpstreamEgress, string> = { proxy: "代理", direct: "直连" };
const PROBE_REASON: Readonly<Record<string, string>> = {
  denied: "上游拒绝", transport: "请求失败", invalid: "返回内容不可用", edge: "边缘拦截", timeout: "超时"
};
/** A test that has not finished within this long never will: the probe aborts at 8 seconds. */
const PROBE_RUNNING_MS = 15_000;
const NO_RECORD: RecordView = { state: "none", tone: "no", label: "尚无记录", at: null };

/** The surfaces a connection of this provider serves. */
function surfacesOf(source: CapabilitySource): CatalogSurface[] {
  return Object.values(PROVIDER_RELAY_PROFILES).filter(profile => profile.credentialSlot === source).map(profile => profile.id);
}

/** The free model-list read each surface's connection test performs. */
export const CONNECTION_TEST_PLAN: Readonly<Record<CatalogSurface, string>> = { codex: "codex.models", grok: "grok.models", xai: "xai.models" };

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
 * An operation's latest record. Refusals are counted per service, not per operation, so a refusal
 * speaks for an operation only when it came after that operation's own latest request; an
 * operation never requested has no record of its own.
 */
function recordOf(operation: CatalogOperation, record: OperationRecord | null, denial: ServiceDenial | undefined, now: Date, reason = true): RecordView {
  if (!operation.connected || !record) return NO_RECORD;
  const ok = record.lastOk, error = record.lastError?.at ?? null;
  const last = ok && (!error || ok >= error) ? ok : error!;
  if (denial && denial.at > last) return { state: "denied", tone: "warn", label: `被拒 ${when(denial.at, now)}${reason ? ` · ${denialReason(denial.reason)}` : ""}`, at: denial.at };
  if (error && last === error) return { state: "failed", tone: "bad", label: `最近失败 ${when(error, now)}`, at: error };
  return operation.protocol === "websocket"
    ? { state: "ok", tone: "no", label: `HTTP 已接受 ${when(ok!, now)}`, at: ok }
    : { state: "ok", tone: "ok", label: `最近成功 ${when(ok!, now)}`, at: ok };
}

/** A capability's evidence in one word: its operations' shared word, or how far it reaches. */
function evidenceOf(operations: readonly CatalogOperation[]): string | null {
  const words = [...new Set(operations.flatMap(operation => operation.evidence ?? []))];
  if (!words.length) return null;
  if (words.length === 1) return EVIDENCE[words[0]!];
  return words.includes("tested") ? "部分已实测" : words.includes("exploring") ? "探索中" : "未实测";
}

function latestRecord(records: readonly RecordView[]): RecordView {
  return records.reduce<RecordView | null>((best, record) => record.at && (!best?.at || record.at > best.at) ? record : best, null) ?? NO_RECORD;
}

function routeText(operation: CatalogOperation, route: CatalogOperation["routes"][number]): string {
  return `${operation.protocol === "websocket" ? "GET" : route.method} ${route.path}`;
}

function operationPath(operation: CatalogOperation): string {
  const [route] = operation.routes;
  return route ? routeText(operation, route) : operation.references[0]?.text ?? "";
}

function filterText(operation: CatalogOperation, capability: string): string {
  return [operation.name, operation.id, capability, ...operation.routes.flatMap(route => [route.path, ...route.aliases]), ...operation.references.map(reference => reference.text)]
    .join(" ").normalize("NFKC").toLocaleLowerCase();
}

function testView(test: ConnectionTest | null, current: boolean, now: Date): ConnectionHeader["test"] {
  if (!test) return { tone: "no", label: "尚未测试", detail: "还没有这条连接的测试记录" };
  const detail = `经${EGRESS[test.egress]}出口 · ${formatRecentInstant(test.at, now)}`;
  if (!test.finished && now.getTime() - Date.parse(test.at) < PROBE_RUNNING_MS) return { tone: "warn", label: "进行中", detail };
  if (!current) return { tone: "no", label: "已失效", detail: `${detail} · 之后连接、出口或路由已变化` };
  if (test.outcome === "success") return { tone: "ok", label: "通过", detail };
  if (test.outcome === "conditions") return { tone: "warn", label: "需要条件", detail: `检查授权或额度 · ${detail}` };
  const reason = PROBE_REASON[test.outcome] ?? (test.finished ? "未通过" : "超时");
  return { tone: "bad", label: "未通过", detail: `${reason}${test.status ? ` · 上游 ${test.status}` : ""} · ${detail}` };
}

function egressTest(test: UpstreamSource["tests"][UpstreamEgress], now: Date): EgressTestView {
  if (!test) return { tone: "no", label: "未测试" };
  if (test.outcome === "reached") return { tone: "ok", label: `可达 ${when(test.at, now)}` };
  return { tone: "bad", label: `${PROBE_REASON[test.outcome] ?? "未通过"}${test.status ? ` · 上游 ${test.status}` : ""} · ${when(test.at, now)}` };
}

/** The connection test's route revision for one plan under the current egress policy. */
function testRevision(policy: Policy, planId: string): string | undefined {
  return probeCatalog(policy).find(entry => entry.id === planId)?.route?.revision;
}

interface SharedConnection {
  id: string; source: CapabilitySource; label: string; status: CredentialStatus; admission: "enabled" | "paused"; updatedAt: string;
}

/** The connections an administrator reads the catalog through: every shared one not disconnected. */
async function readConnections(env: Env): Promise<SharedConnection[]> {
  return (await env.DB.prepare(`SELECT id, capability_source AS source, label, status, admission_state AS admission, updated_at AS updatedAt
    FROM credentials WHERE kind = 'shared' AND status <> 'revoked' ORDER BY capability_source, label, id`).all<SharedConnection>()).results;
}

export async function loadCatalogPage(env: Env, viewer: Extract<CatalogViewer, { role: "admin" }>, query: AdminQuery, now: Date, links: CatalogLinks): Promise<CatalogPageModel> {
  const by: CatalogBy = query.by === "source" ? "source" : "capability";
  const q = query.q?.trim() ?? "";
  const state = (query.state ?? null) as RecordState | null;
  const coverage = query.coverage === "all";
  const fields: CatalogPageModel["fields"] = {
    credential: query.credential ?? null, by: by === "source" ? "source" : null, state, coverage: coverage ? "all" : null, op: query.op ?? null
  };
  const here = (changes: CatalogPageFields = {}) => links.page({ ...fields, q: q || null, ...changes });

  const connections = await readConnections(env);
  const requested = query.credential ?? null;
  const source = requested?.slice(0, requested.indexOf(":")) ?? "";
  const chosen = requested === null || !isCapabilitySource(source) ? null
    : connections.find(row => row.source === source && row.id === requested.slice(source.length + 1)) ?? null;
  const scope: RecordScope = chosen ? { credentialId: chosen.id } : { organization: true };
  const surfaces = chosen ? surfacesOf(chosen.source) : null;

  const [records, denials, test, policy, sources, choices] = await Promise.all([
    readOperationRecords(env, scope, now),
    readServiceDenials(env, scope, now),
    chosen ? readConnectionTest(env, chosen.id) : null,
    policySnapshot(env.DB, true),
    by === "source" ? readUpstreamSources(env, now) : null,
    chosen ? probeConnections(env, viewer.principal as ConsolePrincipal, now) : []
  ]);
  const denialBy = new Map(denials.map(denial => [denial.surfaceGrant, denial]));

  // Every listed operation with its record, in catalog order; counts follow the text filter.
  const selectedId = query.op ?? null;
  const capabilityName = new Map(CATALOG.flatMap(group => group.capabilities.map(entry => [entry.id, entry.name] as const)));
  // A chosen connection is a shared one, which never serves an operation that needs a personal connection.
  const servable = (operation: CatalogOperation) => chosen === null || operation.personalOnly !== true;
  const inScope = CATALOG_OPERATIONS.filter(operation => (coverage || operation.connected) && servable(operation) && (!surfaces || surfaces.includes(operation.surface)));
  const needle = q.normalize("NFKC").toLocaleLowerCase();
  const rows = new Map<string, CatalogOperationRow>();
  const counts: CatalogPageModel["counts"] = { all: 0, ok: 0, failed: 0, denied: 0, none: 0 };
  for (const operation of inScope) {
    const capability = capabilityName.get(operation.capabilityId) ?? "";
    if (needle && !rowFilterMatches(filterText(operation, capability), operation.routes.map(route => route.path), needle)) continue;
    const record = recordOf(operation, mergeRecords(operation, records), denialBy.get(`surface:${operation.surface}`), now);
    counts.all++;
    counts[record.state]++;
    if (state && record.state !== state) continue;
    rows.set(operation.id, {
      id: operation.id, name: operation.name, path: operationPath(operation), connected: operation.connected,
      protocol: operation.protocol ? PROTOCOL[operation.protocol] : null,
      credit: operation.chargesCredit === undefined ? null : operation.chargesCredit ? 1 : 0,
      personalOnly: operation.personalOnly === true, evidence: operation.evidence ? EVIDENCE[operation.evidence] : null,
      record, capability, service: !surfaces || surfaces.length > 1 ? serviceName(`surface:${operation.surface}`) : null,
      href: operation.connected ? here({ op: operation.id }) : null, selected: operation.id === selectedId
    });
  }
  // A filtered list opens every group; otherwise the selection's group, or the first.
  const filtered = Boolean(needle || state);

  const groups: CatalogGroupView[] = [];
  if (by === "capability") {
    let first = true;
    for (const group of CATALOG) {
      const capabilities: CatalogCapabilityRow[] = [];
      for (const entry of group.capabilities) {
        const listed = entry.operations.filter(operation => rows.has(operation.id));
        if (!listed.length) continue;
        const operations = listed.map(operation => rows.get(operation.id)!);
        capabilities.push({
          id: entry.id, name: entry.name, personalOnly: listed.every(operation => operation.personalOnly === true),
          evidence: evidenceOf(listed), record: latestRecord(operations.map(row => row.record)),
          open: filtered || operations.some(row => row.selected) || (first && selectedId === null), operations
        });
        first = false;
      }
      if (capabilities.length) groups.push({ id: group.id, name: group.name, capabilities });
    }
  }

  const sourceGroups: CatalogSourceGroup[] = [];
  if (by === "source") {
    for (const key of [...(Object.keys(UPSTREAMS) as UpstreamId[]), "none"] as const) {
      const operations = inScope.filter(operation => rows.has(operation.id) && (operation.upstream ?? "none") === key).map(operation => {
        const row = rows.get(operation.id)!;
        // The proxy carries HTTP only: a WebSocket always leaves directly.
        return operation.protocol === "websocket" ? { ...row, protocol: `${row.protocol} · 直连` } : row;
      });
      if (!operations.length) continue;
      sourceGroups.push({
        id: key, label: key === "none" ? "上游未知" : UPSTREAMS[key].label, operations,
        egress: key === "none" ? "" : effectiveEgress(policy, UPSTREAMS[key].origin, false) === "proxy" ? "HTTP 经代理" : "直连",
        // The source table above already summarizes each source: a source opens when filtered or selected.
        open: filtered || operations.some(row => row.selected)
      });
    }
  }

  // The chosen connection: its latest test, whether that test still speaks for it, and the retest.
  let connection: ConnectionHeader | null = null;
  if (chosen) {
    const candidates = surfacesOf(chosen.source).map(surface => ({ surface, plan: executionPlanById(CONNECTION_TEST_PLAN[surface])! }));
    const current = test !== null && candidates.some(({ plan }) => connectionTestCurrent(test, {
      generation: chosen.updatedAt, egress: effectiveEgress(policy, UPSTREAMS[plan.upstream.id].origin, false), revision: testRevision(policy, plan.id) ?? ""
    }));
    const probe = candidates.find(({ plan }) => choices.some(choice => choice.connection === chosen.id && choice.grant === plan.surfaceGrant));
    connection = {
      value: `${chosen.source}:${chosen.id}`, label: chosen.label,
      status: chosen.status !== "active" ? humanStatusLabel(projectStoredState(chosen.status, null, now.getTime())) : chosen.admission === "paused" ? "已暂停接收请求" : null,
      test: testView(test, current, now),
      retest: probe ? { surface: probe.surface } : { blocked: "测试经你自己的密钥走真实准入；你还没有绑定这条连接的有效密钥。" }
    };
  }

  // Upstream sources with their egress, for the administrator.
  let sourceRows: CatalogSourceRow[] | null = null;
  if (sources) {
    const actors = (await readSubjects(env, sources.flatMap(row => row.selection?.actorUserId ? [["user", row.selection.actorUserId] as ["user", string]] : []))).labels;
    sourceRows = sources.map(row => {
      const upstream = UPSTREAMS[row.id];
      const other: UpstreamEgress = row.egress === "proxy" ? "direct" : "proxy";
      const actor = row.selection?.actorUserId ? actors.get(`user:${row.selection.actorUserId}`) || "管理员" : "管理员";
      const change: CatalogSourceRow["change"] = row.selection !== null
        ? { action: "restore", egress: upstream.egress, label: "恢复默认", confirmation: `将 ${upstream.label} 的 HTTP 出口恢复为默认的${EGRESS[upstream.egress]}` }
        : other === "proxy" && !row.proxyReady ? null
        : { action: "switch", egress: other, label: `切换为${EGRESS[other]}`, confirmation: `将 ${upstream.label} 的 HTTP 出口切换为${EGRESS[other]}` };
      return {
        id: row.id, label: upstream.label, origin: upstream.origin, operations: row.operations,
        egress: EGRESS[row.egress], selection: row.selection ? `${actor} 于 ${when(row.selection.at, now)} 切换` : "默认",
        tests: {
          proxy: row.proxyReady ? egressTest(row.tests.proxy, now) : { tone: "warn", label: "代理未就绪" },
          direct: egressTest(row.tests.direct, now)
        },
        requests: row.requests.total ? `${formatNumber(row.requests.total)} 次，${formatNumber(row.requests.failed)} 次失败` : null,
        timelineHref: links.timeline(`upstream:${row.id}`), seq: row.seq, change
      };
    });
  }

  const selection = selectedId ? selectionOf(selectedId, chosen?.label ?? null, records, denialBy, policy, now, links, here) : null;
  const ofSurfaces = (operation: CatalogOperation) => !surfaces || surfaces.includes(operation.surface);
  return {
    scope: viewer.role, by, q, state, coverage, href: here(), fields,
    connections: connections.map(row => ({ value: `${row.source}:${row.id}`, label: `${row.label} · ${capabilitySourceLabel(row.source)} · 共享` })),
    connection, connectionMissing: requested !== null && chosen === null,
    recordScope: chosen?.label ?? "全部连接",
    denials: denials.map(denial => `${serviceName(denial.surfaceGrant)} 最近被拒 ${when(denial.at, now)} · ${denialReason(denial.reason)}${denial.today ? ` · 今天至少 ${formatNumber(denial.today)} 次` : ""}`),
    counts,
    stateHrefs: { all: here({ state: null, op: null }), ok: here({ state: "ok", op: null }), failed: here({ state: "failed", op: null }), denied: here({ state: "denied", op: null }), none: here({ state: "none", op: null }) },
    byHrefs: { capability: here({ by: null }), source: here({ by: "source" }) },
    coverageHref: here({ coverage: coverage ? null : "all", state: null }),
    groups, sourceGroups, sources: sourceRows,
    totals: {
      listed: rows.size,
      connected: CATALOG_OPERATIONS.filter(operation => operation.connected && servable(operation) && ofSurfaces(operation)).length,
      unconnected: CATALOG_OPERATIONS.filter(operation => !operation.connected && ofSurfaces(operation)).length
    },
    selection: selection ?? null,
    selectionMissing: selection === undefined,
    actions: links.actions
  };
}

function successMeaning(operation: CatalogOperation): string {
  const plan = executionPlanById(operation.planIds[0]!)!;
  return operation.protocol === "websocket" ? "WebSocket 握手已完成；不代表客户端任务完成"
    : plan.terminalAt === "body" ? "响应体已送达客户端；不代表客户端任务完成" : "响应头已送达客户端；不代表客户端任务完成";
}

/** The selected operation's facts and its records in the page's scope; undefined when no connected operation has the id. */
function selectionOf(id: string, connection: string | null, records: ReadonlyMap<string, OperationRecord>, denials: ReadonlyMap<string, ServiceDenial>,
  policy: Policy, now: Date, links: CatalogLinks, here: (changes?: CatalogPageFields) => string): CatalogSelection | undefined {
  const operation = operationById(id);
  if (!operation?.connected) return undefined;
  const plan = executionPlanById(operation.planIds[0]!)!;
  const upstream = operation.upstream ? UPSTREAMS[operation.upstream] : null;
  const websocket = operation.protocol === "websocket";
  const egress = upstream ? effectiveEgress(policy, upstream.origin, websocket) : "direct";
  const service = serviceName(`surface:${operation.surface}`);
  const aliases = operation.routes.flatMap(route => route.aliases);
  const note = CATALOG.flatMap(group => group.capabilities).find(entry => entry.id === operation.capabilityId)?.notes[operation.surface];
  const facts: Array<[string, string]> = [
    ...(aliases.length ? [["也接受", aliases.join("、")] as [string, string]] : []),
    ["上游来源", upstream ? `${upstream.label} · 出口为${EGRESS[egress]}` : "未知"],
    ["需要的授权", `密钥含 ${service} 服务${operation.surface === "xai" ? "，以及这条连接的 xAI 权限" : ""}`],
    ["连接类型", operation.personalOnly ? "仅限个人 ChatGPT 连接" : plan.credentialSlot === "chatgpt" ? "ChatGPT 连接，共享或个人" : "Grok 连接"],
    ["计额度", operation.chargesCredit ? "每次放行 1 credit" : "不计额度"],
    ["成功的含义", successMeaning(operation)],
    ["能力实测", `${EVIDENCE[operation.evidence ?? "untested"]}${note ? `：${note}` : ""}`]
  ];
  const record = mergeRecords(operation, records);
  const denial = denials.get(`surface:${operation.surface}`);
  const lines: Array<[string, string]> = [
    ["请求", record ? `${formatNumber(record.total)} 次，${formatNumber(record.failed)} 次失败` : "尚无记录"],
    ...(record?.lastOk ? [["最近成功", formatRecentInstant(record.lastOk, now)] as [string, string]] : []),
    ...(record?.lastError ? [["最近失败", [formatRecentInstant(record.lastError.at, now), record.lastError.upstreamStatus ? `上游 ${record.lastError.upstreamStatus}` : record.lastError.errorCode].filter(Boolean).join(" · ")] as [string, string]] : []),
    ...(denial ? [[`${service} 被拒`, `${denial.today ? `今天至少 ${formatNumber(denial.today)} 次` : `最近 ${formatRecentInstant(denial.at, now)}`} · ${denialReason(denial.reason)}`] as [string, string]] : [])
  ];
  return {
    id: operation.id, name: operation.name,
    routes: operation.routes.map(route => routeText(operation, route)),
    facts, references: operation.references.map(reference => reference.text),
    scope: `${connection ? `经${connection}` : "全部连接"} · 近 30 天`, records: lines,
    timelineHref: links.timeline(`operation:${operation.id}`), requestsHref: links.requests(plan.id), closeHref: here({ op: null })
  };
}

export interface MemberCatalogRow {
  id: string;
  name: string;
  path: string;
  protocol: string;
  credit: 0 | 1;
  personalOnly: boolean;
  /** What the member's live keys can do with it now. */
  now: { code: string; tone: Tone; label: string };
  record: RecordView;
  /** A second line under the record: the earlier result behind a refusal, or the operation's cost. */
  note: string | null;
  href: string;
  selected: boolean;
}

export interface MemberCatalogSelection {
  id: string;
  name: string;
  routes: string[];
  now: { code: string; tone: Tone; label: string };
  facts: Array<[string, string]>;
  /** The one step that changes what the member can do with this operation, if any. */
  action: { label: string; href: string } | null;
  /** The request a client sends to the relay; the key stays in the client's environment. */
  example: { lines: string[]; note: string };
  requestsHref: string;
  closeHref: string;
}

export interface MemberCatalogPageModel {
  scope: "member";
  q: string;
  /** The service listed, or null while no live key reaches any. */
  surface: CatalogSurface | null;
  /** The address named a service the live keys do not reach; the first one they reach is listed. */
  surfaceMissing: boolean;
  services: Array<{ id: CatalogSurface; label: string; operations: number; href: string; current: boolean }>;
  /** The filter form: its action and the fields it keeps. */
  search: { action: string; fields: Record<string, string> };
  groups: Array<{ id: string; name: string; operations: MemberCatalogRow[] }>;
  totals: { service: string; operations: number; personalOnly: number; listed: number };
  /** Operations that need a personal subscription are listed too. */
  showAll: boolean;
  /** Lists or hides the operations that need a personal subscription; null when the keys reach them anyway. */
  showHref: string | null;
  selection: MemberCatalogSelection | null;
  selectionMissing: boolean;
  keysHref: string;
}

export interface MemberCatalogQuery { surface: string | null; q: string; show: "all" | null; op: string | null }

/** The addresses of one member space's catalog and the pages it links to. */
export interface MemberCatalogLinks {
  page: (fields: { surface: string | null; q: string | null; show: string | null; op: string | null }) => string;
  /** The filter form's action and the fields that name the page. */
  form: { action: string; fields: Record<string, string> };
  requests: (operationId: string) => string;
  /** Personal subscriptions, or null in a delegated service account's space. */
  credentials: string | null;
  keys: string;
}

const NEEDS_PERSONAL = "需要个人订阅";
const pick = ({ code, tone, label }: CatalogAccess) => ({ code, tone, label });

/** What the member's keys can do with one operation now. */
function accessOf(operation: CatalogOperation, service: MemberCatalogService, links: MemberCatalogLinks): CatalogAccess & { action: MemberCatalogSelection["action"] } {
  const usual = operation.chargesCredit ? service.charged : service.free;
  if (operation.personalOnly) {
    if (!service.personal.length) return {
      code: "personal-required", tone: "no", label: NEEDS_PERSONAL,
      cause: links.credentials ? "这个操作只经你自己的 ChatGPT 订阅提供；你的密钥现在经团队连接使用 Codex" : "这个操作只经个人 ChatGPT 订阅提供；服务账号不能连接个人订阅",
      action: links.credentials ? { label: "连接个人订阅", href: links.credentials } : null
    };
    if (service.personalReauth) return { code: "personal-reauth", tone: "warn", label: "个人订阅需重新授权", cause: "你的个人订阅需要重新授权", action: links.credentials ? { label: "重新授权", href: links.credentials } : null };
  }
  return { ...usual, action: usual.code === "personal-reauth" && links.credentials ? { label: "重新授权", href: links.credentials } : null };
}

/** The connection the member's key uses: a team connection only by its service, their own subscription by its name. */
function viaOf(operation: CatalogOperation, service: MemberCatalogService): string {
  const team = service.team && !operation.personalOnly ? [`团队 ${serviceName(`surface:${operation.surface}`)}（共享）`] : [];
  const personal = operation.surface === "codex" ? [...service.personal] : [];
  return [...team, ...personal].join("、") || "没有可用的连接";
}

function exampleOf(operation: CatalogOperation): MemberCatalogSelection["example"] {
  const [route] = operation.routes;
  const service = serviceName(`surface:${operation.surface}`);
  const lines = [
    route ? routeText(operation, route) : "",
    `Host: ${PROVIDER_RELAY_PROFILES[operation.surface].hostname}`,
    "Authorization: Bearer $RELAY_KEY",
    ...(operation.protocol === "websocket" ? ["Connection: Upgrade", "Upgrade: websocket"] : route && route.method !== "GET" && route.method !== "DELETE" ? ["Content-Type: application/json"] : [])
  ];
  const aliases = operation.routes.flatMap(entry => entry.aliases);
  const key = operation.personalOnly ? "用一把经你个人订阅的 Codex 密钥。" : `用任意一把含 ${service} 服务的密钥。`;
  return { lines, note: `${aliases.length ? `${aliases.join("、")} 与上面的路径等价。` : ""}${key}` };
}

/** A member's catalog: one reachable service's operations, what the member can do with each now and their own latest records. */
export async function loadMemberCatalogPage(env: Env, viewer: Extract<CatalogViewer, { role: "member" }>, query: MemberCatalogQuery, now: Date, links: MemberCatalogLinks): Promise<MemberCatalogPageModel> {
  const q = query.q.trim();
  const requested = query.surface === null ? null : viewer.services.find(service => service.id === query.surface) ?? null;
  const service = requested ?? viewer.services[0] ?? null;
  const surface = service?.id ?? null;
  const showAll = query.show === "all";
  const fields = { surface: requested ? surface : null, q: q || null, show: showAll ? "all" : null, op: query.op };
  const here = (changes: Partial<typeof fields> = {}) => links.page({ ...fields, ...changes });
  const scope: RecordScope = { userIds: [viewer.ownerId] };
  const [records, denials] = service ? await Promise.all([readOperationRecords(env, scope, now), readServiceDenials(env, scope, now)]) : [new Map<string, OperationRecord>(), []];
  const denial = denials.find(entry => entry.surfaceGrant === `surface:${surface}`);

  const ofService = CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === surface);
  const personalOnly = ofService.filter(operation => operation.personalOnly === true).length;
  // A member whose keys reach no personal subscription sees what they can call, unless they ask for everything.
  const hides = Boolean(service && !service.personal.length && personalOnly);
  const capabilityName = new Map(CATALOG.flatMap(group => group.capabilities.map(entry => [entry.id, entry.name] as const)));
  const needle = q.normalize("NFKC").toLocaleLowerCase();
  const rows = new Map<string, MemberCatalogRow>();
  for (const operation of ofService) {
    if (hides && !showAll && operation.personalOnly) continue;
    if (needle && !rowFilterMatches(filterText(operation, capabilityName.get(operation.capabilityId) ?? ""), operation.routes.map(route => route.path), needle)) continue;
    const merged = mergeRecords(operation, records);
    const record = recordOf(operation, merged, denial, now, false);
    const earlier = record.state === "denied" && merged ? recordOf(operation, merged, undefined, now) : null;
    rows.set(operation.id, {
      id: operation.id, name: operation.name, path: operationPath(operation),
      protocol: PROTOCOL[operation.protocol!], credit: operation.chargesCredit ? 1 : 0, personalOnly: operation.personalOnly === true,
      now: pick(accessOf(operation, service!, links)), record,
      note: earlier ? earlier.label : !operation.chargesCredit ? "不计额度" : merged ? `近 30 天 ${formatNumber(merged.total)} 次` : null,
      href: here({ op: operation.id }), selected: operation.id === query.op
    });
  }
  const groups = CATALOG.flatMap(group => {
    const operations = group.capabilities.flatMap(entry => entry.operations.flatMap(operation => rows.get(operation.id) ?? []));
    return operations.length ? [{ id: group.id, name: group.name, operations }] : [];
  });

  // The selection is an operation of the listed service; another service's operation is not this page's.
  const chosen = query.op && service ? ofService.find(operation => operation.id === query.op) ?? null : null;
  let selection: MemberCatalogSelection | null = null;
  if (chosen && service) {
    const access = accessOf(chosen, service, links);
    selection = {
      id: chosen.id, name: chosen.name, routes: chosen.routes.map(route => routeText(chosen, route)),
      now: pick(access),
      facts: [
        ...(access.cause ? [["原因", access.cause] as [string, string]] : []),
        ["经", chosen.personalOnly && !service.personal.length ? "个人 ChatGPT 订阅" : viaOf(chosen, service)],
        ["计额度", chosen.chargesCredit ? "每次放行 1 credit" : "不计额度"],
        ["成功的含义", successMeaning(chosen)]
      ],
      action: access.action, example: exampleOf(chosen),
      requestsHref: links.requests(chosen.id), closeHref: here({ op: null })
    };
  }
  return {
    scope: "member", q, surface, surfaceMissing: query.surface !== null && requested === null,
    services: viewer.services.map(entry => ({
      id: entry.id, label: serviceName(`surface:${entry.id}`),
      operations: CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === entry.id).length,
      href: links.page({ surface: entry.id, q: null, show: null, op: null }), current: entry.id === surface
    })),
    search: { action: links.form.action, fields: { ...links.form.fields, ...(fields.surface ? { surface: fields.surface } : {}), ...(fields.show ? { show: fields.show } : {}) } },
    groups,
    totals: { service: surface ? serviceName(`surface:${surface}`) : "", operations: ofService.length, personalOnly, listed: rows.size },
    showAll, showHref: hides ? here({ show: showAll ? null : "all", op: null }) : null,
    selection, selectionMissing: query.op !== null && selection === null,
    keysHref: links.keys
  };
}
