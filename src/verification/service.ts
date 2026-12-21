import { consoleActor } from "../auth/actor";
import { fetchManualProvider } from "../proxy/adapter";
import { findEndUserAuthByKeyId, getUser } from "../auth/access-store";
import { assertKeyAdmits, verifyConsoleAccess } from "../auth/authenticate";
import { surfaceSource } from "../auth/credential-policy";
import { decodeKeyGrants, keyGrantsSql } from "../auth/key-grants";
import { CODEX_OAUTH } from "../auth/oauth";
import { assertSlotCredentialMetadata } from "../auth/slots";
import { XAI_SURFACE, xaiGrantedSql } from "../auth/xai-access";
import type { ConsolePrincipal } from "../auth/principal";
import { executeCodexPlan } from "../codex/execute";
import { executeGrokPlan } from "../grok/execute";
import { egressFetch } from "../egress/fetch";
import { POLICY_BOUND_MS, effectiveEgress, policySnapshot, switchEgress } from "../egress/settings";
import { HttpError } from "../errors";
import { listExecutionPlans } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import type { AppDependencies, RequestContext } from "../types";
import { attempt, type Evidence } from "./attempt";
import { catalog, scenarioFor } from "./catalog";

export type ProbeConnection = {
  connection: string;
  label: string;
  kind: string;
  generation: string;
  grant: string;
  keyId: string;
};
const forbidden = () =>
  new HttpError(403, "Verification unavailable", "authentication_error", "verification_forbidden");

/**
 * The bindings the actor could send a request through right now, each with the generation a probe
 * must keep: the actor's own keys as authentication admits them, each bound connection as slot
 * selection admits it (a personal one through the usable-connection view, a shared one by its
 * stored metadata), and the xAI grant. A member probes only personal connections; an administrator
 * may also probe shared ones bound to their own keys.
 */
export async function probeConnections(env: Env, user: ConsolePrincipal, now: Date): Promise<ProbeConnection[]> {
  const [owner, keys, bindings] = await Promise.all([
    getUser(env, user.id),
    env.DB.prepare(`SELECT id,status,expires_at,${keyGrantsSql("api_keys.id")} AS grants FROM api_keys WHERE user_id=?`)
      .bind(user.id)
      .all<{ id: string; status: "active" | "revoked"; expires_at: string; grants: string }>(),
    env.DB.prepare(
      `SELECT b.api_key_id AS keyId,b.surface_grant AS 'grant',c.id AS connection,c.label,c.kind,c.status,
      c.admission_state,c.capability_source,c.updated_at,p.credential_generation AS personal,
      ${xaiGrantedSql("k.user_id", "c.id")} AS xai
      FROM api_keys k JOIN api_key_surface_credentials b ON b.api_key_id=k.id JOIN credentials c ON c.id=b.credential_id
      LEFT JOIN usable_personal_codex_connections p ON p.credential_id=c.id AND p.owner_user_id=k.user_id AND p.client_id=?
      WHERE k.user_id=? ORDER BY k.created_at`,
    )
      .bind(CODEX_OAUTH.clientId, user.id)
      .all<{
        keyId: string; grant: string; connection: string; label: string; kind: string; status: string;
        admission_state: "enabled" | "paused"; capability_source: string; updated_at: string;
        personal: number | null; xai: number;
      }>(),
  ]);
  const ownKeys = new Map(keys.results.map((key) => [key.id, { ...key, grants: decodeKeyGrants(key.grants) }]));
  const admits = (keyId: string, grant: string) => {
    const apiKey = ownKeys.get(keyId);
    try {
      return !!apiKey && !!assertKeyAdmits({ apiKey, user: owner }, grant, now);
    } catch {
      return false;
    }
  };
  const usable = bindings.results.flatMap((row): ProbeConnection[] => {
    if (!admits(row.keyId, row.grant) || (row.grant === XAI_SURFACE && !row.xai)) return [];
    const choice = { connection: row.connection, label: row.label, kind: row.kind, grant: row.grant, keyId: row.keyId };
    if (row.kind === "personal") return row.personal === null ? [] : [{ ...choice, generation: String(row.personal) }];
    if (user.role !== "admin") return [];
    try {
      assertSlotCredentialMetadata(surfaceSource(row.grant), row);
    } catch {
      return [];
    }
    return [{ ...choice, generation: row.updated_at }];
  });
  return [...new Map(usable.map((r) => [r.connection + r.grant, r])).values()];
}

