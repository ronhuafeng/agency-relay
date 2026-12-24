import { projectStoredState } from "./auth-management";
import { credentialUsableAs, servingCredentialSql, surfaceSource, type CapabilitySource, type CredentialStatus } from "../auth/credential-policy";
import { readServiceAvailability } from "../auth/credential-defaults";
import { monthlyPeriodStart, sqlSurfaceEntitled, sqlSurfaceExhausted } from "../auth/credits";
import { KEY_EXPIRY_HORIZON_DAYS, liveKeySql } from "../auth/key-state";
import { egressProxyReady } from "../egress/fetch";
import { effectiveEgress, policySnapshot } from "../egress/settings";
import { surfaceGrant, surfaceOf, type SurfaceId } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import { runtimeInstallations } from "../runtime/profiles";
import { subscriptionNameSql } from "../codex/personal-subscriptions";
import { personLabel, type PersonIdentity } from "./format";

/**
 * What still needs someone to act, computed from current state each time it is read. An item
 * exists while its condition holds and disappears when it stops holding: there is nothing to
 * dismiss or snooze. Each item carries when the condition began and what it affects, taken from
 * the change ledger and the denial ledger.
 */

type AttentionCondition =
  // Connections
  | "reauth_required" | "expired" | "refresh_failing" | "paused" | "retiring" | "authorization_incomplete"
  // Services
  | "no_usable_default" | "no_connection" | "service_unavailable"
  // Tool services
  | "write_unconfirmed" | "cleanup_incomplete" | "unconfigured" | "credential_not_ready"
  // Upstream origins
  | "proxy_not_ready" | "probe_failed"
  // Accounts and keys, from today's denials
  | "denied_today"
  // Keys
  | "expiring_in_use"
  // Service accounts
  | "no_manager";

type AttentionObject =
  /** `name`: what a member's own subscription is called; never read for a shared connection or another reader.
   * `sameName`: another connection the reader sees has the same name. */
  | { type: "credential"; id: string; label: string; personal: boolean; source: CapabilitySource; name?: string; sameName?: true }
  | { type: "service"; id: SurfaceId }
  | { type: "tool"; id: string; label: string }
  | { type: "upstream"; id: UpstreamId }
  /** `label`: the account's name, when a refusal concerns only one. */
  | { type: "users"; ids: string[]; label?: string }
  | { type: "api_keys"; ids: string[] };

export interface AttentionItem {
  /** Stable while the condition holds: object and condition. */
  id: string;
  object: AttentionObject;
  condition: AttentionCondition;
  /** For denials: the code the clients received. For a member's service: `paused` when a pause alone blocks it. */
  reason?: string;
  /** When the condition began, when known. */
  since: string | null;
  /** The change that started it, when one did. */
  cause?: { changeId: string; action: string; actorKind: string };
  /** For a member's service: the latest refusal among `impact.denials`, which the member's timeline explains. */
  refusal?: { day: string; reason: string };
  impact: {
    keys?: number; users?: number; denials?: number;
    /** For a member's service: all their live keys that include it, blocked or not. */
    liveKeys?: number;
    /** For a connection: the services new keys cannot use until it, or another of its provider, serves again.
     * For a spent or closed allowance: the services it refused. */
    services?: SurfaceId[];
    /** For a retiring connection: how many services still use it for new keys. */
    defaults?: number;
    /** For expiring keys: the first to expire. */
    earliest?: { id: string; userId: string; owner: string; name: string; expiresAt: string };
  };
}

interface AttentionChecked {
  credentials: number; services: number; upstreams: number; tools: number; users: number; keys: number; serviceAccounts: number;
}

export interface Attention { items: AttentionItem[]; checked: AttentionChecked }

type AttentionViewer = { role: "admin" } | { role: "member"; userIds: readonly string[] };

const DAY_MS = 86_400_000;
const EXPIRY_HORIZON_MS = KEY_EXPIRY_HORIZON_DAYS * DAY_MS;
const RECENT_USE_MS = 7 * DAY_MS;
/** Today's denials that an administrator acts on for an account, and for a key. */
const ACCOUNT_REASONS = ["surface_credit_exhausted", "surface_disabled", "user_inactive"] as const;
const KEY_REASONS = ["api_key_expired", "invalid_api_key"] as const;
/** The change actions that put a connection into each condition. */
const CAUSES: Partial<Record<AttentionCondition, readonly string[]>> = {
  reauth_required: ["credential.reauth_required"],
  refresh_failing: ["credential.refresh_failed"],
  paused: ["credential.chatgpt_pause"],
  retiring: ["credential.retire"]
};

