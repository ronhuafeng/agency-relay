import {policySnapshot} from "../egress/settings";
import { personLabel } from "./format";
import {isRuntimeSection} from "./runtime-location";
import { readAssignedServiceImpact, type AssignedServiceImpact } from "./service-owner-impact";
import type { ParsedUsageQuery, UsageTrendRange } from "./usage-query";
import type { UsageTrendsModel } from "./ui/usage-trends";

import { readServiceOwner, type ServiceOwner } from "../auth/service-delegation";
import { listXaiAccess } from "../auth/xai-access";
import { readMemberAccess, type MemberKeyFact } from "./member-access";
import { listMemberKeys, type PublicApiKey } from "../auth/api-keys";
import { readControlAudit, type ControlAuditRow } from "./control-audit";
import { readCompletionTime, type CompletionTimeModel } from "./completion-time";
import { readRequestHistory, type RequestHistoryModel } from "./request-history";
import { isOrganizationLoginUser, organizationDomain } from "../auth/principal";
import type { AdminIdentity } from "../auth/authenticate";
import { readCodexLongAllowance, type CodexLongAllowance, type CodexAccountSnapshot } from "../codex/account";
import { readDailyUsageSettings, type DailyUsageSettings } from "../codex/daily-usage";
import { queryUsageCoverage, queryUsageDaily, queryDailyRequestObservations, type DailyRequestObservation, queryRequestAttemptState, queryRouteRecentOutcomes, queryMediaUsageSummary, queryUsageSummary, type KeyClientVerificationRow, type RequestAttemptStateRow } from "../usage/queries";
import { getUser } from "../auth/access-store";
import type { ApiKeySurfaceCredentialRow } from "../auth/bindings";
import { listCredentials, type CredentialRow } from "../auth/credentials";
import { type CapabilitySource } from "../auth/credential-policy";
import type { MediaUsageSummaryRow, UsageSummaryRow } from "../usage/types";
import { UPSTREAMS, originEgress } from "../plans/upstreams";
import { listExecutionPlans, profileForSurfaceGrant } from "../plans/execution-plans";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../plans/capabilities";
import type { RouteRow } from "./ui/pages/routes";
import { projectCredential, type AuthManagementProjection } from "./auth-management";
import { dashboardCreditImpact, dashboardInventoryCounts, dashboardPeoplePage, dashboardKeyPage, dashboardPersonKey, dashboardAccessKeys, dashboardKeyOwners, dashboardKeyBindings, dashboardCredentialKeys, type DashboardPage, type DashboardKey, type DashboardAccessKey } from "./inventory";
import { DASHBOARD_PEOPLE_PAGE_SIZE } from "./ui/href";
import { listOrganizationCreditDefaults, listSurfaceCreditStates, type SurfaceCreditState } from "../auth/credits";
import { isSafePublicId } from "./return-target";
import { previewCredentialRetirement, type RetirementPreview } from "../auth/credential-defaults";
import {operatorActor} from "../control/mutation-audit";
import {credentialUsableAs} from "../auth/credential-policy";
import {readRuntimeAdmin,type RuntimeAdminModel} from "../runtime/console";

const LEDGER_QUERY_LIMIT = 251;
const LEDGER_DISPLAY_LIMIT = 250;
/** Product pages first, followed by operational pages. */
export const DASHBOARD_VIEW_DEFINITIONS = [
  { key: "overview", title: "组织概览", group: "observation" },
  { key: "people", title: "成员与服务", group: "workspace" },
  { key: "setup", title: "客户端配置", group: "workspace" },
  { key: "credentials", title: "上游连接", group: "resources" },
  { key: "runtime", title: "工具服务", group: "resources" },
  { key: "requests", title: "请求记录", group: "investigation" },
  { key: "usage", title: "用量报告", group: "analysis" },
  { key: "credit-policy", title: "额度政策", group: "analysis" },
  { key: "routes", title: "服务路由", group: "resources" },
  { key: "control-audit", title: "管理记录", group: "investigation" }
] as const;

export type DashboardViewKey = typeof DASHBOARD_VIEW_DEFINITIONS[number]["key"] | "search";

