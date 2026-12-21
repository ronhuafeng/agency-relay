import type { ApiKeyRow, UserRow } from "../auth/types";
import { API_KEY_SURFACE_CREDENTIAL_COLUMNS, type ApiKeySurfaceCredentialRow } from "../auth/bindings";
import { keyGrantsSql, withKeyGrants } from "../auth/key-grants";
import { DASHBOARD_PAGE_SIZE } from "./dashboard-page";
import { sharedCredentialSql } from "../auth/credential-policy";
import type { CapabilitySource } from "../auth/credential-policy";
import { DASHBOARD_PEOPLE_PAGE_SIZE, DASHBOARD_PEOPLE_PAGE_SIZES } from "./admin-location";
export type DashboardKey = Pick<ApiKeyRow, "id" | "user_id" | "key_prefix" | "status" | "grants" | "expires_at" | "last_used_at" | "created_at"> & { readonly name?: string | null; readonly personal_codex_bound?: 0 | 1 };
export type DashboardAccessKey = Pick<ApiKeyRow, "user_id" | "grants" | "expires_at">;
export interface DashboardPage<T> { rows: T[]; page: number; hasNext: boolean }
export type DashboardCredentialKey = DashboardKey & { user_status: string | null; user_email: string | null; bound_grants: string[] };

/** A selected row whose grants are still the JSON projection. */
type Projected<T extends { grants: string[] }> = Omit<T, "grants"> & { grants: string };

const slots = (ids: readonly string[]) => ids.length ? ids.map(() => "?").join(",") : "NULL";
const USER_ROW_COLUMNS = "id, email, role, status, account_kind, display_name, created_at, updated_at";
const pageResult = <T>(rows: T[], page: number): DashboardPage<T> => ({ rows: rows.slice(0, DASHBOARD_PAGE_SIZE), page, hasNext: rows.length > DASHBOARD_PAGE_SIZE });

export async function dashboardInventoryCounts(env: Env): Promise<{ userCount: number; keyCount: number }> {
  const counts = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM users) AS userCount, (SELECT COUNT(*) FROM api_keys) AS keyCount"
  ).first<{ userCount: number; keyCount: number }>();
  if (!counts) throw new Error("Inventory counts unavailable");
  return counts;
}

export interface DashboardPerson extends UserRow {
  owner_user_id: string | null;
  owner_email: string | null;
  owner_status: string | null;
}

export async function dashboardCreditImpact(env: Env) {
  const result = await env.DB.prepare(`WITH active_overrides AS (
    SELECT surface_grant, COUNT(*) AS count FROM user_surface_credit_policies AS overrides
    JOIN users ON users.id = overrides.user_id WHERE users.status = 'active' GROUP BY surface_grant
  ), active AS (SELECT COUNT(*) AS count FROM users WHERE status = 'active')
  SELECT d.surface_grant, active.count - COALESCE(o.count, 0) AS inherited, COALESCE(o.count, 0) AS overridden
  FROM organization_surface_credit_defaults d CROSS JOIN active
  LEFT JOIN active_overrides o ON o.surface_grant = d.surface_grant ORDER BY d.surface_grant`)
    .all<{surface_grant: string; inherited: number; overridden: number}>();
  return result.results;
}

export async function dashboardPeoplePage(env: Env, search: string, page: number, kind = "human", pageSize = DASHBOARD_PEOPLE_PAGE_SIZE): Promise<DashboardPage<DashboardPerson>> {
  const filter = kind === "everyone" ? "1" : kind === "human" ? "account_kind = 'human' AND role = 'user'"
    : kind === "admin" ? "account_kind = 'human' AND role = 'admin'"
    : kind === "service" ? "account_kind = 'service'" : null;
  if (!filter || !DASHBOARD_PEOPLE_PAGE_SIZES.some(size => size === pageSize)) throw new Error("Invalid people inventory query");
  const result = await env.DB.prepare(
    `WITH page AS (SELECT ${USER_ROW_COLUMNS} FROM users
     WHERE ${filter} AND (instr(lower(id), lower(?)) > 0 OR instr(lower(COALESCE(email, '')), lower(?)) > 0 OR instr(lower(COALESCE(display_name, '')), lower(?)) > 0)
     ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?)
     SELECT page.*, assignment.owner_user_id, manager.email AS owner_email, manager.status AS owner_status
     FROM page LEFT JOIN service_account_owners AS assignment ON assignment.service_user_id = page.id
     LEFT JOIN users AS manager ON manager.id = assignment.owner_user_id
     ORDER BY page.created_at DESC, page.id ASC`
  ).bind(search, search, search, pageSize + 1, (page - 1) * pageSize).all<DashboardPerson>();
  return { rows: result.results.slice(0, pageSize), page, hasNext: result.results.length > pageSize };
}

