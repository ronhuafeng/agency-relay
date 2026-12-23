import type { Actor } from "../../src/auth/actor";
import { expect, it } from "vitest";
import { createTestD1 } from "../support/sqlite-d1";
import { configureRuntimeInstallation, readRuntimeInstallation, readRuntimeAuthority, changeRuntimeInstallation, setRuntimeAccess, readRuntimeOperation } from "../../src/runtime/installations";
import {runtimeInstallations} from "../../src/runtime/profiles";
import { credentialFixture } from "./credential-fixture";
import {commitUserStatus} from "../../src/auth/principal";

const now = new Date("2026-10-13T04:00:00Z");
const operator: Actor = {actorKind:"admin_secret",userId:null,email:null,role:null,requestId:"runtime-fixture"};
const origin = "https://mcp.example.test";

function setup(options:Parameters<typeof createTestD1>[0]={}) {
  const db = createTestD1(options);
  const env = {DB:db.binding,CONSOLE_EMAIL_DOMAIN:"example.test",RUNTIME_MCP_ORIGIN:origin} as Env;
  for (const id of ["member","other","admin"]) db.sqlite.prepare(`INSERT INTO users
    (id,email,account_kind,role,status,created_at,updated_at)
    VALUES (?,?,'human',?,'active',?,?)`).run(id,`${id}@example.test`,id==="admin"?"admin":"user",now.toISOString(),now.toISOString());
  return {db,env};
}

it("declares the two fixed installations under an https origin that is neither a plan host nor the console",()=>{
  const env={CONSOLE_HOST:"console.example.test",RUNTIME_MCP_ORIGIN:origin} as Env;
  expect(runtimeInstallations(env)).toEqual([
    {id:"google-stitch",profile:"google.stitch",resource:"https://mcp.example.test/google-stitch",label:"Google Stitch"},
    {id:"lark-doc",profile:"lark.doc",resource:"https://mcp.example.test/feishu-docs",label:"飞书文档"}
  ]);
  for(const invalid of ["http://mcp.example.test","https://mcp.example.test/","https://mcp.example.test/mcp","https://MCP.example.test",
    "https://console.example.test","https://api.trustedtunnel.app","mcp.example.test"]) {
    env.RUNTIME_MCP_ORIGIN=invalid;
    expect(()=>runtimeInstallations(env)).toThrowError(expect.objectContaining({status:503,code:"runtime_declaration_invalid"}));
  }
  env.RUNTIME_MCP_ORIGIN="";
  expect(runtimeInstallations(env)).toEqual([]);
});

it("accepts distinct configured paths on the origin, not ambiguous, encoded or taken paths",async()=>{
  const {db,env}=setup();try {
    for(const path of ["/","/google-stitch/","/google-stitch/mcp","/.well-known","/%67oogle-stitch","/Google-stitch"]) {
      await expect(configureRuntimeInstallation(env,operator,"google-stitch",now,path)).rejects.toMatchObject({code:"runtime_invalid_operation"});
    }
    expect(await configureRuntimeInstallation(env,operator,"google-stitch",now,"/design")).toMatchObject({resource:"https://mcp.example.test/design"});
    await expect(configureRuntimeInstallation(env,operator,"lark-doc",now,"/design")).rejects.toMatchObject({code:"runtime_path_taken"});
    expect(await configureRuntimeInstallation(env,operator,"lark-doc",now,"/google-stitch")).toMatchObject({resource:"https://mcp.example.test/google-stitch"});
  } finally {db.close();}
});

// Accept an explicit disabled installation; reject unknown topology and all
// implicit access. Equivalent storage layouts must keep these public results.
it("starts unconfigured and denies implicit access even to an administrator", async () => {
  const {db,env}=setup(); try {
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({id:"google-stitch",state:"unconfigured",revision:0,credential_ready:false});
    await expect(configureRuntimeInstallation(env,operator,"unknown",now)).rejects.toMatchObject({code:"runtime_installation_not_found"});
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({state:"disabled",revision:1,authority_revision:1,credential_ready:false});
    for (const subject of ["member","admin","absent"]) expect(await readRuntimeAuthority(env,subject,"google-stitch",now)).toBeNull();
    await expect(configureRuntimeInstallation(env,operator,"google-stitch",now)).rejects.toMatchObject({code:"runtime_changed"});
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM control_changes WHERE action='runtime.configure'").get()).toEqual({n:1});
  } finally {db.close();}
});

