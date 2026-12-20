import type { CredentialActor } from "../auth/credential-defaults";
import { CODEX_SHARED_PRODUCTION_SQL } from "../auth/credential-policy";
import { assertServiceAdmin, serviceAdminAuthorityBindings, serviceAdminAuthoritySql } from "../auth/service-accounts";
import { readTokenResult } from "../auth/token-result";
import { OPERATOR_MUTATION_AUDIT_COLUMNS } from "../control/mutation-audit";
import { generateId } from "../crypto";
import { codexAuthNotFound, HttpError } from "../errors";
import { d1ChangeCount } from "../records";
import { getCodexAuth } from "./credential-store";
import { readCodexLongAllowance, readCodexUsage, type CodexLongAllowance } from "./account";
import type { CodexAuthRow, FreshAccessToken } from "./types";

const DAY_MS = 86_400_000;
export const DAILY_USAGE_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

interface DailyUsagePolicy {
  enabled: boolean;
  defaultPercent: number | null;
  weekdays: Record<string, number>;
  dates: Record<string, number>;
}

interface Observation {
  used_bps: number | null;
  window_high: number | null;
  observed_at: string | null;
  min_window: number | null;
  max_window: number | null;
}

function dailyUsageDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function parsePolicy(raw: string | null | undefined): DailyUsagePolicy {
  return raw
    ? JSON.parse(raw) as DailyUsagePolicy
    : { enabled: false, defaultPercent: null, weekdays: {}, dates: {} };
}

function effectiveLimit(policy: DailyUsagePolicy, now: Date) {
  if (!policy.enabled) return null;
  const date = policy.dates[dailyUsageDate(now)];
  if (date !== undefined) return { percent: date, source: "date" as const };
  const weekday = policy.weekdays[DAILY_USAGE_WEEKDAYS[(now.getUTCDay() + 6) % 7]];
  if (weekday !== undefined) return { percent: weekday, source: "weekday" as const };
  if (policy.defaultPercent === null) throw usageUnavailable();
  return { percent: policy.defaultPercent, source: "default" as const };
}

function dailyUsagePlan(policy: DailyUsagePolicy, observation: Observation | null, now: Date, allowance: CodexLongAllowance) {
  const limit = effectiveLimit(policy, now);
  const resetMs = allowance.resetsAt * 1000;
  if (!limit || resetMs <= now.getTime()) return null;
  const today = Math.floor(now.getTime() / DAY_MS);
  const lastDay = Math.ceil(resetMs / DAY_MS) - 1;
  const daysAhead = lastDay - today;
  let planned = Math.max(0, limit.percent * 100 - (observedBps(observation) ?? 0));

  // Count each recurring weekday, then replace it on explicitly scheduled dates.
  for (let offset = 0; offset < Math.min(daysAhead, 7); offset++) {
    const weekday = (now.getUTCDay() + offset) % 7;
    const days = Math.ceil((daysAhead - offset) / 7);
    planned += days * (policy.weekdays[DAILY_USAGE_WEEKDAYS[weekday]] ?? policy.defaultPercent!) * 100;
  }
  for (const [date, percent] of Object.entries(policy.dates)) {
    const day = new Date(date);
    const dayIndex = day.getTime() / DAY_MS;
    if (dayIndex <= today || dayIndex > lastDay) continue;
    const weekday = DAILY_USAGE_WEEKDAYS[(day.getUTCDay() + 6) % 7];
    planned += (percent - (policy.weekdays[weekday] ?? policy.defaultPercent!)) * 100;
  }
  const remaining = 10_000 - (observation?.window_high ?? allowance.usedBps);
  return {
    plannedPercent: planned / 100,
    remainingPercent: remaining / 100,
    exceedsAllowance: planned > remaining
  };
}

