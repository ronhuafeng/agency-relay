import type { CredentialRow } from "../auth/credentials";
import { readDailyUsageSettings } from "../codex/daily-usage";
import { credentialServes, surfaceSource, type CapabilitySource, type CredentialStatus } from "../auth/credential-policy";
import { CATALOG_OPERATIONS } from "../catalog/catalog";
import { connectionTestCurrent, readConnectionTest, type ConnectionTest } from "../catalog/records";
import { policySnapshot, type Policy } from "../egress/settings";
import type { UpstreamEgress } from "../plans/upstreams";
import { probeOutcomeAt } from "../verification/attempt";
import { connectionTestPlan, connectionTestTargets } from "../verification/catalog";
import { probeConnections } from "../verification/service";
import type { SurfaceId } from "../plans/execution-plans";
import { humanStatusLabel, projectStoredState } from "./auth-management";
import { boundKeyImpactSql, readConnectionAttention, readServiceAttention, type AttentionItem } from "./attention";
import { liveKeySql } from "../auth/key-state";
import { personLabel, type PersonIdentity } from "./format";
import { PRODUCT_ACCESS, type ProductAccessId } from "./client-setup";
import { loadTimelinePage, OBJECT_TIMELINE_LIMIT, type TimelinePageModel } from "./timeline-data";

/**
 * What the connection pages say beside each shared connection's own row: whether it is serving
 * (its conditions, latest successful request and latest connection test) and whom it affects
 * (bound keys and accounts, the services it is the new-key default for, accounts with xAI access).
 */

/** The services a connection of this source serves. */
export function connectionServices(source: CapabilitySource): ProductAccessId[] {
  return (Object.keys(PRODUCT_ACCESS) as ProductAccessId[]).filter(id => surfaceSource(PRODUCT_ACCESS[id].grant) === source);
}

export interface ConnectionTestFact {
  at: string;
  /** `running` while the probe can still finish, `timeout` once it cannot; otherwise the recorded outcome (`success`, `denied`, …). */
  outcome: string;
  status: number | null;
  /** Whether the test still speaks for the connection: same generation, egress and route revision. */
  current: boolean;
}

/** A connection's latest test as of now. A shared connection's generation is its row's last update, as the test service records it. */
export function connectionTestFact(test: ConnectionTest | null, connection: { source: CapabilitySource; generation: string }, policy: Policy, now: Date): ConnectionTestFact | null {
  if (!test) return null;
  return { at: test.at, outcome: probeOutcomeAt(test, now), status: test.status, current: connectionTestCurrent(test, connection, policy) };
}

/** The surface the reader's connection test reads through, or why they cannot run one. */
export type ConnectionTestAccess = { surface: SurfaceId } | { blocked: string };

/**
 * Whether the reader can test a connection now: the one rule of the connection page and the
 * catalog. `choices` are the bindings the test service admits for the reader (`probeConnections`).
 */
export function connectionTestAccess(
  connection: { id: string; source: CapabilitySource; status: CredentialStatus; admission: "enabled" | "paused" }, choices: readonly { connection: string; grant: string }[]
): ConnectionTestAccess {
  const surface = connectionServices(connection.source).find(id => {
    const plan = connectionTestPlan(id);
    return plan && choices.some(choice => choice.connection === connection.id && choice.grant === plan.surfaceGrant);
  });
  if (surface) return { surface };
  // A test goes through real admission: the connection must serve first, then the reader needs their own key.
  if (!credentialServes(connection.status)) return { blocked: `${humanStatusLabel(projectStoredState(connection.status, null, 0))}，恢复后才能测试` };
  if (connection.admission === "paused") return { blocked: "已暂停接收请求，恢复后才能测试" };
  return { blocked: "测试需要你自己的、绑定到这条连接的有效密钥" };
}

export interface ConnectionSummary {
  /** Live keys bound to the connection, and their distinct accounts. */
  keys: number;
  users: number;
  lastOk: string | null;
  test: ConnectionTestFact | null;
  /** The attention conditions that hold for it now. */
  conditions: AttentionItem[];
}

export interface ConnectionListFacts {
  connections: Readonly<Record<string, ConnectionSummary>>;
  /** Services whose new-key default cannot serve. */
  unservedDefaults: readonly string[];
  /** ChatGPT connections whose daily limit now refuses requests. */
  dailyLimitReached: readonly string[];
}

export async function loadConnectionList(env: Env, credentials: readonly CredentialRow[], now: Date): Promise<ConnectionListFacts> {
  const chatgpt = credentials.filter(credential => credential.capability_source === "chatgpt");
  const [connections, services, reached] = await Promise.all([
    summaries(env, credentials, now), readServiceAttention(env),
    // Settings that cannot be read are reported on the connection's own page.
    Promise.all(chatgpt.map(credential => readDailyUsageSettings(env, credential, now).then(settings => settings.reached, () => false)))
  ]);
  return { connections, dailyLimitReached: chatgpt.flatMap((credential, index) => reached[index] ? [credential.id] : []), unservedDefaults: services.flatMap(item => item.object.type === "service" ? [item.object.id] : []) };
}