it("binds Feishu docs only to a Feishu app, never to a token string",async()=>{
  const {db,env}=setup();const fixture=await credentialFixture();env.RUNTIME_CREDENTIALS=fixture.namespace;
  try {
    await configureRuntimeInstallation(env,operator,"lark-doc",now);
    await expect(changeRuntimeInstallation(env,operator,"lark-doc",{action:"supply",expectedRevision:1,operationId:"token",authority:"rebind",material:"t-synthetic-tenant"},now))
      .rejects.toMatchObject({status:400,code:"runtime_invalid_operation"});
    expect(await readRuntimeInstallation(env,operator,"lark-doc")).toMatchObject({revision:1,credential_ready:false,phase:"ready"});
    await changeRuntimeInstallation(env,operator,"lark-doc",{action:"supply",expectedRevision:1,operationId:"app",authority:"rebind",appId:"cli_synthetic",appSecret:"synthetic-app-secret"},now);
    expect(await readRuntimeInstallation(env,operator,"lark-doc")).toMatchObject({revision:2,credential_ready:true});
  } finally {await fixture.dispose();db.close();}
});

// Accept explicitly granted eligible members only. A different installation,
// administrator role or another member is not equivalent authority.
it("requires a ready credential, explicit access and current eligible human",async()=>{
  const {db,env}=setup(); const fixture=await credentialFixture();
  env.RUNTIME_CREDENTIALS=fixture.namespace;
  try {
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    await expect(changeRuntimeInstallation(env,operator,"google-stitch",{action:"enable",expectedRevision:1,operationId:"enable-empty"},now)).rejects.toMatchObject({code:"runtime_changed"});
    await changeRuntimeInstallation(env,operator,"google-stitch",{action:"supply",expectedRevision:1,operationId:"supply-a",authority:"rebind",material:"synthetic-a"},now);
    await changeRuntimeInstallation(env,operator,"google-stitch",{action:"enable",expectedRevision:2,operationId:"enable-a"},now);
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toBeNull();
    await setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:0,expiresAt:null},now);
    const admitted=await readRuntimeAuthority(env,"member","google-stitch",now);
    expect(admitted).toMatchObject({subject:"member",resource:"https://mcp.example.test/google-stitch",access_revision:1,authority_revision:2,credential_revision:2});
    expect(await fixture.namespace.getByName("google-stitch").read("google-stitch",admitted!.credential_ref,admitted!.credential_revision)==="synthetic-a").toBe(true);
    for(const [subject,id] of [["other","google-stitch"],["admin","google-stitch"],["member","lark-doc"]]) expect(await readRuntimeAuthority(env,subject!,id!,now)).toBeNull();
    await setRuntimeAccess(env,operator,"google-stitch","member",{state:"revoked",expectedRevision:1,expiresAt:null},now);
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toBeNull();
    await setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:2,expiresAt:"2026-10-13T04:01:00.000Z"},now);
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toMatchObject({access_revision:3});
    expect(await readRuntimeAuthority(env,"member","google-stitch",new Date("2026-10-13T04:01:00Z"))).toBeNull();
    db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='member'").run();
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toBeNull();
    db.sqlite.prepare("UPDATE users SET status='active' WHERE id='member'").run();
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toMatchObject({access_revision:4});
  } finally {await fixture.dispose();db.close();}
},20000);

it("does not let storage expand deployment topology or reuse a retired resource",async()=>{
  const {db,env}=setup();try {
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    db.sqlite.exec("UPDATE runtime_installations SET state='retired' WHERE id='google-stitch'");
    await expect(configureRuntimeInstallation(env,operator,"lark-doc",now,"/google-stitch")).rejects.toMatchObject({code:"runtime_path_taken"});
    db.sqlite.exec(`INSERT INTO runtime_installations(id,resource,profile,profile_revision,label,state,revision,authority_revision,created_at,updated_at)
      VALUES('undeclared','https://mcp.example.test/undeclared','google.stitch',1,'Undeclared','disabled',1,1,'2026-10-13','2026-10-13')`);
    await expect(readRuntimeAuthority(env,"member","undeclared",now)).rejects.toMatchObject({code:"runtime_installation_not_found"});
    env.RUNTIME_MCP_ORIGIN="https://different.example.test";
    await expect(readRuntimeInstallation(env,operator,"google-stitch")).rejects.toMatchObject({code:"runtime_declaration_changed"});
    env.RUNTIME_MCP_ORIGIN="";
    await expect(readRuntimeAuthority(env,"member","google-stitch",now)).rejects.toMatchObject({code:"runtime_installation_not_found"});
  } finally {db.close();}
});

