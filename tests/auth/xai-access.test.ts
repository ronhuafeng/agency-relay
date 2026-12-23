import { describe, expect, it, vi } from "vitest";
import { listXaiAccess, setXaiAccess, XAI_SURFACE } from "../../src/auth/xai-access";
import { replaceApiKey } from "../../src/auth/api-keys";
import { migrateCredentialBindings } from "../../src/auth/credential-defaults";
import { handleRequest } from "../../src/router";
import { seedCredential, setDefaultCredential } from "../support/rows";
import { admin, consoleCookie, createUser, makeFixture } from "../router/fixture";

const operator = {actorKind: "admin_secret", email: null, userId: null, role: null, requestId: "xai-grant-test"} as const;
const api = "https://api.trustedtunnel.app/admin";
const source = "sub_grok_test";

async function setup() {
  const f = makeFixture();
  const owner = (await createUser(f, "owner@example.com")).user.id;
  const other = (await createUser(f, "other@example.com")).user.id;
  f.db.ensureCredentialsForScopes([XAI_SURFACE]);
  f.db.updateCredentialStatus(source, "active", "2099-01-01T00:00:00Z");
  f.tokenAuthority.currentName = source;
  await f.tokenAuthority.save("grok", source, {access_token: "synthetic", status: "active"});
  seedCredential(f.db, {id: "destination", capability_source: "grok", label: "Other connection", at: "t"});
  const access = (user: string, granted: boolean, credential = source, revision = granted ? 0 : 1) => admin(f, api + "/users/" + user + "/xai-access/" + credential, {
    method: "PUT", body: {granted, expected_granted: !granted, expected_revision: revision}
  });
  const issue = (user: string) => admin(f, api + "/users/" + user + "/keys", {method: "POST", body: {
    name: "Device", grants: [XAI_SURFACE], credential_bindings: [{surface_grant: XAI_SURFACE, credential_id: source}]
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
    const origin = `https://${f.env.CONSOLE_HOST}`;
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

  it("keeps a connection that needs reconnecting in the console's list, and out of what an operator can grant", async () => {
    const f = await setup();
    f.db.updateCredentialStatus("destination", "reauth_required", "2099-01-01T00:00:00Z");
    expect((await listXaiAccess(f.env, f.owner)).map(row => [row.credential_id, row.usable, row.granted])).toEqual([[source, true, false], ["destination", false, false]]);
    const read = await admin(f, api + "/users/" + f.owner + "/xai-access", {method: "GET"});
    expect(await read.json()).toEqual({connections: [{credential_id: source, label: "Grok test", granted: false, revision: 0}]});
  });

  it("separates the quota, the owner grant, each key binding, and actual forwarding", async () => {
    const f = await setup();
    const defaults = await admin(f, api + "/credit-defaults/xai", {method: "PUT", body: {monthly_allowance: 2}});
    expect(defaults.status).toBe(200);
    expect((await f.issue(f.owner)).status).toBe(403);
    expect((await f.access(f.owner, true)).status).toBe(204);
    const read = await admin(f, api + "/users/" + f.owner + "/xai-access", {method: "GET"});
    expect(await read.json()).toMatchObject({connections: expect.arrayContaining([
      {credential_id: source, label: "Grok test", granted: true, revision: 1}, {credential_id: "destination", label: "Other connection", granted: false, revision: 0}
    ])});
    expect((await f.issue(f.other)).status).toBe(403);
    const created = await f.issue(f.owner);
    expect(created.status).toBe(201);
    const first = await created.json() as {api_key: string; key: {id: string}};
    const second = (await replaceApiKey(f.env, operator, f.owner, first.key.id, undefined, f.deps.now())).replacement;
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
    await expect(replaceApiKey(f.env, operator, f.owner, first.key.id, undefined, f.deps.now())).rejects.toMatchObject({status: 403});
    expect(f.calls).toHaveLength(4);
    expect((await f.env.DB.prepare("SELECT action FROM control_changes WHERE action LIKE 'xai_access.%' ORDER BY rowid").all()).results)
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
    const acquire = f.tokenAuthority.fresh.bind(f.tokenAuthority);
    vi.spyOn(f.tokenAuthority, "fresh").mockImplementationOnce(async () => {
      const result = await acquire();
      await setXaiAccess(f.env, operator, {
        user_id: f.owner, credential_id: source, granted: false, expected_granted: true, expected_revision: 1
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
    const replace = (await replaceApiKey(f.env, operator, f.owner, key.id, undefined, f.deps.now())).replacement;
    const migrate = () => migrateCredentialBindings(f.env, operator, {
      capability_source: "grok", credential_id: source, replacement_credential_id: "destination", key_ids: [replace.id], default_surfaces: []
    });
    await expect(migrate()).rejects.toMatchObject({code: "xai_access_denied"});
    const readBindings = async () => (await f.env.DB.prepare("SELECT api_key_id, credential_id FROM api_key_surface_credentials WHERE surface_grant=? ORDER BY api_key_id").bind(XAI_SURFACE).all()).results;
    expect((await readBindings()).map(row => row.credential_id)).toEqual([source, source]);
    expect(await f.env.DB.prepare("SELECT status FROM credentials WHERE id=?").bind(source).first()).toEqual({status: "active"});
    expect((await f.access(f.owner, true, "destination")).status).toBe(204);
    await expect(migrate()).resolves.toEqual({migrated_bindings: 1, migrated_defaults: 0});
    expect(await readBindings()).toEqual(expect.arrayContaining([
      {api_key_id: key.id, credential_id: source}, {api_key_id: replace.id, credential_id: "destination"}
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
    setDefaultCredential(f.db, XAI_SURFACE, source, "t");
    const selected = {capability_source: "grok", credential_id: source, replacement_credential_id: "destination",
      key_ids: [key.id], default_surfaces: [XAI_SURFACE]} as const;
    for (const request of [
      {...selected, replacement_credential_id: source},
      {...selected, key_ids: [key.id, "no-longer-here"]},
      {...selected, default_surfaces: [XAI_SURFACE, "surface:grok"] as const}
    ]) await expect(migrateCredentialBindings(f.env, operator, request)).rejects.toMatchObject({code: "retirement_unchanged"});
    expect(await f.env.DB.prepare("SELECT status FROM credentials WHERE id=?").bind(source).first()).toEqual({status: "active"});
    expect(await f.env.DB.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id=?").bind(key.id).first()).toEqual({credential_id: source});
    expect(await f.env.DB.prepare("SELECT credential_id FROM organization_surface_credential_defaults WHERE surface_grant=?").bind(XAI_SURFACE).first()).toEqual({credential_id: source});
  });

  it("routes a reversible single-key rebind to its chosen team and leaves existing resources on the original team", async () => {
    const f = await setup();
    expect((await f.access(f.owner, true)).status).toBe(204);
    const created = await f.issue(f.owner);
    expect(created.status).toBe(201);
    const {api_key: token, key} = await created.json() as {api_key: string; key: {id: string}};
    f.tokenAuthority.currentName = "destination";
    await f.tokenAuthority.save("grok", "destination", {access_token: "synthetic-other", status: "active"});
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
      method: "PUT", body: {credential_id: connection}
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
    const input = {user_id: f.owner, credential_id: source, granted: true, expected_granted: false, expected_revision: 0};
    const member = {actorKind: "console", email: "other@example.com", userId: f.other, role: "admin", requestId: "member"} as const;
    await expect(setXaiAccess(f.env, member, input)).rejects.toMatchObject({status: 403});
    await f.env.DB.prepare("CREATE TRIGGER fail_grant_audit BEFORE INSERT ON control_changes WHEN NEW.action='xai_access.grant' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END").run();
    await expect(setXaiAccess(f.env, operator, input)).rejects.toThrow();
    expect((await f.env.DB.prepare("SELECT * FROM xai_connection_access").all()).results).toEqual([]);
  });
});
