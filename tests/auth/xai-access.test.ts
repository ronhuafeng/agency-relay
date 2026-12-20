import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { setXaiAccess, XAI_SURFACE } from "../../src/auth/xai-access";
import { replaceMemberKey } from "../../src/auth/api-keys";
import { migrateCredentialBindings } from "../../src/auth/credential-defaults";
import { handleRequest } from "../../src/router";
import { admin, consoleCookie, createUser, makeFixture } from "../router/fixture";
import { createTestD1 } from "../support/sqlite-d1";

const operator = {kind: "admin_secret", email: null, subject: null, userId: null, role: null, requestId: "xai-grant-test"} as const;
const api = "https://api.trustedtunnel.app/admin";
const source = "sub_grok_test";

async function setup() {
  const f = makeFixture();
  const owner = (await createUser(f, "owner@example.com")).user.id;
  const other = (await createUser(f, "other@example.com")).user.id;
  f.db.ensureCredentialAccountsForScopes([XAI_SURFACE]);
  f.db.updateSubscriptionAccount(source, "active", "2099-01-01T00:00:00Z");
  f.tokenAuthority.currentName = "subscription:" + source;
  await f.tokenAuthority.saveSubscriptionCredential({access_token: "synthetic"});
  await f.env.DB.prepare("INSERT INTO subscription_accounts (id,capability_source,environment,label,status,created_at,updated_at) VALUES ('destination','grok','production','Other connection','active','t','t')").run();
  const access = (user: string, granted: boolean, account = source, revision = granted ? 0 : 1) => admin(f, api + "/users/" + user + "/xai-access/" + account, {
    method: "PUT", body: {granted, expected_granted: !granted, expected_revision: revision}
  });
  const issue = (user: string) => admin(f, api + "/users/" + user + "/keys", {method: "POST", body: {
    name: "Device", scopes: [XAI_SURFACE], credential_bindings: [{surface_grant: XAI_SURFACE, credential_account_id: source}]
  }});
  const call = async (token: string, path: string, method: string) => {
    const result = await handleRequest(new Request("https://xai.trustedtunnel.app" + path, {
      method, headers: {Authorization: "Bearer " + token}, body: method === "POST" ? "{}" : undefined
    }), f.env, f.ctx, {...f.deps, fetch: async (input) => {
      calls.push(new URL(String(input)).pathname);
      return new Response(null, {status: 204});
    }});
    await result.arrayBuffer();
    return result.status;
  };
  const calls: string[] = [];
  return {...f, owner, other, access, issue, call, calls};
}

