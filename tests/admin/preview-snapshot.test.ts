import { expect, it } from "vitest";
import { seedCreditUsage, seedCredential, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { importSnapshot, reportSnapshotColumns, snapshotColumns, snapshotQueries, type PreviewSnapshot } from "../../scripts/console-preview/snapshot";

it("imports only display metadata and substitutes unusable local key material", () => {
  const db = createTestD1();
  try {
    const stamp = "2026-10-04T00:00:00.000Z";
    const snapshot: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: Object.fromEntries(Object.keys({ ...snapshotColumns, ...reportSnapshotColumns }).map(name=>[name, []])) };
    snapshot.tables.users = [{ id: "member", email: "member@example.test", account_kind: "human", role: "user", status: "active", display_name: null, created_at: stamp, updated_at: stamp }];
    snapshot.tables.api_keys = [{ id: "key", user_id: "member", name: "Work", family_id: "family:key", expires_at: "2099-01-01T00:00:00.000Z", created_at: stamp, key_hash: "must-not-import", key_prefix: "must-not-import" }];
    importSnapshot(db.sqlite, snapshot);
    const key = db.sqlite.prepare("SELECT key_prefix, key_hash, user_id FROM api_keys").get();
    expect(key).toEqual({ key_prefix: "preview_0", key_hash: "invalid-preview-hash-0", user_id: "member" });
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM console_sessions").get()?.n).toBe(0);
  } finally { db.close(); }
});

it("queries only the selected account and required defaults, preserving report coverage without credentials or correlations", () => {
  const source = createTestD1();
  const local = createTestD1();
  const stamp = "2026-10-04T00:00:00.000Z";
  try {
    for (const [id, email] of [["target", "o'connor@example.test"], ["foreign", "foreign@example.test"]] as const) seedUser(source, { id, email, at: stamp });
    seedUser(source, { id: "service", account_kind: "service", display_name: "Owned service", at: stamp });
    source.sqlite.prepare("INSERT INTO service_account_owners (service_user_id,owner_user_id,revision,updated_at) VALUES ('service','target',1,?)").run(stamp);
    for (const id of ["default-auth", "target-auth", "foreign-auth"]) seedCredential(source, { id, upstream_account_id: "excluded-provider-id", at: stamp });
    setDefaultCredential(source, "surface:codex", "default-auth", stamp);
    for (const id of ["target", "foreign"]) {
      seedKey(source, { id: `${id}-key`, user_id: id, key_prefix: `${id}-prefix`, key_hash: "excluded-hash", at: stamp, bindings: { "surface:codex": `${id}-auth` } });
      setAllowance(source, 100, { user_id: id, surface_grant: "surface:codex", at: stamp });
      seedCreditUsage(source, { user_id: id, surface_grant: "surface:codex", period_start: "2026-10-01", consumed_credits: 7 });
      source.sqlite.prepare("INSERT INTO usage_daily (user_id,day,plan_id,response_model,requests,ok_requests,error_requests,total_tokens,token_measurements,provider_cost_usd_ticks,cost_measurements,last_seen_at) VALUES (?,'2026-10-04','codex.responses','N/A',11,9,2,1200,8,42,1,?)").run(id, stamp);
      source.sqlite.prepare("INSERT INTO media_usage_daily (user_id,day,plan_id,capability,credential_id,started_jobs,completed_jobs,outputs,output_measurements,duration_measurements,cost_measurements,last_seen_at) VALUES (?,'2026-10-04','grok.videos_generations','video_generation',?,3,2,2,2,0,0,?)").run(id, `${id}-auth`, stamp);
      source.sqlite.prepare("INSERT INTO request_audit (id,user_id,key_id,credential_id,plan_id,status,request_id,created_at) VALUES (?,?,?,?,'codex.responses','ok','excluded-request',?)").run(`${id}-request`, id, `${id}-key`, `${id}-auth`, stamp);
    }
    const snapshot: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: {} };
    for (const query of snapshotQueries(" O'Connor@example.test ")) snapshot.tables[query.table] = source.sqlite.prepare(query.sql).all() as PreviewSnapshot["tables"][string];
    expect(snapshot.tables.users.map(row => row.id)).toEqual(["target"]);
    expect(snapshot.tables.api_keys.map(row => row.id)).toEqual(["target-key"]);
    expect(snapshot.tables.credentials.map(row => row.id).sort()).toEqual(["default-auth", "target-auth"]);
    expect(snapshot.tables.service_account_owners).toEqual([]);
    expect(snapshot.tables.api_keys[0]).not.toHaveProperty("key_hash");
    expect(snapshot.tables.api_keys[0]).not.toHaveProperty("key_prefix");
    expect(snapshot.tables.credentials[0]).not.toHaveProperty("upstream_account_id");
    expect(snapshot.tables.request_audit[0]).not.toHaveProperty("request_id");
    importSnapshot(local.sqlite, snapshot);
    expect(local.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(local.sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()).toEqual({ consumed_credits: 7 });
    expect(local.sqlite.prepare("SELECT requests,token_measurements,cost_measurements FROM usage_daily").get()).toEqual({ requests: 11, token_measurements: 8, cost_measurements: 1 });
    expect(local.sqlite.prepare("SELECT output_measurements,duration_measurements,cost_measurements FROM media_usage_daily").get()).toEqual({ output_measurements: 2, duration_measurements: 0, cost_measurements: 0 });
    expect(local.sqlite.prepare("SELECT request_id FROM request_audit").get()).toEqual({ request_id: null });
  } finally { source.close(); local.close(); }
});

