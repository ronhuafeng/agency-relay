import { personLabel } from "./format";
import {isRuntimeSection} from "./runtime-location";
import { readAssignedServiceImpact, type AssignedServiceImpact } from "./service-owner-impact";
import { parseUsageTrendRange, parseUsageQuery } from "./usage-query";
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
import { listCodexAuths } from "../codex/credential-store";
import type { ApiKeySurfaceCredentialRow } from "../auth/bindings";
import type { CodexAuthRow } from "../codex/types";
import type { MediaUsageSummaryRow, UsageSummaryRow } from "../usage/types";
import { UPSTREAMS, originEgress } from "../plans/upstreams";
import { isChatgptProductionSlot, listExecutionPlans, profileForSurfaceGrant, publicExecutionPlanPath } from "../plans/execution-plans";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../plans/capabilities";
import type { RouteRow } from "./ui/pages/routes";
import { projectCodexIdentity, projectGrokIdentity, type AuthManagementProjection } from "./auth-management";
import { listSubscriptionAccounts, publicSubscriptionAccount } from "../auth/subscription-accounts";
import { dashboardCreditImpact, dashboardInventoryCounts, dashboardPeoplePage, dashboardKeyPage, dashboardPersonKey, dashboardAccessKeys, dashboardKeyOwners, dashboardKeyBindings, dashboardAccountKeys, type DashboardPage, type DashboardKey, type DashboardAccessKey } from "./inventory";
import { DASHBOARD_PEOPLE_PAGE_SIZE } from "./ui/href";
import { listOrganizationCreditDefaults, listSurfaceCreditStates, type SurfaceCreditState } from "../auth/credits";
import { isSafePublicId } from "./return-target";
import { defaultCredentialMetadataUsable, ORGANIZATION_DEFAULT_ACCOUNT_COLUMNS, previewCredentialRetirement, type RetirementPreview } from "../auth/credential-defaults";
import {credentialActor} from "../auth/credential-defaults";
import {readRuntimeAdmin,type RuntimeAdminModel} from "../runtime/console";

const LEDGER_QUERY_LIMIT = 251;
const LEDGER_DISPLAY_LIMIT = 250;
/** Product pages first, followed by operational pages. */
export const DASHBOARD_VIEW_DEFINITIONS = [
  { key: "overview", title: "组织概览", group: "observation" },
  { key: "access", title: "成员与服务", group: "workspace" },
  { key: "setup", title: "客户端配置", group: "workspace" },
  { key: "credentials", title: "上游连接", group: "resources" },
  { key: "runtime", title: "工具服务", group: "resources" },
  { key: "audit", title: "请求记录", group: "investigation" },
  { key: "usage", title: "用量报告", group: "analysis" },
  { key: "quotas", title: "额度政策", group: "analysis" },
  { key: "surfaces", title: "服务路由", group: "resources" },
  { key: "control-audit", title: "管理记录", group: "investigation" }
] as const;