export async function readAttention(env: Env, viewer: AttentionViewer, now: Date): Promise<Attention> {
  const member = viewer.role === "member" ? viewer.userIds : null;
  const parts = await Promise.all([
    connectionItems(env, member, now),
    member ? memberServiceItems(env, member, now) : serviceItems(env),
    member ? null : toolItems(env),
    member ? null : upstreamItems(env),
    denialItems(env, member, now),
    expiringKeyItems(env, member, now),
    member ? null : serviceAccountItems(env),
    member ? null : env.DB.prepare("SELECT credential_id FROM organization_surface_credential_defaults").all<{ credential_id: string }>()
  ]);
  const [connections, services, tools, upstreams, denials, keys, serviceAccounts, defaults] = parts;
  return {
    items: [
      ...(member ? [...connections.items, ...services.items] : missingDefaults(connections, services.items, defaults!.results.map(row => row.credential_id))), ...(tools?.items ?? []), ...(upstreams?.items ?? []),
      ...denials, ...keys.items, ...(serviceAccounts?.items ?? [])
    ],
    checked: {
      credentials: connections.checked, services: services.checked, upstreams: upstreams?.checked ?? 0,
      tools: tools?.checked ?? 0, users: await countUsers(env, member), keys: keys.checked,
      serviceAccounts: serviceAccounts?.checked ?? 0
    }
  };
}

/** An administrator's view of the shared connections' conditions, for the connection pages. */
export async function readConnectionAttention(env: Env, now: Date): Promise<AttentionItem[]> {
  return (await connectionItems(env, null, now)).items;
}

/** The services whose new-key default cannot serve, for the connection list. */
export async function readServiceAttention(env: Env): Promise<AttentionItem[]> {
  return (await serviceItems(env)).items;
}

/**
 * A service without a usable default is an item of its own only when its default is what to change:
 * a usable connection to choose, or none that could become one, so one must be added (a retiring
 * connection never serves new keys again). While connections that can be restored exist but none is
 * usable, each already has an item, which then says what new keys cannot use. A retiring connection
 * that is still a default (`defaults`: each service's connection) says so: it cannot be disconnected yet.
 */
function missingDefaults(connections: { items: AttentionItem[]; rows: CredentialRow[] }, services: AttentionItem[], defaults: readonly string[]): AttentionItem[] {
  const own: AttentionItem[] = [], blocked = new Map<CapabilitySource, SurfaceId[]>();
  for (const item of services) {
    if (item.object.type !== "service") continue;
    const surface = item.object.id, source = surfaceSource(surfaceGrant(surface));
    const candidates = connections.rows.filter(row => row.capability_source === source && row.status !== "retiring");
    if (!candidates.length) own.push({ ...item, id: `service:${surface}:no_connection`, condition: "no_connection" });
    else if (candidates.some(row => credentialUsableAs(source, row))) own.push(item);
    else blocked.set(source, [...(blocked.get(source) ?? []), surface]);
  }
  const retiring = new Set(connections.rows.filter(row => row.status === "retiring").map(row => row.id));
  return [...connections.items.map(item => {
    if (item.object.type === "credential" && item.condition === "retiring") {
      const { id } = item.object;
      return { ...item, impact: { ...item.impact, defaults: defaults.filter(value => value === id).length } };
    }
    // A failing refresh alone does not stop a connection from being chosen.
    const without = item.object.type === "credential" && item.condition !== "refresh_failing" && !retiring.has(item.object.id) ? blocked.get(item.object.source) : undefined;
    return without ? { ...item, impact: { ...item.impact, services: without } } : item;
  }), ...own];
}

interface CredentialRow {
  id: string; label: string; kind: "shared" | "personal"; capability_source: CapabilitySource; status: CredentialStatus; admission_state: "enabled" | "paused";
  expires_at: string | null; updated_at: string; refresh_event: string | null;
  /** A personal connection stored as active that its owner must authorize again, because their sign-in changed since. */
  signed_out: number;
  name: string | null;
}

