import { SUBJECT_LIST } from "../support/changes";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { replaceApiKeySurfaceCredential } from "../../src/auth/bindings";
import type { OperatorMutationContext } from "../../src/control/operator-mutations";
import { seedCredential, seedKey, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-10-06T00:00:00.000Z");
const GRANTS = ["surface:codex", "surface:grok", "surface:xai"];
const change = { api_key_id: "key-bound", surface_grant: "surface:xai", credential_id: "grok-new" } as const;

function fixture(beforeCommit?: (sqlite: DatabaseSync) => void) {
  let injected = false;
  const db = createTestD1({ onBatch: () => {
    if (injected) return;
    injected = true;
    beforeCommit?.(db.sqlite);
  } });
  onTestFinished(() => db.close());
  const at = NOW.toISOString();
  seedUser(db, { id: "admin", email: "admin@example.test", role: "admin", at });
  seedUser(db, { id: "owner", email: "owner@example.test", at });
  seedCredential(db, { id: "codex-current", label: "Current Codex", at });
  for (const id of ["grok-current", "grok-new"]) seedCredential(db, { id, capability_source: "grok", at });
  db.sqlite.exec("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('owner','grok-current','t'), ('owner','grok-new','t')");
  seedKey(db, { id: "key-bound", user_id: "owner", key_prefix: "display_bound", key_hash: "synthetic-hash", name: "Work", at,
    bindings: Object.fromEntries(GRANTS.map(surface => [surface, surface === GRANTS[0] ? "codex-current" : "grok-current"])) });
  const ctx: OperatorMutationContext = {
    env: { DB: db.binding, CONSOLE_EMAIL_DOMAIN: "example.test" } as Env,
    actor: { actorKind: "console", userId: "admin", email: "admin@example.test", role: "admin", sessionEpoch: 0, requestId: "binding-write" },
    deps: { fetch: async () => { throw new Error("Binding writes must not call a provider"); }, now: () => NOW },
    now: NOW
  };
  const bindings = () => db.sqlite.prepare(`SELECT surface_grant,credential_id,created_at,updated_at
    FROM api_key_surface_credentials WHERE api_key_id='key-bound' ORDER BY surface_grant`).all();
  const audits = () => db.sqlite.prepare(`SELECT action,${SUBJECT_LIST},actor_user_id,actor_role,result,meta
    FROM control_changes WHERE request_id='binding-write' ORDER BY rowid`).all();
  return { db, ctx, bindings, audits };
}

describe("credential binding SQL commit", () => {
  it("changes one explicit shared-team binding and audits only that committed change", async () => {
    const f = fixture();
    const keyBefore = f.db.sqlite.prepare("SELECT user_id,status,name,expires_at FROM api_keys WHERE id='key-bound'").get();
    const result = await replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW);
    expect(result).toMatchObject({ api_key_id: "key-bound", surface_grant: GRANTS[2], credential_id: "grok-new" });
    expect(f.bindings().map(row => [row.surface_grant, row.credential_id])).toEqual([
      [GRANTS[0], "codex-current"], [GRANTS[1], "grok-current"], [GRANTS[2], "grok-new"]
    ]);
    expect(f.db.sqlite.prepare("SELECT user_id,status,name,expires_at FROM api_keys WHERE id='key-bound'").get()).toEqual(keyBefore);
    expect(f.audits()).toEqual([{
      action: "key.credential_binding.set", subjects: "api_key:key-bound,credential:grok-new,user:owner",
      actor_user_id: "admin", actor_role: "admin", result: "ok",
      meta: JSON.stringify({ api_key_id: "key-bound", surface_grant: GRANTS[2], credential_id: "grok-new" })
    }]);
  });

  it.each([
    ["demotion", "role='user'"], ["disabled", "status='disabled'"],
    ["epoch", "console_session_epoch=console_session_epoch+1"],
    ["mailbox", "email='changed@example.test'"],
    ["mailbox outside the organization domain", "email='admin@other.test'"]
  ])("rejects current admin %s at commit without changing the binding or reporting success", async (_label, drift) => {
    const f = fixture(sqlite => sqlite.exec(`UPDATE users SET ${drift} WHERE id='admin'`));
    const before = f.bindings();
    await expect(replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW)).rejects.toMatchObject({ status: 403, code: "admin_required" });
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  // Each rule has one code whether it held before the write or changed just before its commit.
  it.each([
    ["the key is revoked", "UPDATE api_keys SET revoked_at='2026-10-05T00:00:00.000Z' WHERE id='key-bound'", 409, "key_not_active"],
    ["the credential starts retiring", "UPDATE credentials SET status='retiring' WHERE id='grok-new'", 409, "credential_not_selectable"],
    ["the credential is paused", "UPDATE credentials SET admission_state='paused' WHERE id='grok-new'", 409, "credential_not_selectable"],
    ["the owner's xAI grant is withdrawn", "UPDATE xai_connection_access SET granted=0 WHERE credential_id='grok-new'", 403, "xai_access_denied"]
  ])("refuses the binding when %s, before or at the commit", async (_label, drift, status, code) => {
    const earlier = fixture();
    const before = earlier.bindings();
    earlier.db.sqlite.exec(drift);
    const atCommit = fixture(sqlite => sqlite.exec(drift));
    for (const f of [earlier, atCommit]) {
      await expect(replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW)).rejects.toMatchObject({ status, code });
      expect(f.bindings()).toEqual(before);
      expect(f.audits()).toEqual([]);
    }
  });

  it.each([
    ["an unknown credential", "missing"],
    ["a credential of the other provider", "codex-current"]
  ])("refuses %s as incompatible without a write", async (_label, credentialId) => {
    const f = fixture();
    const before = f.bindings();
    await expect(replaceApiKeySurfaceCredential(f.ctx.env, { ...change, credential_id: credentialId }, f.ctx.actor, NOW))
      .rejects.toMatchObject({ status: 400, code: "invalid_credential" });
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it("never adds a surface the key does not hold", async () => {
    const f = fixture();
    f.db.sqlite.exec(`DELETE FROM api_key_surface_credentials WHERE api_key_id='key-bound' AND surface_grant='${GRANTS[2]}'`);
    const before = f.bindings();
    await expect(replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW)).rejects.toMatchObject({ status: 400, code: "surface_not_granted" });
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it("rolls back the binding when its success audit cannot be written", async () => {
    const f = fixture();
    const before = f.bindings();
    f.db.sqlite.exec(`CREATE TRIGGER fail_binding_audit BEFORE INSERT ON control_changes
      WHEN NEW.action='key.credential_binding.set' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;`);
    await expect(replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW)).rejects.toThrow("synthetic audit failure");
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it("preserves explicit operator management of a paused owner's raw active key", async () => {
    const f = fixture();
    f.ctx.actor = { actorKind: "admin_secret", email: null, userId: null, role: null, requestId: "binding-write" };
    f.db.sqlite.exec("UPDATE users SET status='disabled' WHERE id='owner'");
    f.db.sqlite.exec("UPDATE api_keys SET expires_at='2020-01-01T00:00:00.000Z' WHERE id='key-bound'");
    await expect(replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW)).resolves.toMatchObject({ credential_id: "grok-new" });
    expect(f.audits()).toHaveLength(1);
    expect(f.audits()[0]).toMatchObject({ actor_user_id: null, actor_role: null });
    expect(f.db.sqlite.prepare("SELECT status,expires_at FROM api_keys WHERE id='key-bound'").get()).toEqual({ status: "active", expires_at: "2020-01-01T00:00:00.000Z" });
  });
});