describe("connection-specific xAI access", () => {
  it("ends the owner's browser session while the separately issued key still reaches its bound provider", async () => {
    const f = await setup();
    await admin(f, api + "/credit-defaults/xai", {method: "PUT", body: {monthly_allowance: 3}});
    expect((await f.access(f.owner, true)).status).toBe(204);
    const issued = await f.issue(f.owner);
    expect(issued.status).toBe(201);
    const {api_key: token} = await issued.json() as {api_key: string};
    const origin = `https://${f.env.ADMIN_DASHBOARD_HOST}`;
    const cookie = `__Host-agency-console=${await consoleCookie(f, "owner@example.com")}`;
    const readAccount = () => handleRequest(new Request(origin + "/me", {headers: {Cookie: cookie}}), f.env, f.ctx, f.deps);
    expect((await readAccount()).status).toBe(200);
    expect(await f.call(token, "/v1/batches", "GET")).toBe(204);
    const signedOut = await handleRequest(new Request(origin + "/logout", {method: "POST", headers: {Cookie: cookie, Origin: origin}}), f.env, f.ctx, f.deps);
    expect(signedOut.headers.get("Location")).toBe(origin + "/login");
    expect((await readAccount()).status).toBe(403);
    expect(await f.call(token, "/v1/batches", "GET")).toBe(204);
    expect(f.calls).toEqual(["/v1/batches", "/v1/batches"]);
  });

  it("separates the quota, the owner grant, each key binding, and actual forwarding", async () => {
    const f = await setup();
    const defaults = await admin(f, api + "/credit-defaults/xai", {method: "PUT", body: {monthly_allowance: 2}});
    expect(defaults.status).toBe(200);
    expect((await f.issue(f.owner)).status).toBe(403);
    expect((await f.access(f.owner, true)).status).toBe(204);
    const read = await admin(f, api + "/users/" + f.owner + "/xai-access", {method: "GET"});
    expect(await read.json()).toMatchObject({connections: expect.arrayContaining([
      {account_id: source, label: "Grok test", granted: true, revision: 1}, {account_id: "destination", label: "Other connection", granted: false, revision: 0}
    ])});
    expect((await f.issue(f.other)).status).toBe(403);
    const created = await f.issue(f.owner);
    expect(created.status).toBe(201);
    const first = await created.json() as {api_key: string; key: {id: string}};
    const second = (await replaceMemberKey(f.env, operator, f.owner, first.key.id, undefined, f.deps.now())).replacement;
    expect(await f.call(first.api_key, "/v1/batches", "GET")).toBe(204);
    // Both keys now compete for the final unit. A duplicate debit would fail
    // both the ledger read and the independent provider invocation count.
    const results = await Promise.all([first.api_key, second.token].map(key => f.call(key, "/v1/realtime/client_secrets", "POST")));
    expect(results.sort()).toEqual([204, 429]);
    expect(f.calls).toEqual(["/v1/batches", "/v1/realtime/client_secrets"]);
    expect(await f.env.DB.prepare("SELECT COUNT(*) AS n FROM credit_admissions WHERE user_id=?").bind(f.owner).first()).toEqual({n: 2});
    expect(await f.call(first.api_key, "/v1/models", "GET")).toBe(204);
    const changeCap = (body: unknown) => admin(f, api + "/users/" + f.owner + "/credits/xai", {method: "PUT", body});
    expect((await changeCap({monthly_allowance: 0})).status).toBe(200);
    expect(await f.call(first.api_key, "/v1/models", "GET")).toBe(204);
    expect(await f.call(first.api_key, "/v1/realtime/client_secrets", "POST")).toBe(403);
    expect((await f.issue(f.owner)).status).toBe(403);
    expect((await changeCap({mode: "disabled"})).status).toBe(200);
    expect(await f.call(first.api_key, "/v1/models", "GET")).toBe(403);
    expect((await changeCap({monthly_allowance: 12})).status).toBe(200);
    expect((await f.access(f.owner, false)).status).toBe(204);
    expect((await f.access(f.owner, false)).status).toBe(409);
    expect((await f.access(f.owner, true)).status).toBe(409);
    for (const key of [first.api_key, second.token]) expect(await f.call(key, "/v1/models", "GET")).toBe(403);
    await expect(replaceMemberKey(f.env, operator, f.owner, first.key.id, undefined, f.deps.now())).rejects.toMatchObject({status: 403});
    expect(f.calls).toHaveLength(4);
    expect((await f.env.DB.prepare("SELECT action FROM operator_mutation_audit WHERE action LIKE 'xai_access.%' ORDER BY rowid").all()).results)
      .toEqual([{action: "xai_access.grant"}, {action: "xai_access.revoke"}]);
  });

  it("lets two separately authorized owners reach the same provider resource and derived credential operation", async () => {
    const f = await setup();
    for (const user of [f.owner, f.other]) {
      expect((await f.access(user, true)).status).toBe(204);
      const created = await f.issue(user);
      expect(created.status).toBe(201);
      const {api_key: token} = await created.json() as {api_key: string};
      expect(await f.call(token, "/v1/batches/shared-batch", "GET")).toBe(204);
      expect(await f.call(token, "/v1/realtime/client_secrets", "POST")).toBe(204);
    }
    expect(f.calls).toEqual([
      "/v1/batches/shared-batch", "/v1/realtime/client_secrets",
      "/v1/batches/shared-batch", "/v1/realtime/client_secrets"
    ]);
  });

  it.each([["/v1/models", "GET"], ["/v1/batches", "GET"]])("observes a revoke during credential refresh before dispatch of %s", async (path, method) => {
    const f = await setup();
    expect((await f.access(f.owner, true)).status).toBe(204);
    const issued = await f.issue(f.owner);
    expect(issued.status).toBe(201);
    const {api_key: token} = await issued.json() as {api_key: string};
    const acquire = f.tokenAuthority.getFreshSubscriptionCredential.bind(f.tokenAuthority);
    vi.spyOn(f.tokenAuthority, "getFreshSubscriptionCredential").mockImplementationOnce(async () => {
      const result = await acquire();
      await setXaiAccess(f.env, operator, {
        user_id: f.owner, account_id: source, granted: false, expected_granted: true, expected_revision: 1
      });
      return result;
    });
    expect(await f.call(token, path, method)).toBe(403);
    expect(f.calls).toHaveLength(0);
    expect(await f.env.DB.prepare("SELECT COUNT(*) AS n FROM credit_admissions").first()).toEqual({n: 0});
  });

  it("rolls back a cross-connection migration and requires a destination grant on the selected owner", async () => {
    const f = await setup();
    expect((await f.access(f.owner, true)).status).toBe(204);
    const create = await f.issue(f.owner);
    expect(create.status).toBe(201);
    const {key} = await create.json() as {key: {id: string}};
    const replace = (await replaceMemberKey(f.env, operator, f.owner, key.id, undefined, f.deps.now())).replacement;
    const migrate = () => migrateCredentialBindings(f.env, operator, {
      kind: "grok", account_id: source, replacement_account_id: "destination", key_ids: [replace.id], default_surfaces: []
    });
    await expect(migrate()).rejects.toMatchObject({code: "xai_access_denied"});
    const readBindings = async () => (await f.env.DB.prepare("SELECT api_key_id, subscription_account_id FROM api_key_surface_credentials WHERE surface_grant=? ORDER BY api_key_id").bind(XAI_SURFACE).all()).results;
    expect((await readBindings()).map(row => row.subscription_account_id)).toEqual([source, source]);
    expect(await f.env.DB.prepare("SELECT status FROM subscription_accounts WHERE id=?").bind(source).first()).toEqual({status: "active"});
    expect((await f.access(f.owner, true, "destination")).status).toBe(204);
    await expect(migrate()).resolves.toEqual({migrated_bindings: 1, migrated_defaults: 0});
    expect(await readBindings()).toEqual(expect.arrayContaining([
      {api_key_id: key.id, subscription_account_id: source}, {api_key_id: replace.id, subscription_account_id: "destination"}
    ]));
    expect((await f.access(f.owner, false, "destination")).status).toBe(204);
    expect(await f.call(replace.token, "/v1/models", "GET")).toBe(403);
  });

  it("rejects a stale or same-connection retirement without changing the remaining selection", async () => {
    const f = await setup();
    expect((await f.access(f.owner, true)).status).toBe(204);
    expect((await f.access(f.owner, true, "destination")).status).toBe(204);
    const created = await f.issue(f.owner);
    expect(created.status).toBe(201);
    const {key} = await created.json() as {key: {id: string}};
    await f.env.DB.prepare("INSERT INTO organization_surface_credential_defaults (surface_grant,subscription_account_id,created_at,updated_at) VALUES (?,?,'t','t')").bind(XAI_SURFACE,source).run();
    const selected = {kind: "grok", account_id: source, replacement_account_id: "destination",
      key_ids: [key.id], default_surfaces: [XAI_SURFACE]} as const;
    for (const request of [
      {...selected, replacement_account_id: source},
      {...selected, key_ids: [key.id, "no-longer-here"]},
      {...selected, default_surfaces: [XAI_SURFACE, "surface:grok:production"] as const}
    ]) await expect(migrateCredentialBindings(f.env, operator, request)).rejects.toMatchObject({code: "retirement_unchanged"});
    expect(await f.env.DB.prepare("SELECT status FROM subscription_accounts WHERE id=?").bind(source).first()).toEqual({status: "active"});
    expect(await f.env.DB.prepare("SELECT subscription_account_id FROM api_key_surface_credentials WHERE api_key_id=?").bind(key.id).first()).toEqual({subscription_account_id: source});
    expect(await f.env.DB.prepare("SELECT subscription_account_id FROM organization_surface_credential_defaults WHERE surface_grant=?").bind(XAI_SURFACE).first()).toEqual({subscription_account_id: source});
  });

  it("routes a reversible single-key rebind to its chosen team and leaves existing resources on the original team", async () => {
    const f = await setup();
    expect((await f.access(f.owner, true)).status).toBe(204);
    const created = await f.issue(f.owner);
    expect(created.status).toBe(201);
    const {api_key: token, key} = await created.json() as {api_key: string; key: {id: string}};
    f.tokenAuthority.currentName = "subscription:destination";
    await f.tokenAuthority.saveSubscriptionCredential({access_token: "synthetic-other"});
    const members = new Map([["Bearer synthetic", new Set(["legacy"])], ["Bearer synthetic-other", new Set(["other"])]]);
    const readResource = async (resource: string) => {
      const request = new Request("https://xai.trustedtunnel.app/v1/batches/" + resource, {headers: {Authorization: "Bearer " + token}});
      const result = await handleRequest(request, f.env, f.ctx, {...f.deps, fetch: async (input, init) => {
        const id = new URL(String(input)).pathname.split("/").at(-1)!;
        const auth = new Headers(init?.headers).get("authorization") ?? "";
        return new Response(null, {status: members.get(auth)?.has(id) ? 204 : 404});
      }});
      await result.arrayBuffer();
      return result.status;
    };
    const rebind = (connection: string) => admin(f, api + "/keys/" + key.id + "/credential-bindings/xai", {
      method: "PUT", body: {credential_account_id: connection}
    });
    expect(await readResource("legacy")).toBe(204);
    expect((await rebind("destination")).status).toBe(403);
    expect(await readResource("legacy")).toBe(204);
    expect((await f.access(f.owner, true, "destination")).status).toBe(204);
    expect((await rebind("destination")).status).toBe(200);
    expect(await readResource("legacy")).toBe(404);
    expect(await readResource("other")).toBe(204);
    expect((await f.access(f.owner, false)).status).toBe(204);
    expect((await rebind(source)).status).toBe(403);
    expect(await readResource("other")).toBe(204);
    expect((await f.access(f.owner, true, source, 2)).status).toBe(204);
    expect((await rebind(source)).status).toBe(200);
    expect(await readResource("legacy")).toBe(204);
    expect(await readResource("other")).toBe(404);
  });

  it("checks current administrator authority and rolls back the grant if its audit cannot be saved", async () => {
    const f = await setup();
    const input = {user_id: f.owner, account_id: source, granted: true, expected_granted: false, expected_revision: 0};
    const member = {kind: "access", email: "other@example.com", subject: null, userId: f.other, role: "admin", requestId: "member"} as const;
    await expect(setXaiAccess(f.env, member, input)).rejects.toMatchObject({status: 403});
    await f.env.DB.prepare("CREATE TRIGGER fail_grant_audit BEFORE INSERT ON operator_mutation_audit WHEN NEW.action='xai_access.grant' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END").run();
    await expect(setXaiAccess(f.env, operator, input)).rejects.toThrow();
    expect((await f.env.DB.prepare("SELECT * FROM xai_connection_access").all()).results).toEqual([]);
  });
});