/**
 * Shared connections for an administrator; a member's own personal connections for a member, without
 * those they disconnected themselves, which keep no grant (`vault_id`).
 * A member learns about a shared connection only as a service that stopped working for them.
 */
async function connectionItems(env: Env, member: readonly string[] | null, now: Date) {
  const scope = member
    ? { sql: "c.kind = 'personal' AND c.id IN (SELECT credential_id FROM personal_codex_connections WHERE vault_id IS NOT NULL AND owner_user_id IN (SELECT value FROM json_each(?)))", values: [JSON.stringify(member)] }
    : { sql: "c.kind = 'shared'", values: [] };
  const rows = (await env.DB.prepare(`SELECT c.id, c.label, c.kind, c.capability_source, c.status, c.admission_state, c.expires_at, c.updated_at,
      ${member ? subscriptionNameSql("c") : "NULL"} AS name,
      c.kind = 'personal' AND c.status = 'active' AND NOT EXISTS (SELECT 1 FROM usable_personal_codex_connections p WHERE p.credential_id = c.id) AS signed_out,
      (SELECT x.action FROM control_change_subjects s JOIN control_changes x ON x.id = s.change_id
        WHERE s.subject_type = 'credential' AND s.subject_id = c.id
          AND x.action IN ('credential.refresh_failed', 'credential.refresh_recovered')
        ORDER BY s.at DESC, x.rowid DESC LIMIT 1) AS refresh_event
    FROM credentials c WHERE ${scope.sql} AND c.status <> 'revoked'`).bind(...scope.values).all<CredentialRow>()).results;
  const items: AttentionItem[] = [];
  for (const row of rows) {
    for (const condition of connectionConditions(row, now)) {
      const item = await connectionItem(env, row, condition, member !== null, now);
      const sameName = rows.some(other => other.id !== row.id && other.label === row.label);
      items.push(sameName && item.object.type === "credential" ? { ...item, object: { ...item.object, sameName } } : item);
    }
  }
  return { items, rows, checked: rows.length };
}

function connectionConditions(row: CredentialRow, now: Date): AttentionCondition[] {
  if (row.signed_out) return ["reauth_required"];
  const conditions: AttentionCondition[] = [];
  const state = projectStoredState(row.status, row.expires_at, now.getTime());
  if (state === "absent") conditions.push("authorization_incomplete");
  if (state === "reauth_required" || state === "expired" || state === "retiring") conditions.push(state);
  if (state !== "reauth_required" && row.refresh_event === "credential.refresh_failed") conditions.push("refresh_failing");
  if (row.admission_state === "paused") conditions.push("paused");
  return conditions;
}

/**
 * Whom a connection affects: the live keys bound to `credential` (an SQL expression) and their
 * distinct accounts, as columns `keys` and `users`. `now` is the SQL expression of the instant.
 */
export function boundKeyImpactSql(credential: string, now: string): string {
  const bound = `FROM api_key_surface_credentials b JOIN api_keys k ON k.id = b.api_key_id
    WHERE b.credential_id = ${credential} AND ${liveKeySql("k", now)}`;
  return `(SELECT COUNT(DISTINCT k.id) ${bound}) AS keys, (SELECT COUNT(DISTINCT k.user_id) ${bound}) AS users`;
}

