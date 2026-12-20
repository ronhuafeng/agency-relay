import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readMemberAccess } from "../../src/console/member-access";
import { replaceMemberKey } from "../../src/auth/api-keys";
import type { Actor } from "../../src/auth/actor";
import { seedCredential, seedKey, seedUser, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-02T00:00:00.000Z");
const actor: Actor = {actorKind: "console",userId:"owner",email:"owner@example.com",role:"user",sessionEpoch:0,requestId:"replacement-binding"};
type Surface = "codex" | "grok" | "xai";
function seed(db: ReturnType<typeof createTestD1>, surfaces: readonly Surface[]) {
  seedUser(db,{id:"owner",email:"owner@example.com",at:"t"});
  setAllowance(db,100);
  seedCredential(db,{id:"codex-account",label:"Synthetic",expires_at:"2020-01-01T00:00:00Z",at:"t"});
  seedCredential(db,{id:"grok-account",capability_source:"grok",label:"Synthetic",expires_at:"2020-01-01T00:00:00Z",at:"t"});
  db.sqlite.exec(`INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('owner','grok-account','t');`);
  seedKey(db,{id:"source",user_id:"owner",key_prefix:"display-source",key_hash:"invalid-hash",name:"Work",family_id:"family:source",expires_at:"2026-12-01T00:00:00Z",at:"t",
    bindings:Object.fromEntries(surfaces.map(surface=>[`surface:${surface}`,surface==="codex"?"codex-account":"grok-account"]))});
}
function assertNoIssuance(db: ReturnType<typeof createTestD1>) {
  expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:1});
  expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE action='key.replace.create'").get()).toEqual({count:0});
  expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_key_surface_credentials WHERE api_key_id != 'source'").get()).toEqual({count:0});
}

it.each([
  {surface:"codex",status:"active",allowed:true},
  {surface:"codex",status:"reauth_required",allowed:false},
  {surface:"codex",status:"pending_credential",allowed:false},
  {surface:"codex",status:"retiring",allowed:false},
  {surface:"grok",status:"active",allowed:true},
  {surface:"grok",status:"reauth_required",allowed:false},
  {surface:"grok",status:"pending_credential",allowed:false},
  {surface:"grok",status:"retiring",allowed:false},
  {surface:"xai",status:"active",allowed:true},
  {surface:"xai",status:"reauth_required",allowed:false}
] as const)("keeps $surface $status replacement projection and service aligned, regardless of token expiry",async ({surface,status,allowed})=>{
  const db=createTestD1();const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env;
  try{
    seed(db,[surface]);db.sqlite.prepare("UPDATE credentials SET status=? WHERE capability_source=?").run(status,surface==="codex"?"chatgpt":"grok");
    const model=await readMemberAccess(env,"owner",now);
    expect(model.keys.known&&model.keys.value[0]?.replacement.allowed).toBe(allowed);
    const outcome=await replaceMemberKey(env,actor,"owner","source",null,now).then(()=>"issued",error=>error.code as string);
    expect(outcome).toBe(allowed?"issued":"replacement_bindings_unavailable");
    if(!allowed)assertNoIssuance(db);
  }finally{db.close();}
});

it.each(["all","one"] as const)("rejects a source missing %s of its requested bindings without key or audit",async kind=>{
  const db=createTestD1();const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env;
  try{
    seed(db,["codex","grok"]);db.sqlite.exec(`DELETE FROM api_key_surface_credentials ${kind==="one"?"WHERE surface_grant='surface:grok'":""}`);
    const outcome=await replaceMemberKey(env,actor,"owner","source",null,now).then(()=>"issued",error=>error.code as string);
    expect(outcome).toBe("replacement_bindings_unavailable");assertNoIssuance(db);
  }finally{db.close();}
});

it.each([
  ["Codex reauthorization", "UPDATE credentials SET status='reauth_required' WHERE capability_source='chatgpt'"],
  ["Codex incompatible kind", "UPDATE credentials SET kind='personal' WHERE capability_source='chatgpt'"],
  ["Grok pending credential", "UPDATE credentials SET status='pending_credential' WHERE capability_source='grok'"],
  ["all bindings removed", "DELETE FROM api_key_surface_credentials"],
  ["one binding removed", "DELETE FROM api_key_surface_credentials WHERE surface_grant='surface:grok'"],
  ["binding reassigned to an unusable account", `INSERT INTO credentials (id,kind,label,status,created_at,updated_at,capability_source) VALUES ('unusable','shared','Synthetic','reauth_required','t','t','chatgpt'); UPDATE api_key_surface_credentials SET credential_id='unusable' WHERE surface_grant='surface:codex'`]
])("rejects %s after precheck through a second SQLite connection",async (_name,change)=>{
  mkdirSync("tmp",{recursive:true});const directory=mkdtempSync(join(process.cwd(),"tmp/replacement-binding-"));
  const file=join(directory,"test.sqlite");let drift=false;let other:ReturnType<typeof createTestD1>|undefined;
  const db=createTestD1({file,onBind:sql=>{if(drift&&sql.startsWith("INSERT INTO api_keys")){drift=false;other!.sqlite.exec(change);}}});
  const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env;
  try{
    seed(db,["codex","grok"]);other=createTestD1({file,migrations:"none"});drift=true;
    const outcome=await replaceMemberKey(env,actor,"owner","source",null,now).then(()=>"issued",error=>error.code as string);
    expect(outcome).toBe("replacement_bindings_unavailable");expect(drift).toBe(false);assertNoIssuance(db);
    const model=await readMemberAccess(env,"owner",now);expect(model.keys.known&&model.keys.value[0]?.replacement.allowed).toBe(false);
  }finally{other?.close();db.close();rmSync(directory,{recursive:true,force:true});}
});
