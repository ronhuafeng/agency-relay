import { personalCodexUnavailable, personalCodexUsableSql } from "./personal-codex-eligibility";
import { nowIso } from "../crypto";
import { d1ChangeCount } from "../records";
import { getUser } from "./access-store";
import { changeRecorded, changeStatement, creditDefaultPolicy, type Subject } from "./changes";
import { assertCurrentAdmin, currentAdminBindings, currentAdminSql, type Actor } from "./actor";
import { HttpError, userNotFound } from "../errors";
import { SURFACE_GRANTS, type SurfaceGrant } from "../plans/execution-plans";

import { withXaiAuthority, XAI_SURFACE, xaiAccessDenied, xaiGrantedSql } from "./xai-access";

type CreditSource = "personal" | "organization";
type CreditMode = "unlimited" | "limited" | "disabled";

interface SurfaceCreditPolicyRow {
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

/** The effective policy a form was opened with. */
export type ExpectedCreditPolicy = Pick<SurfaceCreditState, "mode" | "monthly_allowance" | "source">;
/** User ?1 still has the expected policy ?3-?5 on surface ?2; without one (a null mode) any policy may change. */
const EXPECTED_POLICY = `(?3 IS NULL OR EXISTS (SELECT 1 FROM ${resolvedPolicySql("?1", "?2")}
  WHERE mode = ?3 AND monthly_allowance IS ?4 AND source = ?5))`;
const expectedBindings = (expected?: ExpectedCreditPolicy) => [expected?.mode ?? null, expected?.monthly_allowance ?? null, expected?.source ?? null];

/** Positive issuance is allowed for explicit Unlimited or a positive finite cap. By default binds the user once. */
export function sqlSurfaceEntitled(surfaceExpression: string, user = "?"): string {
  return `(COALESCE((SELECT mode = 'unlimited' OR (mode = 'limited' AND monthly_allowance > 0)
    FROM ${resolvedPolicySql(user, surfaceExpression)}), 0) = 1)`;
}

/** Nothing is left of a limited allowance in the period. All three arguments are SQL expressions. */
export function sqlSurfaceExhausted(user: string, surface: string, periodStart: string): string {
  return `(COALESCE((SELECT mode = 'limited' AND monthly_allowance <= COALESCE((SELECT consumed_credits FROM user_surface_credit_usage
      WHERE user_id = ${user} AND surface_grant = ${surface} AND period_start = ${periodStart}), 0)
    FROM ${resolvedPolicySql(user, surface)}), 0) = 1)`;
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
       COALESCE(admissions.credits, 0) AS recorded_admission_credits,
       COALESCE(admissions.confirmed_credits, 0) AS terminal_confirmed_credits,
       COALESCE(admissions.attempts, 0) AS charged_admissions,
       COALESCE(admissions.confirmed_attempts, 0) AS terminal_confirmed_admissions
     FROM resolved
     LEFT JOIN user_surface_credit_usage AS usage
       ON usage.user_id = ?1 AND usage.surface_grant = resolved.surface_grant AND usage.period_start = ?2
     LEFT JOIN admissions ON admissions.surface_grant = resolved.surface_grant
     ORDER BY resolved.position`
  ).bind(userId, periodStart, JSON.stringify(SURFACE_GRANTS)).all<{
    surface_grant: SurfaceGrant;
    mode: CreditMode | null;
    monthly_allowance: number | null;
    source: CreditSource | null;
    consumed_credits: number;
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
    expected?: ExpectedCreditPolicy;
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
       SELECT ?1, ?2, ?6, ?7, ?8, ?8 WHERE ${EXPECTED_POLICY} AND ${authority}
       ON CONFLICT(user_id, surface_grant) DO UPDATE SET
         mode = excluded.mode,
         monthly_allowance = excluded.monthly_allowance,
         updated_at = excluded.updated_at`,
    bindings: [input.user_id, input.surface_grant, ...expectedBindings(input.expected), mode, input.monthly_allowance, at],
    action: "credit_policy.set",
    mustChange: true,
    subjects: [["user", input.user_id]],
    meta
  }, at);
  return requireState(await listSurfaceCreditStates(env, now, input.user_id), input.surface_grant);
}