it("rejects ineligible member grants and a changed mailbox at commit",async()=>{
  let move=false;const {db,env}=setup({onBatch:()=>{if(move){move=false;db.sqlite.exec("UPDATE users SET email='different@example.test' WHERE id='member'");}}});
  try {
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    db.sqlite.exec("INSERT INTO users(id,email,role,status,account_kind,display_name,created_at,updated_at) VALUES('service',NULL,'user','active','service','Service','2026-10-13','2026-10-13')");
    await expect(setRuntimeAccess(env,operator,"google-stitch","service",{state:"granted",expectedRevision:0,expiresAt:null},now)).rejects.toMatchObject({code:"runtime_changed"});
    for(const fields of ["email='member@outside.test'","status='disabled'"]) {
      db.sqlite.exec("UPDATE users SET email='member@example.test',status='active' WHERE id='member'");
      db.sqlite.exec(`UPDATE users SET ${fields} WHERE id='member'`);
      await expect(setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:0,expiresAt:null},now)).rejects.toMatchObject({code:"runtime_changed"});
    }
    db.sqlite.exec("UPDATE users SET status='active',email='member@example.test' WHERE id='member'");
    move=true;
    await expect(setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:0,expiresAt:null},now)).rejects.toMatchObject({code:"runtime_changed"});
  } finally {db.close();}
});

it("invalidates all of one human's Runtime access in the committing disable, with rollback and isolation",async()=>{
  const {db,env}=setup();try {
    for(const id of ["google-stitch","lark-doc"]) {
      await configureRuntimeInstallation(env,operator,id,now);
      await setRuntimeAccess(env,operator,id,"member",{state:"granted",expectedRevision:0,expiresAt:null},now);
    }
    await setRuntimeAccess(env,operator,"lark-doc","other",{state:"granted",expectedRevision:0,expiresAt:null},now);
    db.sqlite.exec("CREATE TRIGGER deny_disable_audit BEFORE INSERT ON control_changes WHEN NEW.action='user.disable' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    await expect(commitUserStatus(env,operator,"member","disabled",now)).rejects.toThrow();
    expect(db.sqlite.prepare("SELECT revision FROM runtime_installation_access WHERE user_id='member'").all()).toEqual([{revision:1},{revision:1}]);
    db.sqlite.exec("DROP TRIGGER deny_disable_audit");
    await commitUserStatus(env,operator,"member","disabled",now);
    await commitUserStatus(env,operator,"member","active",now);
    expect(db.sqlite.prepare("SELECT revision FROM runtime_installation_access WHERE user_id='member'").all()).toEqual([{revision:2},{revision:2}]);
    expect(db.sqlite.prepare("SELECT revision FROM runtime_installation_access WHERE user_id='other'").get()).toEqual({revision:1});
  } finally {db.close();}
});

it("preserves consent revisions for declared same-authority rotation, not rebind or disable",async()=>{
  const {db,env}=setup();const fixture=await credentialFixture();env.RUNTIME_CREDENTIALS=fixture.namespace;
  const change=async(input:Omit<Parameters<typeof changeRuntimeInstallation>[3],"expectedRevision">&Record<string,unknown>)=>{
    const current=await readRuntimeInstallation(env,operator,"google-stitch");
    return changeRuntimeInstallation(env,operator,"google-stitch",{...input,expectedRevision:current.revision} as Parameters<typeof changeRuntimeInstallation>[3],now);
  };
  try {
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    await change({action:"supply",operationId:"first",authority:"rebind",material:"synthetic-first"});
    await change({action:"enable",operationId:"enabled"});
    await setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:0,expiresAt:null},now);
    const old=await readRuntimeAuthority(env,"member","google-stitch",now);
    await change({action:"supply",operationId:"rotate",authority:"same",material:"synthetic-rotated"});
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toMatchObject({authority_revision:2,access_revision:1});
    expect(await fixture.namespace.getByName("google-stitch").read("google-stitch",old!.credential_ref,old!.credential_revision)).toBeNull();
    await change({action:"rename",operationId:"rename",label:"New label"});
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toMatchObject({resource:"https://mcp.example.test/google-stitch",authority_revision:2});
    await change({action:"supply",operationId:"rebind",authority:"rebind",material:"synthetic-new-authority"});
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toMatchObject({authority_revision:3});
    await change({action:"disable",operationId:"disabled"});
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toBeNull();
    await change({action:"enable",operationId:"enabled-again"});
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toMatchObject({authority_revision:4});
    await change({action:"retire",operationId:"retired"});
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({state:"retired",credential_ready:false,phase:"ready",authority_revision:5});
    await expect(change({action:"enable",operationId:"resurrect"})).rejects.toMatchObject({code:"runtime_changed"});
    await expect(configureRuntimeInstallation(env,operator,"google-stitch",now)).rejects.toMatchObject({code:"runtime_changed"});
    const metadata=JSON.stringify(await readRuntimeInstallation(env,operator,"google-stitch"));
    expect(metadata.includes("synthetic-")).toBe(false);
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM control_changes").all()).includes("synthetic-")).toBe(false);
    // A cleanup is recorded only where a stored credential was removed: not for the first one, nor by a disable, which keeps it.
    const stages=async(operation:string)=>(await readRuntimeOperation(env,operator,"google-stitch",operation)).map(row=>row.action);
    expect(await stages("first")).toEqual(["runtime.credential.staged","runtime.credential.bound"]);
    expect(await stages("rotate")).toEqual(["runtime.credential.staged","runtime.credential.bound","runtime.cleanup.completed"]);
    expect(await stages("disabled")).toEqual(["runtime.disable"]);
    expect(await stages("retired")).toEqual(["runtime.retire","runtime.cleanup.completed"]);
  } finally {await fixture.dispose();db.close();}
},20000);

