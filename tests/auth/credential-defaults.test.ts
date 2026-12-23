import type { Actor } from "../../src/auth/actor";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { commitIssuedKey } from "../../src/auth/api-keys";
import {
  commitCredentialDefault,
  disconnectCredential,
  migrateCredentialBindings,
  previewCredentialRetirement,
  readServiceAvailability,
  retryCredentialCleanup,
  selectIssuanceDefaults
} from "../../src/auth/credential-defaults";
import { seedCredential, seedKey, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { changeSubjects } from "../support/changes";
import { admin, consoleCookie, createUser, makeFixture } from "../router/fixture";
import { handleRequest } from "../../src/router";
import { createConsoleSession } from "../../src/auth/console-session";

const NOW = new Date("2026-08-10T12:00:00.000Z");
const AT = NOW.toISOString();
const ACTOR: Actor = {
  actorKind: "admin_secret",
  email: null,
  userId: null,
  role: null,
  requestId: "req_defaults"
};
const ACCESS_ACTOR: Actor = { ...ACTOR, actorKind: "console", role: "admin", userId: "admin_user", email: "admin@example.com" };

describe("credential defaults and retirement", () => {
  it("previews each connection's own defaults and never addresses one as the other provider", async () => {
    const { env, sqlite } = fixture();
    seedCredential(sqlite, { id: "codex_x", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    seedCredential(sqlite, { id: "grok_x", capability_source: "grok", at: AT });
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:codex", credential_id: "codex_x" }, NOW);
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:grok", credential_id: "grok_x" }, NOW);
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:xai", credential_id: "grok_x" }, NOW);
    const codex = await previewCredentialRetirement(env, "chatgpt", "codex_x");
    const grok = await previewCredentialRetirement(env, "grok", "grok_x");
    expect(codex.default_surfaces).toEqual(["surface:codex"]);
    expect(codex.shared_provider_authority).toBeUndefined();
    expect(grok.default_surfaces).toEqual(["surface:grok", "surface:xai"]);
    expect(grok.shared_provider_authority).toMatch(/does not isolate/);
    await expect(previewCredentialRetirement(env, "grok", "codex_x")).rejects.toMatchObject({ status: 404, code: "credential_not_found" });
    await expect(previewCredentialRetirement(env, "chatgpt", "grok_x")).rejects.toMatchObject({ status: 404, code: "credential_not_found" });
    await expect(commitCredentialDefault(env, ACTOR, { surface_grant: "surface:codex", credential_id: "grok_x" }, NOW)).rejects.toThrow();
    expect(sqlite.prepare("SELECT credential_id FROM organization_surface_credential_defaults WHERE surface_grant='surface:codex'").get()).toEqual({ credential_id: "codex_x" });
  });

  it.each([
    ["codex", "active"], ["codex", "retiring"],
    ["grok", "active"], ["grok", "retiring"],
    ["xai", "active"], ["xai", "retiring"]
  ] as const)("blocks a concurrent %s binding at disconnect commit when the credential becomes %s", async (surface, status) => {
    let sql!: DatabaseSync;
    let injected = false;
    const source = surface === "codex" ? "chatgpt" : "grok";
    const { env, sqlite } = fixture({ onBatch: () => {
      if (injected) return;
      injected = true;
      // The binding commits while the credential is selectable. Retirement can then
      // retain that existing binding; the pending disconnect must still reject it.
      seedSurfaceBinding(sql, "key_concurrent", surface, "old");
      sql.prepare(`UPDATE credentials SET status=? WHERE id='old'`).run(status);
    } });
    sql = sqlite;
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    if (source === "chatgpt") seedCredential(sqlite, { id: "old", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    else seedCredential(sqlite, { id: "old", capability_source: "grok", at: AT });
    let cleared = false;
    await expect(disconnectCredential(env, ACCESS_ACTOR, { capability_source: source, credential_id: "old" }, async () => { cleared = true; }, NOW))
      .rejects.toMatchObject({ status: 409, code: "credential_disconnect_blocked" });
    expect(cleared).toBe(false);
    expect(sqlite.prepare(`SELECT status FROM credentials WHERE id='old'`).get()).toEqual({ status });
    expect(sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials").all())
      .toEqual([{ api_key_id: "key_concurrent", surface_grant: `surface:${surface}`, credential_id: "old" }]);
    expect(sqlite.prepare("SELECT action FROM control_changes").all()).toEqual([]);
  });

  it.each([false, true])("only cleans an already revoked credential for a currently authorized administrator (demoted=%s)", async demoted => {
    let sql!: DatabaseSync;
    const { env, sqlite } = fixture({ onBatch: () => {
      if (demoted) sql.exec("UPDATE users SET role='user' WHERE id='admin_user'");
    } });
    sql = sqlite;
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    seedCredential(sqlite, { id: "old", status: "revoked", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    let cleared = false;
    const outcome = disconnectCredential(env, ACCESS_ACTOR, { capability_source: "chatgpt", credential_id: "old" }, async () => { cleared = true; }, NOW);
    if (demoted) await expect(outcome).rejects.toMatchObject({ status: 403, code: "admin_required" });
    else await expect(outcome).resolves.toMatchObject({ d1_status: "revoked", completion: "complete", token_cleanup: "cleared" });
    expect(cleared).toBe(!demoted);
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id='old'").get()).toEqual({ status: "revoked" });
    expect(sqlite.prepare("SELECT action FROM control_changes").all()).toEqual(demoted ? [] : [{ action: "credential.cleanup" }]);
  });

  it("rolls back metadata and does not clear tokens when the disconnect success audit fails", async () => {
    const { env, sqlite } = fixture();
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    seedCredential(sqlite, { id: "old", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    sqlite.exec(`CREATE TRIGGER fail_disconnect_audit BEFORE INSERT ON control_changes
      WHEN NEW.action='credential.disconnect' BEGIN SELECT RAISE(ABORT,'synthetic disconnect audit failure'); END;`);
    let cleared = false;
    await expect(disconnectCredential(env, ACCESS_ACTOR, { capability_source: "chatgpt", credential_id: "old" }, async () => { cleared = true; }, NOW))
      .rejects.toThrow("synthetic disconnect audit failure");
    expect(cleared).toBe(false);
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id='old'").get()).toEqual({ status: "active" });
    expect(sqlite.prepare("SELECT action FROM control_changes").all()).toEqual([]);
  });

  it.each([
    ["codex", false], ["codex", true], ["grok", false], ["grok", true], ["xai", false], ["xai", true]
  ] as const)("requires explicit disconnect before cleanup of a retiring %s credential (bound=%s)", async (surface, bound) => {
    const { env, sqlite } = fixture();
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    const source = surface === "codex" ? "chatgpt" : "grok";
    if (source === "chatgpt") seedCredential(sqlite, { id: "old", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    else seedCredential(sqlite, { id: "old", capability_source: "grok", at: AT });
    if (bound) seedSurfaceBinding(sqlite, "bound", surface, "old");
    sqlite.prepare(`UPDATE credentials SET status='retiring' WHERE id='old'`).run();
    const before = sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials").all();
    let cleared = false;
    await expect(retryCredentialCleanup(env, ACCESS_ACTOR, { capability_source: source, credential_id: "old" }, async () => { cleared = true; }, NOW))
      .rejects.toMatchObject({ status: 409, code: "credential_cleanup_not_ready" });
    expect(cleared).toBe(false);
    expect(sqlite.prepare(`SELECT status FROM credentials WHERE id='old'`).get()).toEqual({ status: "retiring" });
    expect(sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials").all()).toEqual(before);
    expect(sqlite.prepare("SELECT action,result FROM control_changes").all()).toEqual([]);
  });

  it.each(["codex", "grok", "xai"] as const)("recovers failed cleanup of a revoked %s credential without changing its status or bindings", async surface => {
    const { env, sqlite } = fixture();
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    const source = surface === "codex" ? "chatgpt" : "grok";
    if (source === "chatgpt") seedCredential(sqlite, { id: "old", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    else seedCredential(sqlite, { id: "old", capability_source: "grok", at: AT });
    seedSurfaceBinding(sqlite, "bound", surface, "old");
    sqlite.prepare(`UPDATE credentials SET status='revoked' WHERE id='old'`).run();
    const bindings = sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials").all();
    await expect(retryCredentialCleanup(env, ACCESS_ACTOR, { capability_source: source, credential_id: "old" }, async () => {
      throw new Error("Synthetic token cleanup unavailable");
    }, NOW)).resolves.toEqual({ completion: "partial", d1_status: "revoked", token_cleanup: "failed" });
    let cleared = false;
    await expect(retryCredentialCleanup(env, ACCESS_ACTOR, { capability_source: source, credential_id: "old" }, async () => { cleared = true; }, NOW))
      .resolves.toEqual({ completion: "complete", d1_status: "revoked", token_cleanup: "cleared" });
    expect(cleared).toBe(true);
    expect(sqlite.prepare(`SELECT status FROM credentials WHERE id='old'`).get()).toEqual({ status: "revoked" });
    expect(sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials").all()).toEqual(bindings);
    expect(sqlite.prepare("SELECT action,result,meta FROM control_changes ORDER BY rowid").all()).toEqual([
      { action: "credential.cleanup_retry", result: "error", meta: JSON.stringify({ capability_source: source, token_cleanup: "failed" }) },
      { action: "credential.cleanup_retry", result: "ok", meta: JSON.stringify({ capability_source: source, token_cleanup: "cleared" }) }
    ]);
  });

  it.each([
    ["demotion", "UPDATE users SET role = 'user' WHERE id = 'admin_user'"],
    ["disable", "UPDATE users SET status = 'disabled' WHERE id = 'admin_user'"],
    ["session invalidation", "UPDATE users SET console_session_epoch = 1 WHERE id = 'admin_user'"],
    ["mailbox change", "UPDATE users SET email = 'changed@example.com' WHERE id = 'admin_user'"]
  ])("rejects an in-flight default change after administrator %s", async (_name, change) => {
    const { env, sqlite } = fixture();
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    seedCredential(sqlite, { id: "codex_a", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    const token = await createConsoleSession(env, { id: "admin_user", email: "admin@example.com", sessionEpoch: 0 }, NOW);
    const request = new Request("https://admin.example.test/admin/ui/credential-defaults/codex", {
      method: "POST",
      headers: { Cookie: `__Host-agency-console=${token}`, Origin: "https://admin.example.test", "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" },
      body: new URLSearchParams({ confirm: "1", credential_id: "codex_a" }).toString()
    });
    let reachedBody!: () => void;
    let releaseBody!: () => void;
    const started = new Promise<void>(resolve => { reachedBody = resolve; });
    const held = new Promise<void>(resolve => { releaseBody = resolve; });
    const text = request.text.bind(request);
    // A slow body is an actual await between entry authorization and the SQL commit.
    Object.defineProperty(request, "text", { value: async () => { reachedBody(); await held; return text(); } });
    const response = handleRequest(request, env, { waitUntil() {} }, { now: () => NOW, fetch: async () => { throw new Error("Unexpected network"); } });
    expect(await Promise.race([started.then(() => true), response.then(() => false)])).toBe(true);
    sqlite.exec(change);
    releaseBody();
    expect((await response).status).toBe(403);
    expect(sqlite.prepare("SELECT count(*) AS count FROM organization_surface_credential_defaults").get()).toEqual({ count: 0 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual({ count: 0 });
  });

  it.each([
    ["administrator demotion", "UPDATE users SET role = 'user' WHERE id = 'admin_user'", 403],
    ["replacement retirement", "UPDATE credentials SET status = 'revoked' WHERE id = 'codex_new'", 409],
    ["source disconnection", "UPDATE credentials SET status = 'revoked' WHERE id = 'codex_old'", 409]
  ])("leaves bindings, defaults and audit unchanged after concurrent %s", async (_name, change, status) => {
    let sql!: DatabaseSync;
    const { env, sqlite } = fixture({ onBatch: () => sql.exec(change) });
    sql = sqlite;
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    seedCredential(sqlite, { id: "codex_old", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    seedCredential(sqlite, { id: "codex_new", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    seedKey(sqlite, { id: "key_old", user_id: "user_a", key_prefix: "key_old", key_hash: "hash_old", family_id: "family:key_old", at: AT, bindings: { "surface:codex": "codex_old" } });
    setDefaultCredential(sqlite, "surface:codex", "codex_old", AT);
    await expect(migrateCredentialBindings(env, ACCESS_ACTOR, {
      capability_source: "chatgpt", credential_id: "codex_old", replacement_credential_id: "codex_new",
      key_ids: ["key_old"], default_surfaces: ["surface:codex"]
    }, NOW)).rejects.toMatchObject({ status });
    expect(sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = 'key_old'").get()).toEqual({ credential_id: "codex_old" });
    expect(sqlite.prepare("SELECT credential_id FROM organization_surface_credential_defaults").get()).toEqual({ credential_id: "codex_old" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual({ count: 0 });
  });

  it("does not disconnect or clear encrypted credentials after a concurrent administrator disable", async () => {
    let sql!: DatabaseSync;
    const { env, sqlite } = fixture({ onBatch: () => sql.exec("UPDATE users SET status = 'disabled' WHERE id = 'admin_user'") });
    sql = sqlite;
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    seedCredential(sqlite, { id: "codex_a", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    let cleared = false;
    await expect(disconnectCredential(env, ACCESS_ACTOR, { capability_source: "chatgpt", credential_id: "codex_a" }, async () => { cleared = true; }, NOW)).rejects.toMatchObject({ status: 403 });
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id = 'codex_a'").get()).toEqual({ status: "active" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual({ count: 0 });
    expect(cleared).toBe(false);
  });

  it("rejects cleanup retry with an invalidated administrator session before external cleanup", async () => {
    const { env, sqlite } = fixture();
    seedUser(sqlite, { id: "admin_user", email: "admin@example.com", role: "admin", at: AT });
    seedCredential(sqlite, { id: "codex_a", status: "revoked", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    sqlite.exec("UPDATE users SET console_session_epoch = 1 WHERE id = 'admin_user'");
    let cleared = false;
    await expect(retryCredentialCleanup(env, ACCESS_ACTOR, { capability_source: "chatgpt", credential_id: "codex_a" }, async () => { cleared = true; }, NOW)).rejects.toMatchObject({ status: 403 });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual({ count: 0 });
    expect(cleared).toBe(false);
  });

  it("keeps old bindings when a future default changes and reports availability without credential ids", async () => {
    const { env, sqlite } = fixture();
    seedCredential(sqlite, { id: "codex_a", expires_at: "2026-08-01T00:00:00.000Z", at: AT });
    seedCredential(sqlite, { id: "codex_b", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    seedCredential(sqlite, { id: "grok_a", capability_source: "grok", at: AT });
    seedCredential(sqlite, { id: "grok_b", capability_source: "grok", at: AT });
    seedKey(sqlite, { id: "key_old", user_id: "user_a", key_prefix: "key_old", key_hash: "hash_old", family_id: "family:key_old", at: AT, bindings: { "surface:codex": "codex_a" } });
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:codex", credential_id: "codex_a" }, NOW);
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:grok", credential_id: "grok_a" }, NOW);
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:xai", credential_id: "grok_a" }, NOW);
    const grokPreview = await previewCredentialRetirement(env, "grok", "grok_a");
    expect([...grokPreview.default_surfaces].sort()).toEqual(["surface:grok", "surface:xai"]);
    expect(grokPreview.shared_provider_authority).toContain("does not isolate");
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:codex", credential_id: "codex_b" }, NOW);
    expect(sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = 'key_old'").get())
      .toEqual({ credential_id: "codex_a" });
    expect(sqlite.prepare("SELECT key_hash, user_id FROM api_keys WHERE id = 'key_old'").get())
      .toEqual({ key_hash: "hash_old", user_id: "user_a" });
    const selected = await selectIssuanceDefaults(env, ["surface:codex", "surface:xai"], async () => undefined);
    expect(selected).toEqual([
      { surface_grant: "surface:codex", credential_id: "codex_b" },
      { surface_grant: "surface:xai", credential_id: "grok_a" }
    ]);
    seedCredential(sqlite, { id: "codex_reauth", status: "reauth_required", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    const auditsBeforeRejectedDefault = sqlite.prepare("SELECT count(*) AS count FROM control_changes").get();
    await expect(commitCredentialDefault(env, ACTOR, {
      surface_grant: "surface:codex",
      credential_id: "codex_reauth"
    }, NOW)).rejects.toMatchObject({ code: "credential_not_selectable" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual(auditsBeforeRejectedDefault);
    await expect(selectIssuanceDefaults(env, ["surface:grok"], async () => {
      throw new Error("secret-account-grok_a");
    })).rejects.toMatchObject({
      code: "credential_default_unavailable",
      message: expect.not.stringContaining("grok_a")
    });
    const member = await readServiceAvailability(env, async () => undefined);
    expect(member.map((service) => service.surface)).toEqual(["codex", "grok", "xai"]);
    expect(JSON.stringify(member)).not.toContain("codex_b");
    expect(JSON.stringify(member)).not.toContain("grok_a");
  });

  it("discards a connection that never finished its first authorization, and never one that has served since", async () => {
    let sql!: DatabaseSync;
    let injected = false;
    // The stale page's request: the first authorization commits, serves and ends its keys just before it.
    const authorize = () => { if (!injected) { injected = true; sql.exec("UPDATE credentials SET status='active' WHERE id='served'"); } };
    const { env, sqlite } = fixture({ onBatch: authorize });
    sql = sqlite;
    for (const id of ["served", "unfinished"]) seedCredential(sqlite, { id, status: "pending_credential", at: AT });
    const cleared: string[] = [];
    const discard = (id: string) => disconnectCredential(env, ACTOR, { capability_source: "chatgpt", credential_id: id, never_authorized: true }, async () => { cleared.push(id); }, NOW);
    await expect(discard("served")).rejects.toMatchObject({ status: 409, code: "credential_disconnect_rejected" });
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id='served'").get()).toEqual({ status: "active" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual({ count: 0 });
    expect(cleared).toEqual([]);
    expect(await discard("unfinished")).toMatchObject({ completion: "complete", d1_status: "revoked" });
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id='unfinished'").get()).toEqual({ status: "revoked" });
    expect(cleared).toEqual(["unfinished"]);
  });

  it("migrates only the named bindings and recovers a failed token cleanup without restoring the old credential", async () => {
    const { env, sqlite } = fixture();
    seedCredential(sqlite, { id: "codex_old", expires_at: "2020-01-01T00:00:00.000Z", at: AT });
    seedCredential(sqlite, { id: "codex_new", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    seedKey(sqlite, { id: "key_keep", user_id: "user_a", key_prefix: "key_keep", key_hash: "hash_keep", family_id: "family:key_keep", at: AT, bindings: { "surface:codex": "codex_old" } });
    seedKey(sqlite, { id: "key_move", user_id: "user_a", key_prefix: "key_move", key_hash: "hash_move", family_id: "family:key_keep", at: AT, bindings: { "surface:codex": "codex_old" } });
    seedKey(sqlite, { id: "key_move2", user_id: "user_a", key_prefix: "key_move2", key_hash: "hash_move2", family_id: "family:key_keep", at: AT, bindings: { "surface:codex": "codex_old" } });
    await commitCredentialDefault(env, ACTOR, { surface_grant: "surface:codex", credential_id: "codex_old" }, NOW);
    const preview = await previewCredentialRetirement(env, "chatgpt", "codex_old");
    expect(preview.live_keys.map((key) => key.id).sort()).toEqual(["key_keep", "key_move", "key_move2"]);
    expect(preview.default_surfaces).toEqual(["surface:codex"]);
    expect(preview.compatible_replacements.map((account) => account.id)).toContain("codex_new");
    expect(preview.provider_resources_not_migrated).toContain("does not move");
    expect(JSON.stringify(preview)).not.toContain("hash_keep");

    await expect(disconnectCredential(env, ACTOR, { capability_source: "chatgpt", credential_id: "codex_old" }, async () => undefined))
      .rejects.toMatchObject({ code: "credential_disconnect_blocked" });
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id = 'codex_old'").get()).toEqual({ status: "active" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes WHERE action = 'credential.disconnect' AND result = 'ok'").get())
      .toEqual({ count: 0 });

    const migrated = await migrateCredentialBindings(env, ACTOR, {
      capability_source: "chatgpt",
      credential_id: "codex_old",
      replacement_credential_id: "codex_new",
      key_ids: ["key_move", "key_move2"],
      default_surfaces: ["surface:codex"]
    }, NOW);
    expect(migrated).toEqual({ migrated_bindings: 2, migrated_defaults: 1 });
    const bindingAudit = sqlite.prepare("SELECT id, meta FROM control_changes WHERE action = 'credential.migrate_bindings'").get() as { id: string; meta: string };
    expect(JSON.parse(bindingAudit.meta)).toMatchObject({ changed: 2, replacement_credential_id: "codex_new" });
    // Each step of a retirement is on both connections' timelines and on every moved key's and its owner's.
    const subjectsOf = (action: string) => changeSubjects(sqlite, (sqlite.prepare("SELECT id FROM control_changes WHERE action = ?").get(action) as { id: string }).id);
    expect(subjectsOf("credential.migrate_bindings")).toEqual(["api_key:key_move", "api_key:key_move2", "credential:codex_new", "credential:codex_old", "user:user_a"]);
    expect(subjectsOf("credential.migrate_defaults")).toEqual(["credential:codex_new", "credential:codex_old", "policy:credential_default:surface:codex"]);
    expect(subjectsOf("credential.retire")).toEqual(["credential:codex_new", "credential:codex_old"]);
    expect(sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = 'key_keep'").get())
      .toEqual({ credential_id: "codex_old" });
    expect(sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = 'key_move'").get())
      .toEqual({ credential_id: "codex_new" });
    expect(sqlite.prepare("SELECT key_hash, user_id, expires_at FROM api_keys WHERE id = 'key_move'").get())
      .toEqual({ key_hash: "hash_move", user_id: "user_a", expires_at: "2099-01-01T00:00:00.000Z" });
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id = 'codex_old'").get()).toEqual({ status: "retiring" });
    await expect(commitIssuedKey(env, ACTOR, {
      user_id: "user_a",
      name: "Replacement",
      action: "key.replace.create",
      grants: ["surface:codex"],
      expires_at: "2099-01-01T00:00:00.000Z",
      copy_bindings_from_api_key_id: "key_keep"
    }, NOW)).rejects.toMatchObject({ code: "replacement_bindings_unavailable" });

    await expect(disconnectCredential(env, ACCESS_ACTOR, { capability_source: "chatgpt", credential_id: "codex_old", force: true }, async () => undefined))
      .rejects.toMatchObject({ status: 403 });
    const partial = await disconnectCredential(env, ACTOR, { capability_source: "chatgpt", credential_id: "codex_old", force: true }, async () => {
      throw new Error("cleanup failed");
    }, NOW);
    expect(partial).toMatchObject({ completion: "partial", d1_status: "revoked", token_cleanup: "failed", recovery: "retry_cleanup" });
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id = 'codex_old'").get()).toEqual({ status: "revoked" });
    const auditsBeforeRetry = sqlite.prepare("SELECT count(*) AS count FROM control_changes").get() as { count: number };
    const retried = await retryCredentialCleanup(env, ACTOR, { capability_source: "chatgpt", credential_id: "codex_old" }, async () => undefined);
    expect(retried).toMatchObject({ completion: "complete", d1_status: "revoked", token_cleanup: "cleared" });
    const auditsAfterRetry = sqlite.prepare("SELECT count(*) AS count FROM control_changes").get();
    expect(auditsAfterRetry).toEqual({ count: auditsBeforeRetry.count + 1 });
    expect(sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id = 'key_keep'").get())
      .toEqual({ credential_id: "codex_old" });
    expect(sqlite.prepare("SELECT key_hash FROM api_keys WHERE id = 'key_move'").get()).toEqual({ key_hash: "hash_move" });
    await expect(migrateCredentialBindings(env, ACTOR, {
      capability_source: "chatgpt",
      credential_id: "codex_old",
      replacement_credential_id: "codex_new",
      key_ids: ["key_move"],
      default_surfaces: ["surface:codex"]
    }, NOW)).rejects.toMatchObject({ code: "retirement_unchanged" });
    expect(sqlite.prepare("SELECT count(*) AS count FROM control_changes").get()).toEqual(auditsAfterRetry);
    expect(sqlite.prepare("SELECT status FROM credentials WHERE id = 'codex_old'").get()).toEqual({ status: "revoked" });
  });
});

describe("credential default routes", () => {
  it.each(["chatgpt", "grok"] as const)("preserves operator %s cleanup JSON after explicit disconnect and partial token cleanup", async source => {
    const { env, sqlite } = fixture();
    if (source === "chatgpt") seedCredential(sqlite, { id: "old", status: "retiring", expires_at: "2026-09-01T00:00:00.000Z", at: AT });
    else seedCredential(sqlite, { id: "old", capability_source: "grok", status: "retiring", at: AT });
    let cleanupAttempts = 0;
    const cleanup = async () => {
      cleanupAttempts++;
      if (cleanupAttempts === 1) throw new Error("Synthetic cleanup unavailable");
    };
    const runtime = makeFixture({ env: { ...env, TOKEN_AUTHORITY: {
      idFromName: (name: string) => name,
      get: () => ({ revoke: cleanup })
    } as unknown as Env["TOKEN_AUTHORITY"] } });
    const path = "https://api.trustedtunnel.app/admin/credentials/old";
    const denied = await admin(runtime, `${path}/cleanup`, { method: "POST" });
    expect(denied.status).toBe(409);
    expect(denied.headers.get("Content-Type")).toContain("application/json");
    expect(await denied.json()).toMatchObject({ error: { code: "credential_cleanup_not_ready" } });
    expect(cleanupAttempts).toBe(0);
    const disconnected = await admin(runtime, path, { method: "DELETE" });
    expect(disconnected.status).toBe(200);
    expect(await disconnected.json()).toEqual({
      credential_id: "old",
      revoked: true, completion: "partial", token_cleanup: "failed", recovery: "retry_cleanup"
    });
    expect(sqlite.prepare(`SELECT status FROM credentials WHERE id='old'`).get()).toEqual({ status: "revoked" });
    expect(JSON.parse((sqlite.prepare("SELECT meta FROM control_changes WHERE action='credential.disconnect'").get() as { meta: string }).meta))
      .toEqual({ capability_source: source, live_bindings: 0, force: false });
    const retried = await admin(runtime, `${path}/cleanup`, { method: "POST" });
    expect(retried.status).toBe(200);
    expect(retried.headers.get("Content-Type")).toContain("application/json");
    expect(await retried.json()).toEqual({ completion: "complete", d1_status: "revoked", token_cleanup: "cleared" });
    expect(cleanupAttempts).toBe(2);
    expect(sqlite.prepare(`SELECT status FROM credentials WHERE id='old'`).get()).toEqual({ status: "revoked" });
    expect(sqlite.prepare("SELECT action,result FROM control_changes ORDER BY rowid").all()).toEqual([
      { action: "credential.disconnect", result: "ok" }, { action: "credential.cleanup", result: "error" },
      { action: "credential.cleanup_retry", result: "ok" }
    ]);
  });

  it("names a retiring connection's bound keys to an operator by id, prefix, family and service only", async () => {
    const { env, sqlite } = fixture();
    seedCredential(sqlite, { id: "old", at: AT });
    seedKey(sqlite, { id: "bound", user_id: "user_a", name: "Laptop", key_prefix: "key_bound", key_hash: "hash", family_id: "family:bound", at: AT, bindings: { "surface:codex": "old" } });
    const read = await admin(makeFixture({ env }), "https://api.trustedtunnel.app/admin/credentials/old/retirement", { method: "GET" });
    expect(read.status).toBe(200);
    expect(((await read.json()) as { live_keys: unknown }).live_keys)
      .toEqual([{ id: "bound", key_prefix: "key_bound", family_id: "family:bound", surface_grant: "surface:codex" }]);
  });

  it("lets an operator set a default and keeps credential ids off the member availability read", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "availability@example.com");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    await fixture.tokenAuthority.save("chatgpt", "shared_default", {
      access_token: "shared_access",
      expires_at: "2020-01-01T00:00:00.000Z",
      status: "active"
    });
    const set = await admin(fixture, "https://api.trustedtunnel.app/admin/credential-defaults/codex", {
      method: "PUT",
      body: { credential_id: "shared_default" }
    });
    expect(set.status).toBe(200);
    {
      const memberCookie = await consoleCookie(fixture, "availability@example.com");
      const member = await handleRequest(new Request("https://admin.example.test/me/service-availability", {
        headers: { Cookie: `__Host-agency-console=${memberCookie}` }
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(member.status).toBe(200);
      const body = await member.json() as { services: Array<{ surface: string; available: boolean }> };
      expect(body.services.find((service) => service.surface === "codex")).toEqual({ surface: "codex", available: true });
      expect(JSON.stringify(body)).not.toContain("shared_default");
      const browserForm = { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html" };
      const defaultForm = new URLSearchParams({ confirm: "1", credential_id: "shared_default" }).toString();
      const denied = await handleRequest(new Request("https://admin.example.test/admin/ui/credential-defaults/codex", {
        method: "POST",
        headers: { ...browserForm, Cookie: `__Host-agency-console=${memberCookie}`, Origin: "https://admin.example.test" },
        body: defaultForm
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(denied.status).toBe(403);
      await expect(denied.json()).resolves.toMatchObject({ error: { code: "admin_required" } });
      const unguarded = await handleRequest(new Request("https://admin.example.test/admin/ui/credential-defaults/codex", {
        method: "POST",
        headers: { ...browserForm, Cookie: `__Host-agency-console=${memberCookie}` },
        body: defaultForm
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(unguarded.status).toBe(403);
      await expect(unguarded.json()).resolves.toMatchObject({ error: { code: "browser_write_rejected" } });
      const forced = await handleRequest(new Request("https://admin.example.test/admin/ui/credentials/shared_default/force-disconnect", {
        method: "POST",
        headers: { ...browserForm, Cookie: `__Host-agency-console=${memberCookie}`, Origin: "https://admin.example.test" },
        body: new URLSearchParams({ confirm: "1" }).toString()
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(forced.status).not.toBe(200);
    }
    expect(user.user.id).toBeTruthy();
  });
});

function fixture(options: Parameters<typeof createTestD1>[0] = {}): { env: Env; sqlite: DatabaseSync } {
  const testDb = createTestD1(options);
  onTestFinished(() => testDb.close());
  seedUser(testDb, { id: "user_a", email: "a@example.com", at: AT });
  setAllowance(testDb, 10);
  return { sqlite: testDb.sqlite, env: { DB: testDb.binding, CONSOLE_EMAIL_DOMAIN: "example.com", CONSOLE_HOST: "admin.example.test", API_KEY_HASH_PEPPER: "synthetic-test-pepper" } as Env };
}

function seedSurfaceBinding(sqlite: DatabaseSync, id: string, surface: "codex" | "grok" | "xai", credentialId: string): void {
  if (surface === "xai") sqlite.prepare("INSERT OR IGNORE INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('user_a',?,?)").run(credentialId, AT);
  seedKey(sqlite, { id, user_id: "user_a", key_prefix: `display_${id}`, key_hash: "synthetic-hash", at: AT, bindings: { [`surface:${surface}`]: credentialId } });
}
