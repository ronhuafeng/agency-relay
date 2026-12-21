import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, createMiniflare } from "../support/miniflare";

// One-release adoption of the previous TokenAuthority storage layout, over real Durable Object
// storage in workerd. The next release deletes this file with src/auth/token-record-adoption.ts.
//
// Accept: the record served after adoption is the one stored before it, under the credential's own
// object, and the previous layout is gone. Reject: a lost record, a record served or kept by the
// old `subscription:` object after it was adopted, or a revoke that leaves tokens behind.

const FUTURE = "2099-01-01T00:00:00.000Z";
const NOW = "2026-06-24T00:00:00.000Z";

let runtime: any;

/** Calls a TokenAuthority RPC on the object of that name, as a Worker holding the namespace does. */
async function call(name: string, method: string, ...args: unknown[]): Promise<any> {
  const response = await runtime.dispatchFetch("https://fixture.test/rpc", {
    method: "POST", body: JSON.stringify({ name, method, args })
  });
  const body = await response.json() as { value?: unknown; error?: string };
  if (!response.ok) throw new Error(body.error ?? "RPC failed");
  return body.value ?? null;
}

const status = (name: string) => call(name, "adoptionStatus");
const keys = (name: string) => call(name, "fixtureKeys");

function legacyChatGpt(id: string) {
  return {
    auth_id: id, access_token: "synthetic-chatgpt-access", refresh_token: "synthetic-chatgpt-refresh",
    expires_at: FUTURE, account_id: "acct-chatgpt", email: "shared@example.test", status: "active", last_refresh_at: NOW
  };
}

function legacyGrok(id: string) {
  return {
    account_id: id, access_token: "synthetic-grok-access", refresh_token: "synthetic-grok-refresh",
    oidc_client_id: "synthetic-grok-client", expires_at: FUTURE, account_ref: "team-grok", status: "active",
    last_refresh_at: NOW, capability_source: "grok", email: "grok@example.test"
  };
}

async function seedGrok(id: string) {
  await call(`subscription:${id}`, "fixtureSeed", { subscription_credential: legacyGrok(id) }, Date.parse(FUTURE));
}

beforeAll(async () => {
  const compiled = await build({
    stdin: { resolveDir: process.cwd(), sourcefile: "token-record-adoption-fixture.ts", contents: `
      import { TokenAuthority as Production } from "./src/auth/token-authority";
      import { decryptJson, encryptJson } from "./src/crypto";
      // Test-only access to raw storage; every other method is the production class.
      export class TokenAuthority extends Production {
        async fixtureSeed(encrypted, alarmAt) {
          for (const [key, value] of Object.entries(encrypted)) {
            await this.ctx.storage.put(key, await encryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, value));
          }
          if (alarmAt) await this.ctx.storage.setAlarm(alarmAt);
        }
        async fixtureKeys() { return [...(await this.ctx.storage.list()).keys()].sort(); }
        async fixtureAlarm() { return this.ctx.storage.getAlarm(); }
        async fixtureRead(key) {
          const stored = await this.ctx.storage.get(key);
          return stored ? decryptJson(this.env.TOKEN_ENCRYPTION_KEY_V1, stored) : null;
        }
        async fixtureFailNextRelease() { await this.ctx.storage.put("fixture_fail_release", true); }
        async releaseLegacyRecord() {
          if (await this.ctx.storage.get("fixture_fail_release")) {
            await this.ctx.storage.delete("fixture_fail_release");
            throw new Error("Synthetic crash before release");
          }
          return super.releaseLegacyRecord();
        }
      }
      export default { async fetch(request, env) {
        const { name, method, args } = await request.json();
        try {
          const value = await env.TOKEN_AUTHORITY.getByName(name)[method](...args);
          return Response.json({ value: value ?? null });
        } catch (error) { return Response.json({ error: String(error?.message ?? error) }, { status: 500 }); }
      }};` },
    bundle: true, write: false, format: "esm", platform: "node", external: ["cloudflare:workers"], logLevel: "silent"
  });
  runtime = createMiniflare({
    modules: true, script: compiled.outputFiles[0]!.text, compatibilityDate: "2026-06-24", compatibilityFlags: ["nodejs_compat"],
    bindings: { TOKEN_ENCRYPTION_KEY_V1: "synthetic-adoption-encryption-key" },
    d1Databases: { DB: "token-record-adoption-db" },
    durableObjects: { TOKEN_AUTHORITY: { className: "TokenAuthority", useSQLite: true } }
  });
  const db: D1Database = await runtime.getD1Database("DB");
  await applyMigrations(db);
  for (const [id, source] of [["chatgpt-a", "chatgpt"], ["grok-a", "grok"], ["grok-b", "grok"], ["grok-c", "grok"], ["grok-d", "grok"], ["grok-e", "grok"]]) {
    await db.prepare(`INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at) VALUES (?,?,?,'active',?,?)`)
      .bind(id, source, "Synthetic", NOW, NOW).run();
  }
}, 60000);

