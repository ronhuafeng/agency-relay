import { describe, expect, it, onTestFinished } from "vitest";
import {
  listApiKeySurfaceCredentials,
  replaceApiKeySurfaceCredential
} from "../../src/auth/bindings";
import { commitIssuedKey } from "../../src/auth/api-keys";
import type { Actor } from "../../src/auth/actor";
import { seedCredential, seedUser, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-08-30T00:00:00.000Z");
const ACTOR: Actor = { actorKind: "admin_secret", email: null, userId: null, role: null, requestId: "req_binding" };

describe("API key Surface Credential bindings", () => {
  it("binds each Surface to one compatible credential and copies bindings on replacement", async () => {
    const { env, sqlite } = fixture();
    const first = await commitIssuedKey(env, ACTOR, {
      user_id: "user_binding",
      name: "Workstation",
      action: "key.create",
      grants: ["surface:codex", "surface:grok", "surface:xai"],
      expires_at: "2099-01-01T00:00:00.000Z",
      selections: [
        { surface_grant: "surface:codex", credential_id: "auth_a" },
        { surface_grant: "surface:grok", credential_id: "sub_a" },
        { surface_grant: "surface:xai", credential_id: "sub_b" }
      ]
    }, NOW);

    expect(first.family_id).toEqual(expect.stringMatching(/\S/));
    expect(sqlite.prepare("SELECT family_id FROM api_keys WHERE id = ?").get(first.id))
      .toEqual({ family_id: first.family_id });
    expect(await listApiKeySurfaceCredentials(env, first.id)).toEqual([
      expect.objectContaining({ surface_grant: "surface:codex", credential_id: "auth_a" }),
      expect.objectContaining({ surface_grant: "surface:grok", credential_id: "sub_a" }),
      expect.objectContaining({ surface_grant: "surface:xai", credential_id: "sub_b" })
    ]);

    const replacement = await commitIssuedKey(env, ACTOR, {
      user_id: "user_binding",
      name: "Workstation replacement",
      action: "key.replace.create",
      family_id: first.family_id!,
      grants: ["surface:codex", "surface:grok", "surface:xai"],
      expires_at: "2099-01-01T00:00:00.000Z",
      copy_bindings_from_api_key_id: first.id
    }, NOW);
    expect((await listApiKeySurfaceCredentials(env, replacement.id)).map((row) => [
      row.surface_grant,
      row.credential_id
    ])).toEqual([
      ["surface:codex", "auth_a"],
      ["surface:grok", "sub_a"],
      ["surface:xai", "sub_b"]
    ]);
  });

  it("changes one binding without changing the other Surface bindings", async () => {
    const { env } = fixture();
    const key = await commitIssuedKey(env, ACTOR, {
      user_id: "user_binding",
      name: "Service",
      action: "key.create",
      grants: ["surface:grok", "surface:xai"],
      expires_at: "2099-01-01T00:00:00.000Z",
      selections: [
        { surface_grant: "surface:grok", credential_id: "sub_a" },
        { surface_grant: "surface:xai", credential_id: "sub_a" }
      ]
    }, NOW);

    await replaceApiKeySurfaceCredential(env, {
      api_key_id: key.id,
      surface_grant: "surface:xai",
      credential_id: "sub_b"
    }, ACTOR, NOW);

    expect((await listApiKeySurfaceCredentials(env, key.id)).map((row) => [
      row.surface_grant,
      row.credential_id
    ])).toEqual([
      ["surface:grok", "sub_a"],
      ["surface:xai", "sub_b"]
    ]);
  });

  it("issues a key for explicit unlimited when the organization default is zero", async () => {
    const { env, sqlite } = fixture();
    setAllowance(sqlite, 0);
    setAllowance(sqlite, "unlimited", { user_id: "user_binding", surface_grant: "surface:codex", at: NOW.toISOString() });
    const key = await commitIssuedKey(env, ACTOR, {
      user_id: "user_binding",
      name: "Unlimited",
      action: "key.create",
      grants: ["surface:codex"],
      expires_at: "2099-01-01T00:00:00.000Z",
      selections: [{ surface_grant: "surface:codex", credential_id: "auth_a" }]
    }, NOW);
    expect(key.user_id).toBe("user_binding");
    expect(key.family_id).toEqual(expect.stringMatching(/\S/));
    expect(sqlite.prepare("SELECT family_id FROM api_keys WHERE id = ?").get(key.id))
      .toEqual({ family_id: key.family_id });
    sqlite.prepare("DELETE FROM user_surface_credit_policies WHERE mode <> 'limited'").run();
    await expect(commitIssuedKey(env, ACTOR, {
      user_id: "user_binding",
      name: "Unavailable",
      action: "key.create",
      grants: ["surface:codex"],
      expires_at: "2099-01-01T00:00:00.000Z",
      selections: [{ surface_grant: "surface:codex", credential_id: "auth_a" }]
    }, NOW)).rejects.toMatchObject({ code: "surface_not_entitled" });
  });

  it("refuses a key whose selections do not bind exactly its grants", async () => {
    const { env, sqlite } = fixture();
    for (const selections of [
      [{ surface_grant: "surface:codex" as const, credential_id: "auth_a" }],
      [{ surface_grant: "surface:codex" as const, credential_id: "auth_a" }, { surface_grant: "surface:grok" as const, credential_id: "sub_a" },
        { surface_grant: "surface:xai" as const, credential_id: "sub_a" }]
    ]) {
      await expect(commitIssuedKey(env, ACTOR, {
        user_id: "user_binding",
        name: "Partial",
        action: "key.create",
        grants: ["surface:codex", "surface:grok"],
        expires_at: "2099-01-01T00:00:00.000Z",
        selections
      }, NOW)).rejects.toMatchObject({ code: "invalid_credential_bindings" });
    }
    expect(sqlite.prepare("SELECT count(*) AS count FROM api_keys").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM api_key_surface_credentials").get()).toEqual({ count: 0 });
  });

  it("rejects a credential from the wrong capability source without writing a key", async () => {
    const { env, sqlite } = fixture();
    await expect(commitIssuedKey(env, ACTOR, {
      user_id: "user_binding",
      name: "Wrong account type",
      action: "key.create",
      grants: ["surface:codex"],
      expires_at: "2099-01-01T00:00:00.000Z",
      selections: [{ surface_grant: "surface:codex", credential_id: "sub_a" }]
    }, NOW)).rejects.toMatchObject({ code: "invalid_credential" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM api_keys").get()).toEqual({ count: 0 });
  });
  it.each([["an unknown credential", "missing"], ["a ChatGPT credential", "auth_a"]])("refuses %s for a Grok grant as incompatible without writing a key", async (_label, credentialId) => {
    const { env, sqlite } = fixture();
    await expect(commitIssuedKey(env, ACTOR, {
      user_id: "user_binding", name: "Wrong account", action: "key.create", grants: ["surface:grok"],
      expires_at: "2099-01-01T00:00:00.000Z", selections: [{ surface_grant: "surface:grok", credential_id: credentialId }]
    }, NOW)).rejects.toMatchObject({ status: 400, code: "invalid_credential" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM api_keys").get()).toEqual({ count: 0 });
  });

  it("refuses a retiring credential with the binding rule's one code and writes no key", async () => {
    const { env, sqlite } = fixture();
    sqlite.prepare("UPDATE credentials SET status = 'retiring' WHERE id = 'sub_a'").run();
    await expect(commitIssuedKey(env, ACTOR, {
      user_id: "user_binding", name: "Retiring", action: "key.create", grants: ["surface:grok"],
      expires_at: "2099-01-01T00:00:00.000Z", selections: [{ surface_grant: "surface:grok", credential_id: "sub_a" }]
    }, NOW)).rejects.toMatchObject({ status: 409, code: "credential_not_selectable" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM api_keys").get()).toEqual({ count: 0 });
  });
});

function fixture() {
  const testDb = createTestD1();
  onTestFinished(() => testDb.close());
  const timestamp = NOW.toISOString();
  seedUser(testDb, { id: "user_binding", at: timestamp });
  setAllowance(testDb, 10);
  for (const [id, label] of [["auth_a", "ChatGPT A"], ["auth_b", "ChatGPT B"]]) {
    seedCredential(testDb, { id, label, at: timestamp });
  }
  for (const [id, label] of [["sub_a", "Grok A"], ["sub_b", "Grok B"]]) {
    seedCredential(testDb, { id, capability_source: "grok", label, at: timestamp });
  }
  testDb.sqlite.exec("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('user_binding','sub_a','t'), ('user_binding','sub_b','t')");
  return { env: { DB: testDb.binding, API_KEY_HASH_PEPPER: "binding-test-pepper" } as Env, sqlite: testDb.sqlite };
}
