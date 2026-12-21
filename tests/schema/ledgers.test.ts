import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, onTestFinished } from "vitest";
import { unstable_splitSqlQuery } from "wrangler";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedPersonalConnection, seedUser } from "../support/rows";

// The ledger migration copies what the previous version recorded. Expected values are written out
// by hand from the seeded rows.

function migrations(): string[] {
  return readdirSync(new URL("../../migrations", import.meta.url)).filter(name => /^\d{4}_.+\.sql$/.test(name)).sort();
}
const read = (name: string) => readFileSync(new URL(`../../migrations/${name}`, import.meta.url), "utf8");

function beforeLedgers() {
  const db = createTestD1({ migrations: "none" });
  onTestFinished(() => db.close());
  for (const name of migrations().filter(name => name < "0011")) db.sqlite.exec(read(name));
  seedUser(db, { id: "usr_owner" });
  seedUser(db, { id: "usr_other" });
  seedUser(db, { id: "usr_service", account_kind: "service", display_name: "Release" });
  seedCredential(db, { id: "cred_team" });
  seedCredential(db, { id: "cred_next" });
  seedCredential(db, { id: "cred_personal", kind: "personal" });
  seedPersonalConnection(db, { credential_id: "cred_personal", owner_user_id: "usr_owner" });
  seedKey(db, { id: "key_a", user_id: "usr_owner" });
  return db;
}

const legacyChange = (db: ReturnType<typeof beforeLedgers>, row: {
  id: string; action: string; target_type: string; target_id: string; meta?: string | null; at?: string; result?: string;
}) => db.sqlite.prepare(`INSERT INTO operator_mutation_audit
    (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, target_type, target_id, result, request_id, meta)
    VALUES (?, ?, 'console', 'admin@example.test', 'usr_admin', 'admin', ?, ?, ?, ?, 'req_1', ?)`)
  .run(row.id, row.at ?? "2026-06-02T00:00:00.000Z", row.action, row.target_type, row.target_id, row.result ?? "ok", row.meta ?? null);

function subjects(db: ReturnType<typeof beforeLedgers>, id: string): string[] {
  return (db.sqlite.prepare("SELECT subject_type || ':' || subject_id AS s FROM control_change_subjects WHERE change_id = ? ORDER BY s")
    .all(id) as Array<{ s: string }>).map(row => row.s);
}