async function connectionItem(env: Env, row: CredentialRow, condition: AttentionCondition, member: boolean, now: Date): Promise<AttentionItem> {
  // Nothing records when a personal connection stopped.
  const personal = row.kind === "personal", actions = personal ? undefined : CAUSES[condition];
  const cause = actions
    ? await env.DB.prepare(`SELECT x.id, x.action, x.actor_kind, x.at FROM control_change_subjects s JOIN control_changes x ON x.id = s.change_id
        WHERE s.subject_type = 'credential' AND s.subject_id = ? AND x.action IN (SELECT value FROM json_each(?))
        ORDER BY s.at DESC, x.rowid DESC LIMIT 1`).bind(row.id, JSON.stringify(actions))
      .first<{ id: string; action: string; actor_kind: string; at: string }>()
    : null;
  const since = personal ? null : cause?.at ?? (condition === "expired" ? row.expires_at : row.updated_at);
  // An expired key still has to be migrated or revoked before a retiring connection can be disconnected,
  // so there every unrevoked key counts: no expiry is before the empty instant.
  const liveAt = condition === "retiring" ? "" : now.toISOString();
  const impact = member ? null : await env.DB.prepare(`SELECT ${boundKeyImpactSql("?1", "?3")},
      (SELECT COALESCE(SUM(denials), 0) FROM admission_denials WHERE credential_id = ?1 AND last_at >= ?2) AS denials`)
    .bind(row.id, since ?? "", liveAt).first<{ keys: number; users: number; denials: number }>();
  return {
    id: `credential:${row.id}:${condition}`,
    object: { type: "credential", id: row.id, label: row.label, personal, source: row.capability_source, ...(row.name ? { name: row.name } : {}) },
    condition, since,
    ...(cause ? { cause: { changeId: cause.id, action: cause.action, actorKind: cause.actor_kind } } : {}),
    impact: impact ? { keys: impact.keys, users: impact.users, denials: impact.denials } : {}
  };
}

/**
 * Stored state only: the navigation counts attention on every page, so this read never asks a token
 * authority for a fresh token. A failing refresh already lands in the credential's stored status
 * through its system event.
 */
const STORED_STATE = async () => undefined;

async function serviceItems(env: Env) {
  const services = await readServiceAvailability(env, STORED_STATE);
  return {
    items: services.filter(service => !service.available).map((service): AttentionItem => ({
      id: `service:${service.surface}:no_usable_default`, object: { type: "service", id: service.surface },
      condition: "no_usable_default", since: null, impact: {}
    })),
    checked: services.length
  };
}

/** A service stops working for a member when the shared connection their live key uses cannot serve.
 * A disabled account's keys are stopped by the account, so restoring a connection would not help them. */
async function memberServiceItems(env: Env, member: readonly string[], now: Date) {
  const blocked = `c.kind = 'shared' AND NOT ${servingCredentialSql("c")}`;
  // A blocked connection's condition began at its latest blocking change, or at its last state write.
  const rows = (await env.DB.prepare(`SELECT b.surface_grant, COUNT(DISTINCT k.id) AS keys,
      SUM(${blocked}) AS blocked,
      SUM(${blocked} AND c.status IN ('active', 'retiring')) AS paused,
      MAX(CASE WHEN ${blocked} THEN COALESCE(
        (SELECT x.at FROM control_change_subjects s JOIN control_changes x ON x.id = s.change_id
          WHERE s.subject_type = 'credential' AND s.subject_id = c.id AND x.action IN (SELECT value FROM json_each(?2))
          ORDER BY s.at DESC, x.rowid DESC LIMIT 1), c.updated_at) END) AS since
    FROM api_keys k JOIN api_key_surface_credentials b ON b.api_key_id = k.id JOIN credentials c ON c.id = b.credential_id
      JOIN users u ON u.id = k.user_id AND u.status = 'active'
    WHERE k.user_id IN (SELECT value FROM json_each(?1)) AND ${liveKeySql("k", "?3")} GROUP BY b.surface_grant`)
    .bind(JSON.stringify(member), JSON.stringify([...CAUSES.reauth_required!, ...CAUSES.paused!, "credential.revoke"]), now.toISOString())
    .all<{ surface_grant: string; keys: number; blocked: number; paused: number; since: string | null }>()).results;
  const items = await Promise.all(rows.filter(row => row.blocked > 0).map(async (row): Promise<AttentionItem> => {
    // Refusals of the blocked connections only: another key's spent allowance is not this condition.
    // Day and reason are those of the row that holds the MAX.
    const denied = (await env.DB.prepare(`SELECT COALESCE(SUM(d.denials), 0) AS n, MAX(d.last_at), d.day, d.reason
      FROM admission_denials d JOIN credentials c ON c.id = d.credential_id
      WHERE d.user_id IN (SELECT value FROM json_each(?)) AND d.surface_grant = ? AND d.last_at >= ? AND ${blocked}`)
      .bind(JSON.stringify(member), row.surface_grant, row.since ?? "").first<{ n: number; day: string | null; reason: string | null }>())!;
    return {
      id: `service:${surfaceOf(row.surface_grant)}:unavailable`, object: { type: "service", id: surfaceOf(row.surface_grant) },
      condition: "service_unavailable", since: row.since,
      // Every blocked key waits only for an administrator to resume a paused connection.
      ...(row.paused === row.blocked ? { reason: "paused" } : {}),
      ...(denied.day && denied.reason ? { refusal: { day: denied.day, reason: denied.reason } } : {}),
      impact: { keys: row.blocked, liveKeys: row.keys, denials: denied.n }
    };
  }));
  return { items, checked: rows.length };
}

