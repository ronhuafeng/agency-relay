import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { issueApiKey, replaceApiKey } from "../../src/auth/api-keys";
import { readAttention } from "../../src/console/attention";
import { handleRequest } from "../../src/router";
import { TokenAuthority } from "../../src/auth/token-authority";
import { tokenAuthority } from "../../src/auth/token-authority-stub";
import type { CapabilitySource } from "../../src/auth/credential-policy";
import { makeFixture } from "../router/fixture";
import { seedCredential, seedKey, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const NOW = new Date("2026-06-24T12:00:00.000Z");
const ORIGIN = "https://admin.example.test";
const actor = {actorKind: "admin_secret" as const, userId: null, email: null, role: null, requestId: "synthetic-issuance"};

async function fixture() {
  let failedCleanup = false;
  const cleanup: string[] = [];
  const db = createTestD1();
  onTestFinished(() => db.close());
  const runtime = makeFixture({env: {DB: db.binding, TOKEN_AUTHORITY: {
    idFromName: (name: string) => name,
    get: (id: string) => ({
      // The Grok connections here are "old" and "new"; the ChatGPT ones are named codex-*.
      fresh: async () => !id.startsWith("codex")
        ? ({ok: true, value: {token: "invalid-synthetic-display-only"}})
        : ({ok: false, error: {status: 503, message: "Synthetic account evidence unavailable", type: "server_error", code: "account_unavailable"}}),
      revoke: async () => { cleanup.push(id); if (failedCleanup) throw new Error("Synthetic cleanup unavailable"); }
    })
  } as unknown as Env["TOKEN_AUTHORITY"]}});
  for (const id of ["admin", "member"]) seedUser(db, {id, email: `${id}@example.com`, role: id === "admin" ? "admin" : "user", at: NOW.toISOString()});
  setAllowance(db, 100);
  for (const id of ["old", "new"]) seedCredential(db, {id, capability_source: "grok", label: `Synthetic ${id}`, at: NOW.toISOString()});
  db.sqlite.exec("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('member','old','t'), ('member','new','t')");
  for (const surface of ["grok", "xai"]) setDefaultCredential(db, `surface:${surface}`, "old", NOW.toISOString());
  for (const id of ["move", "keep"]) {
    seedKey(db, {id, user_id: "member", key_prefix: `display_${id}`, key_hash: "invalid-display-only-hash", name: id, family_id: `family:${id}`,
      at: NOW.toISOString(), bindings: {"surface:grok": "old", "surface:xai": "old"}});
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
  const audits = () => db.sqlite.prepare("SELECT action,result,meta FROM control_changes ORDER BY rowid").all();
  return {db, env: runtime.env, request, api, bindings, defaults, status, audits, cleanup,
    failCleanup(value: boolean) { failedCleanup = value; }};
}

describe("native credential task commit boundary", () => {
  it("migrates and disconnects through the admin API", async () => {
    const f = await fixture();
    const blocked = await f.api("DELETE","/admin/credentials/old");
    expect(blocked.status).toBe(409);
    expect(f.status()).toEqual({status:"active"});
    expect(f.cleanup).toEqual([]);
    const migrated = await f.api("POST","/admin/credentials/old/migrate",{
      replacement_credential_id:"new",key_ids:["move","keep"],default_surfaces:["grok","xai"]
    });
    expect(migrated.status).toBe(200);
    expect((await migrated.json()) as Record<string,unknown>).toMatchObject({migrated_bindings:4,migrated_defaults:2});
    expect(f.status()).toEqual({status:"retiring"});
    expect(f.cleanup).toEqual([]);
    const disconnected = await f.api("DELETE","/admin/credentials/old");
    expect(disconnected.status).toBe(200);
    expect(await disconnected.json()).toEqual({credential_id:"old",revoked:true,completion:"complete",token_cleanup:"cleared"});
    expect(f.status()).toEqual({status:"revoked"});
    expect(f.cleanup).toEqual(["old"]);
    expect(f.audits().find(row => row.action === "credential.disconnect")).toMatchObject({result:"ok",meta:JSON.stringify({capability_source:"grok",live_bindings:0,force:false})});
    expect((await f.api("POST","/admin/credentials/old/disconnect")).status).toBe(404);
  });

  it.each([false,true])("reports the admin API disconnect outcome with partial cleanup=%s", async failed => {
    const f = await fixture();
    f.db.sqlite.exec("UPDATE api_key_surface_credentials SET credential_id='new'; UPDATE organization_surface_credential_defaults SET credential_id='new'");
    f.failCleanup(failed);
    const response = await f.api("DELETE","/admin/credentials/old");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({credential_id:"old",revoked:true,completion:failed?"partial":"complete",token_cleanup:failed?"failed":"cleared",...(failed?{recovery:"retry_cleanup"}:{})});
    expect(f.status()).toEqual({status:"revoked"});
    expect(f.cleanup).toEqual(["old"]);
  });

  it("requires confirmation and changes only future issuance defaults", async () => {
    const f = await fixture();
    const before = f.bindings();
    const beforeDefaults = f.defaults();
    for (const confirmation of [[], [["confirm", "0"]]] as [string, string][][]) {
      const response = await f.request("/admin/ui/credential-defaults/grok", [["credential_id", "new"], ...confirmation]);
      expect(response.status).toBe(400);
      expect(f.defaults()).toEqual(beforeDefaults);
      expect(f.bindings()).toEqual(before);
      expect(f.audits()).toHaveLength(0);
    }
    const result = await f.request("/admin/ui/credential-defaults/grok", [["credential_id", "new"], ["confirm", "1"]]);
    expect(result.status).toBe(200);
    const document = new JSDOM(await result.text()).window.document;
    const flash = document.querySelector('[data-mutation-flash="credential_default"]');
    expect(flash?.getAttribute("data-surface-grant")).toBe("surface:grok");
    expect(flash?.getAttribute("data-brief-success")).toBe("true");
    expect(flash?.querySelector("a[data-dashboard-link]")?.getAttribute("href")).toContain("credential=grok%3Anew");
    expect(f.bindings()).toEqual(before);
    expect(f.defaults()).toEqual([{surface_grant: "surface:grok", credential_id: "new"}, {surface_grant: "surface:xai", credential_id: "old"}]);
    // Create through the real issuance boundary. The returned one-time token is never inspected or recorded.
    const issued = await issueApiKey(f.env, actor, "member", {name: "Synthetic new mapping", grants: ["surface:grok"]}, NOW, "fresh");
    expect(f.db.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id=?").get(issued.id)).toEqual({credential_id: "new"});
    expect(f.bindings().filter(row => row.api_key_id !== "fresh")).toEqual(before);
    const replacement = await replaceApiKey(f.env, actor, "member", "keep", undefined, NOW, "replacement");
    expect(f.db.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id=? ORDER BY surface_grant").all(replacement.replacement.id)).toEqual([{credential_id:"old"},{credential_id:"old"}]);
    expect(replacement.old_key_remains_active).toBe(true);
    expect(f.bindings().filter(row => ["move","keep"].includes(String(row.api_key_id)))).toEqual(before);
  });

  it("rolls back all selected Grok, xAI and default changes if the destination grant was revoked", async () => {
    const f = await fixture();
    f.db.sqlite.exec("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('admin','old','t'), ('admin','new','t')");
    seedKey(f.db, {id: "granted", user_id: "admin", at: NOW.toISOString(), bindings: {"surface:xai": "old"}});
    const bindings = f.bindings();
    const defaults = f.defaults();
    f.db.sqlite.exec("UPDATE xai_connection_access SET granted=0, revision=revision+1 WHERE user_id='member' AND credential_id='new'");
    const response = await f.request("/admin/ui/credentials/old/migrate", [
      ["replacement_credential_id", "new"], ["key_ids", "move"], ["key_ids", "keep"], ["key_ids", "granted"],
      ["default_surfaces", "grok"], ["default_surfaces", "xai"], ["confirm", "1"]
    ]);
    expect(response.status).toBe(403);
    // The refusal names the account to grant access to, not one that already has it.
    const refusal = new JSDOM(await response.text()).window.document.querySelector('[data-error-code="xai_access_denied"]')!;
    expect(refusal.textContent).toContain("member@example.com");
    expect(refusal.textContent).not.toContain("admin@example.com");
    expect(f.bindings()).toEqual(bindings);
    expect(f.defaults()).toEqual(defaults);
    expect(f.status()).toEqual({status: "active"});
    expect(f.audits()).toEqual([]);
  });

  it("names the selected key and default that no longer use the connection, and moves nothing", async () => {
    const f = await fixture();
    f.db.sqlite.exec("UPDATE api_key_surface_credentials SET credential_id='new' WHERE api_key_id='move'; UPDATE organization_surface_credential_defaults SET credential_id='new' WHERE surface_grant='surface:grok'");
    const bindings = f.bindings(), defaults = f.defaults();
    const response = await f.request("/admin/ui/credentials/old/migrate", [["replacement_credential_id", "new"], ["key_ids", "move"], ["key_ids", "keep"],
      ["default_surfaces", "grok"], ["default_surfaces", "xai"], ["confirm", "1"]]);
    expect(response.status).toBe(409);
    const refusal = new JSDOM(await response.text()).window.document.querySelector('[data-error-code="retirement_unchanged"]')!.textContent!;
    expect(["「move」", "member@example.com", "Grok"].filter(name => !refusal.includes(name))).toEqual([]);
    expect(["「keep」", "xAI"].filter(name => refusal.includes(name))).toEqual([]);
    expect([f.bindings(), f.defaults(), f.status(), f.audits()]).toEqual([bindings, defaults, {status: "active"}, []]);
  });

  it("offers a never-authorized connection its discard, and refuses the same form once it was authorized", async () => {
    const f = await fixture();
    for (const id of ["codex-unfinished", "codex-late"]) seedCredential(f.db, {id, status: "pending_credential", at: NOW.toISOString()});
    const form = async (id: string) => {
      const page = new JSDOM(await (await f.request(`/admin?view=credentials&credential=chatgpt%3A${id}`)).text()).window.document;
      const logout = page.querySelector<HTMLFormElement>('form[data-action="logout-chatgpt"]')!;
      expect(logout.querySelector("button")?.disabled).toBe(false);
      return [...logout.querySelectorAll<HTMLInputElement>("input[name]")].map(input => [input.name, input.value] as [string, string]);
    };
    const discard = await form("codex-unfinished"), stale = await form("codex-late");
    expect((await f.request("/admin/ui/credentials/codex-unfinished/logout", discard)).status).toBe(200);
    expect((await readAttention(f.env, {role: "admin"}, NOW)).items.map(item => item.id).filter(id => id.startsWith("credential:")))
      .toEqual(["credential:codex-late:authorization_incomplete"]);
    f.db.sqlite.exec("UPDATE credentials SET status='active' WHERE id='codex-late'");
    const refused = await f.request("/admin/ui/credentials/codex-late/logout", stale);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({error: {code: "credential_disconnect_rejected"}});
    expect(f.db.sqlite.prepare("SELECT id, status FROM credentials WHERE id LIKE 'codex-%' ORDER BY id").all())
      .toEqual([{id: "codex-late", status: "active"}, {id: "codex-unfinished", status: "revoked"}]);
  });

  it("accepts a connection name of at most 64 characters, because it cannot be renamed", async () => {
    const f = await fixture();
    const add = (label: string) => f.request("/admin/ui/credentials", [["capability_source", "grok"], ["label", label]]);
    const before = f.db.sqlite.prepare("SELECT count(*) AS n FROM credentials").get();
    for (const label of ["团".repeat(65), "two\u0007parts"]) {
      const response = await add(label);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({error: {code: "invalid_credential_label"}});
    }
    expect(f.db.sqlite.prepare("SELECT count(*) AS n FROM credentials").get()).toEqual(before);
    expect((await add("团".repeat(64))).status).toBe(200);
    expect(f.db.sqlite.prepare("SELECT capability_source, status FROM credentials WHERE label=?").get("团".repeat(64))).toEqual({capability_source: "grok", status: "pending_credential"});
  });

  it("gates administrator setup on eligibility of the selected key's current connection", async () => {
    const f = await fixture();
    setAllowance(f.db, 50);
    const open = async () => new JSDOM(await (await f.request('/admin?view=people&person=member&key=move&task=configure-client')).text()).window.document;
    const active = await open();
    const replace = active.querySelector<HTMLFormElement>('form[data-action="create-setup-package"]');
    expect(replace?.getAttribute('action')).toBe('/admin/ui/keys/move/replace');
    f.db.sqlite.exec("UPDATE xai_connection_access SET granted=0, revision=revision+1 WHERE user_id='member' AND credential_id='old'");
    const blocked = await open();
    expect(blocked.querySelector('form[data-action="create-setup-package"]')).toBeNull();
    expect(blocked.querySelector('[data-issuance-blocker="permission"] a')?.getAttribute('href')).toBe('/admin?view=people&person=member&section=access');
    // The key itself still works, so its files can be written from the saved plaintext.
    const held = new JSDOM(await (await f.request('/admin?view=people&person=member&key=move&task=configure-held-key')).text()).window.document;
    expect(held.querySelector('form[data-local-config-sync]')).not.toBeNull();
    const stale = await f.request(replace!.getAttribute('action')!,[['confirm','1'],['return','/admin?view=people&person=member&key=move']]);
    expect(stale.status).toBe(403);
    expect(f.db.sqlite.prepare("SELECT count(*) AS n FROM api_keys WHERE user_id='member'").get()).toEqual({n:2});
  });

  it("migrates explicit selections, then reports partial disconnect and explicit cleanup without restoring metadata", async () => {
    const f = await fixture();
    const before = f.bindings();
    const migrate = [["replacement_credential_id", "new"], ["key_ids", "move"], ["default_surfaces", "grok"]] as [string, string][];
    expect((await f.request("/admin/ui/credentials/old/migrate", migrate)).status).toBe(400);
    expect(f.bindings()).toEqual(before); expect(f.status()).toEqual({status: "active"}); expect(f.audits()).toHaveLength(0);
    const migrated = await f.request("/admin/ui/credentials/old/migrate", [...migrate, ["confirm", "1"]]);
    expect(migrated.status).toBe(200);
    const document = new JSDOM(await migrated.text()).window.document;
    const migratedFlash = document.querySelector<HTMLElement>('[data-mutation-flash="credential_migrated"]');
    expect(migratedFlash?.dataset).toMatchObject({capabilitySource: "grok", migratedBindings: "2", migratedDefaults: "1"});
    expect(f.status()).toEqual({status: "retiring"}); expect(f.cleanup).toEqual([]);
    expect(f.bindings().filter(row => row.api_key_id === "keep")).toEqual(before.filter(row => row.api_key_id === "keep"));
    expect(f.bindings().filter(row => row.api_key_id === "move").every(row => row.credential_id === "new")).toBe(true);
    expect(f.defaults()).toEqual([{surface_grant: "surface:grok", credential_id: "new"}, {surface_grant: "surface:xai", credential_id: "old"}]);
    expect((await f.request("/admin/ui/credentials/old/logout", [["confirm", "1"]])).status).toBe(409);
    expect(f.status()).toEqual({status: "retiring"}); expect(f.cleanup).toEqual([]);
    expect((await f.request("/admin/ui/credentials/old/migrate", [["replacement_credential_id", "new"], ["key_ids", "keep"], ["default_surfaces", "xai"], ["confirm", "1"]])).status).toBe(200);
    const moved = f.bindings(); const defaults = f.defaults();
    f.failCleanup(true);
    expect((await f.request("/admin/ui/credentials/old/logout", [])).status).toBe(400);
    expect(f.status()).toEqual({status: "retiring"}); expect(f.cleanup).toEqual([]);
    const disconnected = await f.request("/admin/ui/credentials/old/logout", [["confirm", "1"]]);
    expect(disconnected.status).toBe(200);
    const partial = new JSDOM(await disconnected.text()).window.document;
    expect(partial.querySelector('[data-mutation-flash="credential_disconnected"][data-token-cleanup="failed"]')).not.toBeNull();
    expect(partial.querySelector('[data-action="credential-cleanup"]')?.getAttribute("action")).toBe("/admin/ui/credentials/old/cleanup");
    expect(f.status()).toEqual({status: "revoked"}); expect(f.cleanup).toEqual(["old"]);
    const beforeCleanup = f.audits();
    expect(beforeCleanup).toEqual(expect.arrayContaining([
      expect.objectContaining({ action:"credential.retire",result:"ok" }),
      expect.objectContaining({ action:"credential.disconnect",result:"ok" }),
      expect.objectContaining({ action:"credential.cleanup",result:"error" })
    ]));
    expect((await f.request("/admin/ui/credentials/old/cleanup", [])).status).toBe(400);
    expect(f.audits()).toEqual(beforeCleanup); expect(f.cleanup).toHaveLength(1);
    f.failCleanup(false);
    const completed = await f.request("/admin/ui/credentials/old/cleanup", [["confirm", "1"]]);
    expect(completed.status).toBe(200);
    expect(new JSDOM(await completed.text()).window.document.querySelector('[data-mutation-flash="credential_cleanup"][data-token-cleanup="cleared"]')).not.toBeNull();
    expect(f.status()).toEqual({status: "revoked"}); expect(f.bindings()).toEqual(moved); expect(f.defaults()).toEqual(defaults);
    expect(f.audits().filter(row => row.action === "credential.cleanup_retry")).toHaveLength(1);
    // The connection's timeline shows the failed cleanup and the retry that cleared it.
    const timeline = new JSDOM(await (await f.request("/admin?view=timeline&subject=credential:old&window=all")).text()).window.document;
    const recorded = new Map([...timeline.querySelectorAll<HTMLElement>("[data-record-kind][data-action]")].map(row =>
      [row.dataset.action, row.dataset.tone]));
    // An entry that went through is a plain sentence; only the failed cleanup is an exception.
    expect([recorded.has("credential.retire"), recorded.get("credential.retire")]).toEqual([true, undefined]);
    expect([recorded.has("credential.disconnect"), recorded.get("credential.disconnect")]).toEqual([true, undefined]);
    expect(recorded.get("credential.cleanup")).toBe("bad");
    expect([recorded.has("credential.cleanup_retry"), recorded.get("credential.cleanup_retry")]).toEqual([true, undefined]);
  });

  it("preserves the confirmed default result when the later dashboard read fails and recovers with GET", async () => {
    const f = await fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => log.mockRestore());
    // The default commits through an INSERT … SELECT, so only the following connection catalog reads fail.
    const failure = f.db.failReads("credentials");
    const result = await f.request("/admin/ui/credential-defaults/grok", [["credential_id", "new"], ["confirm", "1"]]);
    expect(failure.fired).toBeGreaterThan(0);
    expect(result.status).toBe(503);
    const document = new JSDOM(await result.text()).window.document;
    // Nothing else on this page shows the result, so its confirmation must not expire.
    expect(document.querySelector('[data-mutation-flash="credential_default"]:not([data-brief-success])')).not.toBeNull();
    expect(document.querySelector("[data-dashboard-unavailable]")).not.toBeNull();
    const read = document.querySelector<HTMLAnchorElement>('[data-mutation-flash="credential_default"] a')!;
    expect(read.getAttribute("href")).toMatch(/^\/admin\?view=credentials/);
    expect(document.querySelector('form[method="post"]')).toBeNull();
    expect(f.defaults().find(row => row.surface_grant === "surface:grok")?.credential_id).toBe("new");
    const committed = f.audits();
    expect(committed.filter(row => row.action === "credential_default.set")).toHaveLength(1);
    failure.restore();
    expect((await f.request(read.getAttribute("href")!)).status).toBe(200);
    expect(f.audits()).toEqual(committed);
  });

  it("runs the ChatGPT UI migration, disconnect and cleanup boundary without changing Grok selections", async () => {
    const f = await fixture();
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => log.mockRestore());
    const grokBindings = f.bindings(); const grokDefaults = f.defaults();
    for (const id of ["codex-old", "codex-new"]) seedCredential(f.db, {id, expires_at: "2026-09-01T00:00:00.000Z", at: NOW.toISOString()});
    seedKey(f.db, {id: "codex-key", user_id: "member", key_prefix: "display_codex", key_hash: "invalid-display-only-hash", at: NOW.toISOString(), bindings: {"surface:codex": "codex-old"}});
    setDefaultCredential(f.db, "surface:codex", "codex-old", NOW.toISOString());
    const fields: [string,string][] = [["replacement_credential_id","codex-new"],["key_ids","codex-key"],["default_surfaces","codex"]];
    expect((await f.request("/admin/ui/credentials/codex-old/migrate",fields)).status).toBe(400);
    expect(f.audits()).toHaveLength(0);
    const migrated = await f.request("/admin/ui/credentials/codex-old/migrate",[...fields,["confirm","1"]]);
    expect(migrated.status).toBe(200);
    expect(new JSDOM(await migrated.text()).window.document.querySelector<HTMLElement>('[data-mutation-flash="credential_migrated"]')?.dataset).toMatchObject({capabilitySource: "chatgpt", migratedBindings: "1", migratedDefaults: "1"});
    expect(f.db.sqlite.prepare("SELECT credential_id FROM api_key_surface_credentials WHERE api_key_id='codex-key'").get()).toEqual({credential_id:"codex-new"});
    expect(f.db.sqlite.prepare("SELECT credential_id FROM organization_surface_credential_defaults WHERE surface_grant='surface:codex'").get()).toEqual({credential_id:"codex-new"});
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='codex-old'").get()).toEqual({status:"retiring"});
    expect(f.cleanup).toEqual([]);
    f.failCleanup(true);
    const disconnected = await f.request("/admin/ui/credentials/codex-old/logout",[["confirm","1"]]);
    expect(disconnected.status).toBe(200);
    expect(new JSDOM(await disconnected.text()).window.document.querySelector('[data-mutation-flash="credential_disconnected"][data-token-cleanup="failed"]')).not.toBeNull();
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='codex-old'").get()).toEqual({status:"revoked"});
    expect(f.cleanup).toEqual(["codex-old"]);
    f.failCleanup(false);
    const cleaned = await f.request("/admin/ui/credentials/codex-old/cleanup",[["confirm","1"]]);
    expect(cleaned.status).toBe(200);
    expect(new JSDOM(await cleaned.text()).window.document.querySelector('[data-mutation-flash="credential_cleanup"][data-token-cleanup="cleared"]')).not.toBeNull();
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='codex-old'").get()).toEqual({status:"revoked"});
    expect(f.bindings().filter(row=>row.api_key_id!=="codex-key")).toEqual(grokBindings);
    expect(f.defaults().filter(row=>row.surface_grant!=="surface:codex")).toEqual(grokDefaults);
  });
});

/** Real TokenAuthority objects over one in-memory storage per Durable Object name. */
async function storageFixture() {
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
  const connect = async (source: CapabilitySource, id: string) => {
    seedCredential(db, {id, capability_source: source, label: "Synthetic", at: NOW.toISOString()});
    const material = {access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_at: "2099-01-01T00:00:00.000Z", status: "active" as const};
    const saved = await tokenAuthority(runtime.env, id).save(source, material);
    expect(saved).toEqual({ok: true, value: null});
  };
  const stored = (name: string) => storages.get(name)?.snapshot() ?? {};
  const audits = () => db.sqlite.prepare("SELECT action,result,meta FROM control_changes ORDER BY rowid").all();
  return {db, api, connect, stored, audits};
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

// One route serves both providers; each credential keeps its token record in the object named by its id.
const STORED_TOKENS = [{source: "chatgpt" as const}, {source: "grok" as const}];

describe("disconnect of an id with no credential", () => {
  it.each(STORED_TOKENS)("refuses DELETE for an id never created and leaves a live $source connection's tokens", async ({source}) => {
    const f = await storageFixture();
    await f.connect(source, "live");
    const before = f.stored("live");

    const response = await f.api("DELETE", "/admin/credentials/never-created");

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error: {code: "credential_not_found"}});
    expect(f.stored("live")).toEqual(before);
    expect(f.stored("never-created")).toEqual({});
    expect(f.db.sqlite.prepare("SELECT status FROM credentials WHERE id='live'").get()).toEqual({status: "active"});
    expect(f.audits()).toEqual([]);
  });
});