function observationQuery(env: Env, accountId: string, day: string, allowance: CodexLongAllowance | null) {
  // Include the fresh sample in this read without creating a daily baseline on a console GET.
  // Only the first window of the UTC day has a baseline; later windows start at zero.
  return env.DB.prepare(`WITH daily AS (
    SELECT reset_at, window_seconds, low_bps, high_bps, observed_at
    FROM codex_daily_usage_observations WHERE credential_id = ?1 AND day = ?2
  ), current_window AS (
    SELECT MAX(?5, COALESCE(MAX(high_bps), 0)) AS high_bps FROM codex_daily_usage_observations
    WHERE credential_id = ?1 AND reset_at = ?3 AND window_seconds = ?4
  ), readings AS (
    SELECT * FROM daily
    UNION ALL
    SELECT ?3, ?4, high_bps, high_bps, NULL FROM current_window WHERE ?3 IS NOT NULL AND EXISTS (SELECT 1 FROM daily)
  ), windows AS (
    SELECT reset_at, window_seconds, MIN(low_bps) AS low_bps, MAX(high_bps) AS high_bps, MAX(observed_at) AS observed_at
    FROM readings GROUP BY reset_at, window_seconds
  )
  SELECT SUM(high_bps) - (SELECT low_bps FROM windows ORDER BY reset_at LIMIT 1) AS used_bps,
    (SELECT high_bps FROM current_window) AS window_high,
    MAX(observed_at) AS observed_at, MIN(window_seconds) AS min_window, MAX(window_seconds) AS max_window
  FROM windows`).bind(accountId, day, allowance?.resetsAt ?? null, allowance?.seconds ?? null, allowance?.usedBps ?? null);
}

export async function readDailyUsageSettings(
  env: Env,
  account: CodexAuthRow,
  now: Date,
  allowance: CodexLongAllowance | null = null
) {
  const day = dailyUsageDate(now);
  const policy = parsePolicy(account.daily_usage_policy);
  const { dates, ...schedule } = policy;
  const observation = policy.enabled
    ? await observationQuery(env, account.id, day, allowance).first<Observation>()
    : null;
  const used = observedBps(observation);
  return {
    ...schedule,
    plan: allowance ? dailyUsagePlan(policy, observation, now, allowance) : null,
    revision: account.daily_usage_revision ?? 0,
    dates: Object.entries(dates).filter(([date]) => date >= day).sort(([a], [b]) => a.localeCompare(b)),
    day,
    limit: effectiveLimit(policy, now),
    usedPercent: used === null ? null : used / 100,
    observedAt: allowance && used !== null ? now.toISOString() : observation?.observed_at ?? null,
    periodDays: observation?.min_window === observation?.max_window && observation?.min_window != null
      ? observation.min_window / 86_400 : null
  };
}

export type DailyUsageSettings = Awaited<ReturnType<typeof readDailyUsageSettings>>;

function observedBps(observation: Observation | null): number | null {
  return observation && observation.min_window === observation.max_window ? observation.used_bps : null;
}

function inputError(): HttpError {
  return new HttpError(400, "Use whole percentages from 0 to 100 and a valid UTC date.", "invalid_request_error", "invalid_daily_usage_settings");
}

function percentField(value: unknown): number | null {
  if (value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^(100|[0-9]{1,2})$/.test(value)) throw inputError();
  return Number(value);
}

function submittedDate(value: unknown, today: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < today) throw inputError();
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || dailyUsageDate(parsed) !== value) throw inputError();
  return value;
}

