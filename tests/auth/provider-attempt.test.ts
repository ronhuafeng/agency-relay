import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { listExecutionPlans } from "../../src/plans/execution-plans";
import { admitProviderAttempt } from "../../src/proxy/provider-attempt";
import { consumeSurfaceCredits, listSurfaceCreditStates } from "../../src/auth/credits";
import { seedCredential, seedCreditUsage, seedKey, seedUser, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { seedIdentityVersions } from "../support/identity-version";

const STARTED_AT = new Date("2026-08-10T08:00:00.000Z");
const COMPLETED_AT = new Date("2026-08-10T08:00:02.000Z");
/** A request without a native Grok CLI bundle: its plan's identity needs the stored fallback version. */
const GROK_REQUEST = () => new Request("https://grok.trustedtunnel.app/v1/responses", { method: "POST" });

describe("Provider Attempt gate", () => {
  it("attributes Credit at admission and terminal usage at request start across a UTC month", async () => {
    const { env, sqlite } = fixture();
    const attempt = await admitProviderAttempt({ fetch, request: GROK_REQUEST(), env, ctx: { waitUntil() {} }, now: () => COMPLETED_AT,
      requestContext: { requestId: "month_boundary", startedAt: Date.parse("2026-07-31T23:59:59.000Z") },
      auth: { user: { id: "user_provider_attempt" }, apiKey: { id: "key_provider_attempt" } } as never,
      plan: listExecutionPlans().find(({ id }) => id === "grok.responses")! });
    await attempt.complete(OK);
    expect(sqlite.prepare("SELECT period_start, admitted_at FROM credit_admissions").get())
      .toEqual({ period_start: "2026-08-01", admitted_at: COMPLETED_AT.toISOString() });
    expect(sqlite.prepare("SELECT day, requests FROM usage_daily").get()).toEqual({ day: "2026-07-31", requests: 1 });
  });

  it("rolls back the debit if its admission fact cannot commit", async () => {
    const { env, sqlite } = fixture();
    seedCreditUsage(sqlite, { user_id: "user_provider_attempt", surface_grant: "surface:grok", period_start: "2026-08-01",
      consumed_credits: 1 });
    sqlite.exec(`
      CREATE TRIGGER reject_admission BEFORE INSERT ON credit_admissions
      BEGIN SELECT RAISE(ABORT, 'synthetic_fact_failure'); END;
    `);
    await expect(admit(env)).rejects.toThrow("synthetic_fact_failure");
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get())
      .toEqual({ consumed_credits: 1 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM credit_admissions").get()).toEqual({ count: 0 });
  });

  it("retains an unconfirmed charge if terminal accounting rolls back, without hiding the gap", async () => {
    const { env, sqlite } = fixture();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => errorSpy.mockRestore());
    const attempt = await admit(env);
    sqlite.exec(`CREATE TRIGGER reject_usage BEFORE INSERT ON usage_daily
      BEGIN SELECT RAISE(ABORT, 'synthetic_usage_failure'); END;`);
    const outcomes = outcomeEvents();
    await attempt.complete(OK);
    expect(outcomes()).toEqual([expect.objectContaining({ accounting_committed: false })]);
    expect(sqlite.prepare("SELECT count(*) AS count FROM request_audit").get()).toEqual({ count: 0 });
    expect((await listSurfaceCreditStates(env, COMPLETED_AT, "user_provider_attempt"))[1]?.reconciliation)
      .toMatchObject({ recorded_admission_credits: 1, terminal_confirmed_credits: 0, terminal_unconfirmed_credits: 1 });
    // The trigger's text carries no D1 class: the kind says so without copying the message.
    expect(errorSpy).toHaveBeenCalledWith('{"event":"request_accounting_failed","plan_id":"grok.responses","error_kind":"unknown"}');
  });

  it("keeps confirmation after audit retention and rejects a mismatched terminal identity", async () => {
    const { env, sqlite } = fixture();
    const attempt = await admit(env);
    const outcomes = outcomeEvents();
    await attempt.complete(OK);
    expect(outcomes()).toEqual([expect.objectContaining({ accounting_committed: true })]);
    sqlite.exec("DELETE FROM request_audit");
    expect(sqlite.prepare("SELECT terminal_confirmed FROM credit_admissions").get()).toEqual({ terminal_confirmed: 1 });
    expect(() => sqlite.exec("UPDATE credit_admissions SET terminal_confirmed = 0"))
      .toThrow("credit_admission_immutable");
    expect(() => sqlite.exec(`INSERT INTO request_audit (id, plan_id, user_id, status, created_at)
      SELECT attempt_id, 'wrong_plan', user_id, 'ok', admitted_at FROM credit_admissions`))
      .toThrow("credit_terminal_identity_mismatch");
  });

  it("gives repeated caller Request IDs independent admission identities", async () => {
    const { env, sqlite } = fixture();
    const first = await admit(env);
    const second = await admit(env);
    await first.complete(OK);
    await second.complete(OK);
    expect(sqlite.prepare("SELECT count(DISTINCT attempt_id) AS count FROM credit_admissions").get())
      .toEqual({ count: 2 });
    expect(sqlite.prepare("SELECT count(DISTINCT request_id) AS count FROM request_audit").get())
      .toEqual({ count: 1 });
    await expect(admit(env)).rejects.toMatchObject({ code: "surface_credit_exhausted" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM credit_admissions").get()).toEqual({ count: 2 });
  });

  it("rejects a duplicate admission identity without committing a second debit", async () => {
    const { env, sqlite } = fixture();
    const input = { user_id: "user_provider_attempt", key_id: "key_provider_attempt",
      surface_grant: "surface:grok" as const, plan_id: "grok.responses",
      credit_charge: 1, attempt_id: "same_attempt", credential_id: "grok_connection" };
    await consumeSurfaceCredits(env, input, STARTED_AT);
    await expect(consumeSurfaceCredits(env, input, STARTED_AT)).rejects.toThrow();
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 1 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM credit_admissions").get()).toEqual({ count: 1 });
  });

  it("reports request-local admission phase timings without durable fields", async () => {
    const { env, sqlite } = fixture();
    const plan = listExecutionPlans().find(({ id }) => id === "grok.responses")!;
    const ticks = [100, 350, 500].map((offset) => new Date(STARTED_AT.getTime() + offset));

    const attempt = await admitProviderAttempt({ fetch, request: GROK_REQUEST(),
      env,
      ctx: { waitUntil() {} },
      now: () => ticks.shift()!,
      requestContext: {
        requestId: "request_timing",
        startedAt: STARTED_AT.getTime(),
        authCompletedAt: STARTED_AT.getTime() + 75
      },
      auth: {
        user: { id: "user_provider_attempt" },
        apiKey: { id: "key_provider_attempt" }
      } as never,
      plan
    });

    const outcomes = outcomeEvents();
    ticks.push(new Date(STARTED_AT.getTime() + 900));
    await attempt.complete(OK);
    expect(outcomes()).toEqual([expect.objectContaining({
      auth_ms: 75,
      credential_slot_ms: 250,
      credit_admission_ms: 150,
      request_to_admission_ms: 500
    })]);
    const columns = sqlite.prepare("SELECT name FROM pragma_table_info('request_audit')").all().map(row => String(row.name));
    expect(columns.filter(name => name.endsWith("_ms"))).toEqual(["latency_ms"]);
  });

  it("admits one charge and commits one terminal audit and Responses aggregate", async () => {
    const { env, sqlite } = fixture();
    const waits: Promise<unknown>[] = [];
    const plan = listExecutionPlans().find(({ id }) => id === "grok.responses");
    expect(plan).toBeDefined();
    const attempt = await admitProviderAttempt({ fetch, request: GROK_REQUEST(),
      env,
      ctx: { waitUntil: (promise) => waits.push(promise) },
      now: () => COMPLETED_AT,
      requestContext: {
        requestId: "request_provider_attempt",
        startedAt: STARTED_AT.getTime()
      },
      auth: {
        user: { id: "user_provider_attempt" },
        apiKey: { id: "key_provider_attempt" }
      } as never,
      plan: plan!
    });
    expect(attempt.credential).toEqual({
      accessToken: "grok-access-token",
      credentialId: "grok_connection"
    });
    expect(sqlite.prepare(`
      SELECT consumed_credits FROM user_surface_credit_usage
    `).get()).toEqual({ consumed_credits: 1 });
    const readCredit = async () => (await listSurfaceCreditStates(env, COMPLETED_AT, "user_provider_attempt"))
      .find(({ surface_grant }) => surface_grant === plan!.surfaceGrant)!.reconciliation;
    expect(await readCredit()).toEqual({
      recorded_admission_credits: 1,
      terminal_confirmed_credits: 0,
      terminal_unconfirmed_credits: 1,
      charged_admissions: 1,
      terminal_confirmed_admissions: 0
    });
    const outcome = {
      requestStatus: "error" as const,
      upstreamStatus: 200,
      errorCode: "xai_file_binding_failed" as const,
      usage: {
        model: "grok-4.5",
        usage: {
          input_tokens: 10,
          cached_input_tokens: 4,
          output_tokens: 6,
          reasoning_tokens: 2,
          total_tokens: 16,
          provider_cost_usd_ticks: 42
        }
      }
    };

    const first = attempt.complete(outcome);
    const duplicate = attempt.complete(outcome);
    expect(duplicate).toBe(first);
    expect(waits).toHaveLength(1);
    await Promise.all(waits);

    expect(await readCredit()).toMatchObject({
      terminal_confirmed_credits: 1,
      terminal_unconfirmed_credits: 0,
      terminal_confirmed_admissions: 1
    });
    expect(sqlite.prepare(`
      SELECT count(*) AS count FROM credit_admissions AS admission
      JOIN request_audit AS audit ON audit.id = admission.attempt_id
      WHERE admission.user_id = audit.user_id AND admission.key_id = audit.key_id
        AND admission.plan_id = audit.plan_id
    `).get()).toEqual({ count: 1 });

    expect(sqlite.prepare(`
      SELECT plan_id, status, upstream_status, error_code, response_model,
             input_tokens, cached_input_tokens, output_tokens,
             reasoning_tokens, total_tokens, provider_cost_usd_ticks
      FROM request_audit
    `).get()).toEqual({
      plan_id: "grok.responses",
      status: "error",
      upstream_status: 200,
      error_code: "xai_file_binding_failed",
      response_model: "grok-4.5",
      input_tokens: 10,
      cached_input_tokens: 4,
      output_tokens: 6,
      reasoning_tokens: 2,
      total_tokens: 16,
      provider_cost_usd_ticks: 42
    });
    expect(sqlite.prepare(`
      SELECT requests, ok_requests, error_requests, total_tokens,
             token_measurements, provider_cost_usd_ticks, cost_measurements
      FROM usage_daily
    `).get()).toEqual({
      requests: 1,
      ok_requests: 0,
      error_requests: 1,
      total_tokens: 16,
      token_measurements: 1,
      provider_cost_usd_ticks: 42,
      cost_measurements: 1
    });
  });

  it("keeps a conflicting second terminal outcome from double counting", async () => {
    const { env, sqlite } = fixture();
    const waits: Promise<unknown>[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const plan = listExecutionPlans().find(({ id }) => id === "grok.models")!;
    const attempt = await admitProviderAttempt({ fetch, request: GROK_REQUEST(),
      env,
      ctx: { waitUntil: (promise) => waits.push(promise) },
      now: () => COMPLETED_AT,
      requestContext: { requestId: "request_conflict", startedAt: STARTED_AT.getTime() },
      auth: {
        user: { id: "user_provider_attempt" },
        apiKey: { id: "key_provider_attempt" }
      } as never,
      plan
    });

    try {
      attempt.complete({
        requestStatus: "error",
        upstreamStatus: 503,
        errorCode: null
      });
      attempt.complete({
        requestStatus: "ok",
        upstreamStatus: 200,
        errorCode: null
      });
      await Promise.all(waits);

      expect(sqlite.prepare("SELECT count(*) AS count FROM request_audit").get())
        .toEqual({ count: 1 });
      expect(sqlite.prepare("SELECT count(*) AS count FROM usage_daily").get())
        .toEqual({ count: 0 });
      expect(errorSpy).toHaveBeenCalledWith(
        '{"event":"provider_attempt_conflict","plan_id":"grok.models"}'
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("refuses an unresolvable client identity with 503 before reading a credential or spending Credit", async () => {
    const { env, sqlite, freshReads } = fixture({ identityVersion: false });
    await expect(admit(env)).rejects.toMatchObject({ status: 503, code: "upstream_identity_unavailable" });
    expect(freshReads()).toBe(0);
    expect(sqlite.prepare("SELECT count(*) AS count FROM user_surface_credit_usage").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM credit_admissions").get()).toEqual({ count: 0 });
  });

  it("exposes the fallback version it chose on the admitted attempt", async () => {
    const { env } = fixture();
    expect((await admit(env)).clientIdentity).toEqual({ kind: "grok_build", fallbackVersion: "1.2.3" });
  });

  it("does not consume Credit when Credential Slot resolution fails", async () => {
    const { env, sqlite } = fixture({ credentialFailure: true });
    const plan = listExecutionPlans().find(({ id }) => id === "grok.responses")!;

    await expect(admitProviderAttempt({ fetch, request: GROK_REQUEST(),
      env,
      ctx: { waitUntil() {} },
      now: () => COMPLETED_AT,
      requestContext: { requestId: "request_credential_failure", startedAt: STARTED_AT.getTime() },
      auth: {
        user: { id: "user_provider_attempt" },
        apiKey: { id: "key_provider_attempt" }
      } as never,
      plan
    })).rejects.toThrow("credential unavailable");

    expect(sqlite.prepare("SELECT count(*) AS count FROM user_surface_credit_usage").get())
      .toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM request_audit").get())
      .toEqual({ count: 0 });
  });

  it("fails closed before Credit when the key has no binding for the Surface", async () => {
    const { env, sqlite } = fixture({ omitBinding: true });
    const plan = listExecutionPlans().find(({ id }) => id === "grok.responses")!;

    await expect(admitProviderAttempt({ fetch, request: GROK_REQUEST(),
      env,
      ctx: { waitUntil() {} },
      now: () => COMPLETED_AT,
      requestContext: { requestId: "request_missing_binding", startedAt: STARTED_AT.getTime() },
      auth: {
        user: { id: "user_provider_attempt" },
        apiKey: { id: "key_provider_attempt" }
      } as never,
      plan
    })).rejects.toMatchObject({ code: "missing_credential_binding", status: 503 });

    expect(sqlite.prepare("SELECT count(*) AS count FROM user_surface_credit_usage").get())
      .toEqual({ count: 0 });
  });

  it("rejects exhausted Credit before creating a Provider Attempt", async () => {
    const { env, sqlite } = fixture({ allowance: 0 });
    const plan = listExecutionPlans().find(({ id }) => id === "grok.responses")!;

    await expect(admitProviderAttempt({ fetch, request: GROK_REQUEST(),
      env,
      ctx: { waitUntil() {} },
      now: () => COMPLETED_AT,
      requestContext: { requestId: "request_credit_exhausted", startedAt: STARTED_AT.getTime() },
      auth: {
        user: { id: "user_provider_attempt" },
        apiKey: { id: "key_provider_attempt" }
      } as never,
      plan
    })).rejects.toMatchObject({ code: "surface_disabled", status: 403 });

    expect(sqlite.prepare("SELECT count(*) AS count FROM user_surface_credit_usage").get())
      .toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM request_audit").get())
      .toEqual({ count: 0 });
  });
});

const OK = { requestStatus: "ok" as const, upstreamStatus: 200, errorCode: null };

/** The `provider_attempt_outcome` events logged from now until the test ends. */
function outcomeEvents(): () => Record<string, unknown>[] {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  onTestFinished(() => logSpy.mockRestore());
  return () => logSpy.mock.calls
    .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
    .filter(event => event.event === "provider_attempt_outcome");
}
function admit(env: Env) {
  return admitProviderAttempt({ fetch, request: GROK_REQUEST(), env, ctx: { waitUntil() {} }, now: () => COMPLETED_AT,
    requestContext: { requestId: "repeatable_caller_id", startedAt: STARTED_AT.getTime() },
    auth: { user: { id: "user_provider_attempt" }, apiKey: { id: "key_provider_attempt" } } as never,
    plan: listExecutionPlans().find(({ id }) => id === "grok.responses")! });
}

function fixture(options: {
  allowance?: number;
  credentialFailure?: boolean;
  omitBinding?: boolean;
  identityVersion?: false;
} = {}): { env: Env; sqlite: DatabaseSync; freshReads: () => number } {
  const testDb = createTestD1();
  onTestFinished(() => testDb.close());
  const { sqlite } = testDb;
  if (options.identityVersion !== false) seedIdentityVersions(sqlite);
  let freshReads = 0;
  const at = STARTED_AT.toISOString();
  seedUser(sqlite, { id: "user_provider_attempt", email: "provider-attempt@example.test", at });
  seedCredential(sqlite, { id: "grok_connection", capability_source: "grok", label: "Grok", at });
  seedKey(sqlite, {
    id: "key_provider_attempt", user_id: "user_provider_attempt", key_prefix: "cfwd_test_provider", key_hash: "hash",
    at, bindings: options.omitBinding ? {} : { "surface:grok": "grok_connection" }
  });
  setAllowance(sqlite, options.allowance ?? 2, { user_id: "user_provider_attempt", surface_grant: "surface:grok", at });
  return {
    sqlite,
    freshReads: () => freshReads,
    env: {
      DB: testDb.binding,
      TOKEN_AUTHORITY: {
        idFromName: (name: string) => ({ toString: () => name }),
        get: () => ({
          fresh: async () => {
            freshReads += 1;
            if (options.credentialFailure) {
              throw new Error("credential unavailable");
            }
            return { ok: true as const, value: { access_token: "grok-access-token" } };
          }
        })
      }
    } as unknown as Env
  };
}
