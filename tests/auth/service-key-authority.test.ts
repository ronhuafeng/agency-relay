import { expect, it } from "vitest";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitIssuedKey, renameMemberKey, revokeKey, type KeyActor } from "../../src/auth/api-keys";
import { getApiKeyById } from "../../src/auth/access-store";
import { seedCredential, seedKey, seedUser, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-02T12:00:00.000Z");
const at = now.toISOString();
const operator: KeyActor = { actorKind: "admin_secret", userId: null, email: null, role: null, subject: null, requestId: "service-key-setup" };
const manager: KeyActor = { actorKind: "access", userId: "manager", email: "manager@example.com", role: "admin", subject: null, sessionEpoch: 0, requestId: "service-key-change" };
const changes = {
  none: "role = 'admin'",
  demotion: "role = 'user'",
  disabled: "status = 'disabled'",
  mailbox: "email = 'changed@example.com', canonical_email = 'changed@example.com'",
  epoch: "console_session_epoch = console_session_epoch + 1"
};

for (const action of ["issue", "rename", "revoke"] as const) {
  for (const [drift, change] of Object.entries(changes)) it(`service key ${action} uses committing human authority after ${drift}`, async () => {
    let armed = false;
    const db = createTestD1({ onBatch() { if (armed) { armed = false; db.sqlite.exec(`UPDATE users SET ${change} WHERE id = 'manager'`); } } });
    const env = { DB: db.binding, CONSOLE_EMAIL_DOMAIN: "example.com", API_KEY_HASH_PEPPER: "synthetic-service-key-pepper" } as Env;
    try {
      seedUser(db, { id: "manager", email: "manager@example.com", role: "admin", login_capable: true, at });
      const service = await commitServiceAccount(env, operator, "Build automation", now);
      db.sqlite.prepare("DELETE FROM user_surface_credit_policies WHERE user_id = ? AND surface_grant = 'surface:codex'").run(service.id);
      setAllowance(db, 12, { user_id: service.id, surface_grant: "surface:codex", at });
      seedCredential(db, { id: "synthetic-account", label: "Synthetic", at });
      seedKey(db, { id: "existing", user_id: service.id, key_prefix: "display-only", key_hash: "not-a-working-hash", name: "Before", family_id: "family:existing", expires_at: "2026-12-01T00:00:00.000Z", at });
      const existing = (await getApiKeyById(env, "existing"))!;
      armed = true;
      const outcome = await (action === "issue"
        ? commitIssuedKey(env, manager, { user_id: service.id, name: "New key", scopes: ["surface:codex"], expires_at: "2026-12-01T00:00:00.000Z", selections: [{ surface_grant: "surface:codex", credential_id: "synthetic-account" }], action: "key.create" }, now)
        : action === "rename" ? renameMemberKey(env, manager, service.id, existing.id, "After", now)
          : revokeKey(env, manager, existing, now)).then(() => "changed", error => error.code as string);
      expect(outcome).toBe(drift === "none" ? "changed" : "console_identity_changed");
      expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({ count: drift === "none" && action === "issue" ? 2 : 1 });
      expect(db.sqlite.prepare("SELECT name,status FROM api_keys WHERE id = 'existing'").get()).toEqual({ name: drift === "none" && action === "rename" ? "After" : "Before", status: drift === "none" && action === "revoke" ? "revoked" : "active" });
      expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE request_id = 'service-key-change'").get()).toEqual({ count: drift === "none" ? 1 : 0 });
    } finally { db.close(); }
  });
}