async function toolItems(env: Env) {
  const declared = runtimeInstallations(env);
  const rows = new Map((await env.DB.prepare("SELECT id, label, state, phase, credential_ref, updated_at FROM runtime_installations")
    .all<{ id: string; label: string; state: string; phase: string; credential_ref: string | null; updated_at: string }>()).results.map(row => [row.id, row]));
  const items: AttentionItem[] = [];
  for (const tool of declared) {
    const row = rows.get(tool.id);
    if (row?.state === "retired") continue;
    const condition: AttentionCondition | null = !row ? "unconfigured"
      : row.phase === "writing" ? "write_unconfirmed"
      : row.phase === "cleaning" ? "cleanup_incomplete"
      : row.state === "enabled" && !row.credential_ref ? "credential_not_ready" : null;
    if (condition) {
      items.push({ id: `tool:${tool.id}:${condition}`, object: { type: "tool", id: tool.id, label: row?.label ?? tool.label }, condition, since: row?.updated_at ?? null, impact: {} });
    }
  }
  return { items, checked: declared.length };
}

async function upstreamItems(env: Env) {
  const policy = await policySnapshot(env.DB);
  const proxyReady = egressProxyReady(env);
  const items: AttentionItem[] = [];
  const ids = Object.keys(UPSTREAMS) as UpstreamId[];
  for (const id of ids) {
    const egress = effectiveEgress(policy, UPSTREAMS[id].origin, false);
    if (egress === "proxy" && !proxyReady) {
      items.push({ id: `upstream:${id}:proxy_not_ready`, object: { type: "upstream", id }, condition: "proxy_not_ready", since: null, impact: {} });
      continue;
    }
    // The latest finished origin test through the egress in force now.
    const probe = await env.DB.prepare(`SELECT started, outcome FROM probes WHERE operation = 'L1' AND upstream = ? AND egress = ?
        AND finished IS NOT NULL ORDER BY started DESC LIMIT 1`).bind(id, egress).first<{ started: string; outcome: string }>();
    if (probe && probe.outcome !== "reached") {
      items.push({ id: `upstream:${id}:probe_failed`, object: { type: "upstream", id }, condition: "probe_failed", reason: probe.outcome, since: probe.started, impact: {} });
    }
  }
  return { items, checked: ids.length };
}

/**
 * Today's denials, one item per reason: accounts for account reasons, keys for key reasons. An
 * account stays only while what refused it still holds: a raised allowance, an opened service or a
 * reactivated account leaves its past refusals to the timeline, and so does disabling the account,
 * which no allowance or service would bring back.
 */