export function dashboardViewTitle(view: DashboardViewKey): string {
  if (view === "search") return "搜索结果";
  return DASHBOARD_VIEW_DEFINITIONS.find(item => item.key === view)?.title ?? "控制台";
}

export type DashboardMutationFlash =
  | {kind:"runtime_changed";return_url:string;message:string}
  | {kind:"runtime_error";return_url:string;message:string;error_code?:string}
  | { kind: "key_created"; token: string; key_id: string; key_prefix: string; user_id: string; email?: string | null; scopes: string[] }
  | {
      kind: "key_replacement_created";
      token: string;
      key_id: string;
      key_prefix: string;
      user_id: string;
      email?: string | null;
      scopes: string[];
      previous_key_id: string;
      previous_key_prefix: string;
      old_key_remains_active: boolean;
      return_url?: string;
      previous_key_url?: string;
    }
  | { kind: "key_revoked"; key_id: string; key_prefix: string | null; already_revoked: boolean }
  | { kind: "key_replacement_error"; key_id: string; user_id: string; message: string; error_code?: string }
  | { kind: "user_status"; user_id: string; email?: string | null; status: string }
  | { kind: "user_role"; user_id: string; role: "admin" | "user" }
  | { kind: "user_email"; user_id: string; email: string; previous_email: string | null }
  | { kind: "user_lifecycle_error"; user_id: string; action: string; email: string; message: string; error_code?: string }
  | { kind: "user_created"; user_id: string; email?: string | null }
  | { kind: "service_owner_changed"; user_id: string }
  | { kind: "service_changed"; user_id: string; action: "create" | "rename"; display_name: string }
  | { kind: "service_error"; user_id?: string; action: string; display_name: string; message: string; error_code?: string }
  | { kind: "user_create_error"; email: string; message: string; error_code?: string }
  | { kind: "xai_access"; user_id: string; credential_id: string; granted: boolean }
  | { kind: "xai_access_error"; user_id: string; message: string; error_code?: string }
  | { kind: "credit_default"; defaults: readonly {surface_grant: string; monthly_allowance:number}[] }
  | { kind: "credit_default_error"; message: string; error_code?: string }
  | { kind: "credit_policy"; user_id: string; email?: string | null; surface: string; mode: "unlimited" | "limited" | "disabled"; monthly_allowance: number | null; source: "personal" | "organization" | "unconfigured" }
  | { kind: "credential_created" | "credential_imported" | "credential_refreshed"; capability_source: CapabilitySource; credential_id: string }
  | { kind: "credential_admission"; capability_source: "chatgpt"; credential_id: string; admission_state: "enabled" | "paused" }
  | { kind: "credential_daily_usage"; capability_source: "chatgpt"; credential_id: string }
  | { kind: "credential_refresh_error"; capability_source: CapabilitySource; credential_id: string; message: string; error_code?: string }
  | { kind: "credential_oauth_started"; capability_source: CapabilitySource; credential_id: string; session_id: string; authorize_url: string; redirect_uri: string }
  | { kind: "credential_default"; surface_grant: string; credential_id: string }
  | { kind: "credential_migrated"; capability_source: CapabilitySource; credential_id: string; bindings: number; defaults: number }
  | { kind: "credential_disconnected" | "credential_cleanup"; capability_source: CapabilitySource; credential_id: string; token_cleanup: "cleared" | "failed" }
  | { kind: "credential_task_error"; capability_source?: CapabilitySource; credential_id?: string; surface_grant?: string; section?: "daily-usage"; message: string; error_code?: string }
  | { kind: "credential_binding"; key_id: string; surface_grant: string };

export interface AdminDashboardInput {
  unchangedRevision?: string | null;
  env: Env;
  url: URL;
  identity: AdminIdentity;
  now: Date;
  requestId: string;
  loadCodexAccount: (credentialId: string) => Promise<CodexAccountSnapshot>;
  mutationFlash?: DashboardMutationFlash | null;
}

export interface DashboardRange {
  trend: UsageTrendRange;
  query: ParsedUsageQuery;
  emptyLabel: string;
  rawUsageUrl: string;
}

