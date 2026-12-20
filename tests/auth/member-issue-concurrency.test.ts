import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { race, startRaceWorker } from "../support/race";
import { seedCredential, seedKey, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
const now=new Date("2026-10-02T00:00:00.000Z");

type IssueResult = {status:number;oneTime:boolean;acknowledged:boolean};
const worker=new URL("./member-issue-race-worker.ts",import.meta.url);

it.each([
  {operation:"create",replay:true}, {operation:"replace",replay:true},
  {operation:"create",replay:false}, {operation:"replace",replay:false}
] as const)("serializes native $operation submissions across real connections (replay=$replay)",async ({operation,replay})=>{
  const directory=mkdtempSync(join(tmpdir(),"relay-issue-race-"));const file=join(directory,"test.sqlite");const db=createTestD1({file});
  try{
    seedUser(db,{id:"member",email:"member@example.com",login_capable:true,at:"t"});setAllowance(db,100);
    seedCredential(db,{id:"account",label:"Synthetic",at:"t"});setDefaultCredential(db,"surface:codex","account","t");
    if(operation==="replace")seedKey(db,{id:"source",user_id:"member",key_prefix:"display",key_hash:"invalid-hash",family_id:"family:source",expires_at:"2026-12-01T00:00:00.000Z",at:"t",bindings:{"surface:codex":"account"}});
    if(operation==="create"&&!replay)for(let index=0;index<4;index++)seedKey(db,{id:`existing-${index}`,user_id:"member",key_prefix:`display-${index}`,key_hash:"invalid-hash",family_id:`family:existing-${index}`,at:"t"});
    const token=await createConsoleSession({DB:db.binding,API_KEY_HASH_PEPPER:"synthetic-race-pepper",CONSOLE_EMAIL_DOMAIN:"example.com"} as Env,{id:"member",email:"member@example.com",sessionEpoch:0},now);
    const values={file,token,path:operation==="create"?"/me/ui/keys":"/me/ui/keys/source/replace",body:{submission_id:`submit_${crypto.randomUUID()}`,name:"Work",surfaces:"codex"}};
    const outcomes=await race(
      startRaceWorker<IssueResult>(worker,values,{holdAt:"INSERT INTO api_keys"}),
      ()=>startRaceWorker<IssueResult>(worker,{...values,body:replay?values.body:{...values.body,submission_id:`submit_${crypto.randomUUID()}`}})
    );
    expect(outcomes.map(value=>value.status).sort()).toEqual(replay?[200,200]:[200,409]);
    expect(outcomes.filter(value=>value.oneTime)).toHaveLength(1);expect(outcomes.filter(value=>value.acknowledged)).toHaveLength(replay?1:0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_keys").get()).toEqual({count:operation==="create"?(replay?1:5):2});
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM api_key_surface_credentials").get()).toEqual({count:operation==="create"?1:2});
    expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM operator_mutation_audit WHERE action IN ('key.create','key.replace.create')").get()).toEqual({count:1});
  }finally{db.close();rmSync(directory,{recursive:true,force:true});}
});
