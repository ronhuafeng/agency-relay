import { CODEX_OAUTH } from "./oauth";
import { personalCodexUnavailable, personalCodexUsableSql } from "./personal-codex-eligibility";
import { nowIso } from "../crypto";
import { d1ChangeCount } from "../records";
import { getUser } from "./access-store";
import { operatorAuditStatement } from "./audit";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql, type Actor } from "./actor";
import { HttpError, userNotFound } from "../errors";
import { ISSUABLE_SURFACE_GRANTS, PROVIDER_RELAY_PROFILES, type ExecutionPlan } from "../plans/execution-plans";

import { XAI_SURFACE, xaiAccessDenied } from "./xai-access";

export type CreditSurfaceId = keyof typeof PROVIDER_RELAY_PROFILES;
/** Every issuable surface, in the order of the provider relay profiles. */
export const CREDIT_SURFACE_IDS = Object.keys(PROVIDER_RELAY_PROFILES) as CreditSurfaceId[];
export type SurfaceGrant = ExecutionPlan["surfaceGrant"];
/** Regular-expression alternation of the surface ids, for route grammars. */
export const CREDIT_SURFACE_PATTERN = CREDIT_SURFACE_IDS.join("|");
export function isCreditSurfaceId(value: string): value is CreditSurfaceId {
  return Object.hasOwn(PROVIDER_RELAY_PROFILES, value);
}
export const CREDIT_SURFACE_GRANTS: SurfaceGrant[] = CREDIT_SURFACE_IDS.map(id => PROVIDER_RELAY_PROFILES[id].surfaceGrant);
export type CreditSource = "personal" | "organization";
export type CreditMode = "unlimited" | "limited" | "disabled";

export const XAI_SHARED_PROVIDER_AUTHORITY =
  "Access to the shared provider team requires a separate grant on the selected xAI connection. A quota does not isolate team resources.";

export interface SurfaceCreditPolicyRow {
  user_id: string;
  surface_grant: SurfaceGrant;
  mode: CreditMode;
  /** Set exactly when the mode is limited. */
  monthly_allowance: number | null;
  created_at: string;
  updated_at: string;
}

export interface SurfaceCreditState {
  user_id: string;
  surface_grant: SurfaceGrant;
  mode: CreditMode;
  monthly_allowance: number | null;
  source: CreditSource;
  period_start: string;
  reset_at: string;
  consumed_credits: number;
  admitted_attempts: number;
  last_seen_at: string | null;
  remaining_credits: number | null;
  /** The period's admission records. Their credits sum to `consumed_credits`. */
  reconciliation: {
    recorded_admission_credits: number;
    terminal_confirmed_credits: number;
    terminal_unconfirmed_credits: number;
    charged_admissions: number;
    terminal_confirmed_admissions: number;
  };
}

/**
 * The policy in force for a person on a surface: their own policy replaces the organization
 * default as a whole. The organization default is a limited allowance and exists for every
 * surface. `user` and `surface` are SQL expressions; `user` appears once.
 */
function resolvedPolicySql(user: string, surface: string): string {
  return `(SELECT mode, monthly_allowance, source FROM (
    SELECT mode, monthly_allowance, 'personal' AS source, 0 AS rank FROM user_surface_credit_policies
    WHERE user_id = ${user} AND surface_grant = ${surface}
    UNION ALL
    SELECT 'limited', monthly_allowance, 'organization', 1 FROM organization_surface_credit_defaults
    WHERE surface_grant = ${surface}
  ) ORDER BY rank LIMIT 1)`;
}
/** Resolved mode and cap for user ?1 on surface ?2. The cap is set only for a limited mode. */
const RESOLVED_MODE = `(SELECT mode FROM ${resolvedPolicySql("?1", "?2")})`;
const RESOLVED_ALLOWANCE = `(SELECT monthly_allowance FROM ${resolvedPolicySql("?1", "?2")})`;

/** Positive issuance is allowed for explicit Unlimited or a positive finite cap. Binds the user once. */
export function sqlSurfaceEntitled(surfaceExpression: string): string {
  return `(COALESCE((SELECT mode = 'unlimited' OR (mode = 'limited' AND monthly_allowance > 0)
    FROM ${resolvedPolicySql("?", surfaceExpression)}), 0) = 1)`;
}