it("rejects invalid account selectors before constructing a download", () => {
  for (const email of ["", "missing-domain", "a@b@c", "a@b; SELECT * FROM users"]) expect(() => snapshotQueries(email)).toThrow("A valid account email is required");
});

it("imports the entire organization with real roles, service ownership and complete report coverage", () => {
  const source = createTestD1();
  const local = createTestD1();
  const stamp = "2026-10-04T00:00:00.000Z";
  try {
    seedUser(source, { id: "admin", email: "admin@example.test", role: "admin", at: stamp });
    seedUser(source, { id: "member", email: "member@example.test", at: stamp });
    seedUser(source, { id: "service", account_kind: "service", display_name: "Synthetic automation", at: stamp });
    source.sqlite.prepare("INSERT INTO service_account_owners (service_user_id,owner_user_id,revision,updated_at) VALUES ('service','member',7,?)").run(stamp);
    seedCredential(source, { id: "auth", label: "Synthetic Codex", upstream_account_id: "excluded-provider-id", at: stamp });
    seedCredential(source, { id: "subscription", capability_source: "grok", label: "Synthetic Grok", upstream_account_id: "excluded-provider-reference", at: stamp });
    setDefaultCredential(source, "surface:codex", "auth", stamp);
    setDefaultCredential(source, "surface:grok", "subscription", stamp);
    setAllowance(source, 50, { user_id: "member", surface_grant: "surface:codex", at: stamp });
    setAllowance(source, "unlimited", { user_id: "service", surface_grant: "surface:grok", at: stamp });
    for (const owner of ["member", "service"]) {
      seedKey(source, { id: `${owner}-key`, user_id: owner, key_prefix: `excluded-${owner}-prefix`, key_hash: "excluded-hash", family_id: `family:${owner}`, at: stamp, bindings: { "surface:codex": "auth" } });
      seedCreditUsage(source, { user_id: owner, surface_grant: "surface:codex", period_start: "2026-10-01", consumed_credits: 7 });
      source.sqlite.prepare("INSERT INTO usage_daily (user_id,day,plan_id,response_model,requests,ok_requests,error_requests,total_tokens,token_measurements,provider_cost_usd_ticks,cost_measurements,last_seen_at) VALUES (?,'2026-10-04','codex.responses','N/A',11,9,2,1200,8,42,1,?)").run(owner, stamp);
      source.sqlite.prepare("INSERT INTO request_audit (id,user_id,key_id,credential_id,plan_id,status,request_id,created_at) VALUES (?,?,?,'auth','codex.responses','ok','excluded-request',?)").run(`${owner}-request`, owner, `${owner}-key`, stamp);
    }
    source.sqlite.prepare("INSERT INTO media_usage_daily (user_id,day,plan_id,capability,credential_id,started_jobs,completed_jobs,outputs,output_measurements,duration_measurements,cost_measurements,last_seen_at) VALUES ('service','2026-10-04','grok.videos_generations','video_generation','subscription',3,2,2,2,0,0,?)").run(stamp);
    const snapshot: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: {} };
    for (const query of snapshotQueries(undefined, 5000)) snapshot.tables[query.table] = source.sqlite.prepare(query.sql).all() as PreviewSnapshot["tables"][string];
    expect(snapshot.tables.users.map(row => row.id).sort()).toEqual(["admin", "member", "service"]);
    expect(snapshot.tables.service_account_owners).toEqual([{ service_user_id: "service", owner_user_id: "member", revision: 7, updated_at: stamp }]);
    for (const row of snapshot.tables.credentials) expect(row).not.toHaveProperty("upstream_account_id");
    for (const row of snapshot.tables.request_audit) {
      expect(row).not.toHaveProperty("request_id");
    }
    importSnapshot(local.sqlite, snapshot);
    expect(local.sqlite.prepare("SELECT id,role,account_kind,email FROM users ORDER BY id").all()).toEqual([
      { id: "admin", role: "admin", account_kind: "human", email: "admin@example.test" },
      { id: "member", role: "user", account_kind: "human", email: "member@example.test" },
      { id: "service", role: "user", account_kind: "service", email: null }
    ]);
    expect(local.sqlite.prepare("SELECT service_user_id,owner_user_id,revision FROM service_account_owners").get()).toEqual({ service_user_id: "service", owner_user_id: "member", revision: 7 });
    expect(local.sqlite.prepare("SELECT user_id,token_measurements,cost_measurements FROM usage_daily ORDER BY user_id").all()).toEqual([
      { user_id: "member", token_measurements: 8, cost_measurements: 1 },
      { user_id: "service", token_measurements: 8, cost_measurements: 1 }
    ]);
    expect(local.sqlite.prepare("SELECT user_id,output_measurements,duration_measurements,cost_measurements FROM media_usage_daily").get()).toEqual({ user_id: "service", output_measurements: 2, duration_measurements: 0, cost_measurements: 0 });
    expect(local.sqlite.prepare("SELECT monthly_allowance FROM user_surface_credit_policies WHERE user_id='member'").get()?.monthly_allowance).toBe(50);
    expect(local.sqlite.prepare("SELECT mode FROM user_surface_credit_policies WHERE user_id='service'").get()?.mode).toBe("unlimited");
    expect(local.sqlite.prepare("SELECT count(*) AS n FROM request_audit").get()?.n).toBe(2);
    expect(local.sqlite.prepare("SELECT count(*) AS n FROM console_sessions").get()?.n).toBe(0);
    expect(local.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally { source.close(); local.close(); }
});

it("selects the latest requests with a stable tie break and counts all matching rows", () => {
  const db = createTestD1();
  const stamp = "2026-10-04T00:00:00.000Z";
  try {
    seedCredential(db, { id: "auth", at: stamp });
    for (const id of ["target", "foreign"]) {
      seedUser(db, { id, email: `${id}@example.test`, at: stamp });
      seedKey(db, { id: `${id}-key`, user_id: id, at: stamp, bindings: { "surface:codex": "auth" } });
    }
    const request = db.sqlite.prepare("INSERT INTO request_audit (id,user_id,key_id,credential_id,plan_id,status,created_at) VALUES (?,?,?,'auth','codex.responses','ok',?)");
    request.run("old", "target", "target-key", "2026-10-01T00:00:00.000Z");
    request.run("tie-a", "target", "target-key", stamp);
    request.run("tie-z", "foreign", "foreign-key", stamp);
    request.run("tie-m", "target", "target-key", stamp);
    request.run("newest", "foreign", "foreign-key", "2026-10-05T00:00:00.000Z");
    const organization = snapshotQueries(undefined, 3).find(query => query.table === "request_audit")!;
    expect(organization.countSql).toBeDefined();
    const selected = db.sqlite.prepare(organization.sql);
    expect(selected.all().map(row => row.id)).toEqual(["newest", "tie-z", "tie-m"]);
    expect(selected.all().map(row => row.id)).toEqual(["newest", "tie-z", "tie-m"]);
    expect(db.sqlite.prepare(organization.countSql!).get()?.n).toBe(5);
    const account = snapshotQueries("target@example.test", 2).find(query => query.table === "request_audit")!;
    expect(account.countSql).toBeDefined();
    expect(db.sqlite.prepare(account.sql).all().map(row => row.id)).toEqual(["tie-m", "tie-a"]);
    expect(db.sqlite.prepare(account.countSql!).get()?.n).toBe(3);
  } finally { db.close(); }
});

it("rejects partially imported reports without changing the local inventory or defaults", () => {
  const db = createTestD1();
  const stamp = "2026-10-04T00:00:00.000Z";
  try {
    const defaults = db.sqlite.prepare("SELECT * FROM organization_surface_credit_defaults ORDER BY surface_grant").all();
    for (const missing of Object.keys(reportSnapshotColumns)) {
      const snapshot: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: Object.fromEntries(Object.keys({ ...snapshotColumns, ...reportSnapshotColumns }).map(name => [name, []])) };
      snapshot.tables.users = [{ id: "member", email: "member@example.test", role: "user", status: "active", account_kind: "human", display_name: null, created_at: stamp, updated_at: stamp }];
      delete snapshot.tables[missing];
      expect(() => importSnapshot(db.sqlite, snapshot)).toThrow();
      expect(db.sqlite.prepare("SELECT count(*) AS n FROM users").get()?.n).toBe(0);
      expect(db.sqlite.prepare("SELECT * FROM organization_surface_credit_defaults ORDER BY surface_grant").all()).toEqual(defaults);
    }
    const complete: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: Object.fromEntries(Object.keys({ ...snapshotColumns, ...reportSnapshotColumns }).map(name => [name, []])) };
    expect(() => importSnapshot(db.sqlite, complete)).not.toThrow();
  } finally { db.close(); }
});

