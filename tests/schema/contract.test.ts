import { describe, expect, it, onTestFinished } from "vitest";
import { seedCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

describe("current D1 schema", () => {
  it("stores no provider token and no raw provider request or file id", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    const columns = (table: string) => db.prepare("SELECT name FROM pragma_table_info(?)").all(table)
      .map((row) => (row as { name: string }).name);

    expect(columns("credentials").length).toBeGreaterThan(0);
    expect(columns("credentials").filter((name) => name.includes("token"))).toEqual([]);
    expect(columns("control_changes").length).toBeGreaterThan(0);
    expect(columns("control_changes").filter((name) => name.includes("token"))).toEqual([]);
    expect(columns("video_jobs").filter((name) => name.includes("request_id"))).toEqual(["request_id_hash"]);
    expect(columns("xai_file_owners").filter((name) => name.includes("file_id"))).toEqual(["file_id_hash"]);
  });

  it("stores a connection only in a status something writes", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    const insert = db.prepare(
      "INSERT INTO credentials (id, capability_source, label, status, created_at, updated_at) VALUES (?, 'grok', 'Synthetic', ?, 't', 't')"
    );
    for (const status of ["pending_credential", "active", "reauth_required", "retiring", "revoked"]) insert.run(status, status);
    for (const status of ["degraded", "disabled", "refresh_error", ""]) {
      expect(() => insert.run(`refused-${status}`, status)).toThrow(/CHECK constraint failed/);
      expect(() => db.prepare("UPDATE credentials SET status = ? WHERE id = 'active'").run(status)).toThrow(/CHECK constraint failed/);
    }
    expect(db.prepare("SELECT id, status FROM credentials ORDER BY id").all()).toEqual(
      ["active", "pending_credential", "reauth_required", "retiring", "revoked"].map((status) => ({ id: status, status }))
    );
  });

  it("stores one canonical mailbox for a person and none for a service", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    const insert = db.prepare(`INSERT INTO users (id, email, status, account_kind, display_name, created_at, updated_at)
      VALUES (?1, ?2, 'active', ?3, CASE WHEN ?3 = 'service' THEN 'Service ' || ?1 END, 't', 't')`);
    insert.run("person", "person@example.com", "human");
    insert.run("service", null, "service");
    for (const [id, email, kind] of [
      ["no-mailbox", null, "human"],
      ["upper", "Person2@example.com", "human"], ["padded", " p3@example.com", "human"],
      ["no-at", "p4.example.com", "human"], ["two-at", "p5@x@example.com", "human"],
      ["space", "p 6@example.com", "human"], ["nbsp", "p7\u00a0@example.com", "human"]
    ] as const) {
      expect(() => insert.run(id, email, kind), id).toThrow(/CHECK constraint failed/);
    }
    // The service identity trigger runs before the CHECK; either refuses a service mailbox.
    expect(() => insert.run("service-mailbox", "robot@example.com", "service"))
      .toThrow(/CHECK constraint failed|invalid_service_identity/);
    expect(() => insert.run("duplicate", "person@example.com", "human")).toThrow(/UNIQUE constraint failed: users.email/);
    expect(() => db.prepare("UPDATE users SET status = 'paused' WHERE id = 'person'").run()).toThrow(/CHECK constraint failed/);
  });

  it("derives a key's status from its revocation time", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    db.exec(`INSERT INTO users (id, email, status, account_kind, created_at, updated_at)
      VALUES ('usr', 'user@example.com', 'active', 'human', 't', 't');
      INSERT INTO api_keys (id, user_id, key_prefix, key_hash, name, family_id, expires_at, created_at)
      VALUES ('key', 'usr', 'prefix', 'hash', 'Laptop', 'family:key', '2027-01-01T00:00:00.000Z', 't');`);
    const status = () => db.prepare("SELECT status FROM api_keys WHERE id = 'key'").get();
    expect(status()).toEqual({ status: "active" });
    db.prepare("UPDATE api_keys SET revoked_at = 'r' WHERE id = 'key'").run();
    expect(status()).toEqual({ status: "revoked" });
    expect(() => db.prepare("UPDATE api_keys SET status = 'active' WHERE id = 'key'").run()).toThrow();
  });

  it("refuses a key without a name", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    db.exec(`INSERT INTO users (id, email, status, account_kind, created_at, updated_at)
      VALUES ('usr', 'user@example.com', 'active', 'human', 't', 't');`);
    expect(() => db.prepare(`INSERT INTO api_keys (id, user_id, key_prefix, key_hash, family_id, expires_at, created_at)
      VALUES ('key', 'usr', 'prefix', 'hash', 'family:key', '2027-01-01T00:00:00.000Z', 't')`).run()).toThrow(/NOT NULL constraint failed: api_keys.name/);
    db.exec(`INSERT INTO api_keys (id, user_id, key_prefix, key_hash, name, family_id, expires_at, created_at)
      VALUES ('key', 'usr', 'prefix', 'hash', 'Laptop', 'family:key', '2027-01-01T00:00:00.000Z', 't')`);
    expect(() => db.prepare("UPDATE api_keys SET name = NULL WHERE id = 'key'").run()).toThrow(/NOT NULL constraint failed: api_keys.name/);
  });

  it.each(["2027-01-01T00:00:00Z", "2027-01-01T08:00:00+08:00", "2027-01-01", "invalid"])(
    "refuses a key expiry %s that is not canonical UTC", (expiry) => {
      const { sqlite: db, close } = createTestD1();
      onTestFinished(close);
      db.exec(`INSERT INTO users (id, email, status, account_kind, created_at, updated_at)
        VALUES ('usr', 'user@example.com', 'active', 'human', 't', 't');`);
      const insert = db.prepare(`INSERT INTO api_keys (id, user_id, key_prefix, key_hash, name, family_id, expires_at, created_at)
        VALUES (?1, 'usr', ?2, 'hash', 'Laptop', 'family:' || ?1, ?3, 't')`);
      expect(() => insert.run("noncanonical", "prefix-a", expiry)).toThrow(/CHECK constraint failed/);
      insert.run("canonical", "prefix-b", "2027-01-01T00:00:00.000Z");
      expect(() => db.prepare("UPDATE api_keys SET expires_at = ? WHERE id = 'canonical'").run(expiry))
        .toThrow(/CHECK constraint failed/);
      expect(db.prepare("SELECT expires_at FROM api_keys").all()).toEqual([{ expires_at: "2027-01-01T00:00:00.000Z" }]);
    });

  it("accounts video start and terminal usage exactly once through schema triggers", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    seedCredential(db, { id: "grok", capability_source: "grok" });
    db.exec(`
      INSERT INTO users (id, email, status, created_at, updated_at, account_kind)
      VALUES ('usr', 'user@example.com', 'active', '2026-07-31T00:00:00Z', '2026-07-31T00:00:00Z', 'human');
      INSERT INTO video_jobs
        (request_id_hash, user_id, plan_id, capability, status, video_seconds, outputs, start_credential_id, created_at, updated_at)
      VALUES
        ('hashed-id', 'usr', 'grok.videos_generations', 'video_generation', 'pending', 0, 0, 'grok',
         '2026-07-31T01:00:00Z', '2026-07-31T01:00:00Z');
      UPDATE video_jobs
      SET status = 'done', video_seconds = 6, outputs = 1,
          provider_cost_usd_ticks = 500000000,
          updated_at = '2026-07-31T01:02:00Z',
          terminal_at = '2026-07-31T01:02:00Z',
          usage_finalized_at = '2026-07-31T01:02:00Z'
      WHERE request_id_hash = 'hashed-id' AND usage_finalized_at IS NULL;
      UPDATE video_jobs
      SET status = 'done', video_seconds = 6, outputs = 1,
          updated_at = '2026-07-31T01:03:00Z',
          terminal_at = '2026-07-31T01:03:00Z',
          usage_finalized_at = '2026-07-31T01:03:00Z'
      WHERE request_id_hash = 'hashed-id' AND usage_finalized_at IS NULL;
    `);
    expect(db.prepare(`
      SELECT started_jobs, completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds,
             output_measurements, duration_measurements, provider_cost_usd_ticks,
             cost_measurements
      FROM media_usage_daily
      WHERE user_id = 'usr' AND day = '2026-07-31' AND capability = 'video_generation'
    `).get()).toEqual({
      started_jobs: 1,
      completed_jobs: 1,
      failed_jobs: 0,
      expired_jobs: 0,
      outputs: 1,
      video_seconds: 6,
      output_measurements: 1,
      duration_measurements: 1,
      provider_cost_usd_ticks: 500000000,
      cost_measurements: 1
    });
  });

  it("preserves unknown provider output and duration measurements", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    seedCredential(db, { id: "grok", capability_source: "grok" });
    db.exec(`
      INSERT INTO users (id, email, status, created_at, updated_at, account_kind)
      VALUES ('usr', 'user@example.com', 'active', '2026-07-31T00:00:00Z', '2026-07-31T00:00:00Z', 'human');
      INSERT INTO video_jobs
        (request_id_hash, user_id, plan_id, capability, status, start_credential_id, created_at, updated_at)
      VALUES
        ('hashed-id', 'usr', 'grok.videos_generations', 'video_generation', 'pending', 'grok',
         '2026-07-31T01:00:00Z', '2026-07-31T01:00:00Z');
      UPDATE video_jobs
      SET status = 'done',
          updated_at = '2026-07-31T01:02:00Z',
          terminal_at = '2026-07-31T01:02:00Z',
          usage_finalized_at = '2026-07-31T01:02:00Z'
      WHERE request_id_hash = 'hashed-id' AND usage_finalized_at IS NULL;
    `);
    expect(db.prepare(`
      SELECT completed_jobs, outputs, video_seconds, output_measurements, duration_measurements
      FROM media_usage_daily
      WHERE user_id = 'usr' AND day = '2026-07-31' AND capability = 'video_generation'
    `).get()).toEqual({
      completed_jobs: 1,
      outputs: 0,
      video_seconds: 0,
      output_measurements: 0,
      duration_measurements: 0
    });
  });

  it("accounts video generation, editing, and extension separately", () => {
    const { sqlite: db, close } = createTestD1();
    onTestFinished(close);
    seedCredential(db, { id: "grok", capability_source: "grok" });
    db.exec(`
      INSERT INTO users (id, email, status, created_at, updated_at, account_kind)
      VALUES ('usr', 'user@example.com', 'active', '2026-08-01T00:00:00Z', '2026-08-01T00:00:00Z', 'human');
      INSERT INTO video_jobs
        (request_id_hash, user_id, plan_id, capability, status, start_credential_id, created_at, updated_at)
      VALUES
        ('edit-id', 'usr', 'grok.videos_edits', 'video_edit', 'pending', 'grok',
         '2026-08-01T01:00:00Z', '2026-08-01T01:00:00Z'),
        ('extension-id', 'usr', 'grok.videos_extensions', 'video_extension', 'pending', 'grok',
         '2026-08-01T01:01:00Z', '2026-08-01T01:01:00Z');
    `);
    expect(db.prepare(`
      SELECT capability, started_jobs
      FROM media_usage_daily
      WHERE user_id = 'usr'
      ORDER BY capability
    `).all()).toEqual([
      { capability: "video_edit", started_jobs: 1 },
      { capability: "video_extension", started_jobs: 1 }
    ]);
  });
});
