import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { getApiKeyById } from "../../src/auth/access-store";
import { commitIssuedKey, commitReplacement, listMemberKeys, normalizeKeyName, resolveKeyExpiry } from "../../src/auth/api-keys";
import { handleRequest } from "../../src/router";
import { createTestD1 } from "../support/sqlite-d1";
import { admin, consoleCookie, createUser, makeFixture } from "../router/fixture";
import { seedCredential, seedCreditUsage, seedKey, seedUser, setAllowance } from "../support/rows";

const NOW = new Date("2026-08-10T00:00:00.000Z");

describe("own API key families", () => {
  it("issues, replaces and revokes only the caller's keys", async () => {
    const fixture = makeFixture();
    const owner = await createUser(fixture, "owner@example.com");
    const other = await createUser(fixture, "other@example.com");
    await admin(fixture, `https://api.trustedtunnel.app/admin/users/${owner.user.id}/role`, {
      method: "POST",
      body: { role: "admin" }
    });
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    await fixture.tokenAuthority.save("chatgpt", "shared_default", {
      access_token: "shared_access",
      expires_at: "2020-01-01T00:00:00.000Z",
      status: "active"
    });
    expect((await admin(fixture, "https://api.trustedtunnel.app/admin/credential-defaults/codex", {
      method: "PUT",
      body: { credential_id: "shared_default" }
    })).status).toBe(200);
    const call = async (email: string, path: string, method = "GET", body?: unknown) => handleRequest(new Request(`https://admin.example.test${path}`, {
      method,
      headers: {
        Cookie: `__Host-agency-console=${await consoleCookie(fixture, email)}`,
        Origin: "https://admin.example.test",
        "Content-Type": "application/json"
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    }), fixture.env, fixture.ctx, fixture.deps);

    const forbidden = await call("owner@example.com", "/me/keys", "POST", {
      name: "First",
      surfaces: ["codex"],
      credential_id: "shared_default"
    });
    expect(forbidden.status).toBe(400);

    // A member request names surfaces by id; a grant string is not a second spelling.
    const grantSpelling = await call("owner@example.com", "/me/keys", "POST", { name: "First", surfaces: ["surface:codex"] });
    expect(grantSpelling.status).toBe(400);
    await expect(grantSpelling.json()).resolves.toMatchObject({ error: { code: "invalid_surface_grants" } });
    expect(fixture.db.apiKeys.size).toBe(0);

    // A body never names the owner: naming another account is refused before any key exists.
    const retargeted = await call("owner@example.com", "/me/keys", "POST", { name: "First", surfaces: ["codex"], user_id: other.user.id });
    expect(retargeted.status).toBe(400);
    await expect(retargeted.json()).resolves.toMatchObject({ error: { code: "owner_selection_forbidden" } });
    expect(fixture.db.apiKeys.size).toBe(0);

    const created = await call("owner@example.com", "/me/keys", "POST", {
      name: "  First  ",
      surfaces: ["codex"]
    });
    expect(created.status).toBe(201);
    const createdBody = await created.json() as { api_key: string; key: { id: string; name: string; expires_at: string; family_id: string } };
    expect(createdBody.api_key.startsWith("cfwd_")).toBe(true);
    expect(createdBody.key.name).toBe("First");
    expect(createdBody.key.expires_at).toBe("2026-09-22T00:00:00.000Z");
    expect(fixture.db.apiKeys.get(createdBody.key.id)?.user_id).toBe(owner.user.id);
    expect(JSON.stringify(fixture.db.apiKeys.get(createdBody.key.id))).not.toContain(createdBody.api_key);

    const duplicate = await call("owner@example.com", "/me/keys", "POST", { name: "First", surfaces: ["codex"] });
    expect(duplicate.status).toBe(201);
    const operatorIssued = await admin(fixture, `https://api.trustedtunnel.app/admin/users/${other.user.id}/keys`, {
      method: "POST",
      body: {
        name: "Other key",
        grants: ["surface:codex"],
        credential_bindings: [{ surface_grant: "surface:codex", credential_id: "shared_default" }]
      }
    });
    expect(operatorIssued.status).toBe(201);
    // The operator seam names a key's surface grants `grants`, in the request and the response.
    expect(((await operatorIssued.json()) as { key: Record<string, unknown> }).key).toMatchObject({ grants: ["surface:codex"] });

    const listed = await call("owner@example.com", "/me/keys");
    const listedBody = await listed.json() as { keys: Array<Record<string, unknown>> };
    expect(listedBody.keys.map((key) => key.name).sort()).toEqual(["First", "First"]);
    expect(JSON.stringify(listedBody)).not.toContain(createdBody.api_key);
    expect(JSON.stringify(listedBody)).not.toContain("shared_default");
    expect(JSON.stringify(listedBody)).not.toContain("key_hash");

    fixture.db.seedChatGptCredential({
      id: "codex_other",
      kind: "shared",
      upstream_email: null,
      upstream_account_id: null,
      status: "active",
      expires_at: null,
      last_refresh_at: null,
      created_at: "2026-06-24T00:00:00.000Z",
      updated_at: "2026-06-24T00:00:00.000Z"
    });
    await fixture.tokenAuthority.save("chatgpt", "codex_other", {
      access_token: "other_access",
      expires_at: "2026-07-01T00:00:00.000Z",
      status: "active"
    });
    expect((await admin(fixture, "https://api.trustedtunnel.app/admin/credential-defaults/codex", {
      method: "PUT",
      body: { credential_id: "codex_other" }
    })).status).toBe(200);
    const replaced = await call("owner@example.com", `/me/keys/${createdBody.key.id}/replace`, "POST", {});
    expect(replaced.status).toBe(201);
    const replacedBody = await replaced.json() as { api_key: string; key: { id: string; family_id: string }; old_key_remains_active: boolean };
    expect(replacedBody.old_key_remains_active).toBe(true);
    expect(replacedBody.key.family_id).toBe(createdBody.key.family_id);
    expect(replacedBody.api_key).not.toBe(createdBody.api_key);
    const binding = await admin(fixture, `https://api.trustedtunnel.app/admin/keys/${replacedBody.key.id}/credential-bindings`, { method: "GET" });
    expect(await binding.json()).toMatchObject({
      bindings: [expect.objectContaining({ surface_grant: "surface:codex", credential_id: "shared_default" })]
    });
    const again = await call("owner@example.com", `/me/keys/${createdBody.key.id}/replace`, "POST", {});
    expect(again.status).toBe(409);

    const missing = await call("owner@example.com", "/me/keys/missing/revoke", "POST");
    const foreign = await call("other@example.com", `/me/keys/${createdBody.key.id}/revoke`, "POST");
    expect(missing.status).toBe(404);
    expect(foreign.status).toBe(404);
    expect((await missing.json() as { error: { code: string } }).error.code)
      .toBe((await foreign.json() as { error: { code: string } }).error.code);

    const renamed = await call("owner@example.com", `/me/keys/${replacedBody.key.id}/rename`, "POST", { name: "Renamed" });
    expect(renamed.status).toBe(200);
    expect(fixture.db.apiKeys.get(replacedBody.key.id)?.key_hash)
      .toBe(fixture.db.apiKeys.get(replacedBody.key.id)?.key_hash);

    seedCreditUsage(fixture.db, { user_id: owner.user.id, surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 3 });
    const revoked = await call("owner@example.com", `/me/keys/${createdBody.key.id}/revoke`, "POST");
    expect(revoked.status).toBe(200);
    const credits = await admin(fixture, `https://api.trustedtunnel.app/admin/users/${owner.user.id}/credits`, { method: "GET" });
    expect(await credits.json()).toMatchObject({
      states: expect.arrayContaining([expect.objectContaining({
        surface_grant: "surface:codex",
        consumed_credits: 3
      })])
    });
    expect(fixture.db.apiKeys.get(replacedBody.key.id)?.status).toBe("active");

    const ownerKeys = () => [...fixture.db.apiKeys.values()].filter((key) => key.user_id === owner.user.id);
    const held = ownerKeys().length;
    expect(held).toBeGreaterThan(0);
    const cleared = await call("owner@example.com", "/me/keys/revoke-all", "POST", {});
    expect(cleared.status).toBe(200);
    expect(fixture.db.users.get(owner.user.id)?.status).toBe("active");
    // Revocation keeps every key row: none is deleted and none stays usable.
    expect(ownerKeys()).toHaveLength(held);
    expect(ownerKeys().filter((key) => key.status !== "revoked")).toEqual([]);
  });

  it("keeps a family replaceable at the five-family cap without opening a sixth family", async () => {
    const { env, sqlite } = database();
    seedCredential(sqlite, { id: "codex_keys", label: "Codex", at: NOW.toISOString() });
    const actor = { actorKind: "admin_secret" as const, email: null, userId: null, role: null, requestId: "req" };
    // Replacement still needs a complete usable sticky binding.
    for (let index = 0; index < 5; index += 1) {
      seedKey(sqlite, {
        id: `work_${index}`, user_id: "user_keys", key_prefix: `pfx_${index}`, key_hash: "hash", name: "Work",
        family_id: `family:work_${index}`, expires_at: "2099-01-01T00:00:00.000Z", at: NOW.toISOString(), bindings: { "surface:codex": "codex_keys" }
      });
    }
    await expect(commitIssuedKey(env, actor, {
      user_id: "user_keys",
      name: "New family",
      grants: ["surface:codex"],
      expires_at: resolveKeyExpiry(undefined, NOW),
      selections: [{ surface_grant: "surface:codex", credential_id: "codex_keys" }],
      action: "key.create"
    }, NOW)).rejects.toMatchObject({ code: "key_family_cap" });
    const source = (await getApiKeyById(env, "work_0"))!;
    const replaced = await commitReplacement(env, actor, {
      ...source,
      name: "Work",
      expires_at: "2099-01-01T00:00:00.000Z",
      last_used_at: null,
      revoked_at: null
    } as never, undefined, NOW);
    expect(replaced.family_id).toBe("family:work_0");
    expect(sqlite.prepare("SELECT family_id FROM api_keys WHERE id = ?").get(replaced.id))
      .toEqual({ family_id: "family:work_0" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM api_keys WHERE id = 'work_0' AND status = 'active'").get()).toEqual({ count: 1 });
    await expect(commitReplacement(env, actor, {
      ...source,
      name: "Work",
      expires_at: "2099-01-01T00:00:00.000Z",
      last_used_at: null,
      revoked_at: null
    } as never, undefined, NOW)).rejects.toMatchObject({ code: "key_family_overlap" });
    expect(normalizeKeyName("  ok  ")).toBe("ok");
    expect(() => normalizeKeyName("a\nb")).toThrow(/control characters/);
    expect(() => resolveKeyExpiry("2020-01-01T00:00:00.000Z", NOW)).toThrow(/future/);
    expect(() => resolveKeyExpiry("2028-01-01T00:00:00.000Z", NOW)).toThrow(/365 days/);
    expect(await listMemberKeys(env, "user_keys")).toHaveLength(6);
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes WHERE action = 'key.create'").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes WHERE action = 'key.replace.create'").get()).toEqual({ count: 1 });
  });
});

function database(): { env: Env; sqlite: DatabaseSync } {
  const testDb = createTestD1();
  seedUser(testDb, { id: "user_keys", email: "keys@example.com", at: NOW.toISOString() });
  setAllowance(testDb, 10);
  return { env: { DB: testDb.binding, API_KEY_HASH_PEPPER: "pepper" } as Env, sqlite: testDb.sqlite };
}
