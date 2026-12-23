import type { Actor } from "../../src/auth/actor";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  assertIssuanceEntitlement,
  commitPersonalCreditPolicy,
  clearPersonalCreditPolicy,
  consumeSurfaceCredits,
  listSurfaceCreditStates
} from "../../src/auth/credits";
import { race, startRaceWorker } from "../support/race";
import { createTestD1 } from "../support/sqlite-d1";
import { admin, consoleCookie, createKey, createUser, makeFixture } from "../router/fixture";
import { handleRequest } from "../../src/router";
import { seedCredential, seedKey, seedUser, setAllowance } from "../support/rows";

const NOW = new Date("2026-08-10T12:00:00.000Z");
const LATER = new Date("2026-08-10T12:05:00.000Z");
const GRANT = "surface:grok" as const;

describe("inherited surface allowances", () => {
  it("records each admitted charge as an admission and exposes any later unreceipted debit", async () => {
    const { env, sqlite } = fixture();
    await assign(env, { mode: "limited", monthly_allowance: 10 });
    const read = async () => (await listSurfaceCreditStates(env, NOW, "sop-plus"))
      .find(({ surface_grant }) => surface_grant === GRANT)!;
    expect((await read()).reconciliation).toMatchObject({ recorded_admission_credits: 0, charged_admissions: 0 });
    await consumeSurfaceCredits(env, { user_id: "sop-plus", surface_grant: GRANT,
      plan_id: "synthetic_frozen_charge", credit_charge: 2, ...admission() }, NOW);
    const admitted = await read();
    expect(admitted.consumed_credits).toBe(2);
    expect(admitted.reconciliation).toEqual({
      recorded_admission_credits: 2, terminal_confirmed_credits: 0, terminal_unconfirmed_credits: 2,
      charged_admissions: 1, terminal_confirmed_admissions: 0 });
    sqlite.exec("UPDATE user_surface_credit_usage SET consumed_credits = consumed_credits + 1");
    await consume(env, LATER);
    const drifted = await read();
    expect(drifted.reconciliation).toMatchObject({ recorded_admission_credits: 3, charged_admissions: 2 });
    expect(drifted.consumed_credits).toBe(4);
  });

  it("uses an explicit personal cap instead of the organization default", async () => {
    const { env, sqlite } = fixture();
    setAllowance(sqlite, 5, { surface_grant: GRANT });
    const inherited = await listSurfaceCreditStates(env, NOW, "sop-plus");
    expect(inherited.find((state) => state.surface_grant === GRANT)).toMatchObject({
      monthly_allowance: 5,
      source: "organization",
      consumed_credits: 0,
      remaining_credits: 5
    });
    await assign(env, { mode: "limited", monthly_allowance: 0 });
    const zero = await listSurfaceCreditStates(env, NOW, "sop-plus");
    expect(zero.find((state) => state.surface_grant === GRANT)).toMatchObject({
      monthly_allowance: 0,
      source: "personal",
      remaining_credits: 0
    });
    await expect(consume(env, NOW)).rejects.toMatchObject({ status: 403, code: "surface_disabled" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM user_surface_credit_usage").get()).toEqual({ count: 0 });
    expect(zero.find((state) => state.surface_grant === "surface:codex")).toMatchObject({
      monthly_allowance: 0,
      source: "organization"
    });
  });

  it("refuses a personal change once the policy its form was opened with has changed", async () => {
    const { env, sqlite } = fixture();
    const state = async () => (await listSurfaceCreditStates(env, NOW, "sop-plus")).find(row => row.surface_grant === GRANT)!;
    const change = { user_id: "sop-plus", surface_grant: GRANT, previous_mode: null, previous_monthly_allowance: null };
    const audits = () => sqlite.prepare("SELECT count(*) AS count FROM control_changes WHERE action LIKE 'credit_policy.%'").get();
    const refused = { status: 409, code: "credit_policy_rejected" };
    setAllowance(sqlite, 5, { surface_grant: GRANT });
    const inherited = await state();
    setAllowance(sqlite, 6, { surface_grant: GRANT });
    await expect(commitPersonalCreditPolicy(env, ACTOR, { ...change, monthly_allowance: 9, expected: inherited }, NOW)).rejects.toMatchObject(refused);
    expect(await state()).toMatchObject({ source: "organization", monthly_allowance: 6 });
    expect(audits()).toEqual({ count: 0 });
    await commitPersonalCreditPolicy(env, ACTOR, { ...change, monthly_allowance: 9, expected: await state() }, NOW);
    const personal = await state();
    await commitPersonalCreditPolicy(env, ACTOR, { ...change, mode: "unlimited", monthly_allowance: null, expected: personal }, NOW);
    await expect(commitPersonalCreditPolicy(env, ACTOR, { ...change, monthly_allowance: 3, expected: personal }, NOW)).rejects.toMatchObject(refused);
    await expect(clearPersonalCreditPolicy(env, ACTOR, { ...change, expected: personal }, NOW)).rejects.toMatchObject(refused);
    expect(await state()).toMatchObject({ source: "personal", mode: "unlimited" });
    expect(await clearPersonalCreditPolicy(env, ACTOR, { ...change, expected: await state() }, NOW)).toMatchObject({ deleted: true });
  });

  it("keeps recorded use when the override is removed or the cap changes", async () => {
    const { env, sqlite } = fixture();
    setAllowance(sqlite, 4, { surface_grant: GRANT });
    await assign(env, { mode: "limited", monthly_allowance: 2 });
    await consume(env, NOW);
    await consume(env, LATER);
    expect((await clearPersonalCreditPolicy(env, ACTOR, { user_id: "sop-plus", surface_grant: GRANT, previous_mode: "limited", previous_monthly_allowance: 2 }, LATER)).deleted).toBe(true);
    const inherited = (await listSurfaceCreditStates(env, LATER, "sop-plus"))
      .find((state) => state.surface_grant === GRANT);
    expect(inherited).toMatchObject({
      source: "organization",
      monthly_allowance: 4,
      consumed_credits: 2,
      remaining_credits: 2,
      reconciliation: { charged_admissions: 2, recorded_admission_credits: 2 }
    });
    await assign(env, { mode: "limited", monthly_allowance: 1 });
    const lowered = (await listSurfaceCreditStates(env, LATER, "sop-plus"))
      .find((state) => state.surface_grant === GRANT);
    expect(lowered).toMatchObject({ consumed_credits: 2, remaining_credits: 0 });
    await expect(consume(env, NOW)).rejects.toMatchObject({ code: "surface_credit_exhausted", status: 429 });
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 2 });
    const nextMonth = new Date("2026-09-02T00:00:00.000Z");
    await consume(env, nextMonth);
    const periods = sqlite.prepare("SELECT period_start, consumed_credits FROM user_surface_credit_usage ORDER BY period_start").all();
    expect(periods).toEqual([
      { period_start: "2026-08-01", consumed_credits: 2 },
      { period_start: "2026-09-01", consumed_credits: 1 }
    ]);
  });

  it("admits a zero-charge plan after exhaustion and rejects a disabled surface before dispatch", async () => {
    const { env, sqlite } = fixture();
    await assign(env, { mode: "limited", monthly_allowance: 1 });
    await consume(env, NOW);
    await consumeSurfaceCredits(env, {
      user_id: "sop-plus",
      surface_grant: GRANT,
      plan_id: "grok.models",
      credit_charge: 0,
      ...admission()
    }, LATER);
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 1 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM credit_admissions").get()).toEqual({ count: 1 });
    await assign(env, { mode: "disabled", monthly_allowance: null });
    await expect(consumeSurfaceCredits(env, {
      user_id: "sop-plus",
      surface_grant: GRANT,
      plan_id: "grok.models",
      credit_charge: 0,
      ...admission()
    }, LATER)).rejects.toMatchObject({ code: "surface_disabled", status: 403 });
    const denied = await consume(env, LATER).catch((error: unknown) => error);
    expect(denied).toMatchObject({ code: "surface_disabled" });
    expect(denied instanceof Error ? denied.message : "").not.toContain("resets at");
  });

  it("admits no Grok charge against a credential the key was rebound away from after slot selection", async () => {
    let rebind = false;
    const { env, sqlite } = fixture({ onBatch: () => {
      // The rebind commits after the slot resolved grok-sop-plus and before admission's batch.
      if (rebind) sqlite.prepare("UPDATE api_key_surface_credentials SET credential_id = 'grok-other' WHERE api_key_id = 'key-sop-plus'").run();
    } });
    seedCredential(sqlite, { id: "grok-other", capability_source: "grok" });
    await assign(env, { mode: "unlimited", monthly_allowance: null });
    await consume(env, NOW);
    rebind = true;

    await expect(consume(env, LATER)).rejects.toMatchObject({ status: 403, code: "credential_binding_unavailable" });
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").all()).toEqual([{ consumed_credits: 1 }]);
    expect(sqlite.prepare("SELECT count(*) AS count FROM credit_admissions").get()).toEqual({ count: 1 });
    // The same key bound to the credential its new slot resolves is admitted.
    await consumeSurfaceCredits(env, { user_id: "sop-plus", surface_grant: GRANT, plan_id: "grok.responses", credit_charge: 1,
      ...admission(), credential_id: "grok-other" }, LATER);
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").all()).toEqual([{ consumed_credits: 2 }]);
  });

  it("does not invent credit use from the usage ledger and fails closed when the read fails", async () => {
    const { env, sqlite } = fixture();
    sqlite.prepare(
      `INSERT INTO usage_daily (user_id, day, plan_id, response_model, requests, last_seen_at)
       VALUES ('sop-plus', '2026-08-10', 'grok.responses', 'grok', 9, ?)`
    ).run(NOW.toISOString());
    const state = (await listSurfaceCreditStates(env, NOW, "sop-plus"))
      .find((candidate) => candidate.surface_grant === GRANT);
    expect(state?.consumed_credits).toBe(0);
    const broken = {
      DB: {
        prepare() {
          throw new Error("d1 unavailable");
        },
        async batch() {
          throw new Error("d1 unavailable");
        }
      }
    } as unknown as Env;
    await expect(listSurfaceCreditStates(broken, NOW, "sop-plus")).rejects.toThrow("d1 unavailable");
    await expect(consumeSurfaceCredits(broken, {
      user_id: "sop-plus",
      surface_grant: GRANT,
      plan_id: "grok.responses",
      credit_charge: 1,
      ...admission()
    }, NOW)).rejects.toThrow("d1 unavailable");
  });

  it("requires every requested surface to be enabled and does not drop the others", async () => {
    const { env, sqlite } = fixture();
    setAllowance(sqlite, 3, { surface_grant: "surface:codex" });
    await expect(assertIssuanceEntitlement(env, "sop-plus", [
      "surface:codex",
      "surface:grok"
    ], NOW)).rejects.toMatchObject({ code: "surface_not_entitled" });
    // Only the member's seeded key exists: the refused entitlement created none.
    expect(sqlite.prepare("SELECT id FROM api_keys").all()).toEqual([{ id: "key-sop-plus" }]);
    setAllowance(sqlite, 3);
    await assertIssuanceEntitlement(env, "sop-plus", ["surface:codex", "surface:xai"], NOW);
  });

  it("admits at most one of two competing inherited requests", async () => {
    const root = mkdtempSync(join(tmpdir(), "relay-credit-"));
    try {
      const file = join(root, "credit.sqlite");
      const db = createTestD1({ file });
      seedBoundMember(db);
      setAllowance(db, 1, { surface_grant: GRANT });
      db.close();
      const worker = new URL("./credit-race-worker.ts", import.meta.url);
      const results = await race(
        startRaceWorker<CreditRaceResult>(worker, { file }, { holdAt: "INSERT INTO user_surface_credit_usage" }),
        () => startRaceWorker<CreditRaceResult>(worker, { file })
      );
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.some((result) => result.code === "surface_credit_exhausted")).toBe(true);
      const read = createTestD1({ file, migrations: "none" });
      expect(read.sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").all())
        .toEqual([{ consumed_credits: 1 }]);
      expect(read.sqlite.prepare("SELECT count(*) AS count, sum(credit_charge) AS credits FROM credit_admissions").get())
        .toEqual({ count: 1, credits: 1 });
      read.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);

  it("keeps an explicit unlimited policy without a cap and above an organization zero", async () => {
    const { env, sqlite } = fixture();
    await assign(env, { mode: "unlimited", monthly_allowance: null });
    expect(sqlite.prepare(
      "SELECT mode, monthly_allowance FROM user_surface_credit_policies WHERE user_id = ? AND surface_grant = ?"
    ).get("sop-plus", GRANT)).toEqual({ mode: "unlimited", monthly_allowance: null });
    const state = (await listSurfaceCreditStates(env, NOW, "sop-plus")).find((row) => row.surface_grant === GRANT);
    expect(state).toMatchObject({ mode: "unlimited", monthly_allowance: null, remaining_credits: null, source: "personal" });
    await consume(env, NOW);
    await consume(env, LATER);
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 2 });
    await assertIssuanceEntitlement(env, "sop-plus", [GRANT], NOW);
  });

  it("admits a zero charge under a finite zero cap and rejects one when the surface is disabled", async () => {
    const { env, sqlite } = fixture();
    await assign(env, { mode: "limited", monthly_allowance: 0 });
    await consumeSurfaceCredits(env, { user_id: "sop-plus", surface_grant: GRANT, plan_id: "grok.responses", credit_charge: 0, ...admission() }, NOW);
    await expect(consume(env, NOW)).rejects.toMatchObject({ status: 403, code: "surface_disabled" });
    await assign(env, { mode: "disabled", monthly_allowance: null });
    await expect(consumeSurfaceCredits(env, {
      user_id: "sop-plus", surface_grant: GRANT, plan_id: "grok.responses", credit_charge: 0, ...admission()
    }, NOW)).rejects.toMatchObject({ status: 403, code: "surface_disabled" });
    expect(sqlite.prepare("SELECT mode, monthly_allowance FROM user_surface_credit_policies WHERE user_id = 'sop-plus'").all())
      .toEqual([{ mode: "disabled", monthly_allowance: null }]);
    // Without a personal policy or an organization default there is no policy in force:
    // admission fails closed rather than admitting.
    sqlite.prepare("DELETE FROM organization_surface_credit_defaults").run();
    sqlite.prepare("DELETE FROM user_surface_credit_policies WHERE mode <> 'limited'").run();
    await expect(consumeSurfaceCredits(env, {
      user_id: "sop-plus", surface_grant: GRANT, plan_id: "grok.responses", credit_charge: 0, ...admission()
    }, NOW)).rejects.toMatchObject({ status: 503, code: "credit_read_unavailable" });
  });

  it("keeps recorded consumption when a finite cap becomes unlimited and then limited again", async () => {
    const { env, sqlite } = fixture();
    await assign(env, { mode: "limited", monthly_allowance: 2 });
    await consume(env, NOW);
    await assign(env, { mode: "unlimited", monthly_allowance: null });
    await consume(env, LATER);
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 2 });
    await assign(env, { mode: "limited", monthly_allowance: 2 });
    await expect(consume(env, LATER)).rejects.toMatchObject({ status: 429, code: "surface_credit_exhausted" });
    expect(sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 2 });
  });
});

