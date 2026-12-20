import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { issueMemberKey, replaceMemberKey } from "../../src/auth/api-keys";
import { handleRequest } from "../../src/router";
import { TokenAuthority } from "../../src/auth/token-authority";
import { tokenAuthority } from "../../src/auth/token-authority-stub";
import type { CredentialKind } from "../../src/auth/credential-defaults";
import { makeFixture } from "../router/fixture";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-06-24T12:00:00.000Z");
const ORIGIN = "https://admin.example.test";
const actor = {kind: "admin_secret" as const, userId: null, email: null, role: null, subject: null, requestId: "synthetic-issuance"};

async function fixture() {
  let failedRead = false;
  let failedCleanup = false;
  const cleanup: string[] = [];
  const purged: string[] = [];
  const db = createTestD1({onPrepare: sql => {
    if (failedRead && sql.includes("FROM credentials") && sql.includes("ORDER BY created_at ASC")) throw new Error("Synthetic connection catalog unavailable");
  }});
  onTestFinished(() => db.close());
  const runtime = makeFixture({env: {DB: db.binding, TOKEN_AUTHORITY: {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      fresh: async (kind: string) => kind === "grok"
        ? ({ok: true, value: {token: "invalid-synthetic-display-only"}})
        : ({ok: false, error: {status: 503, message: "Synthetic account evidence unavailable", type: "server_error", code: "account_unavailable"}}),
      revoke: async () => { cleanup.push(id); if (failedCleanup) throw new Error("Synthetic cleanup unavailable"); },
      purge: async () => { purged.push(id); return {cleared:true}; }
    })
  } as unknown as Env["TOKEN_AUTHORITY"]}});
  for (const id of ["admin", "member"]) db.sqlite.prepare(`INSERT INTO users
    (id,email,canonical_email,account_kind,login_capable,role,status,created_at,updated_at)
    VALUES (?,?,?,'human',1,?,'active',?,?)`).run(id, `${id}@example.com`, `${id}@example.com`, id === "admin" ? "admin" : "user", NOW.toISOString(), NOW.toISOString());
  db.sqlite.exec("UPDATE organization_surface_credit_defaults SET monthly_allowance=100");
  for (const id of ["old", "new"]) db.sqlite.prepare(`INSERT INTO credentials
    (id,capability_source,label,status,refresh_available,created_at,updated_at)
    VALUES (?,'grok',?,'active',1,?,?)`).run(id, `Synthetic ${id}`, NOW.toISOString(), NOW.toISOString());
  db.sqlite.exec("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('member','old','t'), ('member','new','t')");
  for (const surface of ["grok", "xai"]) db.sqlite.prepare(`INSERT INTO organization_surface_credential_defaults
    (surface_grant,credential_id,created_at,updated_at) VALUES (?,'old',?,?)`).run(`surface:${surface}`, NOW.toISOString(), NOW.toISOString());
  for (const id of ["move", "keep"]) {
    db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,scopes,name,family_id,created_at,expires_at)
      VALUES (?,'member',?,'invalid-display-only-hash','active','["surface:grok","surface:xai"]',?,?,?,'2099-01-01T00:00:00.000Z')`).run(id, `display_${id}`, id, `family-${id}`, NOW.toISOString());
    for (const surface of ["grok", "xai"]) db.sqlite.prepare(`INSERT INTO api_key_surface_credentials
      (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES (?,?,'old',?,?)`).run(id, `surface:${surface}`, NOW.toISOString(), NOW.toISOString());
  }
  const session = await createConsoleSession(runtime.env, {id: "admin", email: "admin@example.com", sessionEpoch: 0}, NOW);
  const deps = {...runtime.deps, now: () => NOW, fetch: async () => { throw new Error("Unexpected provider call"); }};
  const request = (path: string, fields?: [string, string][]) => handleRequest(new Request(`${ORIGIN}${path}`, {
    method: fields ? "POST" : "GET",
    headers: {Cookie: `__Host-agency-console=${session}`, Accept: "text/html", ...(fields ? {Origin: ORIGIN} : {})},
    body: fields ? new URLSearchParams(fields) : undefined
  }), runtime.env, runtime.ctx, deps);
  const api = (method: string, path: string, body?: unknown) => handleRequest(new Request(`https://api.trustedtunnel.app${path}`, {
    method,
    headers: {Authorization: "Bearer admin-secret", ...(body === undefined ? {} : {"Content-Type": "application/json"})},
    body: body === undefined ? undefined : JSON.stringify(body)
  }), runtime.env, runtime.ctx, deps);
  const bindings = () => db.sqlite.prepare("SELECT api_key_id,surface_grant,credential_id FROM api_key_surface_credentials ORDER BY api_key_id,surface_grant").all();
  const defaults = () => db.sqlite.prepare("SELECT surface_grant,credential_id FROM organization_surface_credential_defaults ORDER BY surface_grant").all();
  const status = () => db.sqlite.prepare("SELECT status FROM credentials WHERE id='old'").get();
  const audits = () => db.sqlite.prepare("SELECT action,result,meta FROM operator_mutation_audit ORDER BY id").all();
  return {db, env: runtime.env, request, api, bindings, defaults, status, audits, cleanup, purged,
    failRead(value: boolean) { failedRead = value; }, failCleanup(value: boolean) { failedCleanup = value; }};
}

