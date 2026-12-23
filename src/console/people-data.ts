import type { ConsoleInput } from "./dashboard-data";
import type { AdminQuery, PageSection } from "./admin-location";
import { DASHBOARD_PEOPLE_PAGE_SIZE } from "./admin-location";
import type { ConsoleRead } from "./read-recovery";
import { readAssignedServiceImpact, type AssignedServiceImpact } from "./service-owner-impact";
import { listServiceOwnerCandidates, readServiceOwner, type ServiceOwner } from "../auth/service-delegation";
import { listXaiAccess, XAI_SURFACE, xaiGrantedSql, type XaiConnectionAccess } from "../auth/xai-access";
import { listMemberKeys, type PublicApiKey } from "../auth/api-keys";
import { isOrganizationLoginUser } from "../auth/principal";
import { listCredentials, type CredentialRow } from "../auth/credentials";
import { servingCredentialSql, type CapabilitySource } from "../auth/credential-policy";
import { personalCodexUsableSql } from "../auth/personal-codex-eligibility";
import type { ApiKeySurfaceCredentialRow } from "../auth/bindings";
import { listOrganizationCreditDefaults, listSurfaceCreditStates, monthlyPeriodStart, sqlSurfaceEntitled, sqlSurfaceExhausted, type SurfaceCreditState } from "../auth/credits";
import { listExecutionPlans, SURFACE_IDS, surfaceGrant, surfaceOf, type SurfaceId } from "../plans/execution-plans";
import { runtimeInstallations } from "../runtime/profiles";
import { runtimeAccessState } from "../runtime/installations";
import { liveKeySql } from "../auth/key-state";
import { readMemberAccess, type MemberKeyFact } from "./member-access";
import type { KeyClientVerificationRow } from "../usage/queries";
import { dashboardAccessKeys, dashboardCreditImpact, dashboardKeyBindings, dashboardKeyPage, dashboardPersonKey, readPerson, type ConsolePerson, type DashboardAccessKey, type DashboardKey, type DashboardListedKey, type DashboardPage } from "./inventory";
import { loadTimelinePage, OBJECT_TIMELINE_LIMIT, type TimelinePageModel } from "./timeline-data";

/**
 * Members and services: the account list with today's requests and refusals, the organization
 * default allowance, one account's detail and one key's detail. Every read is scoped in SQL to the
 * account or key the address names.
 */

const PEOPLE_KINDS = ["everyone", "human", "admin", "service", "denied", "keyless", "disabled"] as const;
type PeopleKind = typeof PEOPLE_KINDS[number];

/** One account in the list, with what it did today (UTC). */
export interface PeopleRow {
  id: string; email: string | null; role: "admin" | "user"; status: string; account_kind: "human" | "service";
  display_name: string | null; created_at: string; can_sign_in?: boolean;
  owner_user_id?: string | null; owner_email?: string | null; owner_status?: string | null; owner_name?: string | null;
  requests: number; failed: number; denied: number; denial_reasons: number; top_reason: string | null; keys: number;
  /** The services it can use now; null when unread. */
  services: SurfaceId[] | null;
}

interface PeopleCounts { everyone: number; human: number; admin: number; service: number; denied: number; keyless: number; disabled: number }

/** The stored facts that decide whether a connection serves. */
export type CredentialCondition = Pick<CredentialRow, "status" | "admission_state" | "expires_at">;

/** What one account or one key did today through one service, and the connections it uses there. */
export interface SurfaceToday {
  surface: SurfaceId;
  requests: number; failed: number; denied: number; topReason: string | null;
  connections: Array<CredentialCondition & { id: string; label: string; source: CapabilitySource; personal: boolean }>;
}

export interface ToolEligibility { id: string; label: string; configured: boolean; service: string | null; access: "granted" | "revoked" | "expired" | "none"; expires_at: string | null }

export interface PeopleModel {
  tab: "accounts" | "defaults";
  /** The account page's tab. */
  section: PageSection<"people">;
  kind: PeopleKind;
  counts: PeopleCounts | null;
  users: PeopleRow[];
  peoplePage: DashboardPage<PeopleRow>;
  /** The selected account's active keys. */
  accessKeys: DashboardAccessKey[];
  /** The organization default allowance; read only on the `defaults` tab. */
  defaults: Array<{ surface_grant: string; monthly_allowance: number; shared_provider_authority?: string }> | null;
  impact: Array<{ surface_grant: string; inherited: number; overridden: number }> | null;