it("rolls back earlier inventory, report rows and default replacement when the final table fails", () => {
  const db = createTestD1();
  const stamp = "2026-10-04T00:00:00.000Z";
  try {
    setAllowance(db, 42, { surface_grant: "surface:codex" });
    const defaults = db.sqlite.prepare("SELECT * FROM organization_surface_credit_defaults ORDER BY surface_grant").all();
    const snapshot: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: Object.fromEntries(Object.keys({ ...snapshotColumns, ...reportSnapshotColumns }).map(name => [name, []])) };
    snapshot.tables.users = [{ id: "member", email: "member@example.test", role: "user", status: "active", account_kind: "human", display_name: null, created_at: stamp, updated_at: stamp }];
    snapshot.tables.api_keys = [{ id: "key", user_id: "member", expires_at: "2099-01-01T00:00:00.000Z", last_used_at: null, created_at: stamp, revoked_at: null, name: "Synthetic review", family_id: "family:key" }];
    snapshot.tables.organization_surface_credit_defaults = [{ surface_grant: "surface:codex", monthly_allowance: 100, created_at: stamp, updated_at: stamp }];
    snapshot.tables.user_surface_credit_usage = [{ user_id: "member", surface_grant: "surface:codex", period_start: "2026-10-01", consumed_credits: 7 }];
    snapshot.tables.request_audit = [{ id: "invalid-record", user_id: "member", plan_id: "codex.responses", response_model: "N/A", status: null, created_at: stamp }];
    expect(() => importSnapshot(db.sqlite, snapshot)).toThrow();
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM users").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM api_keys").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM user_surface_credit_usage").get()?.n).toBe(0);
    expect(db.sqlite.prepare("SELECT * FROM organization_surface_credit_defaults ORDER BY surface_grant").all()).toEqual(defaults);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    snapshot.tables.request_audit = [];
    expect(() => importSnapshot(db.sqlite, snapshot)).not.toThrow();
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM api_keys").get()?.n).toBe(1);
    expect(db.sqlite.prepare("SELECT consumed_credits FROM user_surface_credit_usage").get()?.consumed_credits).toBe(7);
    expect(db.sqlite.prepare("SELECT monthly_allowance FROM organization_surface_credit_defaults WHERE surface_grant='surface:codex'").get()?.monthly_allowance).toBe(100);
  } finally { db.close(); }
});