describe("ledger migration", () => {
  it("names every object a recorded change touched, including owners the details do not repeat", () => {
    const db = beforeLedgers();
    legacyChange(db, { id: "oma_bind", action: "key.credential_binding.set", target_type: "api_key_surface_credential",
      target_id: "key_a:codex", meta: JSON.stringify({ api_key_id: "key_a", surface_grant: "codex", credential_id: "cred_next" }) });
    legacyChange(db, { id: "oma_default", action: "credential_default.set", target_type: "credential", target_id: "codex",
      meta: JSON.stringify({ surface_grant: "codex", credential_id: "cred_team" }) });
    legacyChange(db, { id: "oma_credit", action: "credit_default.set", target_type: "surface_credit", target_id: "grok",
      meta: JSON.stringify({ surface_grant: "grok", monthly_allowance: 10 }) });
    legacyChange(db, { id: "oma_policy", action: "credit_policy.set", target_type: "surface_credit", target_id: "usr_other:codex",
      meta: JSON.stringify({ user_id: "usr_other", surface_grant: "codex" }) });
    legacyChange(db, { id: "oma_personal", action: "personal_codex.connect", target_type: "personal_codex_connection", target_id: "cred_personal" });
    legacyChange(db, { id: "oma_retire", action: "credential.retire", target_type: "credential", target_id: "cred_team",
      meta: JSON.stringify({ capability_source: "chatgpt", replacement_credential_id: "cred_next" }) });
    legacyChange(db, { id: "oma_owner", action: "service.owner.change", target_type: "user", target_id: "usr_service",
      meta: JSON.stringify({ owner_user_id: "usr_other", previous_owner_user_id: "usr_owner" }) });
    legacyChange(db, { id: "oma_key", action: "key.create", target_type: "api_key", target_id: "key_a" });
    legacyChange(db, { id: "oma_tool", action: "runtime.configure", target_type: "runtime_installation", target_id: "feishu" });
    legacyChange(db, { id: "oma_unknown", action: "legacy.thing", target_type: "somewhere", target_id: "x", meta: "not json" });

    db.sqlite.exec(read("0011_ledgers.sql"));

    expect(subjects(db, "oma_bind")).toEqual(["api_key:key_a", "credential:cred_next", "user:usr_owner"]);
    expect(subjects(db, "oma_default")).toEqual(["credential:cred_team", "policy:credential_default:codex"]);
    expect(subjects(db, "oma_credit")).toEqual(["policy:credit_default:grok"]);
    expect(subjects(db, "oma_policy")).toEqual(["user:usr_other"]);
    expect(subjects(db, "oma_personal")).toEqual(["credential:cred_personal", "user:usr_owner"]);
    expect(subjects(db, "oma_retire")).toEqual(["credential:cred_next", "credential:cred_team"]);
    expect(subjects(db, "oma_owner")).toEqual(["user:usr_other", "user:usr_owner", "user:usr_service"]);
    expect(subjects(db, "oma_key")).toEqual(["api_key:key_a", "user:usr_owner"]);
    expect(subjects(db, "oma_tool")).toEqual(["tool:feishu"]);
    // A target outside the closed set names no object, but the change and its details are kept.
    expect(subjects(db, "oma_unknown")).toEqual([]);
    expect(db.sqlite.prepare("SELECT action, meta, result, actor_user_id, at FROM control_changes WHERE id = 'oma_unknown'").get())
      .toEqual({ action: "legacy.thing", meta: "not json", result: "ok", actor_user_id: "usr_admin", at: "2026-06-02T00:00:00.000Z" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_changes").get()).toEqual({ n: 10 });
  });

  it("keeps the latest egress choice per upstream and turns the journal into change events with ISO times", () => {
    const db = beforeLedgers();
    const journal = db.sqlite.prepare(`INSERT INTO egress_changes (actor, upstream, origin, previous, selection, effective, changed)
      VALUES ('usr_admin', ?, ?, ?, ?, ?, ?)`);
    journal.run("codex", "https://codex.example", "direct", "proxy", "proxy", 1781000000123);
    journal.run("codex", "https://codex.example", "proxy", null, "direct", 1781000000999);
    journal.run("xai", "https://xai.example", "proxy", "direct", "direct", 1781000001005);

    db.sqlite.exec(read("0011_ledgers.sql"));

    expect(db.sqlite.prepare("SELECT upstream, selection, seq, updated_at FROM egress_selections ORDER BY upstream").all()).toEqual([
      { upstream: "codex", selection: null, seq: 2, updated_at: "2026-06-09T10:13:20.999Z" },
      { upstream: "xai", selection: "direct", seq: 3, updated_at: "2026-06-09T10:13:21.005Z" }
    ]);
    expect(db.sqlite.prepare("SELECT id, at, action, actor_user_id FROM control_changes ORDER BY id").all()).toEqual([
      { id: "egr_1", at: "2026-06-09T10:13:20.123Z", action: "egress.set", actor_user_id: "usr_admin" },
      { id: "egr_2", at: "2026-06-09T10:13:20.999Z", action: "egress.restore", actor_user_id: "usr_admin" },
      { id: "egr_3", at: "2026-06-09T10:13:21.005Z", action: "egress.set", actor_user_id: "usr_admin" }
    ]);
    expect(subjects(db, "egr_2")).toEqual(["upstream:codex"]);
  });

  it("converts probe times to ISO without rounding", () => {
    const db = beforeLedgers();
    const probe = db.sqlite.prepare(`INSERT INTO verification_audit
      (id, actor, operation, upstream, connection, generation, revision, egress, colo, started, finished, status, outcome)
      VALUES (?, 'usr_admin', 'codex.models', 'codex', 'cred_team', '1', 'r1', 'direct', 'SJC', ?, ?, ?, ?)`);
    probe.run("ver_done", 1781000000007, 1781000000990, 200, "success");
    probe.run("ver_running", 1781000002500, null, null, "running");

    db.sqlite.exec(read("0011_ledgers.sql"));

    expect(db.sqlite.prepare("SELECT id, started, finished, status, outcome FROM probes ORDER BY id").all()).toEqual([
      { id: "ver_done", started: "2026-06-09T10:13:20.007Z", finished: "2026-06-09T10:13:20.990Z", status: 200, outcome: "success" },
      { id: "ver_running", started: "2026-06-09T10:13:22.500Z", finished: null, status: null, outcome: "running" }
    ]);
  });

  it("leaves the previous version's writes counted as its own rows until a re-run of the copies picks them up", async () => {
    const db = beforeLedgers();
    db.sqlite.exec(read("0011_ledgers.sql"));

    // The previous version checks that its audit insert wrote exactly one row; D1 would also count
    // rows a trigger wrote, so the migration leaves the old tables without one.
    const written = await db.binding.prepare(`INSERT INTO operator_mutation_audit
      (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, target_type, target_id, result, request_id, meta)
      VALUES ('oma_window', '2026-06-03T00:00:00.000Z', 'console', NULL, 'usr_admin', 'admin', 'key.create', 'api_key', 'key_a', 'ok', NULL, NULL)`).run();
    expect(written.meta.changes).toBe(1);
    db.sqlite.prepare(`INSERT INTO verification_audit
      (id, actor, operation, upstream, connection, generation, revision, egress, colo, started, finished, status, outcome)
      VALUES ('ver_window', 'usr_admin', 'L1', 'grok', 'none', '0', 'r1', 'proxy', 'SJC', 1781000000000, 1781000000250, 503, 'transport')`).run();
    expect(subjects(db, "oma_window")).toEqual([]);

    // The next migration re-runs the copies; each skips what is already there.
    for (const statement of unstable_splitSqlQuery(read("0011_ledgers.sql")).filter(sql => /^INSERT OR IGNORE INTO (control_changes|probes)/.test(sql))) {
      db.sqlite.exec(statement);
    }
    expect(subjects(db, "oma_window")).toEqual(["api_key:key_a", "user:usr_owner"]);
    expect(db.sqlite.prepare("SELECT finished, status, outcome FROM probes WHERE id = 'ver_window'").get())
      .toEqual({ finished: "2026-06-09T10:13:20.250Z", status: 503, outcome: "transport" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_changes").get()).toEqual({ n: 1 });
  });

  it("refuses a change that names an object outside the closed set, so its batch fails", () => {
    const db = beforeLedgers();
    db.sqlite.exec(read("0011_ledgers.sql"));
    const insert = (subjectsJson: string) => db.sqlite.prepare(`INSERT INTO control_changes
      (id, at, actor_kind, action, result, subjects) VALUES (?, '2026-06-02T00:00:00.000Z', 'system', 'credential.reauth_required', 'ok', ?)`)
      .run(`chg_${subjectsJson.length}`, subjectsJson);

    expect(() => insert('[["connection","cred_team"]]')).toThrow(/CHECK/);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_changes").get()).toEqual({ n: 0 });
    insert('[["credential","cred_team"],["credential","cred_team"]]');
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_change_subjects").get()).toEqual({ n: 1 });
  });
});