export async function clearPersonalCreditPolicy(
  env: Env,
  actor: Actor,
  input: { user_id: string; surface_grant: SurfaceGrant; previous_mode: CreditMode | null; previous_monthly_allowance: number | null; expected?: ExpectedCreditPolicy },
  now = new Date()
): Promise<{ deleted: boolean; state: SurfaceCreditState }> {
  if (!await getUser(env, input.user_id)) {
    throw userNotFound();
  }
  const at = nowIso(now);
  const deleted = await commitCreditMutation(env, actor, {
    statement: (authority) => `DELETE FROM user_surface_credit_policies WHERE user_id = ?1 AND surface_grant = ?2 AND ${EXPECTED_POLICY} AND ${authority}`,
    bindings: [input.user_id, input.surface_grant, ...expectedBindings(input.expected)],
    action: "credit_policy.delete",
    mustChange: input.expected !== undefined,
    subjects: [["user", input.user_id]],
    meta: {
      user_id: input.user_id,
      surface_grant: input.surface_grant,
      previous_mode: input.previous_mode,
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
  if (!input.length || input.length > SURFACE_GRANTS.length || new Set(input.map(row => row.surface_grant)).size !== input.length
    || input.some(row => !SURFACE_GRANTS.includes(row.surface_grant))) {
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
    // One audit row per default whose cap differs. The first exists only if every default was written, each later one only if the row before it does.
    ...input.filter(row => row.monthly_allowance !== row.expected_monthly_allowance).map((row, index) => changeStatement(env, actor, {
      action: "credit_default.set",
      subjects: [["policy", creditDefaultPolicy(row.surface_grant)]],
      meta: {surface_grant: row.surface_grant, previous_monthly_allowance: row.expected_monthly_allowance, monthly_allowance: row.monthly_allowance}
    }, at, {whenChanged: index === 0 ? input.length : 1}))
  ]);
  if (d1ChangeCount(results[0]) !== input.length || results.slice(1).some(result => !changeRecorded(result))) {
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
 * admission. For every surface the same statement rechecks that binding (and, for xAI, the
 * grant), so a concurrent rebind can never spend against another credential.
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
    personal_credential_generation?: number;
  },
  now = new Date()
): Promise<void> {
  if (!Number.isSafeInteger(input.credit_charge) || input.credit_charge < 0) {
    throw new Error(`Invalid Credit Charge for ${input.plan_id}`);
  }
  const xai = input.surface_grant === XAI_SURFACE;
  const generation = input.personal_credential_generation ?? null;
  const bound = [input.key_id, input.credential_id, generation];
  // The key still binds this surface to the credential its slot resolved: a rebind between
  // slot selection and admission admits nothing. A shared pause applies at slot selection only.
  const accessSql = (key: string, account: string, generation: string) => `EXISTS (
    SELECT 1 FROM api_keys k JOIN users u ON u.id = k.user_id
    JOIN api_key_surface_credentials b ON b.api_key_id = k.id
    JOIN credentials a ON a.id = b.credential_id
    WHERE k.id = ${key} AND k.user_id = ?1 AND k.status = 'active' AND u.status = 'active'
      AND b.surface_grant = ?2 AND a.id = ${account}
      AND ((${generation} IS NULL AND a.kind = 'shared')
        OR ${personalCodexUsableSql("a.id", "k.user_id", generation)})${xai ? `
      AND ${xaiGrantedSql("k.user_id", "b.credential_id")}` : ""}
  )`;
  const readState = () => readResolvedCredit(env, input.user_id, input.surface_grant, {
    sql: accessSql("?3", "?4", "?5"), bindings: bound,
    denied: xai ? xaiAccessDenied : generation === null ? bindingUnavailable : personalCodexUnavailable
  });
  if (input.credit_charge === 0) {
    const resolved = await readState();
    if (resolved.mode === "disabled") throw surfaceDisabled();
    return;
  }
  const periodStart = monthlyPeriodStart(now);
  const timestamp = nowIso(now);
  const [admission, receipt] = await env.DB.batch([env.DB.prepare(
    `INSERT INTO user_surface_credit_usage
       (user_id, surface_grant, period_start, consumed_credits)
     SELECT ?1, ?2, ?3, ?4
     WHERE ${accessSql("?5", "?6", "?7")} AND (${RESOLVED_MODE} = 'unlimited'
        OR (
          ${RESOLVED_MODE} = 'limited'
          AND ?4 <= ${RESOLVED_ALLOWANCE} - COALESCE((
            SELECT consumed_credits FROM user_surface_credit_usage
            WHERE user_id = ?1 AND surface_grant = ?2 AND period_start = ?3
          ), 0)
        ))
     ON CONFLICT(user_id, surface_grant, period_start) DO UPDATE SET
       consumed_credits = user_surface_credit_usage.consumed_credits + excluded.consumed_credits
     WHERE ${RESOLVED_MODE} = 'unlimited'
        OR user_surface_credit_usage.consumed_credits + excluded.consumed_credits <= ${RESOLVED_ALLOWANCE}`
  ).bind(
    input.user_id,
    input.surface_grant,
    periodStart,
    input.credit_charge,
    ...bound
  ), env.DB.prepare(
    `INSERT INTO credit_admissions
       (attempt_id, user_id, key_id, surface_grant, period_start, plan_id, credit_charge, admitted_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`
  ).bind(input.attempt_id, input.user_id, input.key_id,
    input.surface_grant, periodStart, input.plan_id, input.credit_charge, timestamp)]);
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
 * run never holds a long write; a backlog drains over several runs.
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

function monthlyResetAt(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

function assertMonthlyAllowance(value: number): void {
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
    /** A write that changes nothing is refused instead of reported as unchanged. */
    mustChange: boolean;
    subjects: readonly Subject[];
    meta: Record<string, string | number | null>;
  },
  at: string
): Promise<boolean> {
  const results = await env.DB.batch([
    prepareCreditStatement(env, actor, input),
    changeStatement(env, actor, {
      action: input.action, subjects: input.subjects, meta: input.meta
    }, at, { whenChanged: 1 })
  ]);
  const changed = changeRecorded(results[results.length - 1]);
  if (!changed) await assertCurrentAdmin(env, actor);
  if (!changed && input.mustChange) throw new HttpError(409, "The policy change was rejected. Review current authority and try again.", "invalid_request_error", "credit_policy_rejected");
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
  access: {sql: string; bindings: Array<string | number | null>; denied: () => HttpError}
): Promise<{ mode: CreditMode; monthly_allowance: number | null }> {
  const row = await env.DB.prepare(
    `SELECT ${RESOLVED_MODE} AS mode, ${RESOLVED_ALLOWANCE} AS monthly_allowance, ${access.sql} AS granted`
  ).bind(userId, surfaceGrant, ...access.bindings).first<{ mode: CreditMode; monthly_allowance: number | null; granted: number }>();
  if (row && row.mode !== "disabled" && !row.granted) throw access.denied();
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

function creditReadUnavailable(): HttpError {
  return new HttpError(503, "Allowance is unavailable.", "server_error", "credit_read_unavailable");
}

function bindingUnavailable(): HttpError {
  return new HttpError(403, "The key's credential binding changed. Retry the request.", "invalid_request_error", "credential_binding_unavailable");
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

