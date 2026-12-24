import { describe, expect, it, onTestFinished } from "vitest";
import { PersonalGrantVault } from "../../src/auth/personal-grant-vault";
import type { CredentialTokenRecord } from "../../src/auth/token-records";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-10-25T00:00:00.000Z");
const KEY = "synthetic-encryption";
const claims = Buffer.from(JSON.stringify({ sub: "opaque", "https://api.openai.com/auth": { chatgpt_user_id: "member-subject", chatgpt_account_id: "account_plan" } })).toString("base64url");

/**
 * One member's personal connection whose stored access token has expired, so the next request refreshes
 * it. The refresh blocks until the test releases it, which lets a disconnect (or a disconnect followed by
 * a new authorization) land while the provider call is in flight, as it can in production.
 */
async function fixture() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  seedUser(db, { id: "member", email: "member@example.test" });
  seedCredential(db, { id: "plan", kind: "personal" });
  seedPersonalConnection(db, { credential_id: "plan", owner_user_id: "member", 
    subject: "member-subject", upstream_account_id: "account_plan", vault_id: "vault_a" });
  seedKey(db, { id: "key", user_id: "member", bindings: { "surface:codex": "plan" } });

  const stored = new Map<string, unknown>();
  const storage = {
    get: async (key: string) => stored.get(key),
    put: async (key: string, value: unknown) => { stored.set(key, value); },
    delete: async (key: string) => stored.delete(key),
    deleteAll: async () => { stored.clear(); },
    setAlarm: async () => {},
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(storage)
  };
  let release!: (response: Response) => void;
  let entered!: () => void;
  const refreshStarted = new Promise<void>(resolve => { entered = resolve; });
  const providerCalls: string[] = [];
  const deps = {
    now: () => NOW,
    fetch: (async (input: RequestInfo | URL) => {
      providerCalls.push(String(input));
      entered();
      return new Promise<Response>(resolve => { release = resolve; });
    }) as typeof fetch
  };
  const env = { DB: db.binding, TOKEN_ENCRYPTION_KEY_V1: KEY } as unknown as Env;
  const vault = new PersonalGrantVault(storage as unknown as DurableObjectStorage, env, deps);
  const token: CredentialTokenRecord = {
    credential_id: "plan", capability_source: "chatgpt", status: "active",
    access_token: "expired-access", refresh_token: "spent-refresh", id_token: `synthetic.${claims}.synthetic`,
    upstream_account_id: "account_plan", expires_at: new Date(NOW.getTime() - 60_000).toISOString()
  };
  await vault.stage({ connection: "plan", vaultId: "vault_a", token });
  const secretBefore = stored.get("personal_grant");
  // What disconnectPersonal commits: the vault id is withdrawn and the generation advances.
  const disconnect = () => db.sqlite.exec("UPDATE personal_codex_connections SET vault_id = NULL, credential_generation = 2 WHERE credential_id = 'plan'");
  const connection = () => db.sqlite.prepare("SELECT vault_id, credential_generation FROM personal_codex_connections WHERE credential_id = 'plan'").get();
  const status = () => db.sqlite.prepare("SELECT status FROM credentials WHERE id = 'plan'").get();
  return { db, vault, stored, secretBefore, refreshStarted, release: (response: Response) => release(response), providerCalls, disconnect, connection, status };
}

const refreshed = () => Response.json({ access_token: "refreshed-access", refresh_token: "rotated-refresh", expires_in: 3600 });