it("keeps the captured token ledger exact beside the requests it was built from", () => {
  const source = createTestD1(), local = createTestD1();
  try {
    const stamp = "2026-10-04T00:00:00Z";
    seedUser(source, { id: "person", email: "person@example.test", at: "t" });
    seedCredential(source, { id: "team", at: "t" });
    seedKey(source, { id: "key", user_id: "person", key_prefix: "invalid-preview", key_hash: "invalid", at: "t", bindings: { "surface:codex": "team" } });
    for (const id of ["one", "two"]) source.sqlite.prepare(`INSERT INTO request_audit (id,user_id,key_id,credential_id,plan_id,usage_observer,status,total_tokens,created_at)
      VALUES (?,'person','key','team','codex.responses','responses','ok',10,?)`).run(id, stamp);
    const snapshot: PreviewSnapshot = { capturedAt: stamp, domain: "example.test", tables: {} };
    for (const query of snapshotQueries("person@example.test")) snapshot.tables[query.table] = source.sqlite.prepare(query.sql).all() as PreviewSnapshot["tables"][string];
    importSnapshot(local.sqlite, snapshot);
    expect(local.sqlite.prepare("SELECT requests,total_tokens FROM usage_daily").all()).toEqual([{ requests: 2, total_tokens: 20 }]);
  } finally { source.close(); local.close(); }
});