export async function dashboardKeyPage(env: Env, input: { person?: string; search: string; page: number; activeOnly?: boolean }): Promise<DashboardPage<DashboardKey>> {
  const filters = ["1 = 1"];
  const bindings: (string | number)[] = [];
  if (input.person !== undefined) { filters.push("k.user_id = ?"); bindings.push(input.person); }
  if (input.activeOnly) filters.push("k.status = 'active'");
  if (input.search) {
    filters.push(`(instr(lower(k.user_id), lower(?)) > 0 OR instr(lower(k.key_prefix), lower(?)) > 0 OR instr(lower(COALESCE(k.name, '')), lower(?)) > 0
      OR instr(lower(${keyGrantsSql("k.id")}), lower(?)) > 0 OR instr(lower(COALESCE(u.email, '')), lower(?)) > 0
      OR instr(lower(COALESCE(u.display_name, '')), lower(?)) > 0)`);
    bindings.push(input.search, input.search, input.search, input.search, input.search, input.search);
  }
  const result = await env.DB.prepare(
    `SELECT k.id, k.user_id, k.name, k.key_prefix, k.status, ${keyGrantsSql("k.id")} AS grants, k.expires_at, k.last_used_at, k.created_at
     FROM api_keys AS k LEFT JOIN users AS u ON u.id = k.user_id
     WHERE ${filters.join(" AND ")}
     ORDER BY COALESCE(julianday(k.last_used_at), 0) DESC, k.created_at DESC, k.id ASC LIMIT ? OFFSET ?`
  ).bind(...bindings, DASHBOARD_PAGE_SIZE + 1, (input.page - 1) * DASHBOARD_PAGE_SIZE).all<Projected<DashboardKey>>();
  return pageResult(result.results.map(withKeyGrants), input.page);
}

export async function dashboardPersonKey(env: Env, person: string, keyId: string): Promise<DashboardKey | null> {
  const row = await env.DB.prepare(
    `SELECT id, user_id, name, key_prefix, status, ${keyGrantsSql("api_keys.id")} AS grants, expires_at, last_used_at, created_at,
       EXISTS (SELECT 1 FROM api_key_surface_credentials b JOIN credentials a ON a.id=b.credential_id
         WHERE b.api_key_id=api_keys.id AND a.kind='personal') AS personal_codex_bound
     FROM api_keys WHERE id = ? AND user_id = ?`
  ).bind(keyId, person).first<Projected<DashboardKey>>();
  return row ? withKeyGrants(row) : null;
}

/** Presence metadata covers every active key for these people, not the visible key page. */
export async function dashboardAccessKeys(env: Env, userIds: readonly string[]): Promise<DashboardAccessKey[]> {
  const result = await env.DB.prepare(
    `SELECT DISTINCT user_id, ${keyGrantsSql("api_keys.id")} AS grants, expires_at FROM api_keys
     WHERE status = 'active' AND user_id IN (${slots(userIds)})`
  ).bind(...userIds).all<Projected<DashboardAccessKey>>();
  return result.results.map(withKeyGrants);
}

export async function dashboardKeyOwners(env: Env, userIds: readonly string[]): Promise<UserRow[]> {
  const result = await env.DB.prepare(
    `SELECT ${USER_ROW_COLUMNS} FROM users WHERE id IN (${slots(userIds)})`
  ).bind(...userIds).all<UserRow>();
  return result.results;
}

export async function dashboardKeyBindings(env: Env, keyIds: readonly string[]): Promise<ApiKeySurfaceCredentialRow[]> {
  const result = await env.DB.prepare(
    `SELECT ${API_KEY_SURFACE_CREDENTIAL_COLUMNS}
     FROM api_key_surface_credentials b WHERE b.api_key_id IN (${slots(keyIds)})
       AND NOT EXISTS (SELECT 1 FROM credentials a WHERE a.id=b.credential_id AND a.kind='personal')
     ORDER BY api_key_id, surface_grant`
  ).bind(...keyIds).all<ApiKeySurfaceCredentialRow>();
  return result.results;
}

export async function dashboardCredentialKeys(env: Env, source: CapabilitySource, credentialId: string, page: number): Promise<{ page: DashboardPage<DashboardCredentialKey>; total: number }> {
  const linked = `k.id IN (SELECT b.api_key_id FROM api_key_surface_credentials AS b JOIN credentials a ON a.id=b.credential_id
    WHERE b.credential_id = ? AND ${sharedCredentialSql(source, "a")})`;
  const [count, result] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS total FROM api_keys AS k WHERE ${linked}`).bind(credentialId).first<{ total: number }>(),
    env.DB.prepare(
      `SELECT k.id, k.user_id, k.name, k.key_prefix, k.status, ${keyGrantsSql("k.id")} AS grants, k.expires_at, k.last_used_at, k.created_at, u.status AS user_status, u.email AS user_email
       FROM api_keys AS k LEFT JOIN users AS u ON u.id = k.user_id WHERE ${linked}
       ORDER BY k.user_id ASC, k.created_at DESC, k.id ASC LIMIT ? OFFSET ?`
    ).bind(credentialId, DASHBOARD_PAGE_SIZE + 1, (page - 1) * DASHBOARD_PAGE_SIZE).all<Projected<DashboardKey & { user_status: string | null; user_email: string | null }>>()
  ]);
  if (!count) throw new Error("Credential key count unavailable");
  const visible = pageResult(result.results.map(withKeyGrants), page);
  const bindings = visible.rows.length ? await dashboardKeyBindings(env, visible.rows.map(key => key.id)) : [];
  return {
    total: count.total,
    page: { ...visible, rows: visible.rows.map(key => ({ ...key, bound_grants: bindings.filter(binding => binding.api_key_id === key.id && binding.credential_id === credentialId).map(binding => binding.surface_grant) })) }
  };
}
