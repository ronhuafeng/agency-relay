import { expect, it } from "vitest";
import { renameMemberKey, replaceMemberKey, revokeKey, resolveKeyExpiry } from "../../src/auth/api-keys";
import type { Actor } from "../../src/auth/actor";
import { getApiKeyById } from "../../src/auth/access-store";
import { seedCredential, seedKey, seedUser, setAllowance } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-02T00:00:00.000Z");
const actor: Actor = { actorKind: "admin_secret", userId: null, email: null, role: null, requestId: "key-race" };
function seed(db: ReturnType<typeof createTestD1>) {
  seedUser(db, { id: "owner", email: "owner@example.com", at: "t" });
  setAllowance(db, 100);
  seedCredential(db, { id: "account", label: "Synthetic", at: "t" });
  seedKey(db, { id: "source", user_id: "owner", key_prefix: "synthetic", key_hash: "synthetic-hash", name: "Before", family_id: "family:source", expires_at: "2026-12-01T00:00:00.000Z", created_at: "2026-09-01T00:00:00.000Z" });
  db.sqlite.exec(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at)
      VALUES ('source','surface:codex','account','t','t');`);
}

it("confirms a committed rename when concurrent key use advances last_used_at", async () => {
  let touch = false;
  const db = createTestD1({ onBind: sql => {
    if (touch && sql.startsWith("UPDATE api_keys SET name")) {
      touch = false;
      db.sqlite.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = 'source'").run(now.toISOString());
    }
  } });
  const env = { DB: db.binding } as Env;
  try {
    seed(db); touch = true;
    const result = await renameMemberKey(env, actor, "owner", "source", "After", now).then(() => "confirmed", error => error.code as string);
    expect(result).toBe("confirmed");
    expect(db.sqlite.prepare("SELECT name,last_used_at,key_hash,family_id FROM api_keys WHERE id = 'source'").get()).toEqual({ name: "After", last_used_at: now.toISOString(), key_hash: "synthetic-hash", family_id: "family:source" });
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE action = 'key.rename'").get()).toEqual({ count: 1 });
  } finally { db.close(); }
});

it("rejects a replacement whose source is revoked after the read and before commit", async () => {
  let revoke = false;
  const db = createTestD1({ onBind: sql => {
    if (revoke && sql.startsWith("INSERT INTO api_keys")) {
      revoke = false;
      db.sqlite.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = 'source'").run(now.toISOString());
    }
  } });
  const env = { DB: db.binding, API_KEY_HASH_PEPPER: "synthetic-pepper" } as Env;
  try {
    seed(db); revoke = true;
    const result = await replaceMemberKey(env, actor, "owner", "source", null, now).then(() => "issued", error => error.code as string);
    expect(result).toBe("key_not_active");
    expect(db.sqlite.prepare("SELECT id,status FROM api_keys").all()).toEqual([{ id: "source", status: "revoked" }]);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE action = 'key.replace.create'").get()).toEqual({ count: 0 });
  } finally { db.close(); }
});

it("does not add a success-change audit or claim a new revoke for a stale already-revoked source", async () => {
  const db = createTestD1(); const env = { DB: db.binding } as Env;
  try {
    seed(db);
    const before = (await getApiKeyById(env, "source"))!;
    await revokeKey(env, actor, before, now);
    const again = await revokeKey(env, actor, before, now);
    expect(again.already_revoked).toBe(true);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE action = 'key.revoke'").get()).toEqual({ count: 1 });
  } finally { db.close(); }
});

// Each raw input sorts after `now` as text, so storing it unconverted would count the
// source as live; only the third is live at `now`, and only it blocks the overlap.
it.each([
  ["2026-10-02T02:00:00+03:00", "2026-10-01T23:00:00.000Z"],
  ["2026-10-02T02:00:00+0300", "2026-10-01T23:00:00.000Z"],
  ["October 2, 2026 00:00:00 GMT-0100", "2026-10-02T01:00:00.000Z"]
])("stores accepted expiry %s as canonical UTC and counts it at that instant",async (input,canonical)=>{
  const db=createTestD1();const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper"} as Env;
  try{seed(db);const stored=resolveKeyExpiry(input,new Date("2026-09-01T00:00:00Z"));expect(stored).toBe(canonical);
    db.sqlite.prepare("UPDATE api_keys SET expires_at=? WHERE id='source'").run(stored);
    seedKey(db,{id:"current",user_id:"owner",key_prefix:"display",key_hash:"another-hash",family_id:"family:source",expires_at:"2026-12-01T00:00:00.000Z",at:"t",bindings:{"surface:codex":"account"}});
    const outcome=await replaceMemberKey(env,actor,"owner","source",null,now).then(result=>result,error=>error.code as string);
    if(canonical<now.toISOString()){
      expect(outcome).toMatchObject({old_key_remains_active:false,previous:{lifecycle:{state:"expired"},expires_at:canonical}});
      expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:3});
    }else{
      expect(outcome).toBe("key_family_overlap");
      expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:2});
    }
  }finally{db.close();}
});

it.each([false,true])("fences a valid member issuance across an epoch transition (drift=%s)",async drift=>{
  let invalidate=false;const db=createTestD1({onBind:sql=>{if(invalidate&&sql.startsWith("INSERT INTO api_keys")){invalidate=false;db.sqlite.exec("UPDATE users SET console_session_epoch=console_session_epoch+1 WHERE id='owner'");}}});
  const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env;
  try{seed(db);invalidate=drift;
    const member={...actor,actorKind: "console" as const,userId:"owner",email:"owner@example.com",role:"user" as const,sessionEpoch:0};
    const outcome=await replaceMemberKey(env,member,"owner","source",null,now).then(()=>"issued",error=>error.code as string);
    expect(outcome).toBe(drift?"console_identity_changed":"issued");expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:drift?1:2});
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit").get()).toEqual({count:drift?0:1});
  }finally{db.close();}
});

for (const operation of ["rename", "revoke", "replace"] as const) {
  it(`rejects ${operation} when a managing administrator loses authority before commit`,async()=>{
    let drift=false;const db=createTestD1({onBind:sql=>{
      if(drift&&(operation==="replace"?sql.startsWith("INSERT INTO api_keys"):sql.startsWith("UPDATE api_keys SET"))){drift=false;db.sqlite.exec("UPDATE users SET role='user' WHERE id='manager'");}
    }});const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env;
    try{seed(db);seedUser(db,{id:"manager",email:"manager@example.com",role:"admin",at:"t"});
      const manager:Actor={...actor,actorKind: "console",userId:"manager",email:"manager@example.com",role:"admin",sessionEpoch:0};
      const before=(await getApiKeyById(env,"source"))!;drift=true;
      const outcome=await (operation==="rename"?renameMemberKey(env,manager,"owner","source","After",now):operation==="revoke"?revokeKey(env,manager,before,now):replaceMemberKey(env,manager,"owner","source",null,now)).then(()=>"changed",error=>error.code as string);
      expect(outcome).toBe("console_identity_changed");expect(db.sqlite.prepare("SELECT id,name,status FROM api_keys").all()).toEqual([{id:"source",name:"Before",status:"active"}]);
      expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit").get()).toEqual({count:0});
    }finally{db.close();}
  });
}


it.each([
  ["family:source", "key_family_overlap"],
  ["family:phantom", "issued"]
])("decides capacity on the keys live at commit when a key in %s appears after the read",async(family,expected)=>{
  let insert=false;const db=createTestD1({onBind:sql=>{if(insert&&sql.startsWith("INSERT INTO api_keys")){insert=false;seedKey(db,{id:"phantom",user_id:"owner",key_prefix:"display-phantom",key_hash:"invalid-phantom",family_id:family,at:"t"});}}});
  const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper"} as Env;
  try{seed(db);insert=true;const outcome=await replaceMemberKey(env,actor,"owner","source",null,now).then(()=>"issued",error=>error.code as string);
    expect(insert).toBe(false);expect(outcome).toBe(expected);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:expected==="issued"?3:2});
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit").get()).toEqual({count:expected==="issued"?1:0});
  }finally{db.close();}
});
it("does not reject capacity after unrelated name and last-use changes",async()=>{
  let touch=false;const db=createTestD1({onBind:sql=>{if(touch&&sql.startsWith("INSERT INTO api_keys")){touch=false;db.sqlite.exec("UPDATE api_keys SET name='Changed name',last_used_at='changed' WHERE id='source'");}}});
  const env={DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-pepper"} as Env;
  try{seed(db);touch=true;const outcome=await replaceMemberKey(env,actor,"owner","source",null,now).then(()=>"issued",error=>error.code as string);
    expect(touch).toBe(false);expect(outcome).toBe("issued");expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:2});
  }finally{db.close();}
});