describe("a personal grant refresh that races a disconnect", () => {
  it("serves nothing and leaves nothing behind when the disconnect discards the vault mid-refresh", async () => {
    const f = await fixture();
    const pending = f.vault.access({ keyId: "key" }, 1);
    await f.refreshStarted;
    f.disconnect();
    await f.vault.discard();
    f.release(refreshed());
    await expect(pending).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
    // The refreshed grant is not written back into the discarded vault.
    expect([...f.stored.keys()]).toEqual([]);
    await expect(f.vault.access({ keyId: "key" }, 1)).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
    expect(f.providerCalls).toHaveLength(1);
    expect(f.status()).toEqual({ status: "active" });
  });

  it("serves nothing when only the D1 disconnect lands, and the vault's own check then erases it", async () => {
    const f = await fixture();
    const pending = f.vault.access({ keyId: "key" }, 1);
    await f.refreshStarted;
    f.disconnect();
    f.release(refreshed());
    await expect(pending).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
    // Neither the old generation nor the disconnected connection's next generation is served.
    for (const generation of [1, 2]) await expect(f.vault.access({ keyId: "key" }, generation)).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
    expect(f.providerCalls).toHaveLength(1);
    expect(await f.vault.alarm()).toBe(true);
    expect([...f.stored.keys()]).toEqual([]);
    expect(f.connection()).toEqual({ vault_id: null, credential_generation: 2 });
  });

  it("does not mark a successor authorization for reauthorization when the old refresh is rejected", async () => {
    const f = await fixture();
    const pending = f.vault.access({ keyId: "key" }, 1);
    await f.refreshStarted;
    // Disconnected and authorized again into a new vault while the old refresh was in flight.
    f.db.sqlite.exec("UPDATE personal_codex_connections SET vault_id = 'vault_b', credential_generation = 3 WHERE credential_id = 'plan'");
    f.release(Response.json({ error: "invalid_grant" }, { status: 401 }));
    await expect(pending).rejects.toMatchObject({ code: "reauth_required" });
    expect(f.status()).toEqual({ status: "active" });
    expect(f.connection()).toEqual({ vault_id: "vault_b", credential_generation: 3 });
    // The rejected grant was never replaced in the old vault.
    expect(f.stored.get("personal_grant")).toEqual(f.secretBefore);
  });
});

describe("the owner's read of their own grant", () => {
  const owner = { ownerId: "member" };

  it("serves the owner without a key and shares one refresh with a request made meanwhile", async () => {
    const f = await fixture();
    const reads = [f.vault.access(owner, 1), f.vault.access({ keyId: "key" }, 1)];
    await f.refreshStarted;
    f.release(refreshed());
    expect(await Promise.all(reads)).toEqual(Array(2).fill({ access_token: "refreshed-access", upstream_account_id: "account_plan" }));
    expect(f.providerCalls).toHaveLength(1);
    f.db.sqlite.exec("UPDATE api_keys SET revoked_at = '2026-10-24T00:00:00.000Z' WHERE id = 'key'");
    await expect(f.vault.access({ keyId: "key" }, 1)).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
    await expect(f.vault.access(owner, 1)).resolves.toMatchObject({ access_token: "refreshed-access" });
  });

  it.each([
    ["another member", { ownerId: "other" }, 1, null],
    ["a key id given as an owner", { ownerId: "key" }, 1, null],
    ["an earlier authorization", owner, 2, null],
    ["a changed Relay login", owner, 1, "UPDATE users SET console_session_epoch = 1 WHERE id = 'member'"],
    ["a suspended owner", owner, 1, "UPDATE users SET status = 'disabled' WHERE id = 'member'"],
    ["a connection to authorize again", owner, 1, "UPDATE credentials SET status = 'reauth_required' WHERE id = 'plan'"],
    ["a disconnected connection", owner, 1, "UPDATE personal_codex_connections SET vault_id = NULL WHERE credential_id = 'plan'"]
  ])("refuses %s before ChatGPT is reached", async (_, reader, generation, change) => {
    const f = await fixture();
    seedUser(f.db, { id: "other", email: "other@example.test" });
    if (change) f.db.sqlite.exec(change);
    await expect(f.vault.access(reader, generation)).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
    expect(f.providerCalls).toEqual([]);
  });

  it("serves nothing when the connection is disconnected during the refresh", async () => {
    const f = await fixture();
    const pending = f.vault.access(owner, 1);
    await f.refreshStarted;
    f.disconnect();
    f.release(refreshed());
    await expect(pending).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
  });

  it("asks for reauthorization, as a request would, when ChatGPT refuses the refresh", async () => {
    const f = await fixture();
    const pending = f.vault.access(owner, 1);
    await f.refreshStarted;
    f.release(Response.json({ error: "invalid_grant" }, { status: 401 }));
    await expect(pending).rejects.toMatchObject({ code: "reauth_required" });
    expect(f.status()).toEqual({ status: "reauth_required" });
  });
});