export interface AdminDashboardPageModelBase {
  appEnabled: boolean;
  canonicalUrl: string;
  documentTitle: string;
  view: DashboardViewKey;
  operatorLabel: string;
  operatorId: string | null;
  nowMs: number;
  dataAsOf: string;
  mutationFlash?: DashboardMutationFlash | null;
}

type DashboardLoadModel = AdminDashboardPageModelBase & (
  | { view: "overview" | "usage"; range: DashboardRange }
  | { view: Exclude<DashboardViewKey, "overview" | "usage"> }
);

export interface AdminDashboardOverviewModel extends AdminDashboardPageModelBase {
  view: "overview";
  range: DashboardRange;
  userCount: number;
  keyCount: number;
  attempts: RequestAttemptStateRow[];
  requestTrend: { range: UsageTrendsModel["range"]; rows: DailyRequestObservation[] | null };
  credentials: Array<{ key: string; label: string; capability_source: CapabilitySource; projection: AuthManagementProjection }>;
  trends: UsageTrendsModel | null;
}

export interface AdminDashboardUsageModel extends AdminDashboardPageModelBase {
  view: "usage";
  range: DashboardRange;
  search: string;
  searchUrl: string;
  trends: UsageTrendsModel;
  rows: UsageSummaryRow[];
  mediaRows: MediaUsageSummaryRow[];
  rowsTruncated: boolean;
  mediaRowsTruncated: boolean;
}

export interface AdminDashboardRoutesModel extends AdminDashboardPageModelBase {
  view: "routes";
  routes: SurfaceRow[];
}

export type SurfaceRow = RouteRow;

export interface AdminDashboardCredentialsModel extends AdminDashboardPageModelBase {
  view: "credentials";
  credentials: Array<{ key: string; id: string; capability_source: CapabilitySource; label: string; defaultEligible: boolean; projection: AuthManagementProjection }>;
  selectedCredentialKey: string | null;
  snapshot: CodexAccountSnapshot | null;
  linkedKeys: Awaited<ReturnType<typeof dashboardCredentialKeys>> | null;
  issuanceDefaults: Array<{ surface_grant: string; credential_id: string | null }> | null;
  retirement: RetirementPreview | null;
  dailyUsage?: { allowance: CodexLongAllowance | null; settings: DailyUsageSettings | null };
}

export interface AdminDashboardPeopleModel extends AdminDashboardPageModelBase {
  view: "people";
  selectedPersonId?: string | null;
  addingPerson?: boolean;
  addingService?: boolean;
  givingAccess?: boolean;
  assignedServiceImpact?: AssignedServiceImpact;
  serviceOwner?: ServiceOwner | null;
  serviceOwnerCandidates?: Array<{id:string;canonical_email:string}> | null;
  serviceOwnerKeys?: PublicApiKey[] | null;
  selectedUser: Awaited<ReturnType<typeof getUser>>;
  selectedKeyId: string | null;
  selectedKey: DashboardKey | null;
  peoplePage: DashboardPage<AdminDashboardPeopleModel["users"][number]>;
  keyPage: DashboardPage<DashboardKey> | null;
  accessKeys: DashboardAccessKey[];
  users: Array<{ owner_user_id?: string | null; owner_email?: string | null; owner_status?: string | null; id: string; email: string | null; role?: "admin" | "user"; login_capable?: 0 | 1; account_kind?: "human" | "service"; display_name?: string | null; status: string; created_at: string }>;
  keys: DashboardKey[];
  creditStates: SurfaceCreditState[] | null;
  xaiAccess: Awaited<ReturnType<typeof listXaiAccess>> | null;
  credentials: CredentialRow[] | null;
  credentialBindings: ApiKeySurfaceCredentialRow[];
}

export interface AdminDashboardSetupModel extends AdminDashboardPageModelBase {
  view: "setup";
  selectedPersonId: string | null;
  selectedKeyId: string | null;
  selectedKey: DashboardKey | null;
  users: AdminDashboardPeopleModel["users"];
  keys: AdminDashboardPeopleModel["keys"];
  keyPage: DashboardPage<DashboardKey>;
  verifications: KeyClientVerificationRow[] | null;
  replacement: MemberKeyFact["replacement"] | null;
  preflight: MemberKeyFact["preflight"] | null;
  canCreate: boolean;
}