export type DashboardRangeKey = "1d" | "7d" | "30d";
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
  | { kind: "service_changed"; user_id: string; action: "create" | "rename" | "classify"; display_name: string }
  | { kind: "service_error"; user_id?: string; action: string; display_name: string; message: string; error_code?: string }
  | { kind: "user_create_error"; email: string; message: string; error_code?: string }
  | { kind: "xai_access"; user_id: string; account_id: string; granted: boolean }
  | { kind: "xai_access_error"; user_id: string; message: string; error_code?: string }
  | { kind: "credit_default"; defaults: readonly {surface_grant: string; monthly_allowance:number}[] }
  | { kind: "credit_default_error"; message: string; error_code?: string }
  | { kind: "credit_policy"; user_id: string; email?: string | null; surface: string; mode: "unlimited" | "limited" | "disabled"; monthly_allowance: number | null; source: "personal" | "organization" | "unconfigured" }
  | { kind: "codex_created"; auth_id: string }
  | { kind: "codex_imported"; auth_id: string }
  | { kind: "codex_refreshed"; auth_id: string }
  | { kind: "codex_admission"; auth_id: string; admission_state: "enabled" | "paused" }
  | { kind: "codex_daily_usage"; auth_id: string }
  | { kind: "codex_refresh_error"; auth_id: string; message: string; error_code?: string }
  | { kind: "codex_logged_out"; auth_id: string }
  | { kind: "codex_oauth_started"; auth_id: string; session_id: string; authorize_url: string; redirect_uri: string }
  | { kind: "grok_created"; account_id: string }
  | { kind: "grok_imported"; account_id: string }
  | { kind: "grok_refreshed"; account_id: string }
  | { kind: "grok_logged_out"; account_id: string }
  | { kind: "grok_oauth_started"; account_id: string; session_id: string; authorize_url: string; redirect_uri: string }
  | { kind: "credential_default"; surface_grant: string; account_id: string }
  | { kind: "credential_migrated"; provider: "codex" | "grok"; account_id: string; bindings: number; defaults: number }
  | { kind: "credential_disconnected"; provider: "codex" | "grok"; account_id: string; token_cleanup: "cleared" | "failed" }
  | { kind: "credential_cleanup"; provider: "codex" | "grok"; account_id: string; token_cleanup: "cleared" | "failed" }
  | { kind: "credential_task_error"; provider?: "codex" | "grok"; account_id?: string; surface_grant?: string; section?: "daily-usage"; message: string; error_code?: string }
  | { kind: "credential_binding"; key_id: string; surface_grant: string };

export interface AdminDashboardInput {
  unchangedRevision?: string | null;
  env: Env;
  url: URL;
  identity: AdminIdentity;
  now: Date;
  requestId: string;
  loadCodexAccount: (authId: string) => Promise<CodexAccountSnapshot>;
  mutationFlash?: DashboardMutationFlash | null;
}

