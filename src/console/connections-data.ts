import type { CredentialRow } from "../auth/credentials";
import { surfaceSource, type CapabilitySource } from "../auth/credential-policy";
import { CATALOG_OPERATIONS } from "../catalog/catalog";
import { connectionTestCurrent, readConnectionTest, type ConnectionTest } from "../catalog/records";
import { policySnapshot, type Policy } from "../egress/settings";
import type { UpstreamEgress } from "../plans/upstreams";
import { probeOutcomeAt } from "../verification/attempt";
import { connectionTestTargets } from "../verification/catalog";
import { boundKeyImpactSql, readConnectionAttention, readServiceAttention, type AttentionItem } from "./attention";
import { liveKeySql } from "../auth/key-state";
import type { AccountKind } from "../auth/types";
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

/** A connection test in one word of the design's connection-test family. */
export function connectionTestWord(test: Pick<ConnectionTestFact, "outcome" | "current">): { tone: "ok" | "bad" | "warn" | "no"; label: string } {
  if (test.outcome === "running") return { tone: "no", label: "测试中" };
  if (!test.current) return { tone: "no", label: test.outcome === "success" ? "通过（已过时）" : "未通过（已过时）" };
  if (test.outcome === "success") return { tone: "ok", label: "通过" };
  if (test.outcome === "conditions") return { tone: "warn", label: "需要条件" };
  return { tone: "bad", label: "未通过" };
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
}

export async function loadConnectionList(env: Env, credentials: readonly CredentialRow[], now: Date): Promise<ConnectionListFacts> {
  const [connections, services] = await Promise.all([summaries(env, credentials, now), readServiceAttention(env)]);
  return { connections, unservedDefaults: services.flatMap(item => item.object.type === "service" ? [item.object.id] : []) };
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
  /** Whether the viewer holds a live key bound to the connection, which the test service requires. */
  testable: boolean;
  created: { at: string; actor: string | null };
  /** The latest records; read only for the page's 时间线 tab. */
  timeline: TimelinePageModel | null;
}

export async function loadConnectionDetail(env: Env, credential: CredentialRow, viewerId: string | null, now: Date, withTimeline: boolean): Promise<ConnectionDetailFacts> {
  const id = credential.id;
  const [connections, accounts, xai, testable, created, timeline, policy] = await Promise.all([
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
    viewerId ? env.DB.prepare(`SELECT 1 AS ok FROM api_key_surface_credentials b JOIN api_keys k ON k.id = b.api_key_id
      WHERE b.credential_id = ? AND k.user_id = ? AND ${liveKeySql("k")} LIMIT 1`).bind(id, viewerId, now.toISOString()).first<{ ok: number }>() : null,
    env.DB.prepare(`SELECT x.at, u.account_kind, u.email, u.display_name
      FROM control_change_subjects s JOIN control_changes x ON x.id = s.change_id LEFT JOIN users u ON u.id = x.actor_user_id
      WHERE s.subject_type = 'credential' AND s.subject_id = ? AND x.action IN ('credential.chatgpt_create', 'credential.grok_create')
      ORDER BY s.at ASC LIMIT 1`).bind(id).first<{ at: string; account_kind: AccountKind | null; email: string | null; display_name: string | null }>(),
    withTimeline ? loadTimelinePage(env, { role: "admin" }, { subject: ["credential", id], limit: OBJECT_TIMELINE_LIMIT, ownPage: true }, now) : null,
    policySnapshot(env.DB, true)
  ]);
  const target = connectionTestTargets(policy, credential.capability_source)[0];
  return {
    summary: connections[id]!,
    accounts: { members: accounts?.members ?? 0, services: accounts?.services ?? 0 },
    xaiAccounts: xai,
    operations: connectionServices(credential.capability_source).map(service => ({ service,
      count: CATALOG_OPERATIONS.filter(operation => operation.connected && operation.surface === service && !operation.personalOnly).length })),
    testTarget: target ? { egress: target.egress } : null,
    testable: Boolean(testable),
    // The operator bearer has no account: its creations name no one.
    created: { at: created?.at ?? credential.created_at, actor: created?.account_kind ? personLabel({ ...created, account_kind: created.account_kind }) : null },
    timeline
  };
}