export async function saveDailyUsageSettings(
  env: Env,
  upstreamFetch: typeof fetch,
  actor: CredentialActor,
  accountId: string,
  fields: Record<string, unknown>,
  clock: () => Date,
  signal?: AbortSignal
): Promise<void> {
  await assertServiceAdmin(env, actor);
  const account = await getCodexAuth(env, accountId);
  if (!account) throw codexAuthNotFound();
  const currentRevision = account.daily_usage_revision ?? 0;
  if (fields.revision !== String(currentRevision)) throw settingsChanged();
  const policy = parsePolicy(account.daily_usage_policy);
  const today = dailyUsageDate(clock());
  policy.dates = Object.fromEntries(Object.entries(policy.dates).filter(([date]) => date >= today));
  const action = fields.action;
  if (action === "schedule") {
    if (fields.enabled !== "0" && fields.enabled !== "1") throw inputError();
    policy.enabled = fields.enabled === "1";
    policy.defaultPercent = percentField(fields.default_percent);
    if (policy.enabled && policy.defaultPercent === null) throw inputError();
    policy.weekdays = {};
    for (const weekday of DAILY_USAGE_WEEKDAYS) {
      const percent = percentField(fields[weekday]);
      if (percent !== null) policy.weekdays[weekday] = percent;
    }
  } else if (action === "set-date" || action === "remove-date") {
    const date = submittedDate(fields.date, today);
    if (action === "set-date") {
      const percent = percentField(fields.date_percent);
      if (percent === null) throw inputError();
      policy.dates[date] = percent;
    } else {
      delete policy.dates[date];
    }
  } else {
    throw inputError();
  }

  let validated: CodexLongAllowance | null = null;
  if (policy.enabled) {
    let credential: FreshAccessToken;
    try {
      credential = readTokenResult(await env.TOKEN_AUTHORITY.get(env.TOKEN_AUTHORITY.idFromName(accountId)).getFreshAccessToken());
    } catch {
      throw allowanceUnavailable();
    }
    const upstream = await readCodexUsage(upstreamFetch, credential, signal);
    const decisionAt = clock();
    if (today !== dailyUsageDate(decisionAt)) throw settingsChanged();
    const allowance = upstream.status === "available" ? readCodexLongAllowance(upstream.data, decisionAt) : null;
    if (!allowance) throw allowanceUnavailable();
    const observation = await observationQuery(env, accountId, today, allowance).first<Observation>();
    validated = { ...allowance, usedBps: observation?.window_high ?? allowance.usedBps };
    const plan = dailyUsagePlan(policy, observation, decisionAt, allowance);
    if (!plan || allowance.resetsAt * 1000 <= clock().getTime()) throw allowanceUnavailable();
    if (plan.exceedsAllowance) throw new DailyUsagePlanExceedsAllowance(plan.plannedPercent, plan.remainingPercent);
  }

  const at = clock().toISOString();
  if (today !== at.slice(0, 10)) throw settingsChanged();
  const authority = serviceAdminAuthorityBindings(env, actor);
  const [write, audit] = await env.DB.batch([
    env.DB.prepare(`UPDATE credentials SET daily_usage_policy = ?, daily_usage_revision = daily_usage_revision + 1
      WHERE id = ? AND daily_usage_revision = ? AND upstream_account_id IS ?
        AND NOT EXISTS (SELECT 1 FROM codex_daily_usage_observations
          WHERE credential_id = credentials.id AND reset_at = ? AND window_seconds = ? AND high_bps > ?)
        AND ${CODEX_SHARED_PRODUCTION_SQL} AND ${serviceAdminAuthoritySql}`)
      .bind(JSON.stringify(policy), accountId, currentRevision, account.upstream_account_id,
        validated?.resetsAt ?? null, validated?.seconds ?? null, validated?.usedBps ?? null, ...authority),
    env.DB.prepare(`INSERT INTO operator_mutation_audit (${OPERATOR_MUTATION_AUDIT_COLUMNS})
      SELECT ?, ?, ?, ?, ?, ?, ?, 'credential.codex_daily_usage', 'credential', ?, 'ok', ?, ?, ? WHERE changes() = 1`)
      .bind(generateId("oma"), at, actor.kind, actor.email, actor.subject, actor.userId, actor.role, accountId,
        actor.requestId, JSON.stringify({ action, revision: currentRevision + 1, enabled: policy.enabled }), at)
  ]);
  if (d1ChangeCount(write) === 1 && d1ChangeCount(audit) === 1) return;
  await assertServiceAdmin(env, actor);
  throw settingsChanged();
}

export class DailyUsagePlanExceedsAllowance extends HttpError {
  constructor(readonly plannedPercent: number, readonly remainingPercent: number) {
    super(400, `Daily limits total ${plannedPercent}% before reset. The subscription has ${remainingPercent}% remaining.`,
      "invalid_request_error", "daily_usage_plan_exceeds_allowance");
  }
}

function allowanceUnavailable(): HttpError {
  return new HttpError(503, "Current subscription allowance is unavailable. Read the connection and try again.",
    "server_error", "daily_usage_allowance_unavailable");
}