  selectedPersonId: string | null;
  /** `can_sign_in`: a person whose mailbox is in the organization domain. */
  selectedUser: (ConsolePerson & { can_sign_in?: boolean }) | null;
  addingPerson: boolean;
  addingService: boolean;
  givingAccess: boolean;
  /** The key's client configuration task is open. */
  configuring: boolean;
  /** The selected account's key page; read on its 密钥 tab only. */
  keyPage: DashboardPage<DashboardListedKey> | null;
  keys: DashboardListedKey[];
  /** How many of the selected account's keys are live; null when unread. */
  liveKeys: number | null;
  creditStates: SurfaceCreditState[] | null;
  xaiAccess: XaiConnectionAccess[] | null;
  credentials: CredentialRow[] | null;
  credentialBindings: ApiKeySurfaceCredentialRow[];
  serviceOwner?: ServiceOwner | null;
  serviceOwnerCandidates?: Array<{ id: string; email: string }> | null;
  serviceOwnerKeys?: PublicApiKey[] | null;
  assignedServiceImpact?: AssignedServiceImpact;
  /** Today per service for the selected account, or for the selected key on its page; null when unread. */
  today: SurfaceToday[] | null;
  tools: ToolEligibility[] | null;
  lastRequestAt: string | null;

  selectedKeyId: string | null;
  selectedKey: DashboardKey | null;
  /** Facts the client configuration task needs; present while it is open. */
  setup: {
    verifications: KeyClientVerificationRow[] | null;
    replacement: MemberKeyFact["replacement"] | null;
    preflight: MemberKeyFact["preflight"] | null;
  } | null;
  /** The selected key's latest records, or the account's on its 时间线 tab. */
  timeline: TimelinePageModel | null;
}

const SURFACE_OF_PLAN = new Map(listExecutionPlans().map(plan => [plan.id, surfaceOf(plan.surfaceGrant)]));
const day = (now: Date) => now.toISOString().slice(0, 10);

/** Every account, whatever its state, is under 全部; 没有有效密钥 and 已停用 find the ones to review. */
const keyless = (now: string) => `NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.user_id = u.id AND ${liveKeySql("k", now)})`;
const KIND_FILTER: Record<PeopleKind, string> = {
  everyone: "1",
  human: "u.account_kind = 'human' AND u.role = 'user'",
  admin: "u.account_kind = 'human' AND u.role = 'admin'",
  service: "u.account_kind = 'service'",
  denied: "u.id IN (SELECT user_id FROM admission_denials WHERE day = ?1)",
  keyless: keyless("?3"),
  disabled: "u.status = 'disabled'"
};

/** The list, most refused first, then busiest; each row with today's totals. */
async function peoplePage(env: Env, input: { kind: PeopleKind; search: string; page: number; pageSize: number }, now: Date): Promise<DashboardPage<PeopleRow>> {
  const result = await env.DB.prepare(`WITH requests AS (
      SELECT user_id, SUM(requests) AS requests, SUM(CASE WHEN status = 'error' THEN requests ELSE 0 END) AS failed
      FROM request_outcomes_hourly WHERE hour >= ?2 GROUP BY user_id
    ), refusals AS (
      SELECT user_id, reason, SUM(denials) AS denials FROM admission_denials WHERE day = ?1 GROUP BY user_id, reason
    ), denied AS (
      SELECT user_id, SUM(denials) AS denied, COUNT(*) AS reasons,
        (SELECT reason FROM refusals AS top WHERE top.user_id = refusals.user_id ORDER BY denials DESC, reason LIMIT 1) AS top_reason
      FROM refusals GROUP BY user_id
    ), keys AS (
      SELECT k.user_id, COUNT(*) AS keys FROM api_keys k WHERE ${liveKeySql("k", "?3")} GROUP BY k.user_id
    )
    SELECT u.id, u.email, u.role, u.status, u.account_kind, u.display_name, u.created_at,
      o.owner_user_id, m.email AS owner_email, m.status AS owner_status, m.display_name AS owner_name,
      COALESCE(r.requests, 0) AS requests, COALESCE(r.failed, 0) AS failed,
      COALESCE(d.denied, 0) AS denied, COALESCE(d.reasons, 0) AS denial_reasons, d.top_reason, COALESCE(k.keys, 0) AS keys
    FROM users AS u
    LEFT JOIN service_account_owners AS o ON o.service_user_id = u.id
    LEFT JOIN users AS m ON m.id = o.owner_user_id
    LEFT JOIN requests AS r ON r.user_id = u.id
    LEFT JOIN denied AS d ON d.user_id = u.id
    LEFT JOIN keys AS k ON k.user_id = u.id
    WHERE ${KIND_FILTER[input.kind]}
      AND (instr(lower(u.id), lower(?4)) > 0 OR instr(lower(COALESCE(u.email, '')), lower(?4)) > 0 OR instr(lower(COALESCE(u.display_name, '')), lower(?4)) > 0)
    ORDER BY COALESCE(d.denied, 0) DESC, COALESCE(r.requests, 0) DESC, u.created_at DESC, u.id ASC
    LIMIT ?5 OFFSET ?6`)
    .bind(day(now), `${day(now)}T00`, now.toISOString(), input.search, input.pageSize + 1, (input.page - 1) * input.pageSize)
    .all<Omit<PeopleRow, "services">>();
  const rows = result.results.slice(0, input.pageSize);
  const usable = rows.length ? await readUsableServices(env, rows.map(row => row.id), now).catch(() => null) : null;
  return { rows: rows.map(row => ({ ...row, services: usable && SURFACE_IDS.filter(surface => usable.has(`${row.id} ${surfaceGrant(surface)}`)) })), page: input.page, hasNext: result.results.length > input.pageSize };
}

