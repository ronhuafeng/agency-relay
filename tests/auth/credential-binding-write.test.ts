import { SUBJECT_LIST } from "../support/changes";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { replaceApiKeySurfaceCredential } from "../../src/auth/bindings";
import { setApiKeyCredentialBinding, type OperatorMutationContext } from "../../src/control/operator-mutations";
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
    const result = await setApiKeyCredentialBinding(f.ctx, change);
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
    await expect(setApiKeyCredentialBinding(f.ctx, change)).rejects.toMatchObject({ status: 403, code: "admin_required" });
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it.each([
    ["key revoked", "UPDATE api_keys SET revoked_at='2026-10-05T00:00:00.000Z' WHERE id='key-bound'"],
    ["account retirement", "UPDATE credentials SET status='retiring' WHERE id='grok-new'"]
  ])("rejects %s between the initial read and SQL commit", async (_label, drift) => {
    const f = fixture(sqlite => sqlite.exec(drift));
    const before = f.bindings();
    await expect(setApiKeyCredentialBinding(f.ctx, change)).rejects.toMatchObject({ status: 409, code: "credential_binding_changed" });
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it("never adds a surface the key does not hold", async () => {
    const f = fixture();
    f.db.sqlite.exec(`DELETE FROM api_key_surface_credentials WHERE api_key_id='key-bound' AND surface_grant='${GRANTS[2]}'`);
    const before = f.bindings();
    await expect(setApiKeyCredentialBinding(f.ctx, change)).rejects.toMatchObject({ status: 400, code: "surface_not_granted" });
    await expect(replaceApiKeySurfaceCredential(f.ctx.env, change, f.ctx.actor, NOW))
      .rejects.toMatchObject({ status: 409, code: "credential_binding_changed" });
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it("rolls back the binding when its success audit cannot be written", async () => {
    const f = fixture();
    const before = f.bindings();
    f.db.sqlite.exec(`CREATE TRIGGER fail_binding_audit BEFORE INSERT ON control_changes
      WHEN NEW.action='key.credential_binding.set' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END;`);
    await expect(setApiKeyCredentialBinding(f.ctx, change)).rejects.toThrow("synthetic audit failure");
    expect(f.bindings()).toEqual(before);
    expect(f.audits()).toEqual([]);
  });

  it("preserves explicit operator management of a paused owner's raw active key", async () => {
    const f = fixture();
    f.ctx.actor = { actorKind: "admin_secret", email: null, userId: null, role: null, requestId: "binding-write" };
    f.db.sqlite.exec("UPDATE users SET status='disabled' WHERE id='owner'");
    f.db.sqlite.exec("UPDATE api_keys SET expires_at='2020-01-01T00:00:00.000Z' WHERE id='key-bound'");
    await expect(setApiKeyCredentialBinding(f.ctx, change)).resolves.toMatchObject({ credential_id: "grok-new" });
    expect(f.audits()).toHaveLength(1);
    expect(f.audits()[0]).toMatchObject({ actor_user_id: null, actor_role: null });
    expect(f.db.sqlite.prepare("SELECT status,expires_at FROM api_keys WHERE id='key-bound'").get()).toEqual({ status: "active", expires_at: "2020-01-01T00:00:00.000Z" });
  });
});