it("snapshots eligible old owners and exact incumbent and default connections once", () => {
  const directory = new URL("../../migrations/", import.meta.url);
  const name = "0045_xai_connection_access.sql";
  const db = createTestD1({migrations: readdirSync(directory).filter(f => f.endsWith(".sql") && f < name).sort()});
  onTestFinished(() => db.close());
  const sql = db.sqlite;
  for (const user of ["inherit","service","unlimited","zero","disabled","paused","revoked-only"]) {
    sql.prepare("INSERT INTO users (id,account_kind,status,display_name,created_at,updated_at) VALUES (?,?,?,?,'t','t')")
      .run(user, user === "service" ? "service" : "human", user === "paused" ? "disabled" : "active", user === "service" ? "Synthetic service" : null);
  }
  for (const id of ["old","default","untouched"]) sql.prepare("INSERT INTO subscription_accounts (id,capability_source,environment,status,label,created_at,updated_at) VALUES (?,'grok','production','active',?,'t','t')").run(id,id);
  sql.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance=5 WHERE surface_grant=?").run(XAI_SURFACE);
  sql.prepare("INSERT INTO organization_surface_credential_defaults VALUES (?,NULL,'default','t','t')").run(XAI_SURFACE);
  for (const [user, cap] of [["zero",0],["revoked-only",0],["service",3]] as const)
    sql.prepare("INSERT INTO user_surface_credit_policies VALUES (?,?,'limited',?,'t','t')").run(user,XAI_SURFACE,cap);
  for (const [user, mode] of [["unlimited","unlimited"],["disabled","disabled"]])
    sql.prepare("INSERT INTO user_surface_credit_policies VALUES (?,?,?,NULL,'t','t')").run(user!,XAI_SURFACE,mode!);
  for (const [key, user] of [["overlap-a","service"],["overlap-b","service"],["free","zero"],["off","disabled"],["paused","paused"],["revoked","revoked-only"]]) {
    sql.prepare("INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,family_id,scopes,created_at) VALUES (?,?,?,?,?,?,?,'t')")
      .run(key!,user!,key!,key!,key === "revoked" ? "revoked" : "active",user!,JSON.stringify([XAI_SURFACE]));
    sql.prepare("INSERT INTO api_key_surface_credentials VALUES (?,?,NULL,'old','t','t')").run(key!,XAI_SURFACE);
  }
  const migration = readFileSync(new URL(name,directory), "utf8");
  // JavaScript's key authentication accepts this non-ISO date. SQLite cannot
  // safely classify every legacy spelling. Native D1 applies migrations as a batch.
  sql.exec("UPDATE api_keys SET expires_at='January 1, 2099' WHERE id='free'; BEGIN");
  expect(() => sql.exec(migration)).toThrow("xai_migration_requires_legacy_expiry_review");
  sql.exec("ROLLBACK");
  expect(sql.prepare("SELECT name FROM sqlite_master WHERE name='xai_connection_access'").get()).toBeUndefined();
  sql.exec("UPDATE api_keys SET expires_at='2099-01-01T00:00:00.000Z' WHERE id='free'");
  sql.exec(migration);
  const grants = () => sql.prepare("SELECT user_id,account_id FROM xai_connection_access WHERE granted=1 ORDER BY user_id,account_id").all().map(g => [g.user_id,g.account_id]);
  expect(grants()).toEqual([["inherit","default"],["service","default"],["service","old"],["unlimited","default"],["zero","old"]]);
  sql.exec("UPDATE xai_connection_access SET granted=0, revision=2 WHERE user_id='service' AND account_id='old'");
  expect(() => sql.exec(readFileSync(new URL(name,directory),"utf8"))).toThrow();
  expect(grants()).not.toContainEqual(["service","old"]);
  expect(sql.prepare("SELECT COUNT(*) AS n FROM api_key_surface_credentials WHERE subscription_account_id='old'").get()).toEqual({n: 6});
});
