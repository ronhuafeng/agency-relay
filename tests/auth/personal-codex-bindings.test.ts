import { describe, expect, it, onTestFinished, vi } from "vitest";
import { issueMemberKey, replaceMemberKey, type KeyActor } from "../../src/auth/api-keys";
import { listApiKeySurfaceCredentials, replaceApiKeySurfaceCredential } from "../../src/auth/bindings";
import { commitCredentialDefault, disconnectCredential, migrateCredentialBindings, previewCredentialRetirement, retryCredentialCleanup } from "../../src/auth/credential-defaults";
import { consumeSurfaceCredits } from "../../src/auth/credits";
import { CODEX_OAUTH } from "../../src/auth/oauth";
import { createTestD1 } from "../support/sqlite-d1";

const CODEX = "surface:codex";
const NOW = new Date("2026-10-25T00:00:00Z");
const member = (id: string): KeyActor => ({ kind: "access", userId: id, email: id + "@example.test", role: id === "admin" ? "admin" : "user", sessionEpoch: 0, requestId: null, subject: null });
const operator: KeyActor = {kind:"admin_secret", userId:null, email:null, subject:null, role:null, requestId:null};

function fixture(onBatch?: () => void) {
  const db = createTestD1({ onBatch });
  onTestFinished(() => db.close());
  const sql = db.sqlite;
  const env = { DB: db.binding, API_KEY_HASH_PEPPER:"synthetic-pepper", CONSOLE_EMAIL_DOMAIN:"example.test",
    ADMIN_DASHBOARD_HOST:"admin.example.test" } as unknown as Env;
  for (const name of ["a","b","admin"]) {
    sql.prepare("INSERT INTO users (id,email,canonical_email,login_capable,account_kind,role,status,created_at,updated_at) VALUES (?,?,?,1,'human',?,'active','t','t')")
      .run(name,name+"@example.test",name+"@example.test",name==="admin"?"admin":"user");
    sql.prepare("INSERT INTO credentials (id,kind,status,created_at,updated_at,capability_source,label) VALUES (?,'personal','active','t','t','chatgpt','ChatGPT')").run("plan_"+name);
    sql.prepare("INSERT INTO personal_codex_connections(credential_id,owner_user_id,session_epoch,client_id,subject,upstream_account_id,credential_generation,vault_id) VALUES (?,?,0,?,?,?,1,?)")
      .run("plan_"+name,name,CODEX_OAUTH.clientId,"sub_"+name,"account_"+name,"vault_"+name);
  }
  sql.exec("UPDATE organization_surface_credit_defaults SET monthly_allowance=10; INSERT INTO credentials(id,kind,status,created_at,updated_at,capability_source,label) VALUES ('shared','shared','active','t','t','chatgpt','ChatGPT')");
  const issue = (actor:KeyActor,owner:string,id:string, surfaces = ["codex"]) =>
    issueMemberKey(env, actor, owner, { name:"laptop", surfaces, personal_codex_id:id }, NOW);
  const replace = (actor:KeyActor,owner:string,keyId:string) => replaceMemberKey(env, actor, owner, keyId, null, NOW);
  const admit = (user:string, key:string, account:string, generation:number | undefined, credit_charge:number) =>
    consumeSurfaceCredits(env, {user_id:user, key_id:key, account_id:account, surface_grant:CODEX,
      personal_credential_generation:generation, plan_id:"codex.responses", credit_charge}, NOW);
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
    const selection={api_key_id:own.id,surface_grant:CODEX,credential_account_id:"shared"} as const;
    await expect(replaceApiKeySurfaceCredential(f.env,selection,operator,NOW)).rejects.toMatchObject({code:"credential_binding_changed"});
    await expect(commitCredentialDefault(f.env,operator,{surface_grant:CODEX,credential_account_id:"plan_a"},NOW)).rejects.toMatchObject({code:"credential_default_unavailable"});
    await expect(previewCredentialRetirement(f.env,"codex","plan_a")).rejects.toMatchObject({status:404});
    const cleanup=vi.fn(async()=>{});
    await expect(disconnectCredential(f.env,operator,{kind:"codex",account_id:"plan_a",force:true},cleanup,NOW)).rejects.toMatchObject({status:404});
    await expect(retryCredentialCleanup(f.env,operator,{kind:"codex",account_id:"plan_a"},cleanup,NOW)).rejects.toMatchObject({status:404});
    await expect(migrateCredentialBindings(f.env,operator,{kind:"codex",account_id:"plan_a",replacement_account_id:"shared",key_ids:[own.id],default_surfaces:[]},NOW)).rejects.toMatchObject({status:404});
    expect(cleanup).not.toHaveBeenCalled();
    expect(f.sql.prepare("SELECT id, user_id FROM api_keys").all()).toEqual([{id:own.id,user_id:"a"}]);
    expect(f.sql.prepare("SELECT api_key_id,credential_id FROM api_key_surface_credentials").all()).toEqual([{api_key_id:own.id,credential_id:"plan_a"}]);
    expect(f.sql.prepare("SELECT action FROM operator_mutation_audit").all()).toEqual([{action:"key.create"}]);
  });

  it("rechecks admission generation, current login and binding for both free and charged requests",async()=>{
    const f=fixture();
    const a=await f.issue(member("a"),"a","plan_a");
    for (const charge of [0,1]) {
      await expect(f.admit("b",a.id,"plan_a",1,charge)).rejects.toMatchObject({status:403});
      await expect(f.admit("a",a.id,"plan_b",1,charge)).rejects.toMatchObject({status:403});
      await expect(f.admit("a",a.id,"plan_a",undefined,charge)).rejects.toMatchObject({status:403});
    }
    f.sql.exec("UPDATE users SET email='new@example.test',canonical_email='new@example.test',console_session_epoch=1 WHERE id='a'");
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
      f.sql.exec("UPDATE personal_codex_connections SET vault_id=NULL,credential_generation=2 WHERE credential_id='plan_a'; UPDATE credentials SET status='revoked' WHERE id='plan_a'");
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
