import { personLabel } from "./format";
import type { UsagePageModel } from "./ui/pages/usage";

import type { ConsoleRead } from "./read-recovery";
import { dashboardDocumentTitle, type AdminLocation, type AdminQuery, type DashboardRange, type DashboardViewKey, type PageSection, type RangedDashboardView } from "./admin-location";
import { recentRequestDays } from "./request-period";
import { findRequestRecords, readRequestHistory, type RequestHistoryModel } from "./request-history";
import { organizationDomainBinding, type Actor } from "../auth/actor";
import { readCodexLongAllowance, type CodexLongAllowance, type CodexAccountSnapshot } from "../codex/account";
import { readDailyUsageSettings, type DailyUsageSettings } from "../codex/daily-usage";
import { queryUsageCoverage, queryUsageDaily, queryMediaUsageSummary, queryUsageSummary, REQUEST_RETENTION_DAYS } from "../usage/queries";
import { listCredentials } from "../auth/credentials";
import { type CapabilitySource } from "../auth/credential-policy";
import { loadConnectionDetail, loadConnectionList, type ConnectionDetailFacts, type ConnectionListFacts } from "./connections-data";
import { projectCredential, type AuthManagementProjection } from "./auth-management";
import { searchPeople, dashboardCredentialKeys, readPerson } from "./inventory";
import { isSafePublicId } from "./public-id";
import { listCredentialDefaults, previewCredentialRetirement, type RetirementPreview } from "../auth/credential-defaults";

import {credentialUsableAs} from "../auth/credential-policy";
import {readRuntimeAdmin,type RuntimeAdminModel} from "./runtime-data";
import { runtimeAccessGrantedSql } from "../runtime/installations";
import { adminHref } from "./ui/href";
import { loadInbox, type InboxModel } from "./inbox-data";
import { loadCatalogPage, type CatalogPageModel } from "./catalog-data";
import { loadTimelinePage, OBJECT_TIMELINE_LIMIT, parseSubject, type TimelinePageModel } from "./timeline-data";
import { loadPeople, type PeopleModel } from "./people-data";
import type { SurfaceId } from "../plans/execution-plans";

