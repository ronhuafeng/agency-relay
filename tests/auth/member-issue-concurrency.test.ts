import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { build } from "esbuild";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { createTestD1 } from "../support/sqlite-d1";
const now=new Date("2026-10-02T00:00:00.000Z");

let fixtureDirectory: string;
beforeAll(async () => {
  mkdirSync("tmp", { recursive: true });
  fixtureDirectory = mkdtempSync(join(process.cwd(), "tmp/relay-issue-race-"));
  await build({
    entryPoints: ["tests/auth/member-issue-race-worker.ts"], outfile: join(fixtureDirectory, "worker.mjs"),
    bundle: true, platform: "node", format: "esm", packages: "external",
    jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "silent"
  });
});
afterAll(() => {
  if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true });
});

function race(workerData:Record<string,unknown>):Promise<{status:number;oneTime:boolean;acknowledged:boolean}> {
  const worker=new Worker(join(fixtureDirectory,"worker.mjs"),{execArgv:[],workerData});
  return new Promise((resolve,reject)=>{let message: {status:number;oneTime:boolean;acknowledged:boolean}|undefined;worker.once("message",value=>{message=value;});worker.once("error",reject);worker.once("exit",code=>message?resolve(message):reject(Error(`worker ended ${code}`)));});
}
it.each([
  {operation:"create",replay:true}, {operation:"replace",replay:true},
  {operation:"create",replay:false}, {operation:"replace",replay:false}
] as const)("serializes native $operation submissions across real connections (replay=$replay)",async ({operation,replay})=>{
  const directory=mkdtempSync(join(fixtureDirectory,"case-"));const file=join(directory,"test.sqlite");const db=createTestD1({file});
  try{
    db.sqlite.exec(`INSERT INTO users (id,email,canonical_email,login_capable,account_kind,role,status,created_at,updated_at) VALUES ('member','member@example.com','member@example.com',1,'human','user','active','t','t');
      UPDATE organization_surface_credit_defaults SET monthly_allowance=100;
      INSERT INTO credentials (id,kind,label,environment,status,created_at,updated_at,capability_source) VALUES ('account','shared','Synthetic','production','active','t','t','chatgpt');
      INSERT INTO organization_surface_credential_defaults (surface_grant,credential_id,created_at,updated_at) VALUES ('surface:codex:production','account','t','t');`);
    if(operation==="replace")db.sqlite.exec(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,scopes,family_id,expires_at,created_at) VALUES ('source','member','display','invalid-hash','active','["surface:codex:production"]','family:source','2026-12-01T00:00:00.000Z','t');
      INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('source','surface:codex:production','account','t','t');`);
    if(operation==="create"&&!replay)for(let index=0;index<4;index++)db.sqlite.prepare(`
      INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,scopes,family_id,expires_at,created_at)
      VALUES (?,'member',?,'invalid-hash','active','["surface:codex:production"]',?,'2099-01-01T00:00:00.000Z','t')`).run(`existing-${index}`,`display-${index}`,`family:existing-${index}`);
    const token=await createConsoleSession({DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-race-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env,{id:"member",email:"member@example.com",sessionEpoch:0},now);
    const checkpoints=new Int32Array(new SharedArrayBuffer(2*Int32Array.BYTES_PER_ELEMENT));
    const values={file,token,checkpoints,path:operation==="create"?"/me/ui/keys":"/me/ui/keys/source/replace",body:{submission_id:`submit_${crypto.randomUUID()}`,name:"Work",surfaces:"codex"}};
    const requests=await Promise.allSettled([
      race({...values,role:"holder"}),
      race({...values,role:"contender",body:replay?values.body:{...values.body,submission_id:`submit_${crypto.randomUUID()}`}})
    ]);
    const outcomes=requests.map(result=>{
      if(result.status==="rejected") throw result.reason;
      return result.value;
    });
    expect(Array.from(checkpoints)).toEqual([1,1]);
    expect(outcomes.map(value=>value.status).sort()).toEqual(replay?[200,200]:[200,409]);
    expect(outcomes.filter(value=>value.oneTime)).toHaveLength(1);expect(outcomes.filter(value=>value.acknowledged)).toHaveLength(replay?1:0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:operation==="create"?(replay?1:5):2});
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_key_surface_credentials").get()).toEqual({count:operation==="create"?1:2});
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE action IN ('key.create','key.replace.create')").get()).toEqual({count:1});
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
