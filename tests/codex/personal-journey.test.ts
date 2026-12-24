import { CHANGES_ABOUT } from "../support/changes";
import { expect, it, vi, onTestFinished } from "vitest";
import type { readPersonalSubscriptions } from "../../src/codex/personal-subscriptions";
import type { Actor } from "../../src/auth/actor";
import { commitUserEmail } from "../../src/auth/principal";
import { TokenAuthority } from "../../src/auth/token-authority";
import { handleRequest } from "../../src/router";
import { consoleCookie, makeFixture } from "../router/fixture";
import { seedUser } from "../support/rows";

const origin="https://admin.example.test";
const loopback="http://localhost:1455/auth/callback";
const codexClient="app_EMoamEEZ73f0CkXaXp7hrann";

it("two signed-in members connect, issue a key, continue a turn, read attributed usage and disconnect through the application", async()=>{
  const f=makeFixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => { vi.useRealTimers(); });
  f.deps.now = () => new Date();
  const vaults=new Map<string,TokenAuthority>(), vaultStores=new Map<string,Map<string,unknown>>();
  Object.assign(f.env,{TOKEN_AUTHORITY:{idFromName:(x:string)=>x,get:(id:string)=>{
    let obj=vaults.get(id);
    if(!obj){
      const kv=new Map<string,unknown>();vaultStores.set(id,kv);
      const storage={get:(k:string)=>Promise.resolve(kv.get(k)),put:(k:string,v:unknown)=>Promise.resolve(kv.set(k,v)),
        delete:(k:string)=>Promise.resolve(kv.delete(k)),deleteAll:async()=>kv.clear(),setAlarm:async()=>{}, deleteAlarm:async()=>{},
        transaction:<T>(fn:(tx:unknown)=>T)=>fn(storage)};
      obj=new TokenAuthority({storage} as unknown as DurableObjectState,f.env);vaults.set(id,obj);
    }
    return obj;
  }}});
  const codes = new Map<string, { subject: string; account: string | null }>();
  const calls: string[] = [];
  let refreshes = 0;
  f.deps.fetch = async (input, init = {}) => {
    const path = input instanceof Request ? input.url : String(input);
    if (path === "https://auth.openai.com/oauth/token") {
      const contentType = new Headers(init.headers).get("Content-Type");
      if (contentType === "application/json") {
        expect(JSON.parse(String(init.body))).toEqual({
          grant_type: "refresh_token",
          client_id: codexClient,
          refresh_token: "fixture-refresh-plan-ada",
          refresh_reason: "proactive_expiry"
        });
        refreshes++;
        return Response.json({
          access_token: "refreshed-plan-ada",
          refresh_token: "rotated-plan-ada",
          expires_in: 3600
        });
      }
      expect(contentType).toBe("application/x-www-form-urlencoded");
      const form = new URLSearchParams(String(init.body));
      expect(form.get("grant_type")).toBe("authorization_code");
      expect(form.get("client_id")).toBe(codexClient);
      expect(form.get("redirect_uri")).toBe(loopback);
      expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const authorization = codes.get(form.get("code") ?? "");
      expect(authorization).toBeDefined();
      const { subject, account } = authorization!;
      const claims = Buffer.from(JSON.stringify({sub:"opaque-identity","https://api.openai.com/auth":{chatgpt_user_id:subject,chatgpt_account_id:account}})).toString("base64url");
      return Response.json({ access_token: "fixture-" + account, expires_in: account === "plan-ada" ? 45 : 3600,
        refresh_token: "fixture-refresh-" + account, id_token: "synthetic." + claims + ".synthetic" });
    }
    if (path === "https://chatgpt.com/backend-api/codex/responses") {
      const headers = new Headers(init.headers);
      const account = headers.get("ChatGPT-Account-Id");
      calls.push(account!);
      if (account === "plan-ada" && calls.filter(value => value === account).length === 2) {
        expect(headers.get("Authorization")).toBe("Bearer refreshed-plan-ada");
      } else {
        expect(headers.get("Authorization")).toBe("Bearer fixture-" + account);
      }
      expect(account).toBeTruthy();
      const body = await new Response(init.body).json() as { input: unknown[] };
      return new Response("data: "+JSON.stringify({type:"response.completed",response:{id:"synth_"+calls.length,model:"fixture",output:[],...(body.input.length===1?{}:{usage:{input_tokens:3,output_tokens:1,total_tokens:4}})}})+"\n\n",{headers:{"Content-Type":"text/event-stream"}});
    }
    throw Error("Unexpected provider operation");
  };
  vi.stubGlobal("fetch", f.deps.fetch); onTestFinished(() => { vi.unstubAllGlobals(); });
  async function web(cookie:string,path:string,body?:object){
    return handleRequest(new Request(origin+path,{method:body?"POST":"GET",headers:{Origin:origin,Cookie:"__Host-agency-console="+cookie,
      Accept:"application/json","Content-Type":"application/json"},body:body?JSON.stringify(body):null}),f.env,f.ctx,f.deps);
  }
  const interfacePath="/me/credentials";
  const owners=["ada","bo","admin"];
  const cookies:Record<string,string>={};
  for(const u of owners){seedUser(f.db, {id:u,email:u+"@example.com",role:u==="admin"?"admin":"user"});cookies[u]=await consoleCookie(f,u+"@example.com");}
  async function begin(owner:string,target?:string){
    const r=await web(cookies[owner]!,interfacePath+(target?"/"+target+"/reconnect":"/connect"),{});
    expect(r.status).toBe(200);
    const payload = await r.json() as { authorizeUrl: string; redirectUri: string };
    expect(payload.redirectUri).toBe(loopback);
    return new URL(payload.authorizeUrl);
  }
  async function callback(owner:string,auth:URL,account:string|null,as=owner,subject=owner) {
    const code=crypto.randomUUID();
    codes.set(code,{subject,account});
    const callbackUrl = new URL(loopback);
    callbackUrl.searchParams.set("state", auth.searchParams.get("state")!);
    callbackUrl.searchParams.set("code", code);
    return web(cookies[as]!,interfacePath+"/complete",{callback_url:callbackUrl.href});
  }
  const run=(key:string,input:unknown[])=>handleRequest(new Request("https://api.trustedtunnel.app/v1/responses",{method:"POST",
    headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({model:"fixture",store:false,stream:true,input})}),f.env,f.ctx,f.deps);
  async function subscriptions(u:string){ const r=await web(cookies[u]!,interfacePath);expect(r.status).toBe(200);
    return await r.json() as Awaited<ReturnType<typeof readPersonalSubscriptions>>; }
  const view=async(u:string)=>(await subscriptions(u)).connections;
  const missingIdentity = await callback("ada", await begin("ada"), null);
  expect(missingIdentity.status).toBe(403);
  expect(await missingIdentity.json()).toMatchObject({ error: { code: "personal_codex_identity_required" } });
  expect(await view("ada")).toEqual([]);

  for(const owner of owners.slice(0,2)){
    const cancelled = await begin(owner);
    expect((await web(cookies[owner]!,interfacePath+"/cancel",{state:cancelled.searchParams.get("state")})).status).toBe(303);
    expect((await callback(owner,cancelled,"plan-"+owner)).status).toBe(409);

    const a=await begin(owner);
    const state = a.searchParams.get("state");
    expect((await web(cookies[owner]!,interfacePath+"/complete",{
      callback_url:"https://foreign.example.test/auth/callback?code=fixture&state="+state
    })).status).toBe(409);
    expect((await web(cookies.admin!,interfacePath+"/cancel",{state})).status).toBe(303);
    expect((await callback(owner,a,"plan-"+owner,"admin")).status).toBe(409);
    expect((await callback(owner,a,"plan-"+owner)).status).toBe(303);
    expect((await callback(owner,a,"plan-"+owner)).status).toBe(409);
    const [connection]=await view(owner);
    const issued=await web(cookies[owner]!,"/me/keys",{name:"desktop",surfaces:["codex"],personal_codex_id:connection!.id});
    expect(issued.status).toBe(201);
    const key=await issued.json() as {api_key:string;key:{id:string}};
    const input=[{role:"user",content:"first fixture turn"}];
    for(const count of [1,2]){
      if (owner === "ada" && count === 2) vi.setSystemTime(new Date(Date.now() + 60_000));
      const res=await run(key.api_key,input);expect(res.status).toBe(200);expect(await res.text()).toContain("response.completed");
      expect(calls.at(-1)).toBe("plan-"+owner);
      await f.ctx.flush();
      const read=await subscriptions(owner);
      expect(read.connections[0]!.keys).toMatchObject([{id:key.key.id,requests:count}]);
      expect(read.tokens).toEqual({requests:count,measured:count-1,total:count===1?0:4});
      input.push({role:"assistant",content:"fixture output"},{role:"user",content:"next fixture turn"});
    }
    expect((await view(owner))[0]?.keys).toMatchObject([{id:key.key.id,key_prefix:expect.any(String)}]);
    expect(await view("admin")).toEqual([]);
    const action=interfacePath+"/"+connection!.id+"/disconnect";
    expect((await web(cookies.admin!,action,{confirm:true})).status).toBe(404);
    const pending=await begin(owner,connection!.id);
    const connected=await f.env.DB.prepare("SELECT vault_id FROM personal_codex_connections WHERE credential_id=?").bind(connection!.id).first<{vault_id:string}>();
    expect(vaultStores.get("personal-codex:"+connected!.vault_id)?.size).toBeGreaterThan(0);
    expect((await web(cookies[owner]!,action,{confirm:true})).status).toBe(303);
    expect((await web(cookies[owner]!,action,{confirm:true})).status).toBe(303);
    // A vault id is used once: the disconnected vault keeps nothing at all.
    expect(vaultStores.get("personal-codex:"+connected!.vault_id)?.size).toBe(0);
    const events = await f.env.DB.prepare(`SELECT action, actor_user_id, actor_role, result, request_id, (SELECT group_concat(subject_type || ':' || subject_id)
        FROM (SELECT * FROM control_change_subjects WHERE change_id = c.id ORDER BY subject_type, subject_id)) AS subjects
      FROM (${CHANGES_ABOUT}) c WHERE c.action LIKE 'personal_codex.%' ORDER BY c.seq`)
      .bind("credential", connection!.id).all();
    expect(events.results).toEqual(["connect", "disconnect"].map(action => ({
      action: "personal_codex." + action, actor_user_id: owner, actor_role: "user",
      subjects: `credential:${connection!.id},user:${owner}`, result: "ok", request_id: expect.any(String)
    })));
    const before=calls.length;
    expect((await run(key.api_key,input)).ok).toBe(false);
    expect(calls).toHaveLength(before);
    expect((await callback(owner,pending,"plan-"+owner)).status).toBe(409);
    expect((await callback(owner,await begin(owner,connection!.id),"different-plan")).status).toBe(409);
    expect((await callback(owner,await begin(owner,connection!.id),"plan-"+owner,owner,"other-subject")).status).toBe(409);
    expect((await callback(owner,await begin(owner,connection!.id),"plan-"+owner)).status).toBe(303);
    expect((await view(owner))[0]).toMatchObject({id:connection!.id,status:"active"});
    const reconnected = await f.env.DB.prepare(`SELECT action, actor_user_id FROM (${CHANGES_ABOUT}) c
      WHERE c.action LIKE 'personal_codex.%' ORDER BY c.seq DESC LIMIT 1`).bind("credential", connection!.id).first();
    expect(reconnected).toEqual({ action: "personal_codex.reconnect", actor_user_id: owner });
    const res=await run(key.api_key,input);expect(res.status).toBe(200);await res.text();await f.ctx.flush();
    if (owner !== "bo") continue;
    // A login-email change, made through the organization's own email command, stops the key before the
    // provider until the member authorizes the same account again from the new login.
    const operator: Actor = { actorKind: "admin_secret", email: null, userId: null, role: null, requestId: "email-change" };
    await commitUserEmail(f.env, operator, owner, "bo.renamed@example.com", f.deps.now());
    const beforeEmailChange=calls.length;
    expect((await run(key.api_key,input)).ok).toBe(false);
    expect(calls).toHaveLength(beforeEmailChange);
    cookies[owner]=await consoleCookie(f,"bo.renamed@example.com");
    expect((await view(owner))[0]).toMatchObject({id:connection!.id,status:"reauth_required"});
    expect((await callback(owner,await begin(owner,connection!.id),"plan-"+owner)).status).toBe(303);
    expect((await view(owner))[0]).toMatchObject({id:connection!.id,status:"active"});
    const recovered=await run(key.api_key,input);expect(recovered.status).toBe(200);await recovered.text();await f.ctx.flush();
    expect(calls).toHaveLength(beforeEmailChange+1);
    expect(calls.at(-1)).toBe("plan-"+owner);
  }
  expect(refreshes).toBe(1);
});
