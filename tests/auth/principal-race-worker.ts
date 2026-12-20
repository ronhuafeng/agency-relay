import type { OperatorActor } from "../../src/control/mutation-audit";
import { HttpError } from "../../src/errors";
import { commitUserRole, commitUserStatus, resolveConsolePrincipal } from "../../src/auth/principal";
import { raceDatabase } from "../support/race";

const { db, data, report } = raceDatabase<{ mode: "role" | "status" | "jit"; targetId?: string; email?: string; subject?: string }>();
const actor: OperatorActor = {
  actorKind: "admin_secret",
  email: null,
  subject: null,
  userId: null,
  role: null,
  requestId: "race"
};
const env = { DB: db.binding, CONSOLE_EMAIL_DOMAIN: "example.com" } as Env;
const now = new Date("2026-09-30T00:00:00.000Z");
try {
  if (data.mode !== "jit") {
    const result = data.mode === "status"
      ? await commitUserStatus(env, actor, data.targetId ?? "", "disabled", now)
      : await commitUserRole(env, actor, data.targetId ?? "", "user", now);
    report({ ok: true, id: result.id, role: "role" in result ? result.role : undefined });
  } else {
    const result = await resolveConsolePrincipal(env, data.email ?? "", now, { subject: data.subject ?? null, requestId: "race" });
    report({ ok: true, id: result.id, role: "role" in result ? result.role : undefined });
  }
} catch (error) {
  report({
    ok: false,
    status: error instanceof HttpError ? error.status : 0,
    code: error instanceof HttpError ? error.code ?? "error" : "error"
  });
} finally {
  db.close();
}