describe("native credential task commit boundary", () => {
  it.each(["form","api"])("leaves a ChatGPT connection addressed as a Grok one untouched by logout through the %s route", async entrance => {
    const f = await fixture();
    f.db.sqlite.exec("INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at) VALUES ('chatgpt-id','chatgpt','Synthetic ChatGPT','active','t','t')");
    const response = entrance === "form"
      ? await f.request("/admin/ui/subscriptions/chatgpt-id/logout",[["confirm","1"]])
      : await f.api("DELETE","/admin/subscriptions/chatgpt-id");
    // No Grok connection has this id. The admin API then treats it as stored material without a row.
    expect(response.status).toBe(entrance === "form" ? 404 : 200);
    if (entrance === "form") expect(await response.json()).toMatchObject({error:{code:"credential_account_not_found"}});
    expect(f.db.sqlite.prepare("SELECT id,status FROM credentials ORDER BY id").all()).toEqual([{id:"chatgpt-id",status:"active"},{id:"new",status:"active"},{id:"old",status:"active"}]);
    expect(f.cleanup).toEqual([]);
    expect(f.purged).toEqual(entrance === "form" ? [] : ["subscription:chatgpt-id"]);
  });

  it("keeps orphan cleanup on the admin API while the form task refuses an absent account", async () => {
    const f = await fixture();
    f.db.sqlite.exec("UPDATE api_key_surface_credentials SET credential_id='new'; UPDATE organization_surface_credential_defaults SET credential_id='new'; DELETE FROM credentials WHERE id='old'");
    expect((await f.request("/admin/ui/subscriptions/old/logout",[["confirm","1"]])).status).toBe(404);
    expect(f.cleanup).toEqual([]); expect(f.purged).toEqual([]); expect(f.audits()).toEqual([]);
    const response = await f.api("DELETE","/admin/subscriptions/old");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({account_id:"old",revoked:true,d1:"absent",storage_cleared:true});
    expect(f.cleanup).toEqual([]); expect(f.purged).toEqual(["subscription:old"]);
    expect(f.audits()).toHaveLength(1); expect(f.audits()[0]).toMatchObject({action:"credential.storage_purge",result:"ok",meta:JSON.stringify({kind:"grok",d1:"absent",storage_cleared:true})});
  });

  it("migrates and disconnects through the admin API", async () => {
    const f = await fixture();
    const blocked = await f.api("DELETE","/admin/subscriptions/old");
    expect(blocked.status).toBe(409);
    expect(f.status()).toEqual({status:"active"});
    expect(f.cleanup).toEqual([]);
    const migrated = await f.api("POST","/admin/subscriptions/old/migrate",{
      replacement_account_id:"new",key_ids:["move","keep"],default_surfaces:["grok","xai"]
    });
    expect(migrated.status).toBe(200);
    expect((await migrated.json()) as Record<string,unknown>).toMatchObject({migrated_bindings:4,migrated_defaults:2});
    expect(f.status()).toEqual({status:"retiring"});
    expect(f.cleanup).toEqual([]);
    const disconnected = await f.api("DELETE","/admin/subscriptions/old");
    expect(disconnected.status).toBe(200);
    expect(await disconnected.json()).toEqual({account_id:"old",revoked:true,d1:"revoked",completion:"complete",token_cleanup:"cleared"});
    expect(f.status()).toEqual({status:"revoked"});
    expect(f.cleanup).toEqual(["subscription:old"]);
    expect(f.audits().find(row => row.action === "credential.disconnect")).toMatchObject({result:"ok",meta:JSON.stringify({kind:"grok",live_bindings:0,force:false})});
    expect((await f.api("POST","/admin/subscriptions/old/disconnect")).status).toBe(404);
  });

  it.each([false,true])("reports the admin API disconnect outcome with partial cleanup=%s", async failed => {
    const f = await fixture();
    f.db.sqlite.exec("UPDATE api_key_surface_credentials SET credential_id='new'; UPDATE organization_surface_credential_defaults SET credential_id='new'");
    f.failCleanup(failed);
    const response = await f.api("DELETE","/admin/subscriptions/old");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({account_id:"old",revoked:true,d1:"revoked",completion:failed?"partial":"complete",token_cleanup:failed?"failed":"cleared",...(failed?{recovery:"retry_cleanup"}:{})});
    expect(f.status()).toEqual({status:"revoked"});
    expect(f.cleanup).toEqual(["subscription:old"]);
  });

  it("requires confirmation and changes only future issuance defaults", async () => {
    const f = await fixture();
    const before = f.bindings();
    const beforeDefaults = f.defaults();
    for (const confirmation of [[], [["confirm", "0"]]] as [string, string][][]) {
      const response = await f.request("/admin/ui/credential-defaults/grok", [["credential_account_id", "new"], ...confirmation]);
      expect(response.status).toBe(400);
      expect(f.defaults()).toEqual(beforeDefaults);
      expect(f.bindings()).toEqual(before);
      expect(f.audits()).toHaveLength(0);
    }
    const result = await f.request("/admin/ui/credential-defaults/grok", [["credential_account_id", "new"], ["confirm", "1"]]);
    expect(result.status).toBe(200);
    const document = new JSDOM(await result.text()).window.document;
    expect(document.querySelector('[data-mutation-flash="credential_default"]')?.textContent).toContain("Grok 默认连接已更新");
    expect(document.body.textContent).toContain("现有密钥保持原绑定");
    expect(f.bindings()).toEqual(before);
    expect(f.defaults()).toEqual([{surface_grant: "surface:grok", credential_id: "new"}, {surface_grant: "surface:xai", credential_id: "old"}]);
    // Create through the real issuance boundary. The returned one-time token is never inspected or recorded.
    const issued = await issueMemberKey(f.env, actor, "member", {name: "Synthetic new mapping", surfaces: ["grok"]}, NOW, "fresh");
    expect(f.db.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id=?").get(issued.id)).toEqual({credential_id: "new"});
    expect(f.bindings().filter(row => row.api_key_id !== "fresh")).toEqual(before);
    const replacement = await replaceMemberKey(f.env, actor, "member", "keep", undefined, NOW, "replacement");
    expect(f.db.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id=? ORDER BY surface_grant").all(replacement.replacement.id)).toEqual([{credential_id:"old"},{credential_id:"old"}]);
    expect(replacement.old_key_remains_active).toBe(true);
    expect(f.bindings().filter(row => ["move","keep"].includes(String(row.api_key_id)))).toEqual(before);
  });

  it("rolls back all selected Grok, xAI and default changes if the destination grant was revoked", async () => {
    const f = await fixture();
    const bindings = f.bindings();
    const defaults = f.defaults();
    f.db.sqlite.exec("UPDATE xai_connection_access SET granted=0, revision=revision+1 WHERE user_id='member' AND credential_id='new'");
    const response = await f.request("/admin/ui/subscriptions/old/migrate", [
      ["replacement_account_id", "new"], ["key_ids[]", "move"], ["key_ids[]", "keep"],
      ["default_surfaces[]", "grok"], ["default_surfaces[]", "xai"], ["confirm", "1"]
    ]);
    expect(response.status).toBe(403);
    expect(new JSDOM(await response.text()).window.document.querySelector('[data-error-code="xai_access_denied"]')).not.toBeNull();
    expect(f.bindings()).toEqual(bindings);
    expect(f.defaults()).toEqual(defaults);
    expect(f.status()).toEqual({status: "active"});
    expect(f.audits()).toEqual([]);
  });

  it("gates administrator setup on eligibility of the selected key's current connection", async () => {
    const f = await fixture();
    f.db.sqlite.exec("UPDATE organization_surface_credit_defaults SET monthly_allowance=50");
    const open = async () => new JSDOM(await (await f.request('/admin?view=setup&person=member&key=move')).text()).window.document;
    const active = await open();
    const replace = active.querySelector<HTMLFormElement>('form[data-action="create-setup-package"]');
    expect(replace?.getAttribute('action')).toBe('/admin/ui/keys/move/replace');
    f.db.sqlite.exec("UPDATE xai_connection_access SET granted=0, revision=revision+1 WHERE user_id='member' AND credential_id='old'");
    const blocked = await open();
    expect(blocked.querySelector('form[data-action="create-setup-package"]')).toBeNull();
    expect(blocked.querySelector('[data-issuance-blocker="permission"] a')?.getAttribute('href')).toBe('/admin?view=access&person=member#xai-access');
    expect(blocked.querySelector('form[data-local-config-sync]')).not.toBeNull();
    const stale = await f.request(replace!.getAttribute('action')!,[['confirm','1'],['key_return','/admin?view=setup&person=member&key=move']]);
    expect(stale.status).toBe(403);
    expect(f.db.sqlite.prepare("SELECT count(*) AS n FROM api_keys WHERE user_id='member'").get()).toEqual({n:2});
  });

  it("migrates explicit selections, then reports partial disconnect and explicit cleanup without restoring metadata", async () => {
    const f = await fixture();
    const before = f.bindings();
    const migrate = [["replacement_account_id", "new"], ["key_ids[]", "move"], ["default_surfaces[]", "grok"]] as [string, string][];
    expect((await f.request("/admin/ui/subscriptions/old/migrate", migrate)).status).toBe(400);
    expect(f.bindings()).toEqual(before); expect(f.status()).toEqual({status: "active"}); expect(f.audits()).toHaveLength(0);
    const migrated = await f.request("/admin/ui/subscriptions/old/migrate", [...migrate, ["confirm", "1"]]);
    expect(migrated.status).toBe(200);
    const document = new JSDOM(await migrated.text()).window.document;
    expect(document.querySelector('[data-mutation-flash="credential_migrated"]')?.textContent).toContain("2 项密钥绑定、1 项默认连接已迁移");
    expect(f.status()).toEqual({status: "retiring"}); expect(f.cleanup).toEqual([]);
    expect(f.bindings().filter(row => row.api_key_id === "keep")).toEqual(before.filter(row => row.api_key_id === "keep"));
    expect(f.bindings().filter(row => row.api_key_id === "move").every(row => row.credential_id === "new")).toBe(true);
    expect(f.defaults()).toEqual([{surface_grant: "surface:grok", credential_id: "new"}, {surface_grant: "surface:xai", credential_id: "old"}]);
    expect((await f.request("/admin/ui/subscriptions/old/logout", [["confirm", "1"]])).status).toBe(409);
    expect(f.status()).toEqual({status: "retiring"}); expect(f.cleanup).toEqual([]);
    expect((await f.request("/admin/ui/subscriptions/old/migrate", [["replacement_account_id", "new"], ["key_ids[]", "keep"], ["default_surfaces[]", "xai"], ["confirm", "1"]])).status).toBe(200);
    const moved = f.bindings(); const defaults = f.defaults();
    f.failCleanup(true);
    expect((await f.request("/admin/ui/subscriptions/old/logout", [])).status).toBe(400);
    expect(f.status()).toEqual({status: "retiring"}); expect(f.cleanup).toEqual([]);
    const disconnected = await f.request("/admin/ui/subscriptions/old/logout", [["confirm", "1"]]);
    expect(disconnected.status).toBe(200);
    const partial = new JSDOM(await disconnected.text()).window.document;
    expect(partial.querySelector('[data-mutation-flash="credential_disconnected"][data-token-cleanup="failed"]')).not.toBeNull();
    expect(partial.querySelector('[data-action="credential-cleanup"]')?.getAttribute("action")).toBe("/admin/ui/subscriptions/old/cleanup");
    expect(f.status()).toEqual({status: "revoked"}); expect(f.cleanup).toEqual(["subscription:old"]);
    const beforeCleanup = f.audits();
    expect(beforeCleanup).toEqual(expect.arrayContaining([
      expect.objectContaining({ action:"credential.retire",result:"ok" }),
      expect.objectContaining({ action:"credential.disconnect",result:"ok" }),
      expect.objectContaining({ action:"credential.cleanup",result:"error" })
    ]));
    expect((await f.request("/admin/ui/subscriptions/old/cleanup", [])).status).toBe(400);
    expect(f.audits()).toEqual(beforeCleanup); expect(f.cleanup).toHaveLength(1);
    f.failCleanup(false);
    const completed = await f.request("/admin/ui/subscriptions/old/cleanup", [["confirm", "1"]]);
    expect(completed.status).toBe(200);
    expect(new JSDOM(await completed.text()).window.document.querySelector('[data-mutation-flash="credential_cleanup"][data-token-cleanup="cleared"]')).not.toBeNull();
    expect(f.status()).toEqual({status: "revoked"}); expect(f.bindings()).toEqual(moved); expect(f.defaults()).toEqual(defaults);
    expect(f.audits().filter(row => row.action === "credential.cleanup_retry")).toHaveLength(1);
    const audit = new JSDOM(await (await f.request("/admin?view=control-audit")).text()).window.document;
    const recorded = new Map([...audit.querySelectorAll(".control-record")].map(row => [
      row.querySelector(".control-record-object>strong")?.textContent, row.querySelector(".control-record-result")?.textContent
    ]));
    expect(recorded.get("开始退役")).toBe("操作成功");
    expect(recorded.get("断开上游连接")).toBe("操作成功");
    expect(recorded.get("清理旧凭据")).toBe("清理待处理");
    expect(recorded.get("重试清理旧凭据")).toBe("已清理");
  });

  it("preserves the confirmed default result when the later dashboard read fails and recovers with GET", async () => {
    const f = await fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => log.mockRestore());
    f.failRead(true);
    const result = await f.request("/admin/ui/credential-defaults/grok", [["credential_account_id", "new"], ["confirm", "1"]]);
    expect(result.status).toBe(503);
    const document = new JSDOM(await result.text()).window.document;
    expect(document.querySelector('[data-mutation-flash="credential_default"]')?.textContent).toContain("默认连接已更新");
    expect(document.body.textContent).toContain("控制台暂时打不开");
    const read = document.querySelector<HTMLAnchorElement>('[data-mutation-flash="credential_default"] a')!;
    expect(read.getAttribute("href")).toMatch(/^\/admin\?view=credentials/);
    expect(document.querySelector('form[method="post"]')).toBeNull();
    expect(f.defaults().find(row => row.surface_grant === "surface:grok")?.credential_id).toBe("new");
    const committed = f.audits();
    expect(committed.filter(row => row.action === "credential_default.set")).toHaveLength(1);
    f.failRead(false);
    expect((await f.request(read.getAttribute("href")!)).status).toBe(200);
    expect(f.audits()).toEqual(committed);
  });

  it("runs the Codex UI migration, disconnect and cleanup boundary without changing Grok selections", async () => {
    const f = await fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => log.mockRestore());
    const grokBindings = f.bindings(); const grokDefaults = f.defaults();
    for (const id of ["codex-old", "codex-new"]) f.db.sqlite.prepare(`INSERT INTO credentials
      (id,kind,label,status,expires_at,created_at,updated_at,capability_source) VALUES (?,'shared',?,'active','2026-09-01T00:00:00.000Z',?,?,'chatgpt')`).run(id,id,NOW.toISOString(),NOW.toISOString());
    f.db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,scopes,created_at,expires_at)
      VALUES ('codex-key','member','display_codex','invalid-display-only-hash','active','["surface:codex"]',?,'2099-01-01T00:00:00.000Z')`).run(NOW.toISOString());
    f.db.sqlite.prepare(`INSERT INTO api_key_surface_credentials
      (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('codex-key','surface:codex','codex-old',?,?)`).run(NOW.toISOString(),NOW.toISOString());
    f.db.sqlite.prepare(`INSERT INTO organization_surface_credential_defaults
      (surface_grant,credential_id,created_at,updated_at) VALUES ('surface:codex','codex-old',?,?)`).run(NOW.toISOString(),NOW.toISOString());
    const fields: [string,string][] = [["replacement_account_id","codex-new"],["key_ids[]","codex-key"],["default_surfaces[]","codex"]];
    expect((await f.request("/admin/ui/codex-auths/codex-old/migrate",fields)).status).toBe(400);
    expect(f.audits()).toHaveLength(0);
    const migrated = await f.request("/admin/ui/codex-auths/codex-old/migrate",[...fields,["confirm","1"]]);
    expect(migrated.status).toBe(200);
    expect(new JSDOM(await migrated.text()).window.document.querySelector('[data-mutation-flash="credential_migrated"]')?.textContent).toContain("1 项密钥绑定、1 项默认连接已迁移");
    expect(f.db.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id='codex-key'").get()).toEqual({credential_id:"codex-new"});
    expect(f.db.sqlite.prepare("SELECT credential_id FROM organization_surface_credential_defaults WHERE surface_grant='surface:codex'").get()).toEqual({credential_id:"codex-new"});
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='codex-old'").get()).toEqual({status:"retiring"});
    expect(f.cleanup).toEqual([]);
    f.failCleanup(true);
    const disconnected = await f.request("/admin/ui/codex-auths/codex-old/logout",[["confirm","1"]]);
    expect(disconnected.status).toBe(200);
    expect(new JSDOM(await disconnected.text()).window.document.querySelector('[data-mutation-flash="credential_disconnected"][data-token-cleanup="failed"]')).not.toBeNull();
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='codex-old'").get()).toEqual({status:"revoked"});
    expect(f.cleanup).toEqual(["codex-old"]);
    f.failCleanup(false);
    const cleaned = await f.request("/admin/ui/codex-auths/codex-old/cleanup",[["confirm","1"]]);
    expect(cleaned.status).toBe(200);
    expect(new JSDOM(await cleaned.text()).window.document.querySelector('[data-mutation-flash="credential_cleanup"][data-token-cleanup="cleared"]')).not.toBeNull();
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='codex-old'").get()).toEqual({status:"revoked"});
    expect(f.bindings().filter(row=>row.api_key_id!=="codex-key")).toEqual(grokBindings);
    expect(f.defaults().filter(row=>row.surface_grant!=="surface:codex")).toEqual(grokDefaults);
  });
});

/** Real TokenAuthority objects over one in-memory storage per Durable Object name. */
async function purgeFixture() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const storages = new Map<string, MemoryStorage>();
  const objects = new Map<string, TokenAuthority>();
  const runtime = makeFixture({env: {DB: db.binding, TOKEN_AUTHORITY: {
    idFromName: (name: string) => name,
    get: (name: string) => {
      let object = objects.get(name);
      if (!object) {
        const storage = new MemoryStorage();
        storages.set(name, storage);
        object = new TokenAuthority({storage, waitUntil: () => undefined} as unknown as DurableObjectState, runtime.env);
        objects.set(name, object);
      }
      return object;
    }
  } as unknown as Env["TOKEN_AUTHORITY"]}});
  const deps = {...runtime.deps, now: () => NOW, fetch: async () => { throw new Error("Unexpected provider call"); }};
  const api = (method: string, path: string) => handleRequest(new Request(`https://api.trustedtunnel.app${path}`, {
    method, headers: {Authorization: "Bearer admin-secret"}
  }), runtime.env, runtime.ctx, deps);
  /** A connected row with a stored record, as a live connection of this kind has. */
  const connect = async (kind: CredentialKind, id: string) => {
    db.sqlite.prepare(`INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at)
      VALUES (?,?,?,'active',?,?)`).run(id, kind === "codex" ? "chatgpt" : "grok", "Synthetic", NOW.toISOString(), NOW.toISOString());
    const authority = tokenAuthority(runtime.env, kind, id);
    const material = {access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_at: "2099-01-01T00:00:00.000Z", status: "active" as const};
    const saved = kind === "codex"
      ? await authority.save({auth_id: id, ...material})
      : await authority.save({account_id: id, capability_source: "grok", ...material});
    expect(saved).toEqual({ok: true, value: null});
  };
  const stored = (name: string) => storages.get(name)?.snapshot() ?? {};
  const audits = () => db.sqlite.prepare("SELECT action,target_id,result,meta FROM operator_mutation_audit ORDER BY id").all();
  const row = (id: string) => db.sqlite.prepare("SELECT id,capability_source,status FROM credentials WHERE id=?").get(id);
  return {db, api, connect, stored, audits, row};
}

