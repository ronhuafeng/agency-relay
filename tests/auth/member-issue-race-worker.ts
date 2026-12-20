import { parentPort, workerData } from "node:worker_threads";
import { handleRequest } from "../../src/router";
import { createTestD1 } from "../support/sqlite-d1";

const data=workerData as {file:string;token:string;path:string;body:Record<string,string>;role:"holder"|"contender";checkpoints:Int32Array<SharedArrayBuffer>};
const holderHasWriteLock=0;
const contenderAtBegin=1;

function signal(checkpoint:number) {
  Atomics.store(data.checkpoints,checkpoint,1);
  Atomics.notify(data.checkpoints,checkpoint);
}
function waitFor(checkpoint:number) {
  if(Atomics.wait(data.checkpoints,checkpoint,0,3000)==="timed-out") {
    throw new Error(checkpoint===holderHasWriteLock?"Holder did not reach the key insert":"Contender did not attempt a write transaction");
  }
}
const db=createTestD1({
  file:data.file,migrations:"none",timeout:8000,
  beforeRun(sql) {
    if(data.role==="holder"&&sql.startsWith("INSERT INTO api_keys")) {
      signal(holderHasWriteLock);
      waitFor(contenderAtBegin);
    }
  },
  onBatch() {
    // The next SQLite operation on this connection is BEGIN IMMEDIATE.
    if(data.role==="contender") signal(contenderAtBegin);
  }
});
const env={DB:db.binding,ADMIN_DASHBOARD_HOST:"admin.example.test",CONSOLE_EMAIL_DOMAIN:"example.com",API_KEY_HASH_PEPPER:"synthetic-race-pepper",TOKEN_AUTHORITY:{idFromName:(name:string)=>name,get:()=>({getFreshAccessToken:async()=>({ok:true,value:{access_token:"synthetic-never-sent"}})})}} as unknown as Env;
try{
  if(data.role==="contender") waitFor(holderHasWriteLock);
  const response=await handleRequest(new Request("https://admin.example.test"+data.path,{method:"POST",headers:{Cookie:`__Host-agency-console=${data.token}`,Origin:"https://admin.example.test",Accept:"text/html","Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(data.body)}),env,{waitUntil:()=>{}},{now:()=>new Date("2026-10-02T00:00:00.000Z"),fetch:async()=>{throw Error("provider forbidden");}});
  const html=await response.text();
  parentPort?.postMessage({status:response.status,oneTime:html.includes('data-one-time-key="true"'),acknowledged:html.includes('data-member-result="confirmed"')});
}finally{db.close();}