export function surfaceGrantForCreditId(surfaceId: string): `surface:${CreditSurfaceId}` {
  if (!isCreditSurfaceId(surfaceId)) {
    throw new HttpError(400, `Surface must be ${CREDIT_SURFACE_IDS.join(", ")}`, "invalid_request_error", "invalid_surface");
  }
  const grant = `surface:${surfaceId}` as `surface:${CreditSurfaceId}`;
  if (!ISSUABLE_SURFACE_GRANTS.has(grant)) {
    throw new HttpError(400, "Surface is not issuable", "invalid_request_error", "invalid_surface");
  }
  return grant;
}

export async function getSurfaceCreditPolicy(
  env: Env,
  userId: string,
  surfaceGrant: SurfaceGrant
): Promise<SurfaceCreditPolicyRow | null> {
  return env.DB.prepare(
    `SELECT user_id, surface_grant, mode, monthly_allowance, created_at, updated_at
     FROM user_surface_credit_policies
     WHERE user_id = ? AND surface_grant = ?
     LIMIT 1`
  ).bind(userId, surfaceGrant).first<SurfaceCreditPolicyRow>();
}

export async function listSurfaceCreditStates(
  env: Env,
  now: Date,
  userId: string
): Promise<SurfaceCreditState[]> {
  const periodStart = monthlyPeriodStart(now);
  const resetAt = monthlyResetAt(now);
  const result = await env.DB.prepare(
    `WITH admissions AS (
       SELECT surface_grant, SUM(credit_charge) AS credits,
         SUM(CASE WHEN terminal_confirmed = 1 THEN credit_charge ELSE 0 END) AS confirmed_credits,
         COUNT(*) AS attempts, SUM(terminal_confirmed) AS confirmed_attempts
       FROM credit_admissions WHERE user_id = ?1 AND period_start = ?2
       GROUP BY surface_grant
     ), resolved AS (
       SELECT surfaces.value AS surface_grant, surfaces.key AS position,
         (SELECT mode FROM ${resolvedPolicySql("?1", "surfaces.value")}) AS mode,
         (SELECT monthly_allowance FROM ${resolvedPolicySql("?1", "surfaces.value")}) AS monthly_allowance,
         (SELECT source FROM ${resolvedPolicySql("?1", "surfaces.value")}) AS source
       FROM json_each(?3) AS surfaces
     )
     SELECT
       resolved.surface_grant, resolved.mode, resolved.monthly_allowance, resolved.source,
       COALESCE(usage.consumed_credits, 0) AS consumed_credits,
       COALESCE(usage.admitted_attempts, 0) AS admitted_attempts,
       usage.last_seen_at AS last_seen_at,
       COALESCE(admissions.credits, 0) AS recorded_admission_credits,
       COALESCE(admissions.confirmed_credits, 0) AS terminal_confirmed_credits,
       COALESCE(admissions.attempts, 0) AS charged_admissions,
       COALESCE(admissions.confirmed_attempts, 0) AS terminal_confirmed_admissions
     FROM resolved
     LEFT JOIN user_surface_credit_usage AS usage
       ON usage.user_id = ?1 AND usage.surface_grant = resolved.surface_grant AND usage.period_start = ?2
     LEFT JOIN admissions ON admissions.surface_grant = resolved.surface_grant
     ORDER BY resolved.position`
  ).bind(userId, periodStart, JSON.stringify(CREDIT_SURFACE_GRANTS)).all<{
    surface_grant: SurfaceGrant;
    mode: CreditMode | null;
    monthly_allowance: number | null;
    source: CreditSource | null;
    consumed_credits: number;
    admitted_attempts: number;
    last_seen_at: string | null;
    recorded_admission_credits: number;
    terminal_confirmed_credits: number;
    charged_admissions: number;
    terminal_confirmed_admissions: number;
  }>();
  return (result.results ?? []).map((row) => {
    if (row.mode === null || row.source === null) throw creditReadUnavailable();
    const consumed = finiteAllowance(row.consumed_credits);
    const allowance = row.monthly_allowance === null ? null : finiteAllowance(row.monthly_allowance);
    const recorded = finiteAllowance(row.recorded_admission_credits);
    const confirmed = finiteAllowance(row.terminal_confirmed_credits);
    return {
      user_id: userId,
      surface_grant: row.surface_grant,
      mode: row.mode,
      monthly_allowance: row.mode === "limited" ? allowance : null,
      source: row.source,
      period_start: periodStart,
      reset_at: resetAt,
      consumed_credits: consumed,
      admitted_attempts: finiteAllowance(row.admitted_attempts),
      last_seen_at: row.last_seen_at,
      remaining_credits: row.mode === "limited" && allowance !== null ? Math.max(0, allowance - consumed) : null,
      reconciliation: {
        recorded_admission_credits: recorded,
        terminal_confirmed_credits: confirmed,
        terminal_unconfirmed_credits: finiteAllowance(recorded - confirmed),
        charged_admissions: finiteAllowance(row.charged_admissions),
        terminal_confirmed_admissions: finiteAllowance(row.terminal_confirmed_admissions)
      }
    };
  });
}