class MemoryStorage {
  private readonly values = new Map<string, unknown>();
  alarmAt?: number;
  async get<T>(key: string): Promise<T | undefined> { return this.values.get(key) as T | undefined; }
  async put(key: string, value: unknown): Promise<void> { this.values.set(key, value); }
  async delete(key: string): Promise<boolean> { return this.values.delete(key); }
  async setAlarm(at: number): Promise<void> { this.alarmAt = at; }
  async deleteAlarm(): Promise<void> { this.alarmAt = undefined; }
  async transaction<T>(closure: (txn: MemoryStorage) => Promise<T>): Promise<T> { return closure(this); }
  snapshot(): Record<string, unknown> {
    return {...Object.fromEntries(structuredClone([...this.values])), ...(this.alarmAt === undefined ? {} : {alarm: "set"})};
  }
}

const PURGE_ROUTES = [
  {kind: "codex" as const, other: "grok" as const, path: "/admin/codex-auths", objectName: (id: string) => id},
  {kind: "grok" as const, other: "codex" as const, path: "/admin/subscriptions", objectName: (id: string) => `subscription:${id}`}
];

describe("token storage left by a deleted connection row", () => {
  it.each(PURGE_ROUTES)("clears every stored $kind value through DELETE $path and records one audit row", async ({kind, path, objectName}) => {
    const f = await purgeFixture();
    await f.connect(kind, "orphan");
    f.db.sqlite.exec("DELETE FROM credentials WHERE id='orphan'");
    expect(Object.keys(f.stored(objectName("orphan"))).sort()).toEqual(["alarm", "lifecycle_generation", kind === "codex" ? "token" : "subscription_credential"]);

    const response = await f.api("DELETE", `${path}/orphan`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({account_id: "orphan", revoked: true, d1: "absent", storage_cleared: true});
    expect(f.stored(objectName("orphan"))).toEqual({});
    expect(f.audits()).toEqual([{action: "credential.storage_purge", target_id: "orphan", result: "ok",
      meta: JSON.stringify({kind, d1: "absent", storage_cleared: true})}]);

    const again = await f.api("DELETE", `${path}/orphan`);
    expect(await again.json()).toEqual({account_id: "orphan", revoked: true, d1: "absent", storage_cleared: false});
    expect(f.stored(objectName("orphan"))).toEqual({});
  });

  it.each(PURGE_ROUTES)("leaves a connected connection of the other provider unchanged when DELETE $path names its id", async ({kind, other, path}) => {
    const f = await purgeFixture();
    await f.connect(other, "live");
    const otherObject = PURGE_ROUTES.find(route => route.kind === other)!.objectName("live");
    const before = f.stored(otherObject);
    const rowBefore = f.row("live");

    const response = await f.api("DELETE", `${path}/live`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({account_id: "live", revoked: true, d1: "absent", storage_cleared: false});
    expect(f.stored(otherObject)).toEqual(before);
    expect(f.row("live")).toEqual(rowBefore);
    expect(f.audits()).toEqual([{action: "credential.storage_purge", target_id: "live", result: "ok",
      meta: JSON.stringify({kind, d1: "absent", storage_cleared: false})}]);
  });
});
