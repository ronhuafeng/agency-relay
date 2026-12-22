import { readFileSync } from "node:fs";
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

it("folds denials counted under a retired reason into the code the client now receives for that refusal", () => {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const insert = db.sqlite.prepare(`INSERT INTO admission_denials
    (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at) VALUES ('2026-12-20', 'k1', 'u1', ?, ?, ?, ?, ?, ?)`);
  insert.run("surface:codex", "", "path_not_allowed", 2, "2026-12-20T01:00:00.000Z", "2026-12-20T05:00:00.000Z");
  insert.run("surface:codex", "", "not_found", 3, "2026-12-20T02:00:00.000Z", "2026-12-20T06:00:00.000Z");
  insert.run("surface:grok", "g1", "missing_grok_oidc_metadata", 1, "2026-12-20T03:00:00.000Z", "2026-12-20T03:00:00.000Z");
  insert.run("surface:grok", "g1", "invalid_grant", 4, "2026-12-20T00:30:00.000Z", "2026-12-20T04:00:00.000Z");
  insert.run("surface:grok", "g1", "scope_denied", 7, "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z");
  db.sqlite.exec(readFileSync(new URL("../../migrations/0019_denial_reason_codes.sql", import.meta.url), "utf8"));
  expect(db.sqlite.prepare(`SELECT surface_grant, reason, denials, first_at, last_at FROM admission_denials ORDER BY surface_grant, reason`).all()).toEqual([
    { surface_grant: "surface:codex", reason: "not_found", denials: 5, first_at: "2026-12-20T01:00:00.000Z", last_at: "2026-12-20T06:00:00.000Z" },
    { surface_grant: "surface:grok", reason: "reauth_required", denials: 5, first_at: "2026-12-20T00:30:00.000Z", last_at: "2026-12-20T04:00:00.000Z" },
    { surface_grant: "surface:grok", reason: "scope_denied", denials: 7, first_at: "2026-12-20T00:00:00.000Z", last_at: "2026-12-20T00:00:00.000Z" }
  ]);
});