async function denialItems(env: Env, member: readonly string[] | null, now: Date): Promise<AttentionItem[]> {
  const scope = member ? { sql: " AND d.user_id IN (SELECT value FROM json_each(?4))", values: [JSON.stringify(member)] } : { sql: "", values: [] };
  const rows = (await env.DB.prepare(`SELECT d.reason, json_group_array(DISTINCT d.user_id) AS users, json_group_array(DISTINCT d.key_id) AS keys,
      json_group_array(DISTINCT d.surface_grant) AS surfaces, SUM(d.denials) AS denials, MIN(d.first_at) AS since,
      MIN(u.account_kind) AS account_kind, MIN(u.email) AS email, MIN(u.display_name) AS display_name
    FROM admission_denials d LEFT JOIN users u ON u.id = d.user_id WHERE d.day = ?1 AND d.reason IN (SELECT value FROM json_each(?2))${scope.sql}
      AND CASE d.reason
        WHEN 'surface_credit_exhausted' THEN u.status = 'active' AND ${sqlSurfaceExhausted("d.user_id", "d.surface_grant", "?3")}
        WHEN 'surface_disabled' THEN u.status = 'active' AND NOT ${sqlSurfaceEntitled("d.surface_grant", "d.user_id")}
        WHEN 'user_inactive' THEN u.status <> 'active'
        ELSE 1 END
    GROUP BY d.reason ORDER BY d.reason`)
    .bind(now.toISOString().slice(0, 10), JSON.stringify([...ACCOUNT_REASONS, ...KEY_REASONS]), monthlyPeriodStart(now), ...scope.values)
    .all<{ [K in keyof PersonIdentity]: PersonIdentity[K] | null } & { reason: string; users: string; keys: string; surfaces: string; denials: number; since: string }>()).results;
  return rows.map((row): AttentionItem => {
    const users = (JSON.parse(row.users) as string[]).sort();
    const keys = (JSON.parse(row.keys) as string[]).sort();
    const byKey = (KEY_REASONS as readonly string[]).includes(row.reason);
    const services = row.reason === "surface_credit_exhausted" || row.reason === "surface_disabled"
      ? (JSON.parse(row.surfaces) as string[]).map(surfaceOf).sort() : null;
    // One account's group holds its own identity; a group of several names none.
    const { account_kind, email, display_name } = row;
    const label = users.length === 1 && account_kind ? personLabel({ account_kind, email, display_name }) : undefined;
    return {
      id: `${byKey ? "api_keys" : "users"}:${row.reason}:denied_today`,
      object: byKey ? { type: "api_keys", ids: keys } : { type: "users", ids: users, ...(label === undefined ? {} : { label }) },
      condition: "denied_today", reason: row.reason, since: row.since,
      impact: { users: users.length, keys: keys.length, denials: row.denials, ...(services ? { services } : {}) }
    };
  });
}

async function expiringKeyItems(env: Env, member: readonly string[] | null, now: Date) {
  const scope = member ? { sql: " AND k.user_id IN (SELECT value FROM json_each(?))", values: [JSON.stringify(member)] } : { sql: "", values: [] };
  const live = await env.DB.prepare(`SELECT COUNT(*) AS n FROM api_keys k WHERE ${liveKeySql("k")}${scope.sql}`)
    .bind(now.toISOString(), ...scope.values).first<{ n: number }>();
  const rows = (await env.DB.prepare(`SELECT k.id, k.user_id, k.name, k.expires_at, u.account_kind, u.email, u.display_name
    FROM api_keys k JOIN users u ON u.id = k.user_id AND u.status = 'active' WHERE ${liveKeySql("k")} AND k.expires_at <= ?
      AND k.last_used_at >= ?${scope.sql} ORDER BY k.expires_at, k.id`)
    .bind(now.toISOString(), new Date(now.getTime() + EXPIRY_HORIZON_MS).toISOString(), new Date(now.getTime() - RECENT_USE_MS).toISOString(), ...scope.values)
    .all<PersonIdentity & { id: string; user_id: string; name: string; expires_at: string }>()).results;
  const [first] = rows;
  return {
    items: first ? [{
      id: "api_keys:expiring_in_use", object: { type: "api_keys", ids: rows.map(row => row.id) } as AttentionObject,
      condition: "expiring_in_use" as const, since: null, impact: { keys: rows.length, earliest: { id: first.id, userId: first.user_id, owner: personLabel(first), name: first.name, expiresAt: first.expires_at } }
    }] : [],
    checked: live?.n ?? 0
  };
}

async function serviceAccountItems(env: Env) {
  const rows = (await env.DB.prepare(`SELECT u.id, (o.owner_user_id IS NOT NULL AND m.status = 'active' AND m.account_kind = 'human') AS managed
    FROM users u LEFT JOIN service_account_owners o ON o.service_user_id = u.id LEFT JOIN users m ON m.id = o.owner_user_id
    WHERE u.account_kind = 'service' AND u.status = 'active' ORDER BY u.id`).all<{ id: string; managed: number }>()).results;
  const unmanaged = rows.filter(row => !row.managed).map(row => row.id);
  return {
    items: unmanaged.length ? [{ id: "users:no_manager", object: { type: "users", ids: unmanaged } as AttentionObject, condition: "no_manager" as const, since: null, impact: { users: unmanaged.length } }] : [],
    checked: rows.length
  };
}

async function countUsers(env: Env, member: readonly string[] | null): Promise<number> {
  if (member) return member.length;
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE status = 'active'").first<{ n: number }>())?.n ?? 0;
}
