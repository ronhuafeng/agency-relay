import { fetchManualProvider } from "../proxy/adapter";
import { getApiKeyById, getUser } from "../auth/access-store";
import { parseApiKeyScopes, verifyConsoleAccess } from "../auth/authenticate";
import type { ConsolePrincipal } from "../auth/principal";
import { executeCodexPlan } from "../codex/execute";
import { executeGrokPlan } from "../grok/execute";
import { egressFetch } from "../egress/fetch";
import { policySnapshot, switchEgress } from "../egress/settings";
import { HttpError } from "../errors";
import { listExecutionPlans } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import type { AppDependencies, RequestContext } from "../types";
import { attempt, type Evidence } from "./attempt";
import { catalog, scenarioFor } from "./catalog";

type Connection = {
  connection: string;
  label: string;
  kind: string;
  generation: string;
  grant: string;
  keyId: string;
};
const forbidden = () =>
  new HttpError(403, "Verification unavailable", "authentication_error", "verification_forbidden");
async function connections(env: Env, user: ConsolePrincipal, now: Date) {
  const rows = await env.DB.prepare(
    `SELECT c.id AS connection,c.label,c.kind,
    COALESCE(CAST(p.credential_generation AS TEXT),c.updated_at) AS generation,
    b.surface_grant AS 'grant',k.id AS keyId,k.scopes FROM api_keys k
    JOIN api_key_surface_credentials b ON b.api_key_id=k.id JOIN credentials c ON c.id=b.credential_id
    LEFT JOIN usable_personal_codex_connections p ON p.credential_id=c.id AND p.owner_user_id=k.user_id
    WHERE k.user_id=? AND k.status='active' AND k.expires_at>? AND k.revoked_at IS NULL
    AND c.status IN ('active','retiring') AND c.admission_state='enabled'
    AND ((c.kind='personal' AND p.credential_generation IS NOT NULL) OR (c.kind='shared' AND ?='admin'))
    AND (b.surface_grant!='surface:xai' OR EXISTS (SELECT 1 FROM xai_connection_access g
      WHERE g.user_id=k.user_id AND g.credential_id=c.id AND g.granted=1)) ORDER BY k.created_at`,
  )
    .bind(user.id, now.toISOString(), user.role)
    .all<Connection & { scopes: string }>();
  return [
    ...new Map(
      rows.results
        .filter((r) => parseApiKeyScopes(r.scopes).includes(r.grant))
        .map((r) => [r.connection + r.grant, r]),
    ).values(),
  ];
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
  const choices = await connections(env, user, deps.now());
  const now = deps.now().getTime();
  if (request.method === "GET") {
    const history = await db
      .prepare(
        `WITH ranked AS (SELECT *,ROW_NUMBER() OVER
      (PARTITION BY operation,upstream,connection,egress,generation,revision,outcome='success' ORDER BY started DESC) AS n
      FROM verification_audit WHERE actor=? OR (?=1 AND operation IN ('L1','L2')))
      SELECT operation,upstream,connection,egress,generation,revision,colo,started,finished,status,outcome FROM ranked WHERE n=1 ORDER BY started DESC LIMIT 1000`,
      )
      .bind(user.id, Number(admin))
      .all<Evidence>();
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
              selection: setting?.selection ?? null,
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
    await switchEgress(db, user.id, u.id, action === "restore" ? null : egress, seq, now);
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
      const apiKey = await getApiKeyById(env, choice.keyId);
      const actor = await getUser(env, user.id);
      if (
        !actor ||
        actor.status !== "active" ||
        !apiKey ||
        apiKey.user_id !== actor.id ||
        apiKey.status !== "active" ||
        apiKey.expires_at <= deps.now().toISOString() ||
        !parseApiKeyScopes(apiKey.scopes).includes(choice.grant)
      )
        throw forbidden();
      context.verification = {
        connection: choice.connection,
        generation: choice.kind === "personal" ? Number(choice.generation) : undefined,
      };
      const url =
        "https://" +
        plan.hostname +
        plan.path +
        (plan.id === "codex.voices" ? "?voice_mode=wingman&spoken_language=en" : "");
      const execute = plan.protocol === "openai/codex" ? executeCodexPlan : executeGrokPlan;
      const pending: Promise<unknown>[] = [];
      const send: typeof fetch = async (input, init) => {
        await check();
        if (
          !(await connections(env, user, deps.now())).some(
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
        { apiKey, user: actor },
        plan,
      );
      await Promise.all(pending);
      return response;
    },
  );
  return { done: true };
}