export async function listOrganizationCreditDefaults(env: Env): Promise<Array<{
  surface_grant: SurfaceGrant;
  monthly_allowance: number;
  shared_provider_authority?: string;
}>> {
  const result = await env.DB.prepare(
    `SELECT surface_grant, monthly_allowance
     FROM organization_surface_credit_defaults
     ORDER BY surface_grant`
  ).all<{ surface_grant: SurfaceGrant; monthly_allowance: number }>();
  return (result.results ?? []).map((row) => withXaiAuthority({
    surface_grant: row.surface_grant,
    monthly_allowance: finiteAllowance(row.monthly_allowance)
  }));
}

export async function commitPersonalCreditPolicy(
  env: Env,
  actor: Actor,
  input: {
    user_id: string;
    surface_grant: SurfaceGrant;
    mode?: CreditMode;
    monthly_allowance: number | null;
    previous_mode?: CreditMode | null;
    previous_monthly_allowance: number | null;
  },
  now = new Date()
): Promise<SurfaceCreditState> {
  const mode = input.mode ?? "limited";
  if (mode === "limited") {
    if (input.monthly_allowance === null) {
      throw new HttpError(400, "A limited policy needs a monthly allowance.", "invalid_request_error", "invalid_monthly_allowance");
    }
    assertMonthlyAllowance(input.monthly_allowance);
  } else if (input.monthly_allowance !== null) {
    throw new HttpError(400, "Unlimited and disabled policies do not take a monthly allowance.", "invalid_request_error", "invalid_credit_policy");
  }
  if (!await getUser(env, input.user_id)) {
    throw userNotFound();
  }
  const at = nowIso(now);
  const meta = {
    user_id: input.user_id,
    surface_grant: input.surface_grant,
    previous_mode: input.previous_mode ?? null,
    mode,
    previous_monthly_allowance: input.previous_monthly_allowance,
    monthly_allowance: input.monthly_allowance
  };
  await commitCreditMutation(env, actor, {
    statement: (authority) => `INSERT INTO user_surface_credit_policies
         (user_id, surface_grant, mode, monthly_allowance, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${authority}
       ON CONFLICT(user_id, surface_grant) DO UPDATE SET
         mode = excluded.mode,
         monthly_allowance = excluded.monthly_allowance,
         updated_at = excluded.updated_at`,
    bindings: [input.user_id, input.surface_grant, mode, input.monthly_allowance, at, at],
    action: "credit_policy.set",
    targetId: `${input.user_id}:${input.surface_grant}`,
    meta
  }, at);
  return requireState(await listSurfaceCreditStates(env, now, input.user_id), input.surface_grant);
}