const LEDGER_QUERY_LIMIT = 251;
const LEDGER_DISPLAY_LIMIT = 250;
export type DashboardMutationFlash =
  | {kind:"runtime_changed";return_url:string;message:string}
  | {kind:"runtime_error";return_url:string;message:string;error_code?:string}
  | {kind:"catalog_changed";return_url:string;message:string}
  | {kind:"catalog_error";return_url:string;message:string;error_code:string}
  | { kind: "key_created"; token: string; key_id: string; key_prefix: string; user_id: string; person: string; grants: string[] }
  | {
      kind: "key_replacement_created";
      token: string;
      key_id: string;
      key_prefix: string;
      user_id: string;
      /** The owning account's visible label. */
      person: string;
      grants: string[];
      previous_key_id: string;
      previous_key_prefix: string;
      old_key_remains_active: boolean;
      return_url?: string;
      previous_key_url?: string;
    }
  | { kind: "key_revoked"; key_id: string; user_id: string; key_prefix: string; already_revoked: boolean }
  | { kind: "key_replacement_error"; key_id: string; user_id: string; message: string; error_code?: string }
  | { kind: "user_status"; user_id: string; person: string; status: string }
  | { kind: "user_role"; user_id: string; role: "admin" | "user" }
  | { kind: "user_email"; user_id: string; email: string; previous_email: string }
  | { kind: "user_lifecycle_error"; user_id: string; action: string; email: string; message: string; error_code?: string }
  | { kind: "user_created"; user_id: string; email: string }
  | { kind: "service_owner_changed"; user_id: string }
  | { kind: "service_changed"; user_id: string; action: "create" | "rename"; display_name: string }
  | { kind: "service_error"; user_id?: string; action: string; display_name: string; message: string; error_code?: string }
  | { kind: "user_create_error"; email: string; message: string; error_code?: string }
  | { kind: "xai_access"; user_id: string; label: string; granted: boolean }
  | { kind: "xai_access_error"; user_id: string; message: string; error_code?: string }
  | { kind: "credit_default"; defaults: readonly {surface_grant: string; monthly_allowance:number}[] }
  | { kind: "credit_default_error"; message: string; error_code?: string }
  | { kind: "credit_policy"; user_id: string; surface: SurfaceId; mode: "unlimited" | "limited" | "disabled"; monthly_allowance: number | null; source: "personal" | "organization" }
  | { kind: "credential_created" | "credential_imported" | "credential_refreshed"; capability_source: CapabilitySource; credential_id: string }
  | { kind: "credential_admission"; capability_source: "chatgpt"; credential_id: string; admission_state: "enabled" | "paused" }
  | { kind: "credential_daily_usage"; capability_source: "chatgpt"; credential_id: string; inactive: boolean }
  | { kind: "credential_refresh_error"; capability_source: CapabilitySource; credential_id: string; message: string; error_code?: string }
  | { kind: "credential_oauth_started"; capability_source: CapabilitySource; credential_id: string; session_id: string; authorize_url: string; redirect_uri: string }
  | { kind: "credential_default"; surface_grant: string; credential_id: string }
  | { kind: "credential_migrated"; capability_source: CapabilitySource; credential_id: string; bindings: number; defaults: number }
  | { kind: "credential_disconnected" | "credential_cleanup"; capability_source: CapabilitySource; credential_id: string; token_cleanup: "cleared" | "failed" }
  | { kind: "credential_task_error"; stale: boolean; capability_source?: CapabilitySource; credential_id?: string; surface_grant?: string; section?: "usage"; message: string; error_code?: string }
  | { kind: "credential_binding"; key_id: string; user_id: string; surface_grant: string };

export interface ConsoleInput {
  unchangedRevision?: string | null;
  env: Env;
  url: URL;
  identity: Actor;
  now: Date;
  requestId: string;
  loadCodexAccount: (credentialId: string) => Promise<CodexAccountSnapshot>;
  mutationFlash?: DashboardMutationFlash | null;
}

export interface ConsolePageModelBase {
  appEnabled: boolean;
  canonicalUrl: string;
  documentTitle: string;
  view: DashboardViewKey;
  operatorLabel: string;
  operatorId: string | null;
  nowMs: number;
  dataAsOf: string;
  mutationFlash?: DashboardMutationFlash | null;
  /** How many attention items hold now; absent when they could not be read. */
  attentionCount?: number;
}

type DashboardLoadModel = ConsolePageModelBase & (
  | { view: RangedDashboardView; range: DashboardRange }
  | { view: Exclude<DashboardViewKey, RangedDashboardView> }
);

interface ConsoleInboxModel extends ConsolePageModelBase {
  view: "inbox";
  range: DashboardRange;
  inbox: InboxModel;
}

interface ConsoleCatalogModel extends ConsolePageModelBase {
  view: "catalog";
  catalog: CatalogPageModel;
}

interface ConsoleTimelineModel extends ConsolePageModelBase {
  view: "timeline";
  timeline: TimelinePageModel;
}

type ConsoleUsageModel = ConsolePageModelBase & UsagePageModel & { view: "usage"; range: DashboardRange };

