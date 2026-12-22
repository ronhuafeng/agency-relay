import { expect, it, onTestFinished } from "vitest";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential } from "../support/rows";

it("refuses a change that names an object outside the closed set, so its batch fails", () => {
  const db = createTestD1();
  onTestFinished(() => db.close());
  seedCredential(db, { id: "cred_team" });
  const insert = (subjectsJson: string) => db.sqlite.prepare(`INSERT INTO control_changes
    (id, at, actor_kind, action, result, subjects) VALUES (?, '2026-06-02T00:00:00.000Z', 'system', 'credential.reauth_required', 'ok', ?)`)
    .run(`chg_${subjectsJson.length}`, subjectsJson);

  expect(() => insert('[["connection","cred_team"]]')).toThrow(/CHECK/);
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_changes").get()).toEqual({ n: 0 });
  insert('[["credential","cred_team"],["credential","cred_team"]]');
  expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_change_subjects").get()).toEqual({ n: 1 });
});