export async function clearPersonalCreditPolicy(
  env: Env,
  actor: Actor,
  input: { user_id: string; surface_grant: SurfaceGrant; previous_monthly_allowance: number | null },
  now = new Date()
): Promise<{ deleted: boolean; state: SurfaceCreditState }> {
  if (!await getUser(env, input.user_id)) {
    throw userNotFound();
  }
  const at = nowIso(now);
  const deleted = await commitCreditMutation(env, actor, {
    statement: (authority) => `DELETE FROM user_surface_credit_policies WHERE user_id = ? AND surface_grant = ? AND ${authority}`,
    bindings: [input.user_id, input.surface_grant],
    action: "credit_policy.delete",
    targetId: `${input.user_id}:${input.surface_grant}`,
    meta: {
      user_id: input.user_id,
      surface_grant: input.surface_grant,
      previous_monthly_allowance: input.previous_monthly_allowance
    }
  }, at);
  return {
    deleted,
    state: requireState(await listSurfaceCreditStates(env, now, input.user_id), input.surface_grant)
  };
}

export interface OrganizationCreditDefaultChange {
  readonly surface_grant: SurfaceGrant;
  readonly monthly_allowance: number;
  readonly expected_monthly_allowance: number;
}

export async function commitOrganizationCreditDefaults(
  env: Env,
  actor: Actor,
  input: readonly OrganizationCreditDefaultChange[],
  now = new Date()
): Promise<Array<{ surface_grant: SurfaceGrant; monthly_allowance: number; shared_provider_authority?: string }>> {
  if (!input.length || input.length > CREDIT_SURFACE_IDS.length || new Set(input.map(row => row.surface_grant)).size !== input.length
    || input.some(row => !ISSUABLE_SURFACE_GRANTS.has(row.surface_grant))) {
    throw new HttpError(400, "Provide distinct supported organization defaults.", "invalid_request_error", "invalid_credit_defaults");
  }
  for (const row of input) { assertMonthlyAllowance(row.monthly_allowance); assertMonthlyAllowance(row.expected_monthly_allowance); }
  const at = nowIso(now);
  const requested = JSON.stringify(input);
  const results = await env.DB.batch([
    prepareCreditStatement(env, actor, {
      // Materialize the complete pre-update predicate. Re-evaluating it per
      // updated row could otherwise stop after a partial change.
      statement: authority => `WITH requested AS MATERIALIZED (
        SELECT json_extract(value, '$.surface_grant') AS surface_grant,
          json_extract(value, '$.monthly_allowance') AS monthly_allowance,
          json_extract(value, '$.expected_monthly_allowance') AS expected
        FROM json_each(?1)
      ), eligible AS MATERIALIZED (
        SELECT 1 WHERE ${authority} AND (
          SELECT COUNT(*) FROM requested JOIN organization_surface_credit_defaults AS current
          ON current.surface_grant = requested.surface_grant AND current.monthly_allowance = requested.expected
        ) = json_array_length(?1)
      ) UPDATE organization_surface_credit_defaults AS policy
        SET monthly_allowance = (SELECT monthly_allowance FROM requested WHERE requested.surface_grant = policy.surface_grant), updated_at = ?2
        WHERE policy.surface_grant IN (SELECT surface_grant FROM requested) AND EXISTS (SELECT 1 FROM eligible)`,
      bindings:[requested,at]
    }),
    // One audit row per default. The first exists only if every default changed, each later one only if the row before it does.
    ...input.map((row, index) => operatorAuditStatement(env, actor, {
      action: "credit_default.set",
      targetType: "surface_credit",
      targetId: row.surface_grant,
      meta: {surface_grant: row.surface_grant, previous_monthly_allowance: row.expected_monthly_allowance, monthly_allowance: row.monthly_allowance}
    }, at, {whenChanged: index === 0 ? input.length : 1}))
  ]);
  if (d1ChangeCount(results[0]) !== input.length || results.slice(1).some(result => d1ChangeCount(result) !== 1)) {
    await assertCurrentAdmin(env, actor);
    throw new HttpError(409, "Organization defaults changed. Read current defaults before saving.", "invalid_request_error", "credit_defaults_changed");
  }
  return input.map(({surface_grant,monthly_allowance}) => withXaiAuthority({surface_grant,monthly_allowance}));
}