export interface ConsoleCredentialsModel extends ConsolePageModelBase {
  view: "credentials";
  credentials: Array<{ key: string; id: string; capability_source: CapabilitySource; label: string; defaultEligible: boolean; projection: AuthManagementProjection }>;
  selectedCredentialKey: string | null;
  /** The selected connection's tab. */
  section: PageSection<"credentials">;
  snapshot: CodexAccountSnapshot | null;
  /** The keys bound to the selected connection; read on its impact tab only. */
  linkedKeys: Awaited<ReturnType<typeof dashboardCredentialKeys>> | null;
  issuanceDefaults: Array<{ surface_grant: string; credential_id: string | null }> | null;
  retirement: RetirementPreview | null;
  dailyUsage?: { allowance: CodexLongAllowance | null; settings: DailyUsageSettings | null };
  /** The list's facts beside each connection; null on a detail, or when they could not be read. */
  connections: ConnectionListFacts | null;
  /** The selected connection's state, impact and timeline. */
  connection: ConnectionDetailFacts | null;
}

export interface ConsolePeopleModel extends ConsolePageModelBase, PeopleModel {
  view: "people";
}

interface ConsoleRequestsModel extends ConsolePageModelBase {
  view: "requests";
  history: RequestHistoryModel;
}

export type ConsolePageModel =
  | (ConsolePageModelBase & RuntimeAdminModel & {view:"runtime"; task: AdminQuery["task"] | null; tool: ToolObjectModel | null; tools: ToolListModel | null})
  | (ConsolePageModelBase & {view:"search"; results:Awaited<ReturnType<typeof findObjects>>})
  | ConsoleInboxModel
  | ConsoleCatalogModel
  | ConsoleTimelineModel
  | ConsoleUsageModel
  | ConsoleCredentialsModel
  | ConsolePeopleModel
  | ConsoleRequestsModel;


/** A tool service's impact and its latest changes, beside the service's own state and actions. */
export interface ToolObjectModel {
  /** Accounts whose use of the service is granted and current; null when it could not be read. */
  delegated: number | null;
  /** The latest changes naming the service; null when they could not be read. */
  timeline: TimelinePageModel | null;
}

/** What the tool service list shows beside each service. */
export interface ToolListModel {
  /** Current grants that let their person use the service now, by service; null when they could not be read. */
  delegated: Readonly<Record<string, number>> | null;
}

async function readToolList(env: Env, now: Date): Promise<ToolListModel> {
  const delegated = await env.DB.prepare(`SELECT a.installation_id AS id, COUNT(*) AS value FROM runtime_installation_access a JOIN users u ON u.id = a.user_id
      WHERE ${runtimeAccessGrantedSql("a", "u")} GROUP BY a.installation_id`)
    .bind(now.toISOString(), organizationDomainBinding(env)).all<{id: string; value: number}>()
    .then(result => Object.fromEntries(result.results.map(row => [row.id, row.value]))).catch(() => null);
  return { delegated };
}