export async function verification(
  request: Request,
  env: Env,
  user: ConsolePrincipal,
  deps: AppDependencies,
  body: Record<string, unknown>,
) {
  const db = env.DB;
  const admin = user.role === "admin";
  const policy = await policySnapshot(db, true);
  const items = catalog(policy);
  const plans = listExecutionPlans();
  const choices = await probeConnections(env, user, deps.now());
  const now = deps.now().getTime();
  if (request.method === "GET") {
    const history = await db
      .prepare(
        `WITH ranked AS (SELECT *,ROW_NUMBER() OVER
      (PARTITION BY operation,upstream,connection,egress,generation,revision,outcome='success' ORDER BY started DESC) AS n
      FROM probes WHERE actor=? OR (?=1 AND operation IN ('L1','L2')))
      SELECT operation,upstream,connection,egress,generation,revision,colo,started,finished,status,outcome FROM ranked WHERE n=1 ORDER BY started DESC LIMIT 1000`,
      )
      .bind(user.id, Number(admin))
      .all<Omit<Evidence, "started" | "finished"> & { started: string; finished: string | null }>()
      .then(result => ({ results: result.results.map(row => ({
        ...row, started: Date.parse(row.started), finished: row.finished === null ? null : Date.parse(row.finished)
      })) }));
    const traffic = admin
      ? (
          await db
            .prepare(
              `SELECT plan_id,egress,COUNT(*) AS total,SUM(status='ok') AS ok
      FROM request_audit WHERE created_at>=? AND egress IS NOT NULL AND is_probe=0 GROUP BY plan_id,egress`,
            )
            .bind(new Date(now - 86400000).toISOString())
            .all<{ plan_id: string; egress: string; total: number; ok: number }>()
        ).results
      : [];
    return {
      items,
      choices: choices.map(({ connection, label, kind, generation, grant }) => ({
        connection,
        label,
        kind,
        generation,
        grant,
      })),
      history: history.results
        .filter((row) => row.operation === "L1" || choices.some((c) => c.connection === row.connection))
        .map((row) => ({
          ...row,
          outcome: !row.finished && row.started < now - 15000 ? "timeout" : row.outcome,
        })),
      origins: admin
        ? Object.values(UPSTREAMS).map((u) => {
            const setting = policy.get(u.origin);
            const ids = new Set(plans.filter((p) => p.upstream.id === u.id).map((p) => p.id));
            return {
              id: u.id,
              seq: setting?.seq ?? 0,
              egress: effectiveEgress(policy, u.origin, false),
              // A stored change reaches every isolate within the snapshot bound.
              settledAt: setting ? setting.changed + POLICY_BOUND_MS : null,
              traffic: traffic.filter((t) => ids.has(t.plan_id)),
            };
          })
        : [],
    };
  }
  const { action, upstream, egress, operation, connection, generation, revision, seq } = body;
  if (
    request.method !== "POST" ||
    body.confirm !== true ||
    typeof upstream !== "string" ||
    !Object.hasOwn(UPSTREAMS, upstream) ||
    (egress !== "direct" && egress !== "proxy") ||
    (!admin && action !== "verify") ||
    Object.keys(body).some(
      (k) =>
        ![
          "action",
          "upstream",
          "egress",
          "operation",
          "connection",
          "generation",
          "revision",
          "seq",
          "confirm",
        ].includes(k),
    )
  )
    throw forbidden();
  const u = UPSTREAMS[upstream as UpstreamId];
  const check = async () => {
    const active = await verifyConsoleAccess(request, env, deps.now());
    if (active?.id !== user.id || active.role !== user.role || active.sessionEpoch !== user.sessionEpoch)
      throw forbidden();
  };
  await check();
  if (action === "switch" || action === "restore") {
    if (typeof seq !== "number") throw forbidden();
    await switchEgress(env, consoleActor(user, null), u.id, action === "restore" ? null : egress, seq, now);
    return { done: true };
  }
  const scope = {
    actor: user.id,
    upstream: u.id,
    egress,
    colo: String(request.cf?.colo ?? "local").slice(0, 8),
  } as const;
  const context: RequestContext = { requestId: crypto.randomUUID(), startedAt: now };
  const fetcher = egressFetch(env, deps.fetch, { once: { origin: u.origin, egress }, context });
  if (action === "L1") {
    const path = plans.find((p) => p.upstream.id === u.id && scenarioFor(p))?.upstream.path ?? "/";
    await attempt(
      db,
      { ...scope, operation: "L1", generation: "", connection: "", revision: "1" },
      "L1",
      deps.now,
      (signal) =>
        fetchManualProvider(
          new Request(u.origin + path, { signal }),
          { ...deps, fetch: fetcher },
          u.origin + path,
          new Headers({ Accept: "application/json" }),
        ),
    );
    return { done: true };
  }
  const item = items.find((i) => i.id === operation && i.upstream === u.id);
  const plan = plans.find((p) => p.id === item?.id);
  const choice = choices.find(
    (c) => c.connection === connection && c.generation === generation && c.grant === plan?.surfaceGrant,
  );
  if (
    !choice ||
    !plan ||
    !item?.route?.scenario ||
    (plan.personalOnly && choice.kind !== "personal") ||
    (action !== "verify" && action !== "L2") ||
    (action === "verify" && (item.egress !== egress || revision !== item.route.revision)) ||
    (action === "L2" && !plan.id.endsWith(".models"))
  )
    throw forbidden();
  await attempt(
    db,
    {
      ...scope,
      operation: action === "verify" ? plan.id : "L2",
      connection: choice.connection,
      generation: choice.generation,
      revision: item.route.revision,
    },
    item.route.scenario,
    deps.now,
    async (signal) => {
      const candidate = await findEndUserAuthByKeyId(env, choice.keyId);
      if (candidate?.apiKey.user_id !== user.id) throw forbidden();
      const auth = assertKeyAdmits(candidate, choice.grant, deps.now());
      context.probe = true;
      const url =
        "https://" +
        plan.hostname +
        plan.path +
        (plan.id === "codex.voices" ? "?voice_mode=wingman&spoken_language=en" : "");
      const execute = plan.executor === "codex" ? executeCodexPlan : executeGrokPlan;
      const pending: Promise<unknown>[] = [];
      const send: typeof fetch = async (input, init) => {
        await check();
        // Admission already bound a credential: it must be the chosen connection at the chosen
        // generation, and the binding must still be usable now.
        const admitted = context.credential;
        if (
          admitted?.id !== choice.connection ||
          (choice.kind === "personal" && String(admitted.generation) !== choice.generation) ||
          !(await probeConnections(env, user, deps.now())).some(
            (c) =>
              c.connection === choice.connection && c.generation === choice.generation && c.keyId === choice.keyId,
          ) ||
          signal.aborted
        )
          throw forbidden();
        return fetcher(input, { ...init, signal, redirect: "manual" });
      };
      const response = await execute(
        new Request(url, { signal }),
        env,
        {
          waitUntil: (p) => {
            pending.push(p);
          },
        },
        { ...deps, fetch: send },
        context,
        auth,
        plan,
      );
      await Promise.all(pending);
      return response;
    },
  );
  return { done: true };
}