export async function assertIssuanceEntitlement(
  env: Env,
  userId: string,
  grants: readonly string[],
  now = new Date()
): Promise<void> {
  const states = await listSurfaceCreditStates(env, now, userId);
  const denied = grants.filter((grant) => {
    const state = states.find((candidate) => candidate.surface_grant === grant);
    return state === undefined || !creditStateEntitlesIssuance(state);
  });
  if (denied.length > 0) {
    throw new HttpError(
      403,
      "Every selected surface needs a positive allowance.",
      "invalid_request_error",
      "surface_not_entitled"
    );
  }
}

/**
 * Admits one attempt's Credit Charge, bound to the API key and credential captured at
 * admission. For Codex and xAI the same statement rechecks that binding (and the xAI grant),
 * so a concurrent rebind can never spend against another credential.
 */
export async function consumeSurfaceCredits(
  env: Env,
  input: {
    user_id: string;
    surface_grant: SurfaceGrant;
    plan_id: string;
    credit_charge: number;
    attempt_id: string;
    key_id: string;
    credential_id: string;
    lookup_hash?: string | null;
    personal_credential_generation?: number;
  },
  now = new Date()
): Promise<void> {
  if (!Number.isSafeInteger(input.credit_charge) || input.credit_charge < 0) {
    throw new Error(`Invalid Credit Charge for ${input.plan_id}`);
  }
  const xai = input.surface_grant === XAI_SURFACE;
  const codex = input.surface_grant === "surface:codex";
  const generation = input.personal_credential_generation ?? null;
  const client = generation === null ? null : CODEX_OAUTH.clientId;
  const bound = [input.key_id, input.credential_id, ...(codex ? [generation, client] : [])];
  const accessSql = (key: string, account: string, generation: string, client: string) => xai ? `EXISTS (
    SELECT 1 FROM api_keys k JOIN users u ON u.id = k.user_id
    JOIN api_key_surface_credentials b ON b.api_key_id = k.id
    JOIN xai_connection_access g ON g.user_id = k.user_id AND g.credential_id = b.credential_id AND g.granted = 1
    WHERE k.id = ${key} AND k.user_id = ?1 AND k.status = 'active' AND u.status = 'active'
      AND b.surface_grant = ?2 AND b.credential_id = ${account}
  )` : `EXISTS (
    SELECT 1 FROM api_keys k JOIN users u ON u.id = k.user_id
    JOIN api_key_surface_credentials b ON b.api_key_id = k.id
    JOIN credentials a ON a.id = b.credential_id
    WHERE k.id = ${key} AND k.user_id = ?1 AND k.status = 'active' AND u.status = 'active'
      AND b.surface_grant = ?2 AND a.id = ${account}
      AND ((${generation} IS NULL AND a.kind = 'shared')
        OR ${personalCodexUsableSql("a.id", "k.user_id", client, generation)})
  )`;
  // A shared pause still applies at slot selection, not retroactively.
  const protectedSurface = xai || codex;
  const readState = () => readResolvedCredit(env, input.user_id, input.surface_grant,
    protectedSurface ? {
      sql: accessSql("?3", "?4", "?5", "?6"), bindings: bound,
      denied: xai ? xaiAccessDenied : generation === null ? codexBindingUnavailable : personalCodexUnavailable
    } : undefined);
  if (input.credit_charge === 0) {
    const resolved = await readState();
    if (resolved.mode === "disabled") throw surfaceDisabled();
    return;
  }
  const periodStart = monthlyPeriodStart(now);
  const timestamp = nowIso(now);
  const lookup = input.lookup_hash ? [env.DB.prepare(
    `INSERT INTO credit_admission_lookups (attempt_id, lookup_hash, admitted_at)
     SELECT ?, ?, ? WHERE changes() = 1`
  ).bind(input.attempt_id, input.lookup_hash, timestamp)] : [];
  const [admission, receipt] = await env.DB.batch([env.DB.prepare(
    `INSERT INTO user_surface_credit_usage
       (user_id, surface_grant, period_start, consumed_credits, admitted_attempts, last_seen_at)
     SELECT ?1, ?2, ?3, ?4, 1, ?5
     WHERE ${protectedSurface ? accessSql("?6", "?7", "?8", "?9") + " AND " : ""}(${RESOLVED_MODE} = 'unlimited'
        OR (
          ${RESOLVED_MODE} = 'limited'
          AND ?4 <= ${RESOLVED_ALLOWANCE} - COALESCE((
            SELECT consumed_credits FROM user_surface_credit_usage
            WHERE user_id = ?1 AND surface_grant = ?2 AND period_start = ?3
          ), 0)
        ))
     ON CONFLICT(user_id, surface_grant, period_start) DO UPDATE SET
       consumed_credits = user_surface_credit_usage.consumed_credits + excluded.consumed_credits,
       admitted_attempts = user_surface_credit_usage.admitted_attempts + 1,
       last_seen_at = excluded.last_seen_at
     WHERE ${RESOLVED_MODE} = 'unlimited'
        OR user_surface_credit_usage.consumed_credits + excluded.consumed_credits <= ${RESOLVED_ALLOWANCE}`
  ).bind(
    input.user_id,
    input.surface_grant,
    periodStart,
    input.credit_charge,
    timestamp,
    ...(protectedSurface ? bound : [])
  ), env.DB.prepare(
    `INSERT INTO credit_admissions
       (attempt_id, user_id, key_id, surface_grant, period_start, plan_id, credit_charge, admitted_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`
  ).bind(input.attempt_id, input.user_id, input.key_id,
    input.surface_grant, periodStart, input.plan_id, input.credit_charge, timestamp), ...lookup]);
  if (d1ChangeCount(admission) === 1 && d1ChangeCount(receipt) === 1) return;
  const resolved = await readState();
  if (resolved.mode !== "limited" || (resolved.monthly_allowance ?? 0) <= 0) throw surfaceDisabled();
  throw surfaceExhausted(input, now);
}