async function readToolObject(env: Env, id: string, now: Date): Promise<ToolObjectModel> {
  const [delegated, timeline] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM runtime_installation_access a JOIN users u ON u.id = a.user_id
      WHERE a.installation_id = ? AND ${runtimeAccessGrantedSql("a", "u")}`)
      .bind(id, now.toISOString(), organizationDomainBinding(env)).first<{ n: number }>().then(row => row?.n ?? 0).catch(() => null),
    loadTimelinePage(env, { role: "admin" }, { subject: ["tool", id], window: "all", limit: OBJECT_TIMELINE_LIMIT, ownPage: true }, now).catch(() => null)
  ]);
  return { delegated, timeline };
}

export async function loadDashboard(input: ConsoleInput, base: DashboardLoadModel, location: AdminLocation, trace: ConsoleRead): Promise<ConsolePageModel> {
  const view = base.view;
  const {query} = location;
  const requestedPerson = query.person ?? null, requestedCredential = query.credential ?? null;
  let model: ConsolePageModel;
  switch (view) {
    case "search": {
      model = {...base, view, results:await findObjects(input.env, query.q!)};
      break;
    }
    case "inbox": {
      model = {...base, view, inbox: await loadInbox(input.env, base.range, input.now, trace)};
      break;
    }
    case "catalog": {
      const catalog = await loadCatalogPage(input.env, {id: input.identity.userId ?? "", role: "admin"}, query, input.now, {
        page: fields => adminHref("catalog", fields),
        timeline: subject => adminHref("timeline", {subject}),
        requests: plan => adminHref("requests", {audit_plan: plan, ...recentRequestDays(30, input.now)}),
        connection: credential => adminHref("credentials", {credential}),
        actions: {test: "/admin/ui/catalog/connection-test", egress: "/admin/ui/catalog/egress", egressTest: "/admin/ui/catalog/egress-test"}
      });
      model = {...base, view, documentTitle: dashboardDocumentTitle(location, catalog.title ?? undefined), catalog};
      break;
    }
    case "timeline": {
      model = {...base, view, timeline: await loadTimelinePage(input.env, {role: "admin"}, {
        subject: parseSubject(query.subject), kind: query.kind_filter as TimelinePageModel["kind"] ?? undefined,
        window: query.window as TimelinePageModel["window"] | undefined, entry: query.entry
      }, input.now)};
      break;
    }
    case "runtime": {
      const installation = query.installation ?? null;
      const [runtime, tool, tools] = await Promise.all([
        readRuntimeAdmin(input.env,input.identity,installation,query.section as PageSection<"runtime">|undefined??null,query.q??"",Number(query.page??"1"),input.now),
        installation ? readToolObject(input.env, installation, input.now) : null,
        installation ? null : readToolList(input.env, input.now)
      ]);
      model={...base,view,...runtime,task:query.task??null,tool,tools,
        documentTitle:dashboardDocumentTitle(location,query.task?undefined:runtime.installations.find(row=>row.id===runtime.selectedId)?.label)};
      break;
    }
    case "usage": {
    const usageQuery = { ...base.range.query, limit: LEDGER_QUERY_LIMIT };
    const section: PageSection<"usage"> = query.section as PageSection<"usage"> | undefined ?? "services";
    // Coverage, totals and the per-service chart read the daily series; the ledger rows only for 用量明细.
    const details = section === "details";
    const none = {rows: []};
    const [account, usage, mediaUsage, daily, baseline] = await Promise.all([
      requestedPerson ? readPerson(input.env, requestedPerson) : null,
      details ? queryUsageSummary(input.env, usageQuery) : none,
      details ? queryMediaUsageSummary(input.env, usageQuery) : none,
      queryUsageDaily(input.env, usageQuery), queryUsageCoverage(input.env,usageQuery).catch(()=>null)
    ]);
    model = {
      ...base,
      view,
      section,
      search: usageQuery.q ?? "",
      filters: {person: account && personLabel(account), plan: usageQuery.plan_id ?? null, model: usageQuery.response_model ?? null},
      personMissing: requestedPerson !== null && account === null,
      daily,
      baseline,
      rows: usage.rows.slice(0, LEDGER_DISPLAY_LIMIT),
      mediaRows: mediaUsage.rows.slice(0, LEDGER_DISPLAY_LIMIT),
      truncated: usage.rows.length > LEDGER_DISPLAY_LIMIT || mediaUsage.rows.length > LEDGER_DISPLAY_LIMIT
    };
    break;
    }
    case "credentials": {
    const rows = await listCredentials(input.env);
    const pending = input.mutationFlash?.kind === "credential_oauth_started" ? input.mutationFlash : null;
    const credentials: ConsoleCredentialsModel["credentials"] = rows.map(credential => ({
      key: `${credential.capability_source}:${credential.id}`, id: credential.id, capability_source: credential.capability_source, label: credential.label,
      defaultEligible: credentialUsableAs(credential.capability_source, credential),
      projection: projectCredential({ credential, nowMs: base.nowMs, oauthPending: pending?.credential_id === credential.id ? pending : null })
    }));
    const selected = credentials.find(credential => credential.key === requestedCredential);
    const selectedChatGpt = selected?.capability_source === "chatgpt" ? rows.find(row => row.id === selected.id) : undefined;
    // These reads depend only on the selected connection, so its detail waits for the slowest one, not their sum.
    const selectedRow = selected ? rows.find(row => row.id === selected.id) : undefined;
    const listing = requestedCredential === null;
    const section: PageSection<"credentials"> = query.section as PageSection<"credentials"> | undefined ?? "impact";
    // The head's facts read on every tab; the bound keys and the timeline only on the tab that shows them.
    const [linkedKeys, issuanceDefaults, retirement, snapshot, connections, connection] = await Promise.all([
      selected && section === "impact" ? dashboardCredentialKeys(input.env, selected.capability_source, selected.id, Number(query.page ?? 1), input.now) : null,
      listing ? readIssuanceDefaults(input.env) : null,
      selected ? readRetirement(input.env, selected.capability_source, selected.id) : null,
      selected?.capability_source === "chatgpt" && selected.projection.admissionState !== "paused" && selected.projection.state !== "authorizing" && input.mutationFlash?.kind !== "credential_admission" ? input.loadCodexAccount(selected.id) : null,
      // The list stays usable from the connection rows alone when its facts cannot be read.
      listing ? loadConnectionList(input.env, rows, input.now).catch(error => { trace.degraded("connection-list", error); return null; }) : null,
      selectedRow ? loadConnectionDetail(input.env, selectedRow, input.identity.userId, input.now, section === "timeline") : null
    ]);
    const allowance = snapshot?.usage.status === "available" ? readCodexLongAllowance(snapshot.usage.data, input.now) : null;
    const dailyUsage = selectedChatGpt ? {
      allowance, settings: await readDailyUsageSettings(input.env, selectedChatGpt, input.now, allowance).catch(() => null)
    } : undefined;
    model = {
      ...base,
      view,
      credentials,
      selectedCredentialKey: requestedCredential,
      section,
      linkedKeys,
      snapshot,
      dailyUsage,
      issuanceDefaults,
      retirement,
      connections,
      connection
    };
    break;
    }
    case "people": {
      model = {...base, view, ...await loadPeople(input, query, trace)};
      break;
    }
    case "requests": {
    const history = await readRequestHistory(input.env, location.requests!, base.canonicalUrl, input.now);
    model = { ...base, view, history };
    break;
    }
  }
  return model;
}

async function readIssuanceDefaults(env: Env): Promise<ConsoleCredentialsModel["issuanceDefaults"]> {
  try {
    return await listCredentialDefaults(env);
  } catch {
    return null;
  }
}

async function readRetirement(env: Env, source: CapabilitySource, credentialId: string): Promise<ConsoleCredentialsModel["retirement"]> {
  try {
    return await previewCredentialRetirement(env, source, credentialId);
  } catch {
    return null;
  }
}

/** The first matches of each kind, read independently: null is a kind that could not be read, never
 * an empty one. A query that cannot be a request identifier matches no record. */
async function findObjects(env: Env, q: string) {
  const first = <T,>(rows: readonly T[]) => ({rows: rows.slice(0, 5), more: rows.length > 5});
  const [people, credentials, requests] = await Promise.all([
    searchPeople(env, q, 6).then(first).catch(() => null),
    listCredentials(env).catch(() => null),
    isSafePublicId(q) ? findRequestRecords(env, q).then(first).catch(() => null) : first([])
  ]);
  const matching = credentials && first(credentials.filter(row => row.label.toLowerCase().includes(q.toLowerCase()))
    .map(row => ({key: `${row.capability_source}:${row.id}`, id: row.id, source: row.capability_source, label: row.label})));
  return {q, people, credentials: matching, requests, retentionDays: REQUEST_RETENTION_DAYS,
    /** The connection each found request went through; an ID when its name could not be read or it is gone. */
    connections: Object.fromEntries((credentials ?? []).map(row => [row.id, row.label])) as Readonly<Record<string, string>>};
}