export interface AdminDashboardRequestsModel extends AdminDashboardPageModelBase {
  view: "requests";
  history: RequestHistoryModel;
  completion: CompletionTimeModel;
}

export interface AdminDashboardCreditsModel extends AdminDashboardPageModelBase {
  view: "credit-policy";
  impact: Awaited<ReturnType<typeof dashboardCreditImpact>> | null;
  defaults: Array<{ surface_grant: string; monthly_allowance: number; shared_provider_authority?: string }>;
}

export interface AdminDashboardControlAuditModel extends AdminDashboardPageModelBase {
  view: "control-audit";
  person: string | null;
  rows: ControlAuditRow[];
  truncated: boolean;
}

export type AdminDashboardPageModel =
  | (AdminDashboardPageModelBase & RuntimeAdminModel & {view:"runtime"})
  | (AdminDashboardPageModelBase & {view:"search"; results:Awaited<ReturnType<typeof findObjects>>})
  | AdminDashboardOverviewModel
  | AdminDashboardUsageModel
  | AdminDashboardRoutesModel
  | AdminDashboardCredentialsModel
  | AdminDashboardPeopleModel
  | AdminDashboardSetupModel
  | AdminDashboardRequestsModel
  | AdminDashboardCreditsModel
  | AdminDashboardControlAuditModel;