/** Each `account service` pair whose charged requests admission lets through now: the account is
 * active with some allowance left, and a live key holds the service on a connection that serves and,
 * for xAI, is granted to the account. */
async function readUsableServices(env: Env, ids: readonly string[], now: Date): Promise<Set<string>> {
  const rows = await env.DB.prepare(`SELECT DISTINCT u.id, b.surface_grant FROM users u
    JOIN api_keys k ON k.user_id = u.id JOIN api_key_surface_credentials b ON b.api_key_id = k.id JOIN credentials c ON c.id = b.credential_id
    WHERE u.id IN (SELECT value FROM json_each(?1)) AND u.status = 'active' AND ${liveKeySql("k", "?2")}
      AND ${sqlSurfaceEntitled("b.surface_grant", "u.id")} AND NOT ${sqlSurfaceExhausted("u.id", "b.surface_grant", "?3")}
      AND CASE c.kind WHEN 'personal' THEN ${personalCodexUsableSql("c.id", "u.id")} ELSE ${servingCredentialSql("c")} END
      AND (b.surface_grant <> '${XAI_SURFACE}' OR ${xaiGrantedSql("u.id", "b.credential_id")})`)
    .bind(JSON.stringify(ids), now.toISOString(), monthlyPeriodStart(now)).all<{ id: string; surface_grant: string }>();
  return new Set(rows.results.map(row => `${row.id} ${row.surface_grant}`));
}

