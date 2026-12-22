import { expect, it, onTestFinished } from "vitest";
import { resolveCredentialSlot } from "../../src/auth/slots";
import type { CapabilitySource } from "../../src/auth/credential-policy";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const CODEX = "surface:codex", GROK = "surface:grok", XAI = "surface:xai";

/**
 * Bindings are written while their connection is selectable; the states under test are reached
 * afterwards (pause, reauthorization, a withdrawn xAI grant, a personal connection that changed
 * owner), as they are in production.
 */
function fixture() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  for (const id of ["owner", "other"]) seedUser(db, { id, email: `${id}@example.com` });
  for (const id of ["shared", "paused", "reauth"]) seedCredential(db, { id });
  seedCredential(db, { id: "grok", capability_source: "grok" });
  for (const [id, owner] of [["personal", "owner"], ["moved", "other"]] as const) {
    seedCredential(db, { id, kind: "personal" });
    seedPersonalConnection(db, { credential_id: id, owner_user_id: owner });
  }
  db.sqlite.exec("INSERT INTO xai_connection_access (user_id, credential_id, updated_at) VALUES ('owner','grok','t'), ('other','grok','t')");
  const keys: Array<[string, string, Record<string, string>]> = [
    ["k_shared", "owner", { [CODEX]: "shared", [GROK]: "grok", [XAI]: "grok" }],
    ["k_paused", "owner", { [CODEX]: "paused" }],
    ["k_reauth", "owner", { [CODEX]: "reauth" }],
    ["k_personal", "owner", { [CODEX]: "personal" }],
    ["k_moved", "other", { [CODEX]: "moved" }],
    ["k_withdrawn", "other", { [XAI]: "grok" }],
    ["k_unbound", "owner", {}]
  ];
  for (const [id, user_id, bindings] of keys) seedKey(db, { id, user_id, bindings });
  db.sqlite.exec(`UPDATE credentials SET admission_state = 'paused' WHERE id = 'paused';
    UPDATE credentials SET status = 'reauth_required' WHERE id = 'reauth';
    UPDATE xai_connection_access SET granted = 0, revision = 2 WHERE user_id = 'other';
    UPDATE personal_codex_connections SET owner_user_id = 'owner' WHERE credential_id = 'moved'`);
  const tokens: string[] = [];
  const authority = { idFromName: (name: string) => name, get: (name: string) => ({
    fresh: async () => { tokens.push(name); return { ok: true, value: { access_token: `token:${name}` } }; },
    getPersonalAccessToken: async (key: string, generation: number) => {
      tokens.push(`${name}:${key}:${generation}`);
      return { ok: true, value: { access_token: `token:${name}`, upstream_account_id: "account" } };
    }
  }) };
  // Counts every D1 round trip: one per single-statement read or write, one per batch.
  let roundTrips = 0;
  const counted = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, { get(target, property) {
    const value = Reflect.get(target, property);
    if (property === "bind") return (...values: unknown[]) => counted(value.apply(target, values));
    if (["first", "all", "run", "raw"].includes(String(property))) return (...args: unknown[]) => { roundTrips += 1; return value.apply(target, args); };
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const DB = {
    prepare: (sql: string) => counted(db.binding.prepare(sql)),
    batch: (statements: D1PreparedStatement[]) => { roundTrips += 1; return db.binding.batch(statements); }
  };
  const env = { DB, TOKEN_AUTHORITY: authority } as unknown as Env;
  return { env, tokens, roundTrips: () => roundTrips };
}

it.each([
  // [key, slot, surface, personalOnly, expected credential or error code, token reads]
  ["k_shared", "chatgpt", CODEX, false, "shared", ["shared"]],
  ["k_shared", "chatgpt", CODEX, true, "personal_connection_required", []],
  ["k_shared", "grok", GROK, false, "grok", ["grok"]],
  ["k_shared", "grok", GROK, true, "personal_connection_required", []],
  ["k_shared", "grok", XAI, false, "grok", ["grok"]],
  ["k_paused", "chatgpt", CODEX, false, "credential_paused", []],
  ["k_reauth", "chatgpt", CODEX, false, "reauth_required", []],
  ["k_personal", "chatgpt", CODEX, true, "personal", ["personal-codex:vault_personal:k_personal:1"]],
  ["k_moved", "chatgpt", CODEX, false, "personal_connection_unavailable", []],
  ["k_withdrawn", "grok", XAI, false, "xai_access_denied", []],
  ["k_unbound", "chatgpt", CODEX, false, "missing_credential_binding", []],
  ["k_personal", "grok", XAI, false, "missing_credential_binding", []]
] as const)("%s on %s %s (personal only: %s) resolves to %s with one D1 round trip", async (key, slot, surface, personalOnly, expected, tokenReads) => {
  const f = fixture();
  const resolved = await resolveCredentialSlot(f.env, slot as CapabilitySource, { apiKeyId: key, surfaceGrant: surface, personalOnly })
    .then(result => result.credentialId, (error: { code: string }) => error.code);
  expect(resolved).toBe(expected);
  expect(f.tokens).toEqual(tokenReads);
  // Every D1 fact the gate needs is read in one round trip, whichever gate decides.
  expect(f.roundTrips()).toBe(1);
});

/*
 * A ChatGPT binding can only name an existing ChatGPT connection (a foreign key on the connection and
 * its provider), so a ChatGPT key with no shared connection to read is bound to a personal connection.
 * When that connection is no longer usable by the key's owner, the binding is intact and its owner can
 * restore it by authorizing again: a refusal of this key (403), not a missing dependency (503).
 */
it("refuses a key whose personal connection stopped being usable, and cannot bind a missing or other-provider connection", async () => {
  const f = fixture();
  await expect(resolveCredentialSlot(f.env, "chatgpt", { apiKeyId: "k_moved", surfaceGrant: CODEX, personalOnly: false }))
    .rejects.toMatchObject({ status: 403, code: "personal_connection_unavailable" });
  await expect(resolveCredentialSlot(f.env, "chatgpt", { apiKeyId: "k_unbound", surfaceGrant: CODEX, personalOnly: false }))
    .rejects.toMatchObject({ status: 503, code: "missing_credential_binding" });
  const bind = (credential: string) => f.env.DB.prepare(`INSERT INTO api_key_surface_credentials
    (api_key_id, surface_grant, credential_id, created_at, updated_at) VALUES ('k_unbound', ?, ?, 't', 't')`).bind(CODEX, credential).run();
  for (const credential of ["absent", "grok"]) await expect(bind(credential)).rejects.toThrow(/FOREIGN KEY/);
  await expect(bind("shared")).resolves.toMatchObject({ success: true });
});

it.each([["chatgpt", CODEX], ["grok", GROK]] as const)("reports a %s slot whose credential stored no token as a 503 dependency failure", async (slot, surface) => {
  const f = fixture();
  const missing = { ok: false, error: { status: 401, type: "authentication_error", code: "missing_credential_token", message: "none" } };
  const env = { ...f.env, TOKEN_AUTHORITY: { idFromName: (name: string) => name, get: () => ({ fresh: async () => missing }) } } as unknown as Env;
  await expect(resolveCredentialSlot(env, slot, { apiKeyId: "k_shared", surfaceGrant: surface }))
    .rejects.toMatchObject({ status: 503, code: "missing_credential_token" });
});