/** Rows deleted by one bounded statement, and statements per cleanup run. */
const PRUNE_BATCH = 10_000;
const PRUNE_STATEMENTS = 30;

/**
 * Deletes admission records older than `cutoff`, the earliest instant any reader still needs.
 * Admissions are deleted oldest first in bounded statements (rowid follows insertion), so one
 * run never holds a long write; a backlog drains over several runs. Lookups cascade.
 */
export async function pruneCreditAdmissions(env: Env, cutoff: string, now: Date): Promise<number> {
  if (cutoff > `${monthlyPeriodStart(now)}T00:00:00.000Z`) throw new Error("Credit history cutoff is inside the current period");
  let admissions = 0;
  for (let statement = 0; statement < PRUNE_STATEMENTS; statement += 1) {
    const deleted = d1ChangeCount(await env.DB.prepare(
      `DELETE FROM credit_admissions WHERE rowid IN (
         SELECT rowid FROM credit_admissions WHERE admitted_at < ? ORDER BY rowid LIMIT ?)`
    ).bind(cutoff, PRUNE_BATCH).run());
    admissions += deleted;
    if (deleted < PRUNE_BATCH) break;
  }
  return admissions;
}

/** Deletes the usage counters of past periods; only the current period's balance reads them. */
export async function pruneCreditUsage(env: Env, now: Date): Promise<number> {
  return d1ChangeCount(await env.DB.prepare("DELETE FROM user_surface_credit_usage WHERE period_start < ?")
    .bind(monthlyPeriodStart(now)).run());
}

export function monthlyPeriodStart(now: Date): string {
  return `${now.toISOString().slice(0, 7)}-01`;
}

export function monthlyResetAt(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

export function assertMonthlyAllowance(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(
      400,
      "monthly_allowance must be a non-negative safe integer",
      "invalid_request_error",
      "invalid_monthly_allowance"
    );
  }
}