async function peopleCounts(env: Env, now: Date): Promise<PeopleCounts> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS everyone,
      COALESCE(SUM(account_kind = 'human' AND role = 'user'), 0) AS human,
      COALESCE(SUM(account_kind = 'human' AND role = 'admin'), 0) AS admin,
      COALESCE(SUM(account_kind = 'service'), 0) AS service,
      (SELECT COUNT(DISTINCT user_id) FROM admission_denials WHERE day = ?1) AS denied,
      COALESCE(SUM(${keyless("?2")}), 0) AS keyless,
      COALESCE(SUM(status = 'disabled'), 0) AS disabled
    FROM users AS u`).bind(day(now), now.toISOString()).first<PeopleCounts>();
  if (!row) throw new Error("People counts unavailable");
  return row;
}

/**
 * Today per service: requests from the request ledger, refusals from the denial ledger, and the
 * connections the keys use. Scoped to one account's active keys, or to one key when `keyId` is given.
 */
async function readToday(env: Env, scope: { userId: string; keyId?: string }, now: Date): Promise<SurfaceToday[]> {
  const column = scope.keyId === undefined ? "user_id" : "key_id";
  const id = scope.keyId ?? scope.userId;
  const [requests, refusals, connections] = await Promise.all([
    env.DB.prepare(`SELECT plan_id, COUNT(*) AS requests, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS failed
      FROM request_audit WHERE ${column} = ? AND user_id = ? AND created_at >= ? GROUP BY plan_id`).bind(id, scope.userId, `${day(now)}T00:00:00.000Z`)
      .all<{ plan_id: string; requests: number; failed: number }>(),
    env.DB.prepare(`SELECT surface_grant, reason, SUM(denials) AS denials FROM admission_denials
      WHERE ${column} = ? AND user_id = ? AND day = ? GROUP BY surface_grant, reason ORDER BY denials DESC, reason`).bind(id, scope.userId, day(now))
      .all<{ surface_grant: string; reason: string; denials: number }>(),
    env.DB.prepare(`SELECT DISTINCT b.surface_grant, c.id, c.label, c.capability_source AS source, c.kind = 'personal' AS personal,
        c.status, c.admission_state, c.expires_at
      FROM api_key_surface_credentials AS b JOIN api_keys AS k ON k.id = b.api_key_id JOIN credentials AS c ON c.id = b.credential_id
      WHERE k.${scope.keyId === undefined ? "user_id" : "id"} = ? AND k.user_id = ? AND (? IS NOT NULL OR ${liveKeySql("k")})
      ORDER BY b.surface_grant, c.label, c.id`).bind(id, scope.userId, scope.keyId ?? null, now.toISOString())
      .all<CredentialCondition & { surface_grant: string; id: string; label: string; source: CapabilitySource; personal: number }>()
  ]);
  return SURFACE_IDS.map(surface => {
    const grant = surfaceGrant(surface);
    const planned = requests.results.filter(row => SURFACE_OF_PLAN.get(row.plan_id) === surface);
    const refused = refusals.results.filter(row => row.surface_grant === grant);
    return {
      surface,
      requests: planned.reduce((sum, row) => sum + row.requests, 0),
      failed: planned.reduce((sum, row) => sum + row.failed, 0),
      denied: refused.reduce((sum, row) => sum + row.denials, 0),
      topReason: refused[0]?.reason ?? null,
      connections: connections.results.filter(row => row.surface_grant === grant)
        .map(({ surface_grant: _, personal, ...row }) => ({ ...row, personal: personal === 1 }))
    };
  });
}

/** Each declared tool service and whether this member may use it; service accounts never may. */
async function readTools(env: Env, userId: string, now: Date): Promise<ToolEligibility[]> {
  const declared = runtimeInstallations(env);
  if (!declared.length) return [];
  const rows = await env.DB.prepare(`SELECT i.id, i.label, i.state, a.state AS access, a.expires_at
    FROM runtime_installations AS i LEFT JOIN runtime_installation_access AS a ON a.installation_id = i.id AND a.user_id = ?
    WHERE i.id IN (${declared.map(() => "?").join(",")})`).bind(userId, ...declared.map(row => row.id))
    .all<{ id: string; label: string; state: string; access: "granted" | "revoked" | null; expires_at: string | null }>();
  return declared.map(declaration => {
    const row = rows.results.find(candidate => candidate.id === declaration.id);
    const access = row?.access ? runtimeAccessState({ state: row.access, expires_at: row.expires_at }, now) : "none";
    return { id: declaration.id, label: row?.label ?? declaration.label, configured: Boolean(row), service: row?.state ?? null, access, expires_at: row?.expires_at ?? null };
  });
}

async function liveKeyCount(env: Env, userId: string, now: Date): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM api_keys k WHERE k.user_id = ? AND ${liveKeySql("k")}`).bind(userId, now.toISOString()).first<{ n: number }>();
  return row?.n ?? 0;
}

async function lastRequest(env: Env, userId: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT MAX(created_at) AS at FROM request_audit WHERE user_id = ?").bind(userId).first<{ at: string | null }>();
  return row?.at ?? null;
}