// A real committing SQL guard must win over a previous successful actor read;
// the success audit is part of that same transaction, not a mock call count.
it.each(["role","epoch","mailbox"])("rejects an administrator %s change at commit without a false success audit",async(kind)=>{
  let armed=false;
  const {db,env}=setup({onBatch:()=>{
    if(!armed)return;armed=false;
    db.sqlite.exec(kind==="role"?"UPDATE users SET role='user' WHERE id='admin'":kind==="epoch"?"UPDATE users SET console_session_epoch=1 WHERE id='admin'":"UPDATE users SET email='changed@example.test' WHERE id='admin'");
  }});
  const actor:Actor={...operator,actorKind: "console",userId:"admin",email:"admin@example.test",role:"admin",sessionEpoch:0};
  try {
    await configureRuntimeInstallation(env,actor,"google-stitch",now);
    armed=true;
    await expect(changeRuntimeInstallation(env,actor,"google-stitch",{action:"rename",label:"Denied",expectedRevision:1,operationId:"stale-actor"},now)).rejects.toMatchObject({code:"runtime_changed"});
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({label:"Google Stitch",revision:1});
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM control_changes WHERE action='runtime.rename'").get()).toEqual({n:0});
  } finally {db.close();}
});

it("rolls back a metadata change when its audit fails and denies a grant racing human disable",async()=>{
  let disable=false;
  const {db,env}=setup({onBatch:()=>{if(disable){disable=false;db.sqlite.exec("UPDATE users SET status='disabled' WHERE id='member'");}}});
  try {
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    db.sqlite.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON control_changes WHEN NEW.action='runtime.rename' BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END");
    await expect(changeRuntimeInstallation(env,operator,"google-stitch",{action:"rename",label:"Lost",expectedRevision:1,operationId:"rollback"},now)).rejects.toThrow();
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({label:"Google Stitch",revision:1});
    disable=true;
    await expect(setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:0,expiresAt:null},now)).rejects.toMatchObject({code:"runtime_changed"});
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM runtime_installation_access").get()).toEqual({n:0});
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM control_changes WHERE action='runtime.access.granted'").get()).toEqual({n:0});
  } finally {db.close();}
});

