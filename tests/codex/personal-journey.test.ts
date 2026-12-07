import { generateKeyPairSync } from "node:crypto";
import { SignJWT } from "jose";
import { expect, it, vi, onTestFinished } from "vitest";
import { TokenAuthority } from "../../src/auth/token-authority";
import { handleRequest } from "../../src/router";
import { consoleCookie, makeFixture } from "../router/fixture";

const origin="https://admin.example.test", issuer="https://auth.openai.com", api="https://api.openai.com/v1", app="oaiapp_fixture";
const keys=generateKeyPairSync("rsa",{modulusLength:2048}),scope="openid offline_access resource.invoke chatgpt.tokens.use.direct";

it("two signed-in members connect, issue a key, continue a turn, read attributed usage and disconnect through the application", async()=>{
  const f=makeFixture();
  // Use the actual clock for TokenAuthority too. No production credentials or network.
  const now=new Date(); f.deps.now=()=>now;
  Object.assign(f.env,{SIWC_CLIENT_ID:app,SIWC_REDIRECT_URI:origin+"/me/subscriptions/callback",SIWC_TOKEN_AUTH_METHOD:"none",
    SIWC_HOSTED_PLAN_APPROVED:"true",SIWC_PLAN_ACCOUNT_SCOPE:"personal_account"});
  const vaults=new Map<string,TokenAuthority>();
  Object.assign(f.env,{TOKEN_AUTHORITY:{idFromName:(x:string)=>x,get:(id:string)=>{
    let obj=vaults.get(id);
    if(!obj){
      const kv=new Map<string,unknown>();
      const storage={get:(k:string)=>Promise.resolve(kv.get(k)),put:(k:string,v:unknown)=>Promise.resolve(kv.set(k,v)),
        delete:(k:string)=>Promise.resolve(kv.delete(k)),setAlarm:async()=>{}, deleteAlarm:async()=>{},
        transaction:<T>(fn:(tx:unknown)=>T)=>fn(storage)};
      obj=new TokenAuthority({storage} as unknown as DurableObjectState,f.env);vaults.set(id,obj);
    }
    return obj;
  }}});
  const codes=new Map<string,{sub:string;nonce:string}>(),bearers=new Map<string,string>(),calls:string[]=[];
  const seconds=Math.floor(now.getTime()/1000);
  function signed(payload:Record<string,unknown>) {
    return new SignJWT({iss:issuer,iat:seconds,exp:seconds+3600,...payload}).setProtectedHeader({alg:"RS256",kid:"fixture"}).sign(keys.privateKey);
  }
  f.deps.fetch=async(input,init={})=>{
    const path=input instanceof Request?input.url:String(input);
    if(path===issuer+"/.well-known/openid-configuration")return Response.json({issuer,authorization_endpoint:issuer+"/authorize",token_endpoint:issuer+"/token",jwks_uri:issuer+"/jwks"});
    if(path===issuer+"/jwks")return Response.json({keys:[{...keys.publicKey.export({format:"jwk"}),use:"sig",alg:"RS256",kid:"fixture"}]});
    if(path===issuer+"/token"){
      const code=new URLSearchParams(String(init.body)).get("code")??"";
      const auth=codes.get(code);expect(auth).toBeDefined();
      const access=await signed({sub:auth!.sub,client_id:app,aud:api,scope});
      bearers.set(access,auth!.sub);
      return Response.json({access_token:access,scope,token_type:"Bearer",expires_in:3600,
        refresh_token:"synthetic",id_token:await signed({sub:auth!.sub,aud:app,nonce:auth!.nonce})});
    }
    if(path===api+"/responses"){
      const headers=new Headers(init.headers);
      const sub=bearers.get(headers.get("Authorization")?.slice(7)??"");
      expect(sub).toBeDefined();calls.push(sub!);
      const body=await new Response(init.body).json() as {input:unknown[]};
      return new Response("data: "+JSON.stringify({type:"response.completed",response:{id:"synth_"+calls.length,model:"fixture",output:[],...(body.input.length===1?{}:{usage:{input_tokens:3,output_tokens:1,total_tokens:4}})}})+"\n\n",{headers:{"Content-Type":"text/event-stream"}});
    }
    throw Error("Unexpected provider operation");
  };
  vi.stubGlobal("fetch", f.deps.fetch); onTestFinished(() => { vi.unstubAllGlobals(); });
  async function web(cookie:string,path:string,body?:object){
    return handleRequest(new Request(origin+path,{method:body?"POST":"GET",headers:{Origin:origin,Cookie:"__Host-mini-console="+cookie,
      Accept:"application/json","Content-Type":"application/json"},body:body?JSON.stringify(body):null}),f.env,f.ctx,f.deps);
  }
  const interfacePath="/me/subscriptions";
  const owners=["ada","bo","admin"];
  const cookies:Record<string,string>={};
  for(const u of owners){f.db.seedConsoleUser({id:u,email:u+"@example.com",role:u==="admin"?"admin":"user"});cookies[u]=await consoleCookie(f,u+"@example.com");}
  async function begin(owner:string,target?:string){
    const r=await web(cookies[owner]!,interfacePath+(target?"/"+target+"/reconnect":"/connect"),{});
    expect(r.status).toBe(303);return new URL(r.headers.get("Location")!);
  }
  async function callback(owner:string,auth:URL,sub:string, as=owner){
    const code=crypto.randomUUID();codes.set(code,{sub,nonce:auth.searchParams.get("nonce")!});
    return web(cookies[as]!,interfacePath+"/callback?state="+auth.searchParams.get("state")+"&code="+code);
  }
  const run=(key:string,input:unknown[])=>handleRequest(new Request("https://api.trustedtunnel.app/v1/responses",{method:"POST",
    headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({model:"fixture",store:false,stream:true,input})}),f.env,f.ctx,f.deps);
  async function view(u:string){ const r=await web(cookies[u]!,interfacePath);expect(r.status).toBe(200);return (await r.json() as {connections:{id:string;status:string;activeKeys:{id:string}[];usage:{measured:number;requests:number;totalTokens:number|null}[]}[]}).connections;}
  for(const owner of owners.slice(0,2)){
    const a=await begin(owner);
    expect((await callback(owner,a,"plan-"+owner,"admin")).status).toBe(409);
    expect((await callback(owner,a,"plan-"+owner)).status).toBe(303);
    expect((await callback(owner,a,"plan-"+owner)).status).toBe(409);
    const [connection]=await view(owner);
    const issued=await web(cookies[owner]!,"/me/keys",{name:"desktop",surfaces:["codex"],personal_codex_id:connection!.id});
    expect(issued.status).toBe(201);
    const key=await issued.json() as {api_key:string;key:{id:string}};
    const input=[{role:"user",content:"first fixture turn"}];
    for(const count of [1,2]){
      const res=await run(key.api_key,input);expect(res.status).toBe(200);expect(await res.text()).toContain("response.completed");
      expect(calls.at(-1)).toBe("plan-"+owner);
      await f.ctx.flush();
      const [read]=await view(owner);expect(read!.usage).toMatchObject([{requests:count,measured:count-1,totalTokens:count===1?null:4}]);
      input.push({role:"assistant",content:"fixture output"},{role:"user",content:"next fixture turn"});
    }
    expect((await view(owner))[0]?.activeKeys).toMatchObject([{id:key.key.id}]);
    expect(await view("admin")).toEqual([]);
    const action=interfacePath+"/"+connection!.id+"/disconnect";
    expect((await web(cookies.admin!,action,{confirm:true})).status).toBe(404);
    const pending=await begin(owner,connection!.id);
    expect((await web(cookies[owner]!,action,{confirm:true})).status).toBe(303);
    expect((await web(cookies[owner]!,action,{confirm:true})).status).toBe(303);
    const events = await f.env.DB.prepare(`SELECT action, actor_user_id, actor_role, target_id, result, request_id
      FROM operator_mutation_audit WHERE target_type='personal_codex_connection' AND target_id=? ORDER BY rowid`)
      .bind(connection!.id).all();
    expect(events.results).toEqual(["connect", "disconnect"].map(action => ({
      action: "personal_codex." + action, actor_user_id: owner, actor_role: "user",
      target_id: connection!.id, result: "ok", request_id: expect.any(String)
    })));
    const before=calls.length;
    expect((await run(key.api_key,input)).ok).toBe(false);
    expect(calls).toHaveLength(before);
    expect((await callback(owner,pending,"plan-"+owner)).status).toBe(409);
    expect((await callback(owner,await begin(owner,connection!.id),"different-plan")).status).toBe(409);
    expect((await callback(owner,await begin(owner,connection!.id),"plan-"+owner)).status).toBe(303);
    expect((await view(owner))[0]).toMatchObject({id:connection!.id,status:"active"});
    const reconnected = await f.env.DB.prepare(`SELECT action, actor_user_id FROM operator_mutation_audit
      WHERE target_type='personal_codex_connection' AND target_id=? ORDER BY rowid DESC LIMIT 1`).bind(connection!.id).first();
    expect(reconnected).toEqual({ action: "personal_codex.reconnect", actor_user_id: owner });
    const res=await run(key.api_key,input);expect(res.status).toBe(200);await res.text();await f.ctx.flush();
  }
});
