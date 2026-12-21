import { describe, expect, it, onTestFinished, vi } from "vitest";
import { issueMemberKey, replaceMemberKey } from "../../src/auth/api-keys";
import type { Actor } from "../../src/auth/actor";
import { listApiKeySurfaceCredentials, replaceApiKeySurfaceCredential } from "../../src/auth/bindings";
import { commitCredentialAdmission } from "../../src/auth/credential-admission";
import { commitCredentialDefault, disconnectCredential, migrateCredentialBindings, previewCredentialRetirement, retryCredentialCleanup } from "../../src/auth/credential-defaults";
import { consumeSurfaceCredits } from "../../src/auth/credits";
import { CODEX_OAUTH } from "../../src/auth/oauth";
import { seedCredential, seedPersonalConnection, seedUser, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const CODEX = "surface:codex";
const NOW = new Date("2026-10-25T00:00:00Z");
const member = (id: string): Actor => ({ actorKind: "console", userId: id, email: id + "@example.test", role: id === "admin" ? "admin" : "user", sessionEpoch: 0, requestId: null });
const operator: Actor = {actorKind:"admin_secret", userId:null, email:null, role:null, requestId:null};

function fixture(onBatch?: () => void) {
  const db = createTestD1({ onBatch });
  onTestFinished(() => db.close());
  const sql = db.sqlite;
  const env = { DB: db.binding, API_KEY_HASH_PEPPER:"synthetic-pepper", CONSOLE_EMAIL_DOMAIN:"example.test",
    ADMIN_DASHBOARD_HOST:"admin.example.test" } as unknown as Env;
  for (const name of ["a","b","admin"]) {
    seedUser(sql,{id:name,email:name+"@example.test",role:name==="admin"?"admin":"user",at:"t"});
    seedCredential(sql,{id:"plan_"+name,kind:"personal",label:"ChatGPT",at:"t"});
    seedPersonalConnection(sql,{credential_id:"plan_"+name,owner_user_id:name,client_id:CODEX_OAUTH.clientId,subject:"sub_"+name,upstream_account_id:"account_"+name,vault_id:"vault_"+name});
  }
  setAllowance(sql,10);seedCredential(sql,{id:"shared",label:"ChatGPT",at:"t"});
  const issue = (actor:Actor,owner:string,id:string, surfaces = ["codex"]) =>
    issueMemberKey(env, actor, owner, { name:"laptop", surfaces, personal_codex_id:id }, NOW);
  const replace = (actor:Actor,owner:string,keyId:string) => replaceMemberKey(env, actor, owner, keyId, null, NOW);
  let attempts = 0;
  const admit = (user:string, key:string, credential:string, generation:number | undefined, credit_charge:number) =>
    consumeSurfaceCredits(env, {user_id:user, key_id:key, credential_id:credential, surface_grant:CODEX,
      personal_credential_generation:generation, plan_id:"codex.responses", credit_charge, attempt_id:`attempt-${++attempts}`}, NOW);
  return {env, sql, issue, replace, admit};
}

describe("explicit owner-bound personal ChatGPT keys", () => {
  it("keeps two members' exact selections, permits the admin's own plan, and copies a personal binding without a shared default", async () => {
    const f=fixture();
    const a=await f.issue(member("a"),"a","plan_a"), b=await f.issue(member("b"),"b","plan_b");
    const c=await f.issue(member("admin"),"admin","plan_admin");
    const {replacement}=await f.replace(member("a"),"a",a.id);
    const bound=(id:string)=>f.sql.prepare("SELECT k.user_id,b.credential_id FROM api_keys k JOIN api_key_surface_credentials b ON k.id=b.api_key_id WHERE k.id=?").get(id);
    expect(bound(a.id)).toEqual({user_id:"a",credential_id:"plan_a"});
    expect(bound(b.id)).toEqual({user_id:"b",credential_id:"plan_b"});
    expect(bound(c.id)).toEqual({user_id:"admin",credential_id:"plan_admin"});
    expect(bound(replacement.id)).toEqual(bound(a.id));
    await f.admit("a",replacement.id,"plan_a",1,0);
    await f.admit("a",replacement.id,"plan_a",1,1);
    expect(f.sql.prepare("SELECT user_id,key_id,credit_charge FROM credit_admissions").all())
      .toEqual([{user_id:"a",key_id:replacement.id,credit_charge:1}]);
  });

  it("does not mint, rebind, default, inspect or retire another member's connection using admin authority or delegation", async () => {
    const f=fixture();
    const own=await f.issue(member("a"),"a","plan_a");
    for (const [actor, owner, plan] of [
      [member("a"),"a","plan_b"],[member("admin"),"admin","plan_a"],[member("admin"),"a","plan_a"],
      [{...member("a"),delegatedServiceId:"service"},"a","plan_a"],[operator,"a","plan_a"],
      [member("a"),"a","absent"]
    ] as const) await expect(f.issue(actor,owner,plan)).rejects.toMatchObject({code:"personal_codex_unavailable"});
    await expect(f.issue(member("a"),"a","plan_a",["grok"])).rejects.toMatchObject({status:400});
    for (const actor of [member("admin"),operator,{...member("a"),delegatedServiceId:"service"}]) {
      await expect(f.replace(actor,"a",own.id)).rejects.toMatchObject({code:"replacement_bindings_unavailable"});
    }
    const read=()=>listApiKeySurfaceCredentials(f.env,own.id);
    expect(await read()).toEqual([]);
    const selection={api_key_id:own.id,surface_grant:CODEX,credential_id:"shared"} as const;
    await expect(replaceApiKeySurfaceCredential(f.env,selection,operator,NOW)).rejects.toMatchObject({code:"credential_binding_changed"});
    await expect(commitCredentialDefault(f.env,operator,{surface_grant:CODEX,credential_id:"plan_a"},NOW)).rejects.toMatchObject({code:"credential_default_unavailable"});
    await expect(previewCredentialRetirement(f.env,"chatgpt","plan_a")).rejects.toMatchObject({status:404});
    const cleanup=vi.fn(async()=>{});
    await expect(disconnectCredential(f.env,operator,{capability_source:"chatgpt",credential_id:"plan_a",force:true},cleanup,NOW)).rejects.toMatchObject({status:404});
    await expect(retryCredentialCleanup(f.env,operator,{capability_source:"chatgpt",credential_id:"plan_a"},cleanup,NOW)).rejects.toMatchObject({status:404});
    await expect(migrateCredentialBindings(f.env,operator,{capability_source:"chatgpt",credential_id:"plan_a",replacement_credential_id:"shared",key_ids:[own.id],default_surfaces:[]},NOW)).rejects.toMatchObject({status:404});
    for (const state of ["paused","enabled"] as const) {
      await expect(commitCredentialAdmission(f.env,operator,"plan_a",state,NOW)).rejects.toMatchObject({status:404});
    }
    expect(f.sql.prepare("SELECT admission_state FROM credentials WHERE id='plan_a'").get()).toEqual({admission_state:"enabled"});
    // The same command does pause a shared connection, so the refusal above is about ownership, not the command.
    await expect(commitCredentialAdmission(f.env,operator,"shared","paused",NOW)).resolves.toMatchObject({id:"shared",admission_state:"paused"});
    await commitCredentialAdmission(f.env,operator,"shared","enabled",NOW);
    expect(cleanup).not.toHaveBeenCalled();
    expect(f.sql.prepare("SELECT id, user_id FROM api_keys").all()).toEqual([{id:own.id,user_id:"a"}]);
    expect(f.sql.prepare("SELECT api_key_id,credential_id FROM api_key_surface_credentials").all()).toEqual([{api_key_id:own.id,credential_id:"plan_a"}]);
    expect(f.sql.prepare("SELECT action FROM operator_mutation_audit").all()).toEqual([{action:"key.create"},
      {action:"credential.chatgpt_pause"},{action:"credential.chatgpt_resume"}]);
  });

  it("keeps a personal connection out of the organization default through both commands that write it", async () => {
    // commitCredentialDefault and migrateCredentialBindings are the only writers of
    // organization_surface_credential_defaults; since 0007 no trigger repeats this rule.
    const f=fixture();
    const defaultOf=()=>f.sql.prepare("SELECT surface_grant,credential_id FROM organization_surface_credential_defaults").all();
    await commitCredentialDefault(f.env,operator,{surface_grant:CODEX,credential_id:"shared"},NOW);
    expect(defaultOf()).toEqual([{surface_grant:CODEX,credential_id:"shared"}]);
    for (const actor of [operator, member("admin")]) {
      await expect(commitCredentialDefault(f.env,actor,{surface_grant:CODEX,credential_id:"plan_admin"},NOW)).rejects.toMatchObject({code:"credential_default_unavailable"});
      await expect(migrateCredentialBindings(f.env,actor,{capability_source:"chatgpt",credential_id:"shared",replacement_credential_id:"plan_admin",
        key_ids:[],default_surfaces:[CODEX]},NOW)).rejects.toMatchObject({status:404});
    }
    expect(defaultOf()).toEqual([{surface_grant:CODEX,credential_id:"shared"}]);
    expect(f.sql.prepare("SELECT status FROM credentials WHERE id='shared'").get()).toEqual({status:"active"});
  });

  it("rechecks admission generation, current login and binding for both free and charged requests",async()=>{
    const f=fixture();
    const a=await f.issue(member("a"),"a","plan_a");
    for (const charge of [0,1]) {
      await expect(f.admit("b",a.id,"plan_a",1,charge)).rejects.toMatchObject({status:403});
      await expect(f.admit("a",a.id,"plan_b",1,charge)).rejects.toMatchObject({status:403});
      await expect(f.admit("a",a.id,"plan_a",undefined,charge)).rejects.toMatchObject({status:403});
    }
    f.sql.exec("UPDATE users SET email='new@example.test',console_session_epoch=1 WHERE id='a'");
    for (const charge of [0,1]) await expect(f.admit("a",a.id,"plan_a",1,charge)).rejects.toMatchObject({status:403});
    f.sql.exec("UPDATE personal_codex_connections SET session_epoch=1,credential_generation=2 WHERE credential_id='plan_a'");
    for (const charge of [0,1]) await expect(f.admit("a",a.id,"plan_a",1,charge)).rejects.toMatchObject({status:403});
    f.sql.exec("UPDATE personal_codex_connections SET client_id='different-client' WHERE credential_id='plan_a'");
    await expect(issueMemberKey(f.env, {...member("a"),email:"new@example.test",sessionEpoch:1}, "a",
      { name:"laptop",surfaces:["codex"],personal_codex_id:"plan_a" }, NOW)).rejects.toMatchObject({code:"personal_codex_unavailable"});
    f.sql.prepare("UPDATE personal_codex_connections SET client_id=? WHERE credential_id='plan_a'").run(CODEX_OAUTH.clientId);
    expect(f.sql.prepare("SELECT count(*) AS n FROM credit_admissions").get()).toEqual({n:0});
    await f.admit("a",a.id,"plan_a",2,1);
    expect(f.sql.prepare("SELECT consumed_credits FROM user_surface_credit_usage WHERE user_id='a'").get()).toEqual({consumed_credits:1});
  });

  it.each(["issue","replace"] as const)("does not commit a partial key or success audit when a disconnect wins the %s race",async operation=>{
    let armed=false;
    const f=fixture(()=>{
      if(!armed)return;
      armed=false;
      f.sql.exec("UPDATE personal_codex_connections SET vault_id=NULL,credential_generation=2 WHERE credential_id='plan_a'");
    });
    const previous=operation==="replace" ? await f.issue(member("a"),"a","plan_a") : null;
    armed=true;
    const pending=previous ? f.replace(member("a"),"a",previous.id) : f.issue(member("a"),"a","plan_a");
    await expect(pending).rejects.toMatchObject({code:previous ? "replacement_bindings_unavailable" : "personal_codex_unavailable"});
    expect(armed).toBe(false);
    expect(f.sql.prepare("SELECT id FROM api_keys").all()).toEqual(previous?[{id:previous.id}]:[]);
    expect(f.sql.prepare("SELECT api_key_id FROM api_key_surface_credentials").all()).toEqual(previous?[{api_key_id:previous.id}]:[]);
    expect(f.sql.prepare("SELECT action FROM operator_mutation_audit").all()).toEqual(previous?[{action:"key.create"}]:[]);
  });
});
