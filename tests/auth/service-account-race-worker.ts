import { commitServiceAccount } from "../../src/auth/service-accounts";
import { HttpError } from "../../src/errors";
import { raceDatabase } from "../support/race";

// The held value is the service ID the holder has written but not committed.
const { db, report } = raceDatabase({
  onHold: (held) => (held.sqlite.prepare("SELECT id FROM users WHERE account_kind = 'service'").get() as { id: string }).id
});
const actor = { actorKind: "admin_secret" as const, email: null, subject: null, userId: null, role: null, requestId: "service-race" };
const env = { DB: db.binding, API_KEY_HASH_PEPPER: "synthetic", CONSOLE_EMAIL_DOMAIN: "example.com" } as Env;
try {
  const result = await commitServiceAccount(env, actor, "Build agent");
  report({ ok: true, id: result.id });
} catch (error) {
  report({ ok: false, code: error instanceof HttpError ? error.code : "error" });
} finally {
  db.close();
}