export async function loadPeople(input: ConsoleInput, query: AdminQuery, trace?: ConsoleRead): Promise<PeopleModel> {
  const { env, now } = input;
  const person = query.person ?? null, keyId = query.key ?? null, task = query.task ?? null;
  const tab = query.tab === "defaults" ? "defaults" : "accounts";
  const section: PageSection<"people"> = query.section as PageSection<"people"> | undefined ?? "credits";
  const kind = (query.kind ?? "everyone") as PeopleKind;
  const pageSize = Number(query.page_size ?? DASHBOARD_PEOPLE_PAGE_SIZE);
  const emptyPage = { rows: [], page: 1, hasNext: false };
  const listing = person === null && tab === "accounts";

  const [page, counts, defaults, impact, selectedUser] = await Promise.all([
    listing ? peoplePage(env, { kind, search: query.q ?? "", page: Number(query.page ?? 1), pageSize }, now) : emptyPage,
    listing ? peopleCounts(env, now).catch(() => null) : null,
    // The defaults are the tab itself: when they cannot be read the page is unavailable, not empty.
    tab === "defaults" ? listOrganizationCreditDefaults(env) : null,
    tab === "defaults" ? dashboardCreditImpact(env).catch(() => null) : null,
    person === null ? null : readPerson(env, person)
  ]);
  const user = selectedUser ? { ...selectedUser, can_sign_in: isOrganizationLoginUser(env, selectedUser) } : null;
  const onKey = Boolean(user && keyId !== null);
  const onAccount = Boolean(user && keyId === null);
  // Everything that depends only on the selected account or key is read together; the key list and
  // the timeline only for the tab that shows them.
  const [accessKeys, keyPage, liveKeys, creditStates, selectedKey, serviceIdentity, assignedServiceImpact, xaiAccess, today, tools, last, timeline] = await Promise.all([
    user ? dashboardAccessKeys(env, user.id) : [],
    onAccount && section === "keys" ? dashboardKeyPage(env, { person: user!.id, search: query.key_q ?? "", page: Number(query.key_page ?? 1) }, now).catch(() => null) : emptyPage,
    onAccount ? liveKeyCount(env, user!.id, now).catch(() => null) : null,
    user ? listSurfaceCreditStates(env, now, user.id).catch(() => null) : [],
    onKey ? dashboardPersonKey(env, user!.id, keyId!) : null,
    onAccount && user!.account_kind === "service" ? Promise.all([
      readServiceOwner(env, user!.id).catch(() => null),
      listServiceOwnerCandidates(env).catch(() => null),
      listMemberKeys(env, user!.id, now).catch(() => null)
    ]) : null,
    onAccount && user!.account_kind === "human" ? readAssignedServiceImpact(env, user!.id) : null,
    user ? listXaiAccess(env, user.id).catch(() => null) : [],
    user ? readToday(env, { userId: user.id, keyId: keyId ?? undefined }, now).catch(() => null) : null,
    onAccount && user!.account_kind === "human" ? readTools(env, user!.id, now).catch(() => null) : [],
    onAccount ? lastRequest(env, user!.id).catch(() => null) : null,
    onKey || onAccount && section === "timeline" ? loadTimelinePage(env, { role: "admin" }, { subject: keyId !== null ? ["api_key", keyId] : ["user", user!.id], window: "30d", limit: OBJECT_TIMELINE_LIMIT, ownPage: true }, now).catch(() => null) : null
  ]);
  const configuring = Boolean(selectedKey && task === "configure-client");
  const needsCredentials = Boolean(selectedKey || user && task === "give-access");
  const [credentialBindings, credentials, access] = await Promise.all([
    selectedKey ? dashboardKeyBindings(env, [selectedKey.id]) : [],
    needsCredentials ? listCredentials(env).catch(() => null) : [],
    configuring ? readMemberAccess(env, selectedKey!.user_id, now, false, (read, error) => trace?.degraded(read, error)) : null
  ]);
  const fact = access?.keys.known ? access.keys.value.find(entry => entry.key.id === selectedKey?.id) : null;
  const ownerManaged = selectedKey?.personal_codex_bound === 1;
  return {
    tab, section, kind, counts, defaults, impact,
    users: page.rows.map(row => ({ ...row, can_sign_in: isOrganizationLoginUser(env, row) })),
    peoplePage: page, accessKeys,
    selectedPersonId: person, selectedUser: user,
    addingPerson: task === "add-person", addingService: task === "add-service", givingAccess: task === "give-access", configuring,
    keyPage, keys: keyPage?.rows ?? [], liveKeys, creditStates, xaiAccess, credentials, credentialBindings,
    ...(serviceIdentity ? { serviceOwner: serviceIdentity[0], serviceOwnerCandidates: serviceIdentity[1], serviceOwnerKeys: serviceIdentity[2] } : {}),
    ...(assignedServiceImpact ? { assignedServiceImpact } : {}),
    today, tools, lastRequestAt: last,
    selectedKeyId: keyId, selectedKey,
    setup: configuring && access ? {
      verifications: fact?.tasks.known ? fact.tasks.value : null,
      replacement: ownerManaged ? { allowed: false, reason: "binding" } : fact?.replacement ?? null,
      preflight: ownerManaged ? fact?.preflight.filter(check => check.surface !== "codex") ?? null : fact?.preflight ?? null
    } : null,
    timeline
  };
}