describe("member and operator allowance routes", () => {
  it("shows only the caller's credits and lets an admin change defaults without rewriting keys", async () => {
    const fixture = makeFixture();
    setAllowance(fixture.db, 0);
    const owner = await createUser(fixture, "allowance-owner@example.com");
    const other = await createUser(fixture, "allowance-other@example.com");
    seedUser(fixture.db, { id: "allowance_admin", email: "allowance-admin@example.com", role: "admin" });
    {
      const member = await handleRequest(new Request("https://admin.example.test/me/credits?user_id=" + other.user.id, {
        headers: { Cookie: `__Host-agency-console=${await consoleCookie(fixture, "allowance-owner@example.com")}` }
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(member.status).toBe(200);
      expect(member.headers.get("Cache-Control")).toBe("no-store");
      const body = await member.json() as { credits: Array<{ surface: string; source: string; monthly_allowance: number }> };
      expect(body.credits.map((credit) => credit.surface).sort()).toEqual(["codex", "grok", "xai"]);
      expect(body.credits.every((credit) => credit.monthly_allowance === 0 && credit.source === "organization")).toBe(true);
      expect(JSON.stringify(body)).not.toContain(other.user.id);
      const denied = await handleRequest(new Request("https://admin.example.test/admin/ui/credit-defaults", {
        method: "POST",
        headers: {
          Cookie: `__Host-agency-console=${await consoleCookie(fixture, "allowance-owner@example.com")}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "text/html",
          Origin: "https://admin.example.test"
        },
        body: new URLSearchParams({ codex: "9", grok: "0", xai: "0", expected_codex: "0", expected_grok: "0", expected_xai: "0", confirm: "1" }).toString()
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(denied.status).toBe(403);
      await expect(denied.json()).resolves.toMatchObject({ error: { code: "admin_required" } });
      expect((await fixture.env.DB.prepare("SELECT monthly_allowance FROM organization_surface_credit_defaults WHERE surface_grant = 'surface:codex'").first<{ monthly_allowance: number }>())?.monthly_allowance).toBe(0);
    }

    const issued = await admin(fixture, "https://api.trustedtunnel.app/admin/users/" + owner.user.id + "/keys", {
      method: "POST",
      body: { name: "Denied", grants: ["surface:codex"], credential_bindings: [] }
    });
    expect(issued.status).toBe(403);
    expect(fixture.db.apiKeys.size).toBe(0);
    const updated = await admin(fixture, "https://api.trustedtunnel.app/admin/credit-defaults/codex", {
      method: "PUT",
      body: { monthly_allowance: 6 }
    });
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({ surface_grant: "surface:codex", monthly_allowance: 6 });
    const xai = await admin(fixture, "https://api.trustedtunnel.app/admin/credit-defaults/xai", {
      method: "PUT",
      body: { monthly_allowance: 2 }
    });
    const xaiBody = await xai.json() as { shared_provider_authority?: string };
    expect(xaiBody.shared_provider_authority).toContain("provider team");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    const key = await createKey(fixture, owner.user.id, ["surface:codex"]);
    const keyBindings = () => fixture.db.sqlite.prepare(
      "SELECT surface_grant, credential_id FROM api_key_surface_credentials WHERE api_key_id = ? ORDER BY surface_grant"
    ).all(key.key.id);
    const grantsBefore = keyBindings();
    await admin(fixture, `https://api.trustedtunnel.app/admin/users/${owner.user.id}/credits/codex`, {
      method: "PUT",
      body: { monthly_allowance: 1 }
    });
    expect(keyBindings()).toEqual(grantsBefore);
    expect(fixture.db.controlChanges.some((row) => row.action === "credit_default.set" && row.result === "ok")).toBe(true);
    const failed = await admin(fixture, `https://api.trustedtunnel.app/admin/users/${owner.user.id}/credits/missing`, {
      method: "PUT",
      body: { monthly_allowance: 1 }
    });
    expect(failed.status).toBeGreaterThanOrEqual(400);
  });
});

const ACTOR: Actor = {
  actorKind: "admin_secret",
  email: null,
  userId: null,
  role: null,
  requestId: "req_credit_mode"
};

async function assign(
  env: Env,
  input: { mode: "limited"; monthly_allowance: number } | { mode: "unlimited" | "disabled"; monthly_allowance: null }
): Promise<void> {
  await commitPersonalCreditPolicy(env, ACTOR, {
    user_id: "sop-plus",
    surface_grant: GRANT,
    mode: input.mode,
    monthly_allowance: input.monthly_allowance,
    previous_monthly_allowance: null
  }, NOW);
}

let attempts = 0;
/** A fresh attempt by the member's key, whose slot resolved its bound Grok credential. */
function admission(): { attempt_id: string; key_id: string; credential_id: string } {
  attempts += 1;
  return { attempt_id: `attempt-${attempts}`, key_id: "key-sop-plus", credential_id: "grok-sop-plus" };
}

async function consume(env: Env, now: Date): Promise<void> {
  await consumeSurfaceCredits(env, {
    user_id: "sop-plus",
    surface_grant: GRANT,
    plan_id: "grok.responses",
    credit_charge: 1,
    ...admission()
  }, now);
}

function fixture(options: { onBatch?: () => void } = {}): { env: Env; sqlite: DatabaseSync } {
  const testDb = createTestD1(options);
  onTestFinished(() => testDb.close());
  seedBoundMember(testDb);
  return { sqlite: testDb.sqlite, env: { DB: testDb.binding } as Env };
}

/** The member, a Grok credential and the member's key bound to it for the surface under test. */
function seedBoundMember(db: Parameters<typeof seedUser>[0]): void {
  seedUser(db, { id: "sop-plus", email: "sop-plus@example.test", at: NOW.toISOString() });
  seedCredential(db, { id: "grok-sop-plus", capability_source: "grok" });
  seedKey(db, { id: "key-sop-plus", user_id: "sop-plus", bindings: { [GRANT]: "grok-sop-plus" } });
}

interface CreditRaceResult {
  ok: boolean;
  code?: string;
}