export interface DashboardRange {
  key: DashboardRangeKey;
  title: string;
  label: string;
  emptyLabel: string;
  mode: "all" | "day" | "range";
  day: string | null;
  from: string | null;
  to: string | null;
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
  accounts: Array<{ key: string; label: string; client: "Codex" | "Grok"; projection: AuthManagementProjection }>;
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

export interface AdminDashboardSurfacesModel extends AdminDashboardPageModelBase {
  view: "surfaces";
  routes: SurfaceRow[];
}

export type SurfaceRow = RouteRow;

export interface AdminDashboardCredentialsModel extends AdminDashboardPageModelBase {
  view: "credentials";
  accounts: Array<{ key: string; id: string; provider: "codex" | "grok"; label: string; defaultEligible: boolean; projection: AuthManagementProjection }>;
  selectedAccountKey: string | null;
  snapshot: CodexAccountSnapshot | null;
  linkedKeys: Awaited<ReturnType<typeof dashboardAccountKeys>> | null;
  issuanceDefaults: Array<{ surface_grant: string; account_id: string | null }> | null;
  retirement: RetirementPreview | null;
  dailyUsage?: { allowance: CodexLongAllowance | null; settings: DailyUsageSettings | null };
}

export interface AdminDashboardAccessModel extends AdminDashboardPageModelBase {
  view: "access";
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
  peoplePage: DashboardPage<AdminDashboardAccessModel["users"][number]>;
  keyPage: DashboardPage<DashboardKey> | null;
  accessKeys: DashboardAccessKey[];
  users: Array<{ owner_user_id?: string | null; owner_email?: string | null; owner_status?: string | null; id: string; email: string | null; role?: "admin" | "user"; login_capable?: 0 | 1; account_kind?: "human" | "service" | "legacy_unresolved"; display_name?: string | null; status: string; created_at: string }>;
  keys: DashboardKey[];
  creditStates: SurfaceCreditState[] | null;
  xaiAccess: Awaited<ReturnType<typeof listXaiAccess>> | null;
  codexAuths: CodexAuthRow[] | null;
  subscriptionAccounts: ReturnType<typeof publicSubscriptionAccount>[] | null;
  credentialBindings: ApiKeySurfaceCredentialRow[];
}

export interface AdminDashboardSetupModel extends AdminDashboardPageModelBase {
  view: "setup";
  selectedPersonId: string | null;
  selectedKeyId: string | null;
  selectedKey: DashboardKey | null;
  users: AdminDashboardAccessModel["users"];
  keys: AdminDashboardAccessModel["keys"];
  keyPage: DashboardPage<DashboardKey>;
  verifications: KeyClientVerificationRow[] | null;
  replacement: MemberKeyFact["replacement"] | null;
  preflight: MemberKeyFact["preflight"] | null;
  canCreate: boolean;
}

export interface AdminDashboardAuditModel extends AdminDashboardPageModelBase {
  view: "audit";
  history: RequestHistoryModel;
  completion: CompletionTimeModel;
}

export interface AdminDashboardQuotasModel extends AdminDashboardPageModelBase {
  view: "quotas";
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
  | AdminDashboardSurfacesModel
  | AdminDashboardCredentialsModel
  | AdminDashboardAccessModel
  | AdminDashboardSetupModel
  | AdminDashboardAuditModel
  | AdminDashboardQuotasModel
  | AdminDashboardControlAuditModel;


export async function loadDashboard(input: AdminDashboardInput, base: DashboardLoadModel, selection: {person: string | null; key: string | null; account: string | null; task: string | null; inventory: URLSearchParams}): Promise<AdminDashboardPageModel> {
  const view = base.view;
  const {person: requestedPerson, key: requestedKey, account: requestedAccount, task, inventory: inventoryQuery} = selection;
  let model: AdminDashboardPageModel;
  switch (view) {
    case "search": {
      model = {...base, view, results:await findObjects(input.env, inventoryQuery.get("q")!)};
      break;
    }
    case "runtime": {
      const section=input.url.searchParams.get("section");
      model={...base,view,...await readRuntimeAdmin(input.env,credentialActor({actor:input.identity,requestId:input.requestId}),input.url.searchParams.get("installation"),section&&isRuntimeSection(section)?section:null,input.url.searchParams.get("q")?.trim()??"",Number(input.url.searchParams.get("page")??"1"),input.now)};
      break;
    }
    case "overview": {
    const trendRange = parseUsageTrendRange(input.url, input.now);
    const [attempts, counts, codexAuths, daily, accounts, requestRows] = await Promise.all([
      queryRequestAttemptState(input.env, trendRange),
      dashboardInventoryCounts(input.env),
      listCodexAuths(input.env),
      queryUsageDaily(input.env, { mode: "range", from: trendRange.from, to: trendRange.to, limit: LEDGER_QUERY_LIMIT }).catch(() => null),
      listSubscriptionAccounts(input.env),
      queryDailyRequestObservations(input.env, trendRange).catch(() => null)
    ]);
    model = {
      ...base,
      view,
      ...counts,
      requestTrend: {range: trendRange, rows: requestRows},
      attempts,
      trends: daily ? {range: trendRange, daily, scopeLabel: "组织用量", navigationUrl: base.canonicalUrl} : null,
      accounts: [
      ...codexAuths.map((auth) => ({
        key: `codex:${auth.id}`,
        label: auth.label,
        client: "Codex" as const,
        projection: projectCodexIdentity({ auth, nowMs: base.nowMs })
      })),
      ...accounts.filter((account) => account.capability_source === "grok").map((account) => ({
        key: `grok:${account.id}`,
        label: account.label,
        client: "Grok" as const,
        projection: projectGrokIdentity({ account, nowMs: base.nowMs })
      }))
      ]
    };
    break;
    }
    case "usage": {
    const parsed = parseUsageQuery(new URL(base.range.rawUsageUrl, input.url), {allowUpstream: true});
    const usageQuery = { mode: parsed.mode, byUpstream: parsed.byUpstream, ...parsed.filters, limit: LEDGER_QUERY_LIMIT };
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
      trends: {range: parseUsageTrendRange(input.url, input.now), initialMetric: "tokens", daily, baseline, search: usageQuery.q ?? "", scopeLabel: requestedPerson ? "所选账号" : "组织用量", navigationUrl: base.canonicalUrl,
        filterLabel: [requestedPerson ? `账号：${personLabel(account, requestedPerson)}` : "", usageQuery.route_profile_id ? `执行计划：${usageQuery.route_profile_id}` : "", usageQuery.response_model ? `模型：${usageQuery.response_model}（仅 Responses）` : ""].filter(Boolean).join(" · ")},
      rows: usage.rows.slice(0, LEDGER_DISPLAY_LIMIT),
      mediaRows: mediaUsage.rows.slice(0, LEDGER_DISPLAY_LIMIT),
      rowsTruncated: usage.rows.length > LEDGER_DISPLAY_LIMIT,
      mediaRowsTruncated: mediaUsage.rows.length > LEDGER_DISPLAY_LIMIT
    };
    break;
    }
    case "surfaces": {
    const plans = listExecutionPlans();
    const outcomes = new Map((await queryRouteRecentOutcomes(input.env, plans.map(plan => plan.id))).map(row => [row.route_profile_id, row]));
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
        path: publicExecutionPlanPath(plan),
        aliases: [...(plan.aliases ?? [])],
        personalOnly: plan.personalOnly === true,
        ...(planEvidence ? { evidence: planEvidence } : {}),
        upstream: upstream.id,
        upstreamLabel: upstream.label,
        upstreamPath: plan.upstream.path,
        egress: originEgress(upstream.origin, plan.upgrade === "websocket"),
        grantLabel: profileForSurfaceGrant(plan.surfaceGrant)?.clientLabel ?? "未记录授权",
        slotLabel: isChatgptProductionSlot(plan.credentialSlot) ? "ChatGPT" : plan.credentialSlot === "grok_production" ? "Grok" : "未记录连接",
        last_success_at: attempt?.last_success_at ?? null,
        last_failure_at: attempt?.last_failure_at ?? null
      };
    });
    model = { ...base, view, routes };
    break;
    }
    case "credentials": {
    const [subscriptions, auths] = await Promise.all([listSubscriptionAccounts(input.env), listCodexAuths(input.env)]);
    const codexPending = input.mutationFlash?.kind === "codex_oauth_started" ? input.mutationFlash : null;
    const grokPending = input.mutationFlash?.kind === "grok_oauth_started" ? input.mutationFlash : null;
    const accounts: AdminDashboardCredentialsModel["accounts"] = [
      ...auths.map(auth => ({ key: `codex:${auth.id}`, id: auth.id, provider: "codex" as const, label: auth.label,
      defaultEligible: auth.kind === "shared" && auth.environment === "production" && auth.admission_state !== "paused" && defaultCredentialMetadataUsable(auth.status),
      projection: projectCodexIdentity({ auth, nowMs: base.nowMs, oauthPending: codexPending?.auth_id === auth.id ? codexPending : null }) })),
      ...subscriptions.filter(account => account.capability_source === "grok").map(account => ({ key: `grok:${account.id}`, id: account.id, provider: "grok" as const, label: account.label,
      defaultEligible: account.environment === "production" && defaultCredentialMetadataUsable(account.status),
      projection: projectGrokIdentity({ account, nowMs: base.nowMs, oauthPending: grokPending?.account_id === account.id ? grokPending : null }) }))
    ];
    const selected = accounts.find(account => account.key === requestedAccount);
    const selectedCodex = selected?.provider === "codex" ? auths.find(auth => auth.id === selected.id) : undefined;
    // These reads depend only on the selected connection, so its detail waits for the slowest one, not their sum.
    const [linkedKeys, issuanceDefaults, retirement, snapshot] = await Promise.all([
      selected ? dashboardAccountKeys(input.env, selected.provider, selected.id, Number(inventoryQuery.get("page") ?? 1)) : null,
      requestedAccount === null && !task ? readIssuanceDefaults(input.env) : null,
      selected ? readRetirement(input.env, selected.provider, selected.id) : null,
      selected?.provider === "codex" && selected.projection.admissionState !== "paused" && input.mutationFlash?.kind !== "codex_admission" ? input.loadCodexAccount(selected.id) : null
    ]);
    const allowance = snapshot?.usage.status === "available" ? readCodexLongAllowance(snapshot.usage.data, input.now) : null;
    const dailyUsage = selectedCodex ? {
      allowance, settings: await readDailyUsageSettings(input.env, selectedCodex, input.now, allowance).catch(() => null)
    } : undefined;
    model = {
      ...base,
      view,
      accounts,
      selectedAccountKey: requestedAccount,
      linkedKeys,
      snapshot,
      dailyUsage,
      issuanceDefaults,
      retirement
    };
    break;
    }
    case "access": {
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
    const needsAccounts = Boolean(selectedKey || selectedUser && task === "give-access");
    const [credentialBindings, codexAuths, subscriptionAccounts] = await Promise.all([
      selectedKey ? dashboardKeyBindings(input.env, [selectedKey.id]) : [],
      needsAccounts ? listCodexAuths(input.env).catch(() => null) : [],
      needsAccounts ? listSubscriptionAccounts(input.env).catch(() => null) : []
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
      codexAuths,
      subscriptionAccounts: subscriptionAccounts?.map(publicSubscriptionAccount) ?? null,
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
    case "audit": {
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
    case "quotas": {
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
      `SELECT ${ORGANIZATION_DEFAULT_ACCOUNT_COLUMNS}
       FROM organization_surface_credential_defaults`
    ).all<{ surface_grant: string; codex_auth_id: string | null; subscription_account_id: string | null }>();
    return (result.results ?? []).map((row) => ({
      surface_grant: row.surface_grant,
      account_id: row.codex_auth_id ?? row.subscription_account_id
    }));
  } catch {
    return null;
  }
}

async function readRetirement(env: Env, provider: "codex" | "grok", accountId: string): Promise<AdminDashboardCredentialsModel["retirement"]> {
  try {
    return await previewCredentialRetirement(env, provider, accountId);
  } catch {
    return null;
  }
}

/** Project short, independently recoverable result sets. Never imply an empty
 * collection when a provider or the request history could not be read. */
async function findObjects(env: Env, q: string) {
  const requestUrl = new URL("https://console.invalid/admin?view=audit");
  requestUrl.searchParams.set("audit_request",q);
  const [people, codex, grok, requests] = await Promise.all([
    dashboardPeoplePage(env,q,1,"everyone",10).then(page=>page.rows.slice(0,5).map(user=>({
      id:user.id, title:user.email || user.display_name || user.id
    }))).catch(()=>null),
    listCodexAuths(env).then(rows=>rows.map(row=>({key:"codex:"+row.id,title:row.label}))).catch(()=>null),
    listSubscriptionAccounts(env).then(rows=>rows.filter(row=>row.capability_source==="grok").map(row=>({key:"grok:"+row.id,title:row.label}))).catch(()=>null),
    isSafePublicId(q) ? readRequestHistory(env,requestUrl).then(history=>history.rows.slice(0,5).map(row=>({
      href:row.href, title:row.service, at:row.at, status:row.status
    }))).catch(()=>null) : []
  ]);
  const accounts = [...(codex??[]),...(grok??[])].filter(item=>item.title.toLowerCase().includes(q.toLowerCase())).slice(0,5);
  return {q,people,accounts,partial:!codex||!grok,requests,requestUrl:isSafePublicId(q) ? requestUrl.pathname+requestUrl.search : null};
}