async function summaries(env: Env, credentials: readonly CredentialRow[], now: Date): Promise<Record<string, ConnectionSummary>> {
  const ids = JSON.stringify(credentials.map(credential => credential.id));
  const [rows, attention, policy, tests] = await Promise.all([
    env.DB.prepare(`SELECT c.id, ${boundKeyImpactSql("c.id", "?2")},
        (SELECT r.created_at FROM request_audit r WHERE r.credential_id = c.id AND r.status = 'ok' AND r.is_probe = 0
          ORDER BY r.created_at DESC LIMIT 1) AS last_ok
      FROM credentials c WHERE c.id IN (SELECT value FROM json_each(?1))`).bind(ids, now.toISOString())
      .all<{ id: string; keys: number; users: number; last_ok: string | null }>(),
    readConnectionAttention(env, now),
    policySnapshot(env.DB, true),
    Promise.all(credentials.map(credential => readConnectionTest(env, credential.id)))
  ]);
  const connections: Record<string, ConnectionSummary> = {};
  credentials.forEach((credential, index) => {
    const row = rows.results.find(candidate => candidate.id === credential.id);
    connections[credential.id] = {
      keys: row?.keys ?? 0, users: row?.users ?? 0, lastOk: row?.last_ok ?? null,
      test: connectionTestFact(tests[index] ?? null, { source: credential.capability_source, generation: credential.updated_at }, policy, now),
      conditions: attention.filter(item => item.object.type === "credential" && item.object.id === credential.id)
    };
  });
  return connections;
}

export interface ConnectionDetailFacts {
  summary: ConnectionSummary;
  /** Accounts behind the bound keys, by kind. */
  accounts: { members: number; services: number };
  /** For a Grok connection: the accounts granted xAI access through it. */
  xaiAccounts: Array<{ id: string; label: string }> | null;
  /** Connected operations a shared connection of this source can serve, per service. */
  operations: Array<{ service: ProductAccessId; count: number }>;
  /** Where the connection test reads, or null when this source has no test. */
  testTarget: { egress: UpstreamEgress } | null;
  /** Why the viewer cannot run the test now; null when they can. */
  testBlocked: string | null;
  /** The latest records; read only for the page's 时间线 tab. */
  timeline: TimelinePageModel | null;
}

export async function loadConnectionDetail(env: Env, credential: CredentialRow, viewerId: string | null, now: Date, withTimeline: boolean): Promise<ConnectionDetailFacts> {
  const id = credential.id;
  const [connections, accounts, xai, choices, timeline, policy] = await Promise.all([
    summaries(env, [credential], now),
    env.DB.prepare(`SELECT COALESCE(SUM(u.account_kind = 'human'), 0) AS members, COALESCE(SUM(u.account_kind = 'service'), 0) AS services
      FROM users u WHERE u.id IN (SELECT k.user_id FROM api_key_surface_credentials b JOIN api_keys k ON k.id = b.api_key_id
        WHERE b.credential_id = ? AND ${liveKeySql("k")})`).bind(id, now.toISOString()).first<{ members: number; services: number }>(),
    credential.capability_source === "grok"
      ? env.DB.prepare(`SELECT u.id, u.account_kind, u.email, u.display_name FROM xai_connection_access g JOIN users u ON u.id = g.user_id
          WHERE g.credential_id = ? AND g.granted = 1`).bind(id).all<PersonIdentity & { id: string }>()
          .then(result => result.results.map(row => ({ id: row.id, label: personLabel(row) }))
            .sort((a, b) => a.label === b.label ? (a.id < b.id ? -1 : 1) : a.label < b.label ? -1 : 1))
      : null,
    viewerId ? probeConnections(env, { id: viewerId, role: "admin" }, now) : [],
    withTimeline ? loadTimelinePage(env, { role: "admin" }, { subject: ["credential", id], limit: OBJECT_TIMELINE_LIMIT, ownPage: true }, now) : null,
    policySnapshot(env.DB, true)
  ]);
  const target = connectionTestTargets(policy, credential.capability_source)[0];
  const test = connectionTestAccess({ id, source: credential.capability_source, status: credential.status, admission: credential.admission_state }, choices);
  return {
    summary: connections[id]!,
    accounts: { members: accounts?.members ?? 0, services: accounts?.services ?? 0 },
    xaiAccounts: xai,
    operations: connectionServices(credential.capability_source).map(service => ({ service,
      count: CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === service && !operation.personalOnly).length })),
    testTarget: target ? { egress: target.egress } : null,
    testBlocked: "blocked" in test ? test.blocked : null,
    timeline
  };
}