afterAll(async () => { await runtime?.dispose(); });

describe("adoption of the previous TokenAuthority layout", () => {
  it("rewrites a ChatGPT record in place before serving it", async () => {
    await call("chatgpt-a", "fixtureSeed", { token: legacyChatGpt("chatgpt-a") });
    expect(await status("chatgpt-a")).toMatchObject({ record: null, legacy_chatgpt_record: true });

    expect(await call("chatgpt-a", "fresh", "chatgpt", "chatgpt-a"))
      .toEqual({ ok: true, value: { access_token: "synthetic-chatgpt-access", upstream_account_id: "acct-chatgpt" } });
    expect(await call("chatgpt-a", "fixtureRead", "credential")).toEqual({
      credential_id: "chatgpt-a", capability_source: "chatgpt", access_token: "synthetic-chatgpt-access",
      refresh_token: "synthetic-chatgpt-refresh", expires_at: FUTURE, upstream_account_id: "acct-chatgpt",
      upstream_email: "shared@example.test", status: "active", last_refresh_at: NOW
    });
    expect(await keys("chatgpt-a")).toEqual(["credential"]);
    const adopted = { record: { credential_id: "chatgpt-a", capability_source: "chatgpt", status: "active" },
      legacy_chatgpt_record: false, legacy_grok_record: false, moved: false, release_pending: false, personal_grant: null };
    expect(await status("chatgpt-a")).toEqual(adopted);
    expect(await call("chatgpt-a", "adoptLegacyRecord", "chatgpt", "chatgpt-a")).toEqual(adopted);
  });

  it("rewrites a personal Codex grant's token in place", async () => {
    const grant = { connection: "personal-a", vaultId: "vault-a", clientId: "synthetic-client", token: legacyChatGpt("personal-a") };
    await call("personal-codex:vault-a", "fixtureSeed", { personal_grant: grant });
    expect(await status("personal-codex:vault-a")).toMatchObject({ personal_grant: "legacy", record: null });

    expect(await call("personal-codex:vault-a", "adoptLegacyRecord")).toMatchObject({ personal_grant: "current", record: null });
    expect(await call("personal-codex:vault-a", "fixtureRead", "personal_grant")).toEqual({
      ...grant,
      token: {
        credential_id: "personal-a", capability_source: "chatgpt", access_token: "synthetic-chatgpt-access",
        refresh_token: "synthetic-chatgpt-refresh", expires_at: FUTURE, upstream_account_id: "acct-chatgpt",
        upstream_email: "shared@example.test", status: "active", last_refresh_at: NOW
      }
    });
  });

  it("pulls a Grok record into the credential's object and erases the subscription object", async () => {
    await seedGrok("grok-a");
    expect(await status("subscription:grok-a")).toMatchObject({ legacy_grok_record: true, moved: false });
    expect(await status("grok-a")).toMatchObject({ record: null });

    expect(await call("grok-a", "fresh", "grok", "grok-a"))
      .toEqual({ ok: true, value: { access_token: "synthetic-grok-access", upstream_account_id: "team-grok" } });
    expect(await call("grok-a", "fixtureRead", "credential")).toEqual({
      credential_id: "grok-a", capability_source: "grok", access_token: "synthetic-grok-access",
      refresh_token: "synthetic-grok-refresh", oidc_client_id: "synthetic-grok-client", expires_at: FUTURE,
      upstream_account_id: "team-grok", status: "active", last_refresh_at: NOW
    });
    expect(await status("grok-a")).toMatchObject({
      record: { credential_id: "grok-a", capability_source: "grok", status: "active" }, release_pending: false
    });
    expect(await call("grok-a", "fixtureAlarm")).toEqual(expect.any(Number));
    expect(await keys("subscription:grok-a")).toEqual([]);
    expect(await call("subscription:grok-a", "fixtureAlarm")).toBeNull();
    expect(await call("grok-a", "fresh", "grok", "grok-a")).toMatchObject({ ok: true });
  });

  it("repeats a hand-over whose receiver crashed, and never serves the record from the old object", async () => {
    await seedGrok("grok-b");
    // The receiving object crashed after the hand-over returned and before it wrote anything.
    expect(await call("subscription:grok-b", "handOverLegacyRecord")).toEqual(expect.objectContaining({ kid: "v1" }));
    expect(await status("subscription:grok-b")).toMatchObject({ legacy_grok_record: true, moved: true });
    expect(await call("subscription:grok-b", "fresh", "grok", "grok-b"))
      .toMatchObject({ ok: false, error: { code: "missing_credential_token" } });

    expect(await call("grok-b", "fresh", "grok", "grok-b")).toMatchObject({ ok: true, value: { access_token: "synthetic-grok-access" } });
    expect(await keys("subscription:grok-b")).toEqual([]);
    expect(await status("grok-b")).toMatchObject({ record: { credential_id: "grok-b" }, release_pending: false });
  });

  it("serves from the credential's object after a crash before release, and finishes the release on the next call", async () => {
    await seedGrok("grok-c");
    await call("subscription:grok-c", "fixtureFailNextRelease");

    expect(await call("grok-c", "fresh", "grok", "grok-c")).toMatchObject({ ok: true, value: { access_token: "synthetic-grok-access" } });
    expect(await status("grok-c")).toMatchObject({ record: { credential_id: "grok-c" }, release_pending: true });
    expect(await status("subscription:grok-c")).toMatchObject({ legacy_grok_record: true, moved: true });

    expect(await call("grok-c", "adoptLegacyRecord", "grok", "grok-c")).toMatchObject({ record: { credential_id: "grok-c" }, release_pending: false });
    expect(await keys("subscription:grok-c")).toEqual([]);
  });

  it("applies a revoke during adoption to both objects, and reports a failed release instead of completing", async () => {
    await seedGrok("grok-d");
    await call("subscription:grok-d", "fixtureFailNextRelease");

    await expect(call("grok-d", "revoke", "grok", "grok-d")).rejects.toThrow();
    expect(await status("subscription:grok-d")).toMatchObject({ legacy_grok_record: true, moved: true });

    await call("grok-d", "revoke", "grok", "grok-d");
    expect(await keys("subscription:grok-d")).toEqual([]);
    expect(await status("grok-d")).toMatchObject({ record: { credential_id: "grok-d", status: "revoked" }, release_pending: false });
    expect(await call("grok-d", "fixtureRead", "credential"))
      .toEqual({ credential_id: "grok-d", capability_source: "grok", access_token: "", status: "revoked" });
    expect(await call("grok-d", "fresh", "grok", "grok-d")).toMatchObject({ ok: false, error: { code: "credential_inactive" } });
  });

  it("keeps a save made during adoption over the pulled record", async () => {
    await seedGrok("grok-e");
    expect(await call("grok-e", "save", "grok", "grok-e", { access_token: "synthetic-saved-access", status: "active", expires_at: FUTURE }))
      .toEqual({ ok: true, value: null });
    expect(await call("grok-e", "fresh", "grok", "grok-e")).toEqual({ ok: true, value: { access_token: "synthetic-saved-access" } });
    expect(await keys("subscription:grok-e")).toEqual([]);
  });

  it("creates no storage in either object when revoking a Grok name that never stored a record", async () => {
    await call("grok-none", "revoke", "grok", "grok-none");
    expect(await keys("grok-none")).toEqual([]);
    expect(await keys("subscription:grok-none")).toEqual([]);
  });
});