function settingsChanged(): HttpError {
  return new HttpError(409, "The allowance or daily usage settings changed. Read the connection before editing.", "invalid_request_error", "daily_usage_settings_changed");
}

function usageUnavailable(): HttpError {
  return new HttpError(503, "Can't verify this connection's daily subscription usage. Try again later or contact your administrator.",
    "server_error", "subscription_daily_usage_unavailable");
}

function dailyLimitReached(at: Date): HttpError {
  const next = new Date(Date.parse(dailyUsageDate(at)) + DAY_MS);
  return new HttpError(429, `Daily subscription usage limit reached. The daily allowance resets at ${next.toISOString()}.`,
    "rate_limit_error", "subscription_daily_usage_exhausted", { headers: new Headers({
      "Retry-After": String(Math.ceil((next.getTime() - at.getTime()) / 1000)),
      "X-Agency-Daily-Usage-Reset-At": next.toISOString()
    }) });
}

export async function enforceCodexDailyUsage(
  env: Env,
  upstreamFetch: typeof fetch,
  accountId: string,
  rawPolicy: string,
  credential: FreshAccessToken,
  startedAt: Date,
  now: () => Date,
  signal?: AbortSignal
): Promise<void> {
  const initialLimit = effectiveLimit(parsePolicy(rawPolicy), startedAt);
  if (!initialLimit) return;
  if (initialLimit.percent === 0) throw dailyLimitReached(startedAt);
  const upstream = await readCodexUsage(upstreamFetch, credential, signal);
  const observedAt = now();
  const day = dailyUsageDate(startedAt);
  const window = upstream.status === "available" ? readCodexLongAllowance(upstream.data, observedAt) : null;
  if (!window || day !== dailyUsageDate(observedAt)) throw usageUnavailable();

  // Merge reads of the same provider window regardless of completion order.
  // The decision sees the merged meter and the current policy in one SQL batch.
  const results = await env.DB.batch([
    env.DB.prepare(`DELETE FROM codex_daily_usage_observations WHERE credential_id = ? AND day < ? AND reset_at <= ?`)
      .bind(accountId, day, observedAt.getTime() / 1000),
    env.DB.prepare(`INSERT INTO codex_daily_usage_observations
      (credential_id, day, reset_at, window_seconds, low_bps, high_bps, observed_at)
      SELECT ?1, ?2, ?3, ?4, sampled, sampled, ?6 FROM (
        SELECT MAX(?5, COALESCE(MAX(high_bps), 0)) AS sampled FROM codex_daily_usage_observations
        WHERE credential_id = ?1 AND day < ?2 AND reset_at = ?3 AND window_seconds = ?4
      ) WHERE TRUE
      ON CONFLICT (credential_id, day, reset_at, window_seconds) DO UPDATE SET
        low_bps = MIN(low_bps, excluded.low_bps), high_bps = MAX(high_bps, excluded.high_bps),
        observed_at = MAX(observed_at, excluded.observed_at)`)
      .bind(accountId, day, window.resetsAt, window.seconds, window.usedBps, observedAt.toISOString()),
    observationQuery(env, accountId, day, window),
    env.DB.prepare(`SELECT daily_usage_policy FROM credentials WHERE id = ? AND ${CODEX_SHARED_PRODUCTION_SQL}
      AND status IN ('active','retiring') AND admission_state = 'enabled'`).bind(accountId)
  ]);
  const current = results[3]?.results?.[0] as Pick<CodexAuthRow, "daily_usage_policy"> | undefined;
  if (!current || day !== dailyUsageDate(now())) throw usageUnavailable();
  const limit = effectiveLimit(parsePolicy(current.daily_usage_policy), observedAt);
  if (!limit) return;
  const observation = results[2]?.results?.[0] as Observation | undefined;
  const used = observedBps(observation ?? null);
  if (used === null) throw usageUnavailable();
  if (used >= limit.percent * 100) throw dailyLimitReached(observedAt);
  // A full allowance cannot measure more use, even if the provider accepts
  // requests using extra credits. Fail closed when daily usage is unobservable.
  if (observation?.window_high === 10_000) throw usageUnavailable();
}