async function commitCreditMutation(
  env: Env,
  actor: Actor,
  input: {
    statement: (authority: string) => string;
    bindings: unknown[];
    action: string;
    targetId: string;
    meta: Record<string, string | number | null>;
  },
  at: string
): Promise<boolean> {
  const results = await env.DB.batch([
    prepareCreditStatement(env, actor, input),
    operatorAuditStatement(env, actor, {
      action: input.action, targetType: "surface_credit", targetId: input.targetId, meta: input.meta
    }, at, { whenChanged: 1 })
  ]);
  const changed = d1ChangeCount(results[results.length - 1]) === 1;
  if (!changed) await assertCurrentAdmin(env, actor);
  if (!changed && input.action === "credit_policy.set") throw new HttpError(409, "The policy change was rejected. Review current authority and try again.", "invalid_request_error", "credit_policy_rejected");
  return changed;
}
/** The statement's authority fragment follows its own parameters. */
function prepareCreditStatement(env: Env, actor: Actor, step: {statement:(authority:string)=>string;bindings:unknown[]}): D1PreparedStatement {
  return env.DB.prepare(step.statement(currentAdminSql(step.bindings.length + 1)))
    .bind(...step.bindings, ...currentAdminBindings(env, actor));
}

export function creditStateEntitlesIssuance(state: SurfaceCreditState): boolean {
  return state.mode === "unlimited" || (state.mode === "limited" && (state.monthly_allowance ?? 0) > 0);
}

async function readResolvedCredit(
  env: Env,
  userId: string,
  surfaceGrant: SurfaceGrant,
  access?: {sql: string; bindings: Array<string | number | null>; denied: () => HttpError}
): Promise<{ mode: CreditMode; monthly_allowance: number | null }> {
  const row = await env.DB.prepare(
    `SELECT ${RESOLVED_MODE} AS mode, ${RESOLVED_ALLOWANCE} AS monthly_allowance, ${access?.sql ?? "1"} AS granted`
  ).bind(userId, surfaceGrant, ...(access?.bindings ?? [])).first<{ mode: CreditMode; monthly_allowance: number | null; granted: number }>();
  if (row && row.mode !== "disabled" && access && !row.granted) throw access.denied();
  if (!row || (row.mode !== "unlimited" && row.mode !== "limited" && row.mode !== "disabled")) {
    throw creditReadUnavailable();
  }
  return {
    mode: row.mode,
    monthly_allowance: row.monthly_allowance === null ? null : finiteAllowance(row.monthly_allowance)
  };
}

function finiteAllowance(value: unknown): number {
  const allowance = typeof value === "bigint" ? Number(value) : typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(allowance) || allowance < 0) {
    throw new HttpError(503, "Allowance is unavailable.", "server_error", "credit_configuration_invalid");
  }
  return allowance;
}

function requireState(states: SurfaceCreditState[], surfaceGrant: SurfaceGrant): SurfaceCreditState {
  const state = states.find((candidate) => candidate.surface_grant === surfaceGrant);
  if (!state) {
    throw creditReadUnavailable();
  }
  return state;
}

function withXaiAuthority<T extends { surface_grant: SurfaceGrant }>(value: T): T & { shared_provider_authority?: string } {
  return value.surface_grant === "surface:xai"
    ? { ...value, shared_provider_authority: XAI_SHARED_PROVIDER_AUTHORITY }
    : value;
}

function creditReadUnavailable(): HttpError {
  return new HttpError(503, "Allowance is unavailable.", "server_error", "credit_read_unavailable");
}

function codexBindingUnavailable(): HttpError {
  return new HttpError(403, "The Codex key binding is unavailable.", "invalid_request_error", "codex_binding_unavailable");
}

function surfaceDisabled(): HttpError {
  return new HttpError(403, "This surface is not enabled.", "invalid_request_error", "surface_disabled");
}

function surfaceExhausted(input: { user_id: string; surface_grant: string; plan_id: string; credit_charge: number }, now: Date): HttpError {
  const resetAt = monthlyResetAt(now);
  const retryAfterSeconds = Math.max(1, Math.ceil((Date.parse(resetAt) - now.getTime()) / 1000));
  console.log(JSON.stringify({
    event: "surface_credit_exhausted",
    user_id: input.user_id,
    surface_grant: input.surface_grant,
    plan_id: input.plan_id,
    credit_charge: input.credit_charge,
    reset_at: resetAt
  }));
  return new HttpError(
    429,
    `Surface Credit exhausted; resets at ${resetAt}`,
    "rate_limit_error",
    "surface_credit_exhausted",
    {
      headers: new Headers({
        "Retry-After": String(retryAfterSeconds),
        "X-Agency-Credit-Reset-At": resetAt
      })
    }
  );
}