it("restores a retained xAI binding after revoke and grants with no bound keys, scoped to the selected person", () => {
  const source = createTestD1(), local = createTestD1();
  try {
    const stamp = "2026-10-04T00:00:00Z";
    for (const id of ["person", "other"]) seedUser(source, { id, email: `${id}@example.test`, at: "t" });
    for (const [id, label] of [["previous", "A"], ["current", "B"], ["foreign", "C"]]) seedCredential(source, { id, capability_source: "grok", label, at: "t" });
    source.sqlite.exec("INSERT INTO xai_connection_access(user_id,credential_id,updated_at) VALUES ('person','previous','t'),('person','current','t'),('other','foreign','t')");
    seedKey(source, { id: "desk", user_id: "person", key_prefix: "invalid-preview", key_hash: "invalid", family_id: "family:desk", at: "t", bindings: { "surface:xai": "previous" } });
    source.sqlite.exec("UPDATE xai_connection_access SET granted=0, revision=revision+1 WHERE user_id='person' AND credential_id='previous'");
    const snapshot: PreviewSnapshot = {capturedAt:stamp,domain:"example.test",tables:{}};
    for (const query of snapshotQueries("person@example.test")) snapshot.tables[query.table] = source.sqlite.prepare(query.sql).all() as PreviewSnapshot["tables"][string];
    importSnapshot(local.sqlite,snapshot);
    expect(local.sqlite.prepare("SELECT credential_id,granted,revision FROM xai_connection_access ORDER BY credential_id").all()).toEqual([
      {credential_id:"current",granted:1,revision:1},{credential_id:"previous",granted:0,revision:2}
    ]);
    expect(local.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials").get()).toEqual({credential_id:"previous"});
    expect(local.sqlite.prepare("SELECT id FROM credentials ORDER BY id").all()).toEqual([{id:"current"},{id:"previous"}]);
  } finally { source.close(); local.close(); }
});

it("replays captured paused shared and disconnected personal bindings with inert local identities",()=>{
  const source=createTestD1(),local=createTestD1();
  try {
    seedUser(source,{id:"owner",email:"owner@example.test",at:"t"});
    seedCredential(source,{id:"a",label:"A",at:"t"});seedCredential(source,{id:"b",kind:"personal",label:"B",at:"t"});
    seedPersonalConnection(source,{credential_id:"b",owner_user_id:"owner",subject:"excluded-subject",upstream_account_id:"excluded-provider",vault_id:"excluded-reference"});
    seedKey(source,{id:"key",user_id:"owner",key_prefix:"local-only",key_hash:"invalid",at:"t",bindings:{"surface:codex":"b"}});
    setDefaultCredential(source,"surface:codex","a","t");
    source.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='a'; UPDATE personal_codex_connections SET vault_id=NULL;");
    const snapshot:PreviewSnapshot={capturedAt:"2026-12-13T00:00:00Z",domain:"example.test",tables:{}};
    for(const query of snapshotQueries("owner@example.test"))snapshot.tables[query.table]=source.sqlite.prepare(query.sql).all() as PreviewSnapshot["tables"][string];
    expect(JSON.stringify(snapshot)).not.toContain("excluded-");
    importSnapshot(local.sqlite,snapshot);
    expect(local.sqlite.prepare("SELECT admission_state FROM credentials WHERE id='a'").get()?.admission_state).toBe("paused");
    expect(local.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials").get()?.credential_id).toBe("b");
    expect(local.sqlite.prepare("SELECT * FROM usable_personal_codex_connections").all()).toHaveLength(0);
    expect(local.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  }finally{source.close();local.close();}
});