export async function loadDashboard(input: AdminDashboardInput, base: DashboardLoadModel, selection: {person: string | null; key: string | null; credential: string | null; task: string | null; inventory: URLSearchParams}): Promise<AdminDashboardPageModel> {
  const view = base.view;
  const {person: requestedPerson, key: requestedKey, credential: requestedCredential, task, inventory: inventoryQuery} = selection;
  let model: AdminDashboardPageModel;
  switch (view) {
    case "search": {
      model = {...base, view, results:await findObjects(input.env, inventoryQuery.get("q")!)};
      break;
    }
    case "runtime": {
      const section=input.url.searchParams.get("section");
      model={...base,view,...await readRuntimeAdmin(input.env,operatorActor({actor:input.identity,requestId:input.requestId}),input.url.searchParams.get("installation"),section&&isRuntimeSection(section)?section:null,input.url.searchParams.get("q")?.trim()??"",Number(input.url.searchParams.get("page")??"1"),input.now)};
      break;
    }
    case "overview": {
    const trendRange = base.range.trend;
    const [attempts, counts, credentials, daily, requestRows] = await Promise.all([
      queryRequestAttemptState(input.env, trendRange),
      dashboardInventoryCounts(input.env),
      listCredentials(input.env),
      queryUsageDaily(input.env, { mode: "range", from: trendRange.from, to: trendRange.to, limit: LEDGER_QUERY_LIMIT }).catch(() => null),
      queryDailyRequestObservations(input.env, trendRange).catch(() => null)
    ]);
    model = {
      ...base,
      view,
      ...counts,
      requestTrend: {range: trendRange, rows: requestRows},
      attempts,
      trends: daily ? {range: trendRange, daily, scopeLabel: "组织用量", navigationUrl: base.canonicalUrl} : null,
      credentials: credentials.map((credential) => ({
        key: `${credential.capability_source}:${credential.id}`,
        label: credential.label,
        capability_source: credential.capability_source,
        projection: projectCredential({ credential, nowMs: base.nowMs })
      }))
    };
    break;
    }
    case "usage": {
    const parsed = base.range.query;
    const usageQuery = { mode: parsed.mode, byCredential: parsed.byCredential, ...parsed.filters, limit: LEDGER_QUERY_LIMIT };
    const [account, usage, mediaUsage, daily, baseline] = await Promise.all([
      requestedPerson ? getUser(input.env, requestedPerson) : null,
      queryUsageSummary(input.env, usageQuery),
      queryMediaUsageSummary(input.env, usageQuery),
      queryUsageDaily(input.env, usageQuery), queryUsageCoverage(input.env,usageQuery).catch(()=>null)
    ]);
    model = {
      ...base,
      view,
      searchUrl: base.canonicalUrl,
      search: usageQuery.q ?? "",
      trends: {range: base.range.trend, initialMetric: "tokens", daily, baseline, search: usageQuery.q ?? "", scopeLabel: requestedPerson ? "所选账号" : "组织用量", navigationUrl: base.canonicalUrl,
        filterLabel: [requestedPerson ? `账号：${personLabel(account, requestedPerson)}` : "", usageQuery.plan_id ? `执行计划：${usageQuery.plan_id}` : "", usageQuery.response_model ? `模型：${usageQuery.response_model}（仅 Responses）` : ""].filter(Boolean).join(" · ")},
      rows: usage.rows.slice(0, LEDGER_DISPLAY_LIMIT),
      mediaRows: mediaUsage.rows.slice(0, LEDGER_DISPLAY_LIMIT),
      rowsTruncated: usage.rows.length > LEDGER_DISPLAY_LIMIT,
      mediaRowsTruncated: mediaUsage.rows.length > LEDGER_DISPLAY_LIMIT
    };
    break;
    }
    case "routes": {
    const policy=await policySnapshot(input.env.DB);
    const plans = listExecutionPlans();
    const outcomes = new Map((await queryRouteRecentOutcomes(input.env, plans.map(plan => plan.id))).map(row => [row.plan_id, row]));
    const evidence = capabilityEvidenceByPlan(projectSurfaceCapabilityView(plans));
    const routes = plans.map((plan): RouteRow => {
      const attempt = outcomes.get(plan.id);
      const upstream = UPSTREAMS[plan.upstream.id];
      const planEvidence = evidence.get(plan.id);
      return {
        id: plan.id,
        protocol: plan.protocol,
        grant: plan.surfaceGrant,
        hostname: plan.hostname,
        method: plan.method,
        transport: plan.upgrade === "websocket" ? "websocket" : "http",
        path: plan.path,
        aliases: [...(plan.aliases ?? [])],
        personalOnly: plan.personalOnly === true,
        ...(planEvidence ? { evidence: planEvidence } : {}),
        upstream: upstream.id,
        upstreamLabel: upstream.label,
        upstreamPath: plan.upstream.path,
        egress: plan.upgrade === "websocket" ? "direct" : policy.get(upstream.origin)?.selection ?? originEgress(upstream.origin,false),
        grantLabel: profileForSurfaceGrant(plan.surfaceGrant)?.clientLabel ?? "未记录授权",
        slotLabel: plan.credentialSlot === "chatgpt" ? "ChatGPT" : "Grok",
        last_success_at: attempt?.last_success_at ?? null,
        last_failure_at: attempt?.last_failure_at ?? null
      };
    });
    model = { ...base, view, routes };
    break;
    }
    case "credentials": {
    const rows = await listCredentials(input.env);
    const pending = input.mutationFlash?.kind === "credential_oauth_started" ? input.mutationFlash : null;
    const credentials: AdminDashboardCredentialsModel["credentials"] = rows.map(credential => ({
      key: `${credential.capability_source}:${credential.id}`, id: credential.id, capability_source: credential.capability_source, label: credential.label,
      defaultEligible: credentialUsableAs(credential.capability_source, credential),
      projection: projectCredential({ credential, nowMs: base.nowMs, oauthPending: pending?.credential_id === credential.id ? pending : null })
    }));
    const selected = credentials.find(credential => credential.key === requestedCredential);
    const selectedChatGpt = selected?.capability_source === "chatgpt" ? rows.find(row => row.id === selected.id) : undefined;
    // These reads depend only on the selected connection, so its detail waits for the slowest one, not their sum.
    const [linkedKeys, issuanceDefaults, retirement, snapshot] = await Promise.all([
      selected ? dashboardCredentialKeys(input.env, selected.capability_source, selected.id, Number(inventoryQuery.get("page") ?? 1)) : null,
      requestedCredential === null && !task ? readIssuanceDefaults(input.env) : null,
      selected ? readRetirement(input.env, selected.capability_source, selected.id) : null,
      selected?.capability_source === "chatgpt" && selected.projection.admissionState !== "paused" && input.mutationFlash?.kind !== "credential_admission" ? input.loadCodexAccount(selected.id) : null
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
      linkedKeys,
      snapshot,
      dailyUsage,
      issuanceDefaults,
      retirement
    };
    break;
    }
    case "people": {
    const [peoplePage, selectedUser] = await Promise.all([
      dashboardPeoplePage(input.env, inventoryQuery.get("q") ?? "", Number(inventoryQuery.get("page") ?? 1), inventoryQuery.get("kind") ?? "human", Number(inventoryQuery.get("page_size") ?? DASHBOARD_PEOPLE_PAGE_SIZE)),
      requestedPerson === null ? null : getUser(input.env, requestedPerson)
    ]);
    const userIds = [...new Set([...peoplePage.rows.map(user => user.id), ...(selectedUser ? [selectedUser.id] : [])])];
    const personOverview = selectedUser;
    // Everything that depends only on the selected account is read together; only the
    // reads that need the confirmed key (its bindings and their choices) follow it.
    const [accessKeys, keyPage, creditStates, selectedKey, serviceIdentity, assignedServiceImpact, xaiAccess] = await Promise.all([
      dashboardAccessKeys(input.env, userIds),
      personOverview ? dashboardKeyPage(input.env, { person: selectedUser.id, search: inventoryQuery.get("key_q") ?? "", page: Number(inventoryQuery.get("key_page") ?? 1) }).catch(() => null) : { rows: [], page: 1, hasNext: false },
      personOverview ? listSurfaceCreditStates(input.env, input.now, selectedUser.id).catch(() => null) : [],
      selectedUser && requestedKey !== null ? dashboardPersonKey(input.env, selectedUser.id, requestedKey) : null,
      selectedUser?.account_kind === "service" ? Promise.all([
        readServiceOwner(input.env, selectedUser.id).catch(() => null),
        (async () => (await input.env.DB.prepare(`SELECT id, canonical_email FROM users WHERE account_kind = 'human' AND status = 'active' AND login_capable = 1 AND substr(canonical_email, instr(canonical_email, '@') + 1) = ? ORDER BY canonical_email`).bind(organizationDomain(input.env) ?? "").all<{id:string;canonical_email:string}>()).results)().catch(() => null),
        listMemberKeys(input.env, selectedUser.id, input.now).catch(() => null)
      ]) : null,
      selectedUser?.account_kind === "human" ? readAssignedServiceImpact(input.env, selectedUser.id) : null,
      selectedUser ? listXaiAccess(input.env, selectedUser.id).catch(() => null) : []
    ]);
    const needsCredentials = Boolean(selectedKey || selectedUser && task === "give-access");
    const [credentialBindings, credentials] = await Promise.all([
      selectedKey ? dashboardKeyBindings(input.env, [selectedKey.id]) : [],
      needsCredentials ? listCredentials(input.env).catch(() => null) : []
    ]);
    model = {
      ...base,
      view,
      users: peoplePage.rows.map(user => ({ ...user, login_capable: isOrganizationLoginUser(input.env, user) ? 1 : 0 })),
      ...(serviceIdentity ? {
        serviceOwner: serviceIdentity[0], serviceOwnerCandidates: serviceIdentity[1], serviceOwnerKeys: serviceIdentity[2]
      } : {}),
      ...(assignedServiceImpact ? {assignedServiceImpact} : {}),
      selectedUser: selectedUser ? { ...selectedUser, login_capable: isOrganizationLoginUser(input.env, selectedUser) ? 1 : 0 } : null,
      selectedKeyId: requestedKey,
      selectedKey,
      peoplePage,
      keyPage,
      accessKeys,
      selectedPersonId: requestedPerson,
      addingPerson: input.url.searchParams.get("task") === "add-person",
      addingService: input.url.searchParams.get("task") === "add-service",
      givingAccess: input.url.searchParams.get("task") === "give-access",
      keys: keyPage?.rows ?? [],
      creditStates,
      xaiAccess,
      credentials,
      credentialBindings
    };
    break;
    }
    case "setup": {
    const [keyPage, selectedKey] = await Promise.all([
      dashboardKeyPage(input.env, { search: inventoryQuery.get("q") ?? "", page: Number(inventoryQuery.get("page") ?? 1), activeOnly: true }),
      requestedPerson !== null && requestedKey !== null ? dashboardPersonKey(input.env, requestedPerson, requestedKey) : null
    ]);
    const [users, access] = await Promise.all([
      dashboardKeyOwners(input.env, [...new Set([...keyPage.rows.map(key => key.user_id), ...(selectedKey ? [selectedKey.user_id] : [])])]),
      selectedKey ? readMemberAccess(input.env, selectedKey.user_id, input.now) : null
    ]);
    const fact = access?.keys.known ? access.keys.value.find(entry => entry.key.id === selectedKey?.id) : null;
    const ownerManaged = selectedKey?.personal_codex_bound === 1;
    model = { ...base, view, users, keys: keyPage.rows, keyPage, verifications: fact?.tasks.known ? fact.tasks.value : null,
      replacement: ownerManaged ? { allowed: false, reason: "binding" } : fact?.replacement ?? null,
      preflight: ownerManaged ? fact?.preflight.filter(check => check.surface !== "codex") ?? null : fact?.preflight ?? null,
      canCreate: access?.canCreate ?? false, selectedKey, selectedKeyId: requestedKey, selectedPersonId: requestedPerson };
    break;
    }
    case "requests": {
    const detail = input.url.searchParams.has("record");
    // Use the same validated address as the document and its history entry.
    // Native GET forms can send empty fields and a different query order.
    // The interval read reports its own failure; a history failure still fails the page.
    const historyUrl = new URL(base.canonicalUrl, input.url);
    const [history, completion] = await Promise.all([
      readRequestHistory(input.env, historyUrl),
      readCompletionTime(input.env, historyUrl, input.now)
    ]);
    model = { ...base, view, history, completion, ...(detail ? { documentTitle: "请求记录详情 · Agency Relay 控制台" } : {}) };
    break;
    }
    case "credit-policy": {
    const [defaults, impact] = await Promise.all([listOrganizationCreditDefaults(input.env), dashboardCreditImpact(input.env).catch(() => null)]);
    model = { ...base, view, defaults, impact, documentTitle: "额度政策 · Agency Relay 控制台" };
    break;
    }
    case "control-audit": {
    model = { ...base, view, person: requestedPerson, ...await readControlAudit(input.env, base.canonicalUrl, requestedPerson) };
    break;
    }
  }
  return model;
}

async function readIssuanceDefaults(env: Env): Promise<AdminDashboardCredentialsModel["issuanceDefaults"]> {
  try {
    const result = await env.DB.prepare(
      `SELECT surface_grant, credential_id FROM organization_surface_credential_defaults`
    ).all<{ surface_grant: string; credential_id: string }>();
    return result.results ?? [];
  } catch {
    return null;
  }
}

async function readRetirement(env: Env, source: CapabilitySource, credentialId: string): Promise<AdminDashboardCredentialsModel["retirement"]> {
  try {
    return await previewCredentialRetirement(env, source, credentialId);
  } catch {
    return null;
  }
}

/** Project short, independently recoverable result sets. Never imply an empty
 * collection when a provider or the request history could not be read. */
async function findObjects(env: Env, q: string) {
  const requestUrl = new URL("https://console.invalid/admin?view=requests");
  requestUrl.searchParams.set("audit_request",q);
  const [people, credentialRows, requests] = await Promise.all([
    dashboardPeoplePage(env,q,1,"everyone",10).then(page=>page.rows.slice(0,5).map(user=>({
      id:user.id, title:user.email || user.display_name || user.id
    }))).catch(()=>null),
    listCredentials(env).then(rows=>rows.map(row=>({key:`${row.capability_source}:${row.id}`,title:row.label}))).catch(()=>null),
    isSafePublicId(q) ? readRequestHistory(env,requestUrl).then(history=>history.rows.slice(0,5).map(row=>({
      href:row.href, title:row.service, at:row.at, status:row.status
    }))).catch(()=>null) : []
  ]);
  const credentials = (credentialRows??[]).filter(item=>item.title.toLowerCase().includes(q.toLowerCase())).slice(0,5);
  return {q,people,credentials,partial:!credentialRows,requests,requestUrl:isSafePublicId(q) ? requestUrl.pathname+requestUrl.search : null};
}