it.each(["before-store","after-store"])("retirement wins over a rotation held %s",async(point)=>{
  const {db,env}=setup();const fixture=await credentialFixture();
  const barrier=()=>{let resolve!:()=>void;const promise=new Promise<void>(done=>{resolve=done;});return {promise,resolve};};
  const held=barrier();const release=barrier();
  let ref="";let revision=0;
  env.RUNTIME_CREDENTIALS={getByName:(id:string)=>{
    const real=fixture.namespace.getByName(id);
    return {clean:real.clean,read:real.read,put:async(identity:string,key:string,rev:number,material:string)=>{
      ref=key;revision=rev;
      if(point==="after-store")await real.put(identity,key,rev,material);
      held.resolve();await release.promise;
      if(point==="before-store")await real.put(identity,key,rev,material);
    }};
  }} as Env["RUNTIME_CREDENTIALS"];
  let pending:Promise<unknown>|undefined;
  try {
    await configureRuntimeInstallation(env,operator,"google-stitch",now);
    pending=changeRuntimeInstallation(env,operator,"google-stitch",{action:"supply",expectedRevision:1,operationId:"held-supply",authority:"rebind",material:"synthetic-late"},now).then(()=>"unexpected success",error=>error.code);
    await Promise.race([
      held.promise,
      pending.then(() => { throw new Error("Supply ended before reaching the test barrier"); })
    ]);
    await changeRuntimeInstallation(env,operator,"google-stitch",{action:"retire",expectedRevision:2,operationId:"retire-wins"},now);
    release.resolve();
    expect(await pending).toBe(point==="before-store"?"runtime_credential_pending":"runtime_changed");
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({state:"retired",revision:3,phase:"ready",credential_ready:false});
    expect(await fixture.namespace.getByName("google-stitch").read("google-stitch",ref,revision)).toBeNull();
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM control_changes WHERE action='runtime.credential.bound'").get()).toEqual({n:0});
  } finally {release.resolve();await pending;await fixture.dispose();db.close();}
},20000);

it.each(["lost-store-result","cleanup-failure"])("recovers %s without repeating secret supply or reviving authority",async(fault)=>{
  const {db,env}=setup();const fixture=await credentialFixture();
  env.RUNTIME_CREDENTIALS=fixture.namespace;
  try {
  await configureRuntimeInstallation(env,operator,"google-stitch",now);
  await changeRuntimeInstallation(env,operator,"google-stitch",{action:"supply",expectedRevision:1,operationId:"baseline",authority:"rebind",material:"synthetic-baseline"},now);
  await changeRuntimeInstallation(env,operator,"google-stitch",{action:"enable",expectedRevision:2,operationId:"baseline-enable"},now);
  await setRuntimeAccess(env,operator,"google-stitch","member",{state:"granted",expectedRevision:0,expiresAt:null},now);
  let broken=true;let storedRef="";
  env.RUNTIME_CREDENTIALS={getByName:(id:string)=>{
    const real=fixture.namespace.getByName(id);
    return {read:real.read,put:async(identity:string,ref:string,revision:number,material:string)=>{
      storedRef=ref;await real.put(identity,ref,revision,material);
      if(broken&&fault==="lost-store-result")throw new Error("Synthetic lost response");
    },clean:async(identity:string,revision:number,keep:string|null)=>{
      if(broken&&fault==="cleanup-failure")throw new Error("Synthetic cleanup unavailable");
      return real.clean(identity,revision,keep);
    }};
  }} as Env["RUNTIME_CREDENTIALS"];
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).not.toBeNull();
    await expect(changeRuntimeInstallation(env,operator,"google-stitch",{action:"supply",expectedRevision:3,operationId:"pending",authority:"rebind",material:"synthetic-candidate"},now)).rejects.toMatchObject({code:fault==="cleanup-failure"?"runtime_cleanup_pending":"runtime_credential_pending"});
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({state:"enabled",revision:4,phase:fault==="cleanup-failure"?"cleaning":"writing",operation_id:"pending",credential_ready:false});
    expect(await readRuntimeAuthority(env,"member","google-stitch",now)).toBeNull();
    broken=false;
    await changeRuntimeInstallation(env,operator,"google-stitch",{action:"recover",expectedRevision:4,operationId:"pending"},now);
    // The removal the failed attempt left undone is recorded when the recovery makes it.
    expect((await readRuntimeOperation(env,operator,"google-stitch","pending")).at(-1)?.action).toBe("runtime.cleanup.completed");
    expect(await readRuntimeInstallation(env,operator,"google-stitch")).toMatchObject({state:fault==="cleanup-failure"?"enabled":"disabled",phase:"ready",credential_ready:fault==="cleanup-failure"});
    expect((await fixture.namespace.getByName("google-stitch").read("google-stitch",storedRef,4))!==null).toBe(fault==="cleanup-failure");
  } finally {await fixture.dispose();db.close();}
},20000);
