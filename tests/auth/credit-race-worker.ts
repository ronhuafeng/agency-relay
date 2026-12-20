import { randomUUID } from "node:crypto";
import { HttpError } from "../../src/errors";
import { consumeSurfaceCredits } from "../../src/auth/credits";
import { raceDatabase } from "../support/race";

const { db, report } = raceDatabase();
try {
  await consumeSurfaceCredits({ DB: db.binding } as Env, {
    user_id: "sop-plus",
    surface_grant: "surface:grok",
    plan_id: "grok.responses",
    credit_charge: 1,
    attempt_id: randomUUID(),
    key_id: "key-sop-plus",
    credential_id: "grok-sop-plus"
  }, new Date("2026-08-10T12:00:00.000Z"));
  report({ ok: true });
} catch (error) {
  report({ ok: false, code: error instanceof HttpError ? error.code : "error" });
} finally {
  db.close();
}
