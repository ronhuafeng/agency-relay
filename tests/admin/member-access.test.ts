import { expect, it } from "vitest";
import { readMemberAccess } from "../../src/console/member-access";
import { seedCreditUsage, seedCredential, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-02T00:00:00.000Z");
function seed(db: ReturnType<typeof createTestD1>) {
  for (const id of ["owner","other"]) seedUser(db,{id,at:"t"});
  setAllowance(db,100);
  for (const id of ["old","new"]) seedCredential(db,{id,label:"Synthetic",at:"t"});
  setDefaultCredential(db,"surface:codex","new","t");
  seedKey(db,{id:"key",user_id:"owner",key_prefix:"display",key_hash:"hash",name:"Work",family_id:"family:key",expires_at:"2026-12-01T00:00:00.000Z",at:"t",bindings:{"surface:codex":"old"}});
  seedKey(db,{id:"foreign",user_id:"other",key_prefix:"private-other",key_hash:"hash-other",bindings:{"surface:codex":"old"},name:"Other",family_id:"family:foreign",at:"t"});
}
it("preserves the old binding when a new default is unavailable and never reads credentials", async () => {
  const sql: string[]=[]; const db=createTestD1({onPrepare: s=>sql.push(s)});
  try {seed(db);db.sqlite.exec("UPDATE credentials SET status='reauth_required' WHERE id='new'");
    const model=await readMemberAccess({DB:db.binding} as Env,"owner",now);
    expect(model.surfaces[0]).toMatchObject({id:"codex",default:"unavailable",reason:"metadata-ready",existing:{known:true,value:{live:1,metadataReady:1}}});
    expect(model.keys.known && model.keys.value[0]).toMatchObject({key:{id:"key",lifecycle:{state:"active"}},replacement:{allowed:true}});
    expect(JSON.stringify(model)).not.toContain("private-other");
    expect(sql.some(s=>/SELECT.*key_hash|access_token|refresh_token/.test(s))).toBe(false);
  } finally {db.close();}
});
it.each(["missing", "unavailable"].flatMap(condition => ["none", "expired", "revoked"].map(history=>({condition,history}))))("identifies the administrator prerequisite with $history history and a $condition default", async ({condition,history}) => {
  const db=createTestD1();
  try {
    seed(db);
    if(history === "none") db.sqlite.exec("DELETE FROM api_keys WHERE user_id='owner'");
    else if(history === "revoked") db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-10-01T00:00:00.000Z' WHERE user_id='owner'");
    else db.sqlite.exec("UPDATE api_keys SET expires_at='2026-10-01T00:00:00.000Z' WHERE user_id='owner'");
    if(condition === "missing") db.sqlite.exec("DELETE FROM organization_surface_credential_defaults WHERE surface_grant='surface:codex'");
    else db.sqlite.exec("UPDATE credentials SET status='reauth_required' WHERE id='new'");
    const model=await readMemberAccess({DB:db.binding} as Env,"owner",now);
    expect(model.surfaces[0]).toMatchObject({entitlement:"eligible",default:condition,reason:"default-unavailable",existing:{known:true,value:{live:0}}});
    expect(model.canCreate).toBe(false);
    // The owner's own subscription serves a new Codex key without any default.
    const own=await readMemberAccess({DB:db.binding} as Env,"owner",now,true);
    expect(own.surfaces[0]!.reason).toBe(history === "expired" ? "expired" : "no-key");
    expect(own.canCreate).toBe(true);
  } finally {db.close();}
});
it.each(["credits","defaults","credential","observations"])("keeps known inventory under an optional %s read failure",async failure=>{
  const db=createTestD1();
  try {seed(db);
    // Each table is read by exactly that one optional read: credits, default credentials, credential metadata, request evidence.
    const unavailable=db.failReads({credits:"user_surface_credit_policies",defaults:"organization_surface_credential_defaults",credential:"credentials",observations:"request_audit"}[failure]!);
    const model=await readMemberAccess({DB:db.binding} as Env,"owner",now);expect(unavailable.fired).toBeGreaterThan(0);
    expect(model.keys.known).toBe(true);if(!model.keys.known)throw Error("inventory unknown");expect(model.keys.value.map(k=>k.key.id)).toEqual(["key"]);
    if(failure==="credits")expect(model.surfaces.every(s=>s.entitlement==="unknown")).toBe(true);
    if(failure==="defaults")expect(model.keys.value[0]?.replacement.allowed).toBe(true);
    if(failure==="credential")expect(model.keys.value[0]?.bindings[0]?.state).toBe("unknown");
    if(failure==="observations")expect(model.keys.value[0]?.tasks.known).toBe(false);
  }finally{db.close();}
});
it("marks inventory failure unknown instead of empty while preserving quota",async()=>{
  const db=createTestD1();
  // Only the key inventory joins its owners.
  try{seed(db);const failure=db.failReads("users");const model=await readMemberAccess({DB:db.binding} as Env,"owner",now);expect(failure.fired).toBeGreaterThan(0);expect(model.keys).toEqual({known:false});expect(model.surfaces[0]?.quota.known).toBe(true);expect(model.canCreate).toBe(false);}finally{db.close();}
});
it("projects expired raw-active keys and deduplicates account metadata across replacements",async()=>{
  const reads:string[]=[];const db=createTestD1({onBind:(s,v)=>{if(s.startsWith("SELECT status, capability_source, kind, admission_state"))reads.push(String(v[0]));}});
  try{seed(db);db.sqlite.exec("UPDATE api_keys SET expires_at='2026-10-01T00:00:00.000Z' WHERE id='key'");
    seedKey(db,{id:"replacement",user_id:"owner",key_prefix:"display-new",key_hash:"hash-new",family_id:"family:key",expires_at:"2026-12-01T00:00:00.000Z",at:"u"});
    db.sqlite.exec("INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('replacement','surface:codex','old','t','t')");
    const model=await readMemberAccess({DB:db.binding} as Env,"owner",now);expect(reads.sort()).toEqual(["new","old"]);expect(model.capacity).toBe("available");expect(model.keys.known&&model.keys.value[0]).toMatchObject({key:{status:"active",lifecycle:{state:"expired"}},family:{liveSecrets:1},replacement:{allowed:true}});expect(model.surfaces[0]?.existing).toMatchObject({value:{total:2,live:1,metadataReady:1}});
  }finally{db.close();}
});

// A missing organization default is not a policy: the credit read fails closed,
// so entitlement is unknown while current-key facts stay known.
it.each(["missing-default","disabled","zero","exhausted","unlimited"])("keeps %s policy distinct from issuance and current-key facts",async mode=>{
  const db=createTestD1();try{seed(db);
    if(mode==="missing-default")db.sqlite.exec("DELETE FROM organization_surface_credit_defaults WHERE surface_grant='surface:codex'");
    if(mode==="disabled"||mode==="unlimited")setAllowance(db,mode,{user_id:"owner",surface_grant:"surface:codex",at:"t"});
    if(mode==="zero")setAllowance(db,0,{surface_grant:"surface:codex"});
    if(mode==="exhausted")seedCreditUsage(db,{user_id:"owner",surface_grant:"surface:codex",period_start:"2026-10-01",consumed_credits:100});
    const model=await readMemberAccess({DB:db.binding} as Env,"owner",now);const fact=model.surfaces[0]!;
    expect(fact.entitlement).toBe(mode==="unlimited"||mode==="exhausted"?"eligible":mode==="missing-default"?"unknown":mode);
    expect(fact.existing).toMatchObject({known:true,value:{live:1}});
    // Without a readable policy, whether a replacement may be issued is unknown, not refused.
    expect(model.keys.known&&model.keys.value[0]?.replacement).toMatchObject(mode==="missing-default"
      ?{allowed:null,reason:"unknown"}:{allowed:mode==="unlimited"||mode==="exhausted"});
    if(mode==="exhausted")expect(fact.reason).toBe("exhausted");
  }finally{db.close();}
});

it("calls a service blocked only when no live key can be served, and paused only when a pause is all that blocks them", async () => {
  const db = createTestD1();
  try {
    seed(db);
    seedKey(db, {id:"second",user_id:"owner",key_prefix:"display-second",key_hash:"hash-second",name:"CI",family_id:"family:second",at:"t",bindings:{"surface:codex":"new"}});
    // A blocked connection stops the service whatever is left of the allowance, which would not let a request through.
    seedCreditUsage(db,{user_id:"owner",surface_grant:"surface:codex",period_start:"2026-10-01",consumed_credits:100});
    const reason = async () => (await readMemberAccess({DB:db.binding} as Env, "owner", now)).surfaces[0]!.reason;
    db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='old'");
    expect(await reason()).toBe("exhausted");
    db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='new'");
    expect(await reason()).toBe("paused");
    // Resuming alone would not bring this one back.
    db.sqlite.exec("UPDATE credentials SET status='reauth_required' WHERE id='new'");
    expect(await reason()).toBe("binding-unavailable");
  } finally { db.close(); }
});

it("distinguishes an expired key blocked by other live families from overlapping versions of one key", async () => {
  const db = createTestD1();
  try {
    seed(db);
    db.sqlite.exec("UPDATE api_keys SET expires_at='2026-10-01T00:00:00.000Z' WHERE id='key'");
    seedCredential(db, {id:"grok",capability_source:"grok",label:"Synthetic",at:"t"});
    for (let i = 0; i < 5; i++) seedKey(db, {id:`group-${i}`,user_id:"owner",key_prefix:`display-${i}`,key_hash:`invalid-${i}`,bindings:{"surface:grok":"grok"},family_id:`family:group-${i}`,at:"t"});
    const read = () => readMemberAccess({DB:db.binding} as Env, "owner", now);
    const target = (model: Awaited<ReturnType<typeof read>>) => model.keys.known && model.keys.value.find(item => item.key.id === "key");
    const full = await read();
    expect(full).toMatchObject({capacity:"key_family_cap",canCreate:false});
    expect(full.surfaces.find(fact => fact.id === "codex")?.reason).toBe("capacity");
    expect(target(full)).toMatchObject({replacement:{allowed:false,reason:"capacity"},family:{liveSecrets:0}});
    db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-10-01T00:00:00.000Z' WHERE id='group-0'");
    const room = await read();
    expect(room).toMatchObject({capacity:"available",canCreate:true});
    expect(room.surfaces.find(fact => fact.id === "codex")?.reason).toBe("expired");
    expect(target(room)).toMatchObject({replacement:{allowed:true}});
    for (const id of ["sibling-one", "sibling-two"]) {
      seedKey(db, {id,user_id:"owner",key_prefix:`display-${id}`,key_hash:`invalid-${id}`,family_id:"family:key",at:"t",bindings:{"surface:codex":"old"}});
    }
    expect(target(await read())).toMatchObject({replacement:{allowed:false,reason:"family"},family:{liveSecrets:2}});
  } finally { db.close(); }
});

it("keeps incumbent xAI access, issuance on the default and dated task evidence independent", async () => {
  const db = createTestD1();
  try {
    seed(db);
    seedCredential(db, {id:"desk-a",capability_source:"grok",label:"A",at:"t"});
    seedCredential(db, {id:"desk-b",capability_source:"grok",label:"B",at:"t"});
    db.sqlite.exec("INSERT INTO xai_connection_access(user_id,credential_id,updated_at) VALUES ('owner','desk-a','t'), ('other','desk-b','t')");
    setDefaultCredential(db, "surface:xai", "desk-b", "t");
    seedKey(db, {id:"work",user_id:"owner",key_hash:"invalid-work",key_prefix:"display-work",family_id:"family:work",at:"t",bindings:{"surface:xai":"desk-a"}});
    db.sqlite.exec(`INSERT INTO request_audit(id,plan_id,user_id,key_id,status,upstream_status,created_at)
      VALUES ('historical','xai.responses','owner','work','ok',200,'2026-10-01T01:00:00Z')`);
    const read = () => readMemberAccess({DB:db.binding} as Env, "owner", now);
    const current = await read();
    expect(current.surfaces.find(fact => fact.id === "xai")).toMatchObject({reason:"metadata-ready",default:"not-granted"});
    expect(current.keys.known && current.keys.value.find(fact => fact.key.id === "work")?.replacement.allowed).toBe(true);
    db.sqlite.exec("UPDATE xai_connection_access SET granted=0, revision=revision+1 WHERE user_id='owner' AND credential_id='desk-a'");
    const revoked = await read();
    expect(revoked.surfaces.find(fact => fact.id === "xai")).toMatchObject({reason:"access-denied",entitlement:"eligible"});
    expect(revoked.keys.known && revoked.keys.value.find(fact => fact.key.id === "work")).toMatchObject({
      replacement:{allowed:false,reason:"permission"}, bindings:[{surface:"xai",state:"not-granted"}],
      tasks:{known:true,value:[{last_success_at:"2026-10-01T01:00:00Z"}]}
    });
    expect(JSON.stringify(revoked)).not.toContain("desk-a");
    expect(JSON.stringify(revoked)).not.toContain("desk-b");
  } finally { db.close(); }
});
// The organization defaults join their credentials, so a failed credentials table fails both reads.
it.each([["credentials",["credential_metadata","defaults"]],["request_audit",["task_evidence"]],["user_surface_credit_policies",["quotas"]],["organization_surface_credential_defaults",["defaults"]]] as const)("reports each read a failed %s table leaves unknown, with its error",async(table,names)=>{
  const db=createTestD1();
  try{seed(db);
    const quiet:string[]=[];await readMemberAccess({DB:db.binding} as Env,"owner",now,false,read=>quiet.push(read));expect(quiet).toEqual([]);
    const unavailable=db.failReads(table);const reported:Array<[string,unknown]>=[];
    await readMemberAccess({DB:db.binding} as Env,"owner",now,false,(read,error)=>reported.push([read,error]));
    expect(unavailable.fired).toBeGreaterThan(0);expect(reported.length).toBeGreaterThan(0);
    expect(new Set(reported.map(([read])=>read))).toEqual(new Set(names));expect(reported.every(([,error])=>error instanceof Error)).toBe(true);
  }finally{db.close();}
});

it("names a personal connection by its account for its owner alone, with part of its ID where two share an email", async () => {
  const db=createTestD1();
  try {
    seed(db);
    const account=(id:string,email:string|null)=>{
      seedCredential(db,{id,kind:"personal",label:`ChatGPT · ${id.slice(-8)}`,at:"t"});
      db.sqlite.prepare("UPDATE credentials SET upstream_email=? WHERE id=?").run(email,id);
      seedPersonalConnection(db,{credential_id:id,owner_user_id:"owner"});
      seedKey(db,{id:`key-${id}`,user_id:"owner",key_hash:`hash-${id}`,name:id,family_id:`family:${id}`,expires_at:"2026-12-01T00:00:00.000Z",at:"t",bindings:{"surface:codex":id}});
    };
    account("personal_aaaa1111","shared@example.test"); account("personal_bbbb2222","shared@example.test");
    account("personal_cccc3333","own@example.test"); account("personal_dddd4444",null);
    const names=async(reader:"owner"|"administrator")=>{
      const {keys}=await readMemberAccess({DB:db.binding} as Env,"owner",now,true,()=>{},reader);
      if(!keys.known)throw new Error("keys unread");
      return Object.fromEntries(keys.value.flatMap(({key,bindings})=>bindings.flatMap(({via})=>via&&via!=="team"?[[key.name,via.personal]]:[])));
    };
    expect(await names("owner")).toEqual({personal_aaaa1111:"shared@example.test · aaaa1111",personal_bbbb2222:"shared@example.test · bbbb2222",
      personal_cccc3333:"own@example.test",personal_dddd4444:"ChatGPT · dddd4444"});
    expect(Object.values(await names("administrator")).join()).not.toContain("@");
  } finally {db.close();}
});
