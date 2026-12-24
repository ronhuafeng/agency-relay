import {expect,it} from "vitest";
import {oauthFixture,ISSUER,RESOURCE,OTHER_RESOURCE,authorizedTokens,pendingConsent,tokenRequest,resourceRequest,type OAuthFixture} from "./oauth-fixture";
import {createConsoleSession} from "../../src/auth/console-session";
import {createHash} from "node:crypto";
import {request as httpRequest,type ClientRequest} from "node:http";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";

// Accept exact metadata and an independent public client registration. Reject
// alternate resources/credentials and immutable-redirect replacement. Storage
// layout may change; the protocol responses and isolation remain the oracle.
it("publishes exact resource metadata and registers independent bounded public clients",async()=>{
  const f=await oauthFixture();try {
    const metadata=await f.runtime.dispatchFetch(`${ISSUER}/.well-known/oauth-authorization-server`);
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({issuer:ISSUER,authorization_endpoint:`${ISSUER}/runtime/authorize`,token_endpoint:`${ISSUER}/runtime/token`,registration_endpoint:`${ISSUER}/runtime/register`,code_challenge_methods_supported:["S256"],token_endpoint_auth_methods_supported:["none"]});
    for(const [uri,metadataUrl] of [
      [RESOURCE,"https://design.example.test/.well-known/oauth-protected-resource/google-stitch"],
      [OTHER_RESOURCE,"https://design.example.test/.well-known/oauth-protected-resource/feishu-docs"]
    ]) {
      const result=await f.runtime.dispatchFetch(metadataUrl!);
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({resource:uri,authorization_servers:[ISSUER],scopes_supported:["runtime.use"]});
    }
    for(const path of ["/.well-known/oauth-protected-resource","/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource/google-stitch/child","/.well-known/oauth-protected-resource/google-stitch?extra=1"]) {
      const result=await f.runtime.dispatchFetch(`https://design.example.test${path}`);
      expect(result.status).toBe(404);await result.body?.cancel();
    }
    expect((await f.runtime.dispatchFetch("https://alternate.example.test/.well-known/oauth-authorization-server")).status).toBe(404);
    const register=(body:unknown)=>f.runtime.dispatchFetch(`${ISSUER}/runtime/register`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const input={client_name:"Synthetic client",redirect_uris:["http://127.0.0.1:9/callback"],token_endpoint_auth_method:"none"};
    const first=await register(input),second=await register(input);
    expect([first.status,second.status]).toEqual([201,201]);
    const a=await first.json() as {client_id:string},b=await second.json() as {client_id:string};
    expect(typeof a.client_id==="string"&&a.client_id.length>20&&a.client_id!==b.client_id).toBe(true);
    expect((await register({...input,client_secret:"synthetic-secret"})).status).toBe(400);
    expect((await register({...input,jwks_uri:"https://untrusted.example.test/key"})).status).toBe(400);
    const extended=await register({...input,scope:"runtime.use",code_challenge_method:"S256",additional_metadata:"ignored"});
    expect(extended.status).toBe(201);
    expect((await extended.json() as Record<string,unknown>).additional_metadata).toBeUndefined();
  } finally {await f.dispose();}
},20000);

it("rotates refresh material and invalidates replayed families, not unrelated clients",async()=>{
  const f=await oauthFixture();try {
    const a=await authorizedTokens(f),b=await authorizedTokens(f);
    const input={grant_type:"refresh_token",client_id:a.clientId,refresh_token:a.tokens.refresh_token,resource:RESOURCE};
    const refreshed=await tokenRequest(f,input);expect(refreshed.status).toBe(200);
    const tokens=await refreshed.json() as {refresh_token:string;access_token:string};
    expect(typeof tokens.refresh_token==="string"&&tokens.refresh_token!==a.tokens.refresh_token).toBe(true);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(200);
    expect((await resourceRequest(f,tokens.access_token)).status).toBe(200);
    expect((await tokenRequest(f,input)).status).toBe(400);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(401);
    expect((await resourceRequest(f,tokens.access_token)).status).toBe(401);
    expect((await resourceRequest(f,b.tokens.access_token)).status).toBe(200);
  } finally {await f.dispose();}
},20000);

it.each(["authorization_code","refresh_token"])("revokes a replayed %s family even during same-authority credential rotation",async(grant)=>{
  const f=await oauthFixture();try {
    const a=await authorizedTokens(f),b=await authorizedTokens(f,OTHER_RESOURCE);
    let descendant=a.tokens;
    const replay=grant==="authorization_code"?a.body:{grant_type:"refresh_token",client_id:a.clientId,resource:RESOURCE,refresh_token:a.tokens.refresh_token};
    if(grant==="refresh_token") {
      const rotated=await tokenRequest(f,replay);expect(rotated.status).toBe(200);
      descendant=await rotated.json() as typeof a.tokens;
    }
    // The external D1 authority can be temporarily unready without changing its
    // revision. That must not suppress the OAuth owner's durable replay effect.
    await f.db.prepare("UPDATE runtime_installations SET phase='writing' WHERE id='google-stitch'").run();
    expect((await tokenRequest(f,replay)).status).toBe(400);
    await f.db.prepare("UPDATE runtime_installations SET phase='ready' WHERE id='google-stitch'").run();
    expect((await resourceRequest(f,descendant.access_token)).status).toBe(401);
    expect((await tokenRequest(f,{grant_type:"refresh_token",client_id:a.clientId,resource:RESOURCE,refresh_token:descendant.refresh_token})).status).toBe(400);
    expect((await resourceRequest(f,b.tokens.access_token,OTHER_RESOURCE)).status).toBe(200);
  } finally {await f.dispose();}
},20000);

it("allows one concurrent code exchange and invalidates its family when the code is replayed",async()=>{
  const f=await oauthFixture();try {
    const pending=await pendingConsent(f),decision=await pending.decide();
    const code=new URL(decision.headers.get("Location")!).searchParams.get("code")!;
    const input={grant_type:"authorization_code",client_id:pending.clientId,code,redirect_uri:pending.query.get("redirect_uri")!,resource:RESOURCE,code_verifier:pending.verifier};
    const responses=await Promise.all([tokenRequest(f,input),tokenRequest(f,input)]);
    expect(responses.map(r=>r.status).sort()).toEqual([200,400]);
    const result=await responses.find(r=>r.status===200)!.json() as {access_token:string};
    expect((await resourceRequest(f,result.access_token)).status).toBe(401);
  } finally {await f.dispose();}
},20000);

it("denies current access loss and does not revive old consent after installation re-enable",async()=>{
  const f=await oauthFixture();try {
    const authorized=await authorizedTokens(f),pending=await pendingConsent(f);
    expect((await f.admin("google-stitch",{action:"disable",expectedRevision:3,operationId:"disable-proof"})).status).toBe(200);
    expect((await resourceRequest(f,authorized.tokens.access_token)).status).toBe(401);
    expect((await pending.decide()).status).toBe(403);
    expect((await f.admin("google-stitch",{action:"enable",expectedRevision:4,operationId:"enable-proof"})).status).toBe(200);
    expect((await resourceRequest(f,authorized.tokens.access_token)).status).toBe(401);
    expect((await pending.decide()).status).toBe(403);
    const fresh=await authorizedTokens(f);
    expect((await resourceRequest(f,fresh.tokens.access_token)).status).toBe(200);
  } finally {await f.dispose();}
},20000);

it("permits uncredentialed OAuth preflight, never credentialed wildcard or browser-write exemptions",async()=>{
  const f=await oauthFixture();try {
    for(const endpoint of ["/runtime/register","/runtime/token"]) {
      const result=await f.runtime.dispatchFetch(`${ISSUER}${endpoint}`,{method:"OPTIONS",headers:{Origin:"https://native-client.example.test","Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"content-type"}});
      expect(result.status).toBe(204);
      expect(result.headers.get("Access-Control-Allow-Origin")).toBe("*");
      expect(result.headers.has("Access-Control-Allow-Credentials")).toBe(false);
    }
    const pending=await pendingConsent(f);
    const rejected=await f.runtime.dispatchFetch(pending.target.href,{method:"POST",headers:{Cookie:pending.cookie,"Content-Type":"application/x-www-form-urlencoded"},body:"decision=allow",redirect:"manual"});
    expect(rejected.status).toBe(403);
    expect((await pending.decide()).status).toBe(303);
    expect((await f.runtime.dispatchFetch(`${ISSUER}/runtime/unknown`)).status).toBe(404);
    const unauthenticated=await f.runtime.dispatchFetch(RESOURCE,{method:"POST",body:"{}"});
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get("WWW-Authenticate")?.includes("resource_metadata=")).toBe(true);
  } finally {await f.dispose();}
},20000);

it("ignores unsupported authorization parameters while requiring unique OAuth fields",async()=>{
  const f=await oauthFixture();try {
    const {query}=await pendingConsent(f);
    const authorize=()=>f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${query}`,{redirect:"manual"});
    query.set("ui_locales","en-US");
    const response=await authorize();
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toMatch(/^\/runtime\/consent\//);
    query.append("resource",OTHER_RESOURCE);
    const rejected=await authorize();
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({error:"invalid_request"});
  } finally {await f.dispose();}
},20000);

// A person's browser opens the start; a client that probes it keeps the protocol error.
it("explains a refused authorization start only to a browser and never sends it to the callback",async()=>{
  const f=await oauthFixture();try {
    const {query}=await pendingConsent(f);
    const start=(resource:string[],navigation:boolean)=>{
      const refused=new URLSearchParams(query);refused.delete("resource");
      for(const value of resource)refused.append("resource",value);
      return f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${refused}`,{redirect:"manual",
        headers:{Cookie:f.cookies.get("member")!,...(navigation?{"Sec-Fetch-Dest":"document"}:{})}});
    };
    const former=["https://design.example.test/former-path"];
    for(const resource of [former,[RESOURCE,OTHER_RESOURCE]]) {
      const page=await start(resource,true);
      expect(page.status).toBe(400);
      expect(page.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(page.headers.get("Location")).toBeNull();
      expect((await page.text()).includes('data-error-code="runtime_address_unknown"')).toBe(resource===former);
      const protocol=await start(resource,false);
      expect(protocol.status).toBe(400);
      expect(await protocol.json()).toEqual({error:"invalid_request"});
    }
  } finally {await f.dispose();}
},20000);

it("rejects wrong scope, redirect and PKCE, and preserves current permission checks across regrant",async()=>{
  const f=await oauthFixture();try {
    const current=await authorizedTokens(f),pending=await pendingConsent(f);
    for(const [field,value] of [["scope","other"],["scope",""],["redirect_uri","http://127.0.0.1:1234/other"],["code_challenge_method","plain"],["resource","https://unregistered.example.test/mcp"]]) {
      const query=new URLSearchParams(pending.query);query.set(field!,value!);
      expect((await f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${query}`,{headers:{Cookie:f.cookies.get("member")!},redirect:"manual"})).status).toBe(400);
    }
    const access=(state:string,revision:number)=>f.runtime.dispatchFetch("https://api.trustedtunnel.app/admin/runtime-installations/google-stitch/access/member",{method:"PUT",headers:{Authorization:"Bearer synthetic-operator","Content-Type":"application/json"},body:JSON.stringify({state,expectedRevision:revision,expiresAt:null})});
    expect((await access("revoked",1)).status).toBe(200);
    expect((await resourceRequest(f,current.tokens.access_token)).status).toBe(401);
    expect((await access("granted",2)).status).toBe(200);
    expect((await resourceRequest(f,current.tokens.access_token)).status).toBe(401);
    expect((await pending.decide()).status).toBe(403);
    const fresh=await authorizedTokens(f);
    expect((await resourceRequest(f,fresh.tokens.access_token)).status).toBe(200);
    const unchecked=await pendingConsent(f),allowed=await unchecked.decide();
    const input={grant_type:"authorization_code",client_id:unchecked.clientId,resource:RESOURCE,code:new URL(allowed.headers.get("Location")!).searchParams.get("code")!,redirect_uri:unchecked.query.get("redirect_uri")!,code_verifier:unchecked.verifier};
    const broken=await tokenRequest(f,{...input,code_verifier:"b".repeat(43)});
    expect(broken.status).toBe(400);
    expect((await tokenRequest(f,input)).status).toBe(400);
    expect((await resourceRequest(f,fresh.tokens.access_token)).status).toBe(200);
  } finally {await f.dispose();}
},20000);

it("checks expiry without waiting for cleanup and retains replay tombstones while descendants are live",async()=>{
  const f=await oauthFixture();try {
    const current=await authorizedTokens(f);
    expect((await f.expire("access",current.tokens.access_token)).status).toBe(200);
    expect((await resourceRequest(f,current.tokens.access_token)).status).toBe(401);
    const rotated=await tokenRequest(f,{grant_type:"refresh_token",client_id:current.clientId,resource:RESOURCE,refresh_token:current.tokens.refresh_token});
    expect(rotated.status).toBe(200);
    const tokens=await rotated.json() as {access_token:string;refresh_token:string};
    expect((await resourceRequest(f,tokens.access_token)).status).toBe(200);
    await f.expire("code",current.body.code);
    await f.expire("refresh",current.tokens.refresh_token);
    expect((await f.expire("clean")).status).toBe(200);
    expect((await tokenRequest(f,current.body)).status).toBe(400);
    expect((await resourceRequest(f,tokens.access_token)).status).toBe(401);
    const fresh=await authorizedTokens(f);
    await f.expire("family",fresh.clientId);
    expect((await resourceRequest(f,fresh.tokens.access_token)).status).toBe(401);
    expect((await tokenRequest(f,{grant_type:"refresh_token",client_id:fresh.clientId,resource:RESOURCE,refresh_token:fresh.tokens.refresh_token})).status).toBe(400);
    const pending=await pendingConsent(f);await f.expire("pending",pending.target.pathname.split("/").at(-1)!);
    expect((await pending.decide()).status).toBe(400);
  } finally {await f.dispose();}
},20000);

it("cleans a large ended family in bounded batches and retains ownership until its records are gone",async()=>{
  const f=await oauthFixture();try {
    const ended=await authorizedTokens(f);
    const seeded=await f.expire("backlog",ended.clientId);expect(seeded.status).toBe(200);
    const {family}=await seeded.json() as {family:string};
    await f.expire("family",ended.clientId);
    const live=await authorizedTokens(f,OTHER_RESOURCE);
    // Stable child ownership survives removal of the parent row. Counting via
    // an existing parent would falsely report orphaned records as cleaned.
    const inventory=async()=>await (await f.expire("inventory",family)).json() as {families:number;codes:number;refresh:number;access:number};
    const before=await inventory();expect(before).toEqual({families:1,codes:514,refresh:514,access:514});
    expect((await f.expire("clean")).status).toBe(200);
    const first=await inventory();
    expect(first.families).toBe(1);
    expect(before.codes-first.codes).toBeLessThanOrEqual(256);
    expect(before.refresh-first.refresh).toBeLessThanOrEqual(256);
    expect(before.access-first.access).toBeLessThanOrEqual(512);
    expect(first.codes).toBeLessThan(before.codes);
    expect(first.refresh).toBeLessThan(before.refresh);
    expect(first.access).toBeLessThan(before.access);
    expect((await resourceRequest(f,ended.tokens.access_token)).status).toBe(401);
    expect((await tokenRequest(f,ended.body)).status).toBe(400);
    expect((await resourceRequest(f,live.tokens.access_token,OTHER_RESOURCE)).status).toBe(200);
    // Later bounded invocations converge; cleanup never becomes authorization.
    for(let n=0;n<3;n++) {
      expect((await f.expire("clean")).status).toBe(200);
      const next=await inventory();
      if(next.codes+next.refresh+next.access>0)expect(next.families).toBe(1);
    }
    expect(await inventory()).toEqual({families:0,codes:0,refresh:0,access:0});
    expect((await resourceRequest(f,live.tokens.access_token,OTHER_RESOURCE)).status).toBe(200);
  } finally {await f.dispose();}
},20000);

it("counts malformed registration attempts against the durable UTC-hour limit",async()=>{
  const f=await oauthFixture();try {
    const invalid=()=>f.runtime.dispatchFetch(`${ISSUER}/runtime/register`,{method:"POST",headers:{"Content-Type":"application/json"},body:"{"});
    for(let n=0;n<100;n++)expect((await invalid()).status).toBe(400);
    expect((await invalid()).status).toBe(429);
  } finally {await f.dispose();}
},20000);

it("counts malformed token requests with an unambiguous registered client ID",async()=>{
  const f=await oauthFixture();try {
    const authorized=await authorizedTokens(f);
    const malformed=()=>tokenRequest(f,{client_id:authorized.clientId,grant_type:"refresh_token",resource:RESOURCE,unsupported_field:"ignored"});
    // The successful initial exchange already consumed one attempt in this minute.
    for(let n=0;n<29;n++)expect((await malformed()).status).toBe(400);
    expect((await malformed()).status).toBe(429);
  } finally {await f.dispose();}
},20000);

it("enforces actual granted scope, not merely the published scope advertisement",async()=>{
  const f=await oauthFixture();try {
    const authorized=await authorizedTokens(f);
    expect((await f.expire("scope",authorized.clientId)).status).toBe(200);
    const result=await resourceRequest(f,authorized.tokens.access_token);
    expect(result.status).toBe(403);
    expect(result.headers.get("WWW-Authenticate")?.includes('error="insufficient_scope"')).toBe(true);
    expect((await tokenRequest(f,{grant_type:"refresh_token",client_id:authorized.clientId,refresh_token:authorized.tokens.refresh_token,resource:RESOURCE})).status).toBe(400);
  } finally {await f.dispose();}
},20000);

it("preserves authority through same-account rotation, but rejects pre-login rebind and disabled subjects",async()=>{
  const f=await oauthFixture();try {
    const a=await authorizedTokens(f);
    expect((await f.admin("google-stitch",{action:"supply",expectedRevision:3,operationId:"same-proof",authority:"same",material:"synthetic-rotated"})).status).toBe(200);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(200);
    const anonymous=await pendingConsent(f,RESOURCE,undefined,null);
    const requiresLogin=await f.runtime.dispatchFetch(anonymous.target.href,{headers:{Cookie:anonymous.cookie},redirect:"manual"});
    expect(requiresLogin.status).toBe(303);
    expect(new URL(requiresLogin.headers.get("Location")!,ISSUER).searchParams.get("return")).toBe(anonymous.target.pathname);
    expect((await f.admin("google-stitch",{action:"supply",expectedRevision:4,operationId:"rebind-proof",authority:"rebind",material:"synthetic-other-authority"})).status).toBe(200);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(401);
    const stale=await f.runtime.dispatchFetch(anonymous.target.href,{headers:{Cookie:`${f.cookies.get("member")}; ${anonymous.cookie}`}});
    expect(stale.status).toBe(403);
    const invalidReview=await stale.text();
    expect(invalidReview.includes(anonymous.clientId)).toBe(false);
    expect(invalidReview.includes(RESOURCE)).toBe(false);
    const fresh=await authorizedTokens(f);
    const status=(value:string)=>f.runtime.dispatchFetch("https://api.trustedtunnel.app/admin/users/member/status",{method:"POST",headers:{Authorization:"Bearer synthetic-operator","Content-Type":"application/json"},body:JSON.stringify({status:value})});
    expect((await status("disabled")).status).toBe(200);
    expect((await resourceRequest(f,fresh.tokens.access_token)).status).toBe(401);
    expect((await status("active")).status).toBe(200);
    expect((await resourceRequest(f,fresh.tokens.access_token)).status).toBe(401);
  } finally {await f.dispose();}
},20000);

it("never extends the absolute family deadline and fails closed when current D1 authority is unavailable",async()=>{
  const f=await oauthFixture();try {
    const authorized=await authorizedTokens(f);
    const inventory=await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get("member")!}});
    const data=await inventory.json() as {consents:{expires_at:string}[]};
    const deadline=Date.parse(data.consents[0]!.expires_at);
    await f.expire("time",String(deadline-60000));
    const result=await tokenRequest(f,{grant_type:"refresh_token",client_id:authorized.clientId,refresh_token:authorized.tokens.refresh_token,resource:RESOURCE});
    expect(result.status).toBe(200);
    const rotated=await result.json() as {access_token:string;refresh_token:string;expires_in:number};
    expect(rotated.expires_in).toBe(60);
    await f.db.prepare("DROP TABLE runtime_installation_access").run();
    expect((await resourceRequest(f,rotated.access_token)).status).toBe(503);
    await f.expire("time",String(deadline+1000));
    expect((await resourceRequest(f,rotated.access_token)).status).toBe(401);
    expect((await tokenRequest(f,{grant_type:"refresh_token",client_id:authorized.clientId,refresh_token:rotated.refresh_token,resource:RESOURCE})).status).toBe(400);
  } finally {await f.dispose();}
},20000);

// A client registers once and reuses its client ID (ChatGPT does). Accept a new
// authorization through that ID after its token family ends; reject reviving the
// ended family, an unused registration past 24 hours, and a registration whose
// last issuance is past the registration horizon. Storage layout is not the oracle.
it("keeps a used registration past its token family so the same client can authorize again",async()=>{
  const f=await oauthFixture();try {
    const DAY=86400000;
    const a=await authorizedTokens(f),b=await authorizedTokens(f);
    const unused=await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/register`,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({client_name:"Synthetic client",redirect_uris:["http://127.0.0.1:9/callback"],token_endpoint_auth_method:"none"})})).json() as {client_id:string};
    const inventory=await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get("member")!}})).json() as {consents:{client_id:string;expires_at:string}[]};
    const deadline=Date.parse(inventory.consents.find(c=>c.client_id===a.clientId)!.expires_at);
    // A lapsed registration is reconnected through consent; a kept one is reviewed under its registered name.
    const review=async(clientId:string)=>{
      const pending=await pendingConsent(f,RESOURCE,clientId);
      const page=await (await f.runtime.dispatchFetch(pending.target.href,{headers:{Cookie:pending.cookie}})).text();
      return page.includes("重新连接这个客户端")?"reconnect":page.includes("Synthetic client")?"registered":"unknown";
    };
    // Console sessions are shorter than a family; the member signs in again at each later time.
    const travel=async(time:number)=>{
      await f.expire("time",String(time));await f.expire("clean");
      f.cookies.set("member",`__Host-agency-console=${await createConsoleSession(f.env,{id:"member",email:"member@example.test",sessionEpoch:0},new Date(time))}`);
    };
    await travel(deadline+1000);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(401);
    const ended={grant_type:"refresh_token",client_id:a.clientId,refresh_token:a.tokens.refresh_token,resource:RESOURCE};
    expect((await tokenRequest(f,ended)).status).toBe(400);
    expect(await review(unused.client_id)).toBe("reconnect");
    const renewed=await authorizedTokens(f,RESOURCE,"member",a.clientId);
    expect((await resourceRequest(f,renewed.tokens.access_token)).status).toBe(200);
    expect((await tokenRequest(f,ended)).status).toBe(400);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(401);
    // b's last issuance was at its consent, 30 days before its family deadline.
    await travel(deadline-30*DAY+90*DAY+60000);
    expect(await review(b.clientId)).toBe("reconnect");
    expect(await review(a.clientId)).toBe("registered");
  } finally {await f.dispose();}
},20000);

// A grant that no longer matches current authority is an invalid token: the
// challenge lets the same client authorize again. Reject a challenge-free 403,
// a JSON refusal shown to the person at the authorization start, and reviving
// the old grant once access returns.
it("challenges a grant that lost current authority and lets the same client authorize again",async()=>{
  const f=await oauthFixture();try {
    const current=await authorizedTokens(f);
    const access=(state:string,revision:number)=>f.runtime.dispatchFetch("https://api.trustedtunnel.app/admin/runtime-installations/google-stitch/access/member",{method:"PUT",headers:{Authorization:"Bearer synthetic-operator","Content-Type":"application/json"},body:JSON.stringify({state,expectedRevision:revision,expiresAt:null})});
    expect((await access("revoked",1)).status).toBe(200);
    const lost=await resourceRequest(f,current.tokens.access_token);
    expect(lost.status).toBe(401);
    expect(await lost.json()).toEqual({error:"invalid_token"});
    expect(lost.headers.get("WWW-Authenticate")).toBe('Bearer resource_metadata="https://design.example.test/.well-known/oauth-protected-resource/google-stitch", error="invalid_token"');
    const refused=await f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${current.query}`,{headers:{Cookie:f.cookies.get("member")!,"Sec-Fetch-Dest":"document"},redirect:"manual"});
    expect(refused.status).toBe(403);
    expect(refused.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect((await refused.text()).includes('data-error-code="runtime_access_missing"')).toBe(true);
    expect((await access("granted",2)).status).toBe(200);
    const renewed=await authorizedTokens(f,RESOURCE,"member",current.clientId);
    expect((await resourceRequest(f,renewed.tokens.access_token)).status).toBe(200);
    expect((await resourceRequest(f,current.tokens.access_token)).status).toBe(401);
  } finally {await f.dispose();}
},20000);

// Each OAuth step records where it failed with a fixed reason, so a client-side
// "Internal error" can be placed. Reject logs that carry client IDs, codes,
// tokens or redirect URIs, and a step that leaves no trace.
// A client whose registration lapsed (ChatGPT never registers again) presents
// its old identifier: consent registers it again instead of a dead end. Reject
// registering on deny, accepting a non-issued identifier shape or an unusable
// callback, and letting a later request move the re-registered callback.
it("reconnects a client whose registration lapsed only after the member allows it",async()=>{
  const f=await oauthFixture();try {
    const lapsed="3f9c2a1b-7d4e-4c81-9a2f-0b6e5d8c1a47";
    const denied=await pendingConsent(f,RESOURCE,lapsed);
    const page=await (await f.runtime.dispatchFetch(denied.target.href,{headers:{Cookie:denied.cookie}})).text();
    expect(page).toContain("重新连接这个客户端");
    expect(page).toContain(lapsed);
    // The lapsed client's own name is gone; it is named for the host its codes go to.
    expect(page).toContain("127.0.0.1:1234 的客户端");
    const refusal=await denied.decide("deny");
    expect(new URL(refusal.headers.get("Location")!).searchParams.get("error")).toBe("access_denied");
    expect(await (await tokenRequest(f,{grant_type:"refresh_token",client_id:lapsed,refresh_token:"x",resource:RESOURCE})).json()).toEqual({error:"invalid_client"});
    const reconnected=await authorizedTokens(f,RESOURCE,"member",lapsed);
    expect((await resourceRequest(f,reconnected.tokens.access_token)).status).toBe(200);
    const inventory=await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get("member")!}})).json() as {consents:{client_id:string;client_name:string}[]};
    expect(inventory.consents.find(consent=>consent.client_id===lapsed)?.client_name).toBe("127.0.0.1:1234 的客户端");
    const again=await pendingConsent(f,RESOURCE,lapsed);
    expect(await (await f.runtime.dispatchFetch(again.target.href,{headers:{Cookie:again.cookie}})).text()).not.toContain("重新连接这个客户端");
    const start=(clientId:string,redirect:string)=>{
      const query=new URLSearchParams(again.query);query.set("client_id",clientId);query.set("redirect_uri",redirect);
      return f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${query}`,{headers:{Cookie:f.cookies.get("member")!},redirect:"manual"}) as Promise<Response>;
    };
    for(const [clientId,redirect] of [[lapsed,"https://other.example.test/callback"],["unknown-client","https://chatgpt.example.test/callback"],
      ["5e6f7a8b-1c2d-4e3f-8a9b-0c1d2e3f4a5b","http://chatgpt.example.test/callback"]] as const) {
      const rejected=await start(clientId,redirect);
      expect(rejected.status).toBe(400);await rejected.body?.cancel();
    }
  } finally {await f.dispose();}
},20000);

// The member sees the latest request Relay refused for a client, with its
// reason, until that client authorizes again. Reject losing an ended family to
// cleanup, recording routine unknown tokens, and a refusal that outlives the reconnect.
it("shows the member the latest refusal for a client until it reconnects",async()=>{
  const f=await oauthFixture();try {
    const DAY=86400000;
    const rejections=async()=>(await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/integrations`,{headers:{Cookie:f.cookies.get("member")!}})).json() as {rejections:unknown[]}).rejections;
    const a=await authorizedTokens(f);
    expect((await resourceRequest(f,"unknown-token")).status).toBe(401);
    expect(await rejections()).toEqual([]);
    const access=(state:string,revision:number)=>f.runtime.dispatchFetch("https://api.trustedtunnel.app/admin/runtime-installations/google-stitch/access/member",{method:"PUT",headers:{Authorization:"Bearer synthetic-operator","Content-Type":"application/json"},body:JSON.stringify({state,expectedRevision:revision,expiresAt:null})});
    await access("revoked",1);await access("granted",2);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(401);
    expect(await rejections()).toEqual([{installation:"google-stitch",client_id:expect.any(String),client_name:"Synthetic client",rejected_at:expect.any(String),reason:"authority_changed"}]);
    const b=await authorizedTokens(f,RESOURCE,"member",a.clientId);
    expect(await rejections()).toEqual([]);
    const inventory=await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get("member")!}})).json() as {consents:{expires_at:string}[]};
    const later=Date.parse(inventory.consents[0]!.expires_at)+DAY;
    await f.expire("time",String(later));await f.expire("clean");
    f.cookies.set("member",`__Host-agency-console=${await createConsoleSession(f.env,{id:"member",email:"member@example.test",sessionEpoch:0},new Date(later))}`);
    const ended=await tokenRequest(f,{grant_type:"refresh_token",client_id:b.clientId,refresh_token:b.tokens.refresh_token,resource:RESOURCE});
    expect(await ended.json()).toEqual({error:"invalid_grant"});
    expect(await rejections()).toEqual([expect.objectContaining({reason:"family_ended",rejected_at:new Date(later).toISOString()})]);
    await authorizedTokens(f,RESOURCE,"member",b.clientId);
    expect(await rejections()).toEqual([]);
  } finally {await f.dispose();}
},20000);

it("records each OAuth step outcome with a fixed reason and no protocol material",async()=>{
  const f=await oauthFixture(undefined,{captureMcpLogs:true});try {
    const logs=async()=>(await (await f.expire("mcp-logs")).json() as Array<Record<string,unknown>>).filter(entry=>entry.stage==="oauth");
    const grant=await authorizedTokens(f);
    const issued=await logs();
    expect(issued).toEqual([
      {event:"runtime_mcp",stage:"oauth",step:"register",http_status:201},
      {event:"runtime_mcp",stage:"oauth",step:"authorize",connector:"google.stitch",http_status:303},
      {event:"runtime_mcp",stage:"oauth",step:"consent",connector:"google.stitch",http_status:200},
      {event:"runtime_mcp",stage:"oauth",step:"consent",connector:"google.stitch",http_status:303},
      {event:"runtime_mcp",stage:"oauth",step:"token",http_status:200,grant_type:"authorization_code"},
    ].map(entry=>expect.objectContaining(entry)));
    const query=new URLSearchParams(grant.query);query.set("client_id","unknown-client");
    await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${query}`,{redirect:"manual"})).body?.cancel();
    const inventory=await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get("member")!}})).json() as {consents:{expires_at:string}[]};
    await f.expire("time",String(Date.parse(inventory.consents[0]!.expires_at)+1000));
    const refresh={grant_type:"refresh_token",client_id:grant.clientId,refresh_token:grant.tokens.refresh_token,resource:RESOURCE};
    await (await tokenRequest(f,refresh)).body?.cancel();
    await (await tokenRequest(f,{...refresh,client_id:"00000000-0000-4000-8000-000000000000"})).body?.cancel();
    const failed=await logs();
    expect(failed).toEqual([
      expect.objectContaining({step:"authorize",http_status:400,error:"invalid_request",reason:"client_unknown"}),
      expect.objectContaining({step:"token",http_status:400,error:"invalid_grant",reason:"family_ended",grant_type:"refresh_token"}),
      expect.objectContaining({step:"token",http_status:400,error:"invalid_client",reason:"client_unknown",grant_type:"refresh_token"}),
    ]);
    const text=JSON.stringify([...issued,...failed]);
    for(const secret of [grant.clientId,grant.body.code,grant.tokens.access_token,grant.tokens.refresh_token,"127.0.0.1"])expect(text.includes(secret)).toBe(false);
  } finally {await f.dispose();}
},20000);

it("retains token and replay authority across a real storage restart",async()=>{
  const directory=await mkdtemp(join(tmpdir(),"relay-oauth-state-"));
  let f:Awaited<ReturnType<typeof oauthFixture>>|undefined;
  try {
    f=await oauthFixture(directory);const grant=await authorizedTokens(f);
    await f.dispose();f=await oauthFixture(directory);
    expect((await resourceRequest(f,grant.tokens.access_token)).status).toBe(200);
    expect((await tokenRequest(f,grant.body)).status).toBe(400);
    expect((await resourceRequest(f,grant.tokens.access_token)).status).toBe(401);
  } finally {await f?.dispose();await rm(directory,{recursive:true,force:true});}
},20000);

it("keeps Deny, console role and alternate credential domains distinct from Runtime consent",async()=>{
  const f=await oauthFixture();try {
    const pending=await pendingConsent(f);
    const denied=await pending.decide("deny");expect(denied.status).toBe(303);
    const callback=new URL(denied.headers.get("Location")!);
    expect(callback.searchParams.get("error")).toBe("access_denied");
    expect(callback.searchParams.has("code")).toBe(false);
    expect((await pending.decide()).status).toBe(400);
    expect(await (await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get("member")!}})).json()).toEqual({consents:[]});
    const admin=await f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${pending.query}`,{headers:{Cookie:f.cookies.get("admin")!},redirect:"manual"});
    expect(admin.status).toBe(403);
    for(const token of ["synthetic-operator","cfwd_synthetic_provider_key_not_oauth","synthetic-feishu-token-not-oauth","synthetic-upstream-token-not-oauth"])expect((await resourceRequest(f,token)).status).toBe(401);
    expect((await f.runtime.dispatchFetch(RESOURCE,{method:"POST",headers:{Cookie:f.cookies.get("member")!},body:"{}"})).status).toBe(401);
  } finally {await f.dispose();}
},20000);

it("keeps a pending consent usable after a member frees a client authorization slot",async()=>{
  const f=await oauthFixture();try {
    for(let i=0;i<5;i++)await authorizedTokens(f);
    const pending=await pendingConsent(f);
    const full=await pending.decide();
    expect(full.status).toBe(429);
    const limited=await full.text();
    expect(limited.includes(`href="${pending.target.pathname}"`)).toBe(true);
    for(const value of [pending.clientId,RESOURCE,"member@example.test"])expect(limited.includes(value)).toBe(true);
    const headers={Cookie:f.cookies.get("member")!,Origin:ISSUER};
    const inventory=await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers});
    const {consents}=await inventory.json() as {consents:{id:string}[]};
    expect(consents).toHaveLength(5);
    const revoked=await f.runtime.dispatchFetch(`${ISSUER}/runtime/clients/${consents[0]!.id}`,{method:"DELETE",headers});
    expect(revoked.status).toBe(200);
    await pending.review();
    const allowed=await pending.decide();
    expect(allowed.status).toBe(303);
    expect(new URL(allowed.headers.get("Location")!).searchParams.has("code")).toBe(true);
  } finally {await f.dispose();}
},20000);

it("lists only the member's client consents and revokes one without revoking another",async()=>{
  const f=await oauthFixture();try {
    const a=await authorizedTokens(f),b=await authorizedTokens(f,OTHER_RESOURCE);
    const list=(member:string)=>f.runtime.dispatchFetch(`${ISSUER}/runtime/clients`,{headers:{Cookie:f.cookies.get(member)!}});
    const inventory=await list("member");expect(inventory.status).toBe(200);
    const data=await inventory.json() as {consents:{id:string;client_id:string;resource:string}[]};
    expect(data.consents.map(c=>c.resource).sort()).toEqual([RESOURCE,OTHER_RESOURCE].sort());
    expect(await (await list("other")).json()).toEqual({consents:[]});
    const id=data.consents.find(c=>c.client_id===a.clientId)!.id;
    const revoke=(member:string,origin:string)=>f.runtime.dispatchFetch(`${ISSUER}/runtime/clients/${id}`,{method:"DELETE",headers:{Cookie:f.cookies.get(member)!,Origin:origin}});
    expect((await revoke("other",ISSUER)).status).toBe(404);
    expect((await revoke("member","https://foreign.example.test")).status).toBe(403);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(200);
    expect((await revoke("member",ISSUER)).status).toBe(200);
    expect((await resourceRequest(f,a.tokens.access_token)).status).toBe(401);
    expect((await resourceRequest(f,b.tokens.access_token,OTHER_RESOURCE)).status).toBe(200);
    expect((await resourceRequest(f,b.tokens.access_token)).status).toBe(401);
  } finally {await f.dispose();}
},20000);

// Accept only an explicit browser decision and usable scoped token. Reject a
// missing browser transaction; registry/storage layout is not the oracle.
it("requires explicit member consent before the library issues a resource-bound token",async()=>{
  const f=await oauthFixture();try {
    const registration=await f.runtime.dispatchFetch(`${ISSUER}/runtime/register`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({client_name:"Synthetic <client>",redirect_uris:["http://127.0.0.1:9/callback"],token_endpoint_auth_method:"none"})});
    const client=await registration.json() as {client_id:string};
    const verifier="v".repeat(43);
    const query=new URLSearchParams({response_type:"code",client_id:client.client_id,redirect_uri:"http://127.0.0.1:1234/callback",resource:RESOURCE,scope:"runtime.use",state:"synthetic-state",code_challenge:createHash("sha256").update(verifier).digest("base64url"),code_challenge_method:"S256"});
    const begun=await f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${query}`,{headers:{Cookie:f.cookies.get("member")!},redirect:"manual"});
    expect(begun.status).toBe(303);
    const target=new URL(begun.headers.get("Location")!,ISSUER);
    expect(target.pathname.startsWith("/runtime/consent/")&& !target.search).toBe(true);
    const binding=begun.headers.get("Set-Cookie")!.split(";",1)[0]!;
    const cookie=`${f.cookies.get("member")}; ${binding}`;
    const shown=await f.runtime.dispatchFetch(target.href,{headers:{Cookie:cookie}});
    const html=await shown.text();
    expect(shown.status).toBe(200);
    expect(shown.headers.get("Content-Security-Policy")?.includes("frame-ancestors 'none'")).toBe(true);
    // Preserve native same-origin POST Origin without leaking a referrer to the
    // loopback client callback; the actual browser journey proves the latter.
    expect(shown.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(html.includes("Synthetic &lt;client&gt;")&&!html.includes("<client>")).toBe(true);
    expect(html.includes(RESOURCE)&&html.includes("runtime.use")&&html.includes("允许")&&html.includes("拒绝")).toBe(true);
    for(const value of [client.client_id,"http://127.0.0.1:1234","member@example.test"])expect(html.includes(value)).toBe(true);
    expect(html.includes("http://127.0.0.1:1234/callback")).toBe(false);
    expect(html.includes("synthetic-state")).toBe(false);
    const decide=(cookies:string)=>f.runtime.dispatchFetch(target.href,{method:"POST",headers:{Cookie:cookies,Origin:ISSUER,"Content-Type":"application/x-www-form-urlencoded"},body:"decision=allow",redirect:"manual"});
    expect((await decide(f.cookies.get("member")!)).status).toBe(403);
    const allowed=await decide(cookie);
    expect(allowed.status).toBe(303);
    const callback=new URL(allowed.headers.get("Location")!);
    expect(callback.origin).toBe("http://127.0.0.1:1234");
    expect(callback.searchParams.get("state")).toBe("synthetic-state");
    const exchanged=await f.runtime.dispatchFetch(`${ISSUER}/runtime/token`,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",client_id:client.client_id,code:callback.searchParams.get("code")!,redirect_uri:query.get("redirect_uri")!,resource:RESOURCE,code_verifier:verifier}).toString()});
    expect(exchanged.status).toBe(200);
    const tokens=await exchanged.json() as {access_token:string;refresh_token:string;scope:string};
    expect(typeof tokens.access_token==="string"&&typeof tokens.refresh_token==="string"&&tokens.scope==="runtime.use").toBe(true);
    const use=await f.runtime.dispatchFetch(RESOURCE,{method:"POST",headers:{Authorization:`Bearer ${tokens.access_token}`,"Content-Type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})});
    expect(use.status).toBe(200);
    expect((await use.json() as {result:{tools:{name:string}[]}}).result.tools.map(t=>t.name)).toEqual(["synthetic_probe"]);
  } finally {await f.dispose();}
},20000);

/** A registration whose JSON encoding is exactly `size` bytes; unrecognized metadata is ignored. */
function registrationOfSize(size:number):string {
  const base={client_name:"Synthetic client",redirect_uris:["http://127.0.0.1:9/callback"],token_endpoint_auth_method:"none",padding:""};
  return JSON.stringify({...base,padding:"x".repeat(size-JSON.stringify(base).length)});
}

/** Sends a registration over a raw socket so the body can arrive late or not at all. */
function streamedRegistration(f:OAuthFixture,send:(request:ClientRequest)=>Promise<void>):Promise<{status:number;body:unknown;uploadEnded:boolean}> {
  return new Promise((resolve,reject)=>{
    void (f.runtime.ready as Promise<URL>).then(entry=>{
      const request=httpRequest(new URL("/runtime/register",entry),{method:"POST",
        headers:{"Content-Type":"application/json","MF-Original-URL":`${f.issuer}/runtime/register`}},response=>{
        const uploadEnded=request.writableEnded;
        const chunks:Buffer[]=[];
        response.on("data",chunk=>chunks.push(chunk));
        response.on("end",()=>{
          request.destroy();
          resolve({status:response.statusCode??0,body:JSON.parse(Buffer.concat(chunks).toString()),uploadEnded});
        });
        response.on("error",reject);
      });
      request.on("error",reject);
      send(request).catch(reject);
    },reject);
  });
}

it("bounds an OAuth request body by size and by arrival time, and admits a body within both",async()=>{
  const f=await oauthFixture();try {
    const register=(body:string)=>f.runtime.dispatchFetch(`${ISSUER}/runtime/register`,{method:"POST",headers:{"Content-Type":"application/json"},body}) as Promise<Response>;
    const atLimit=registrationOfSize(8192);
    expect(new TextEncoder().encode(atLimit).byteLength).toBe(8192);
    const admitted=await register(atLimit);
    expect(admitted.status).toBe(201);
    expect(typeof (await admitted.json() as {client_id?:unknown}).client_id).toBe("string");
    const oversize=await register(registrationOfSize(8193));
    expect(oversize.status).toBe(400);
    expect(await oversize.json()).toEqual({error:"invalid_request"});

    const late=await streamedRegistration(f,async request=>{
      request.write(atLimit.slice(0,1));
      await new Promise(resolve=>setTimeout(resolve,200));
      request.end(atLimit.slice(1));
    });
    expect(late.status).toBe(201);
    const stalled=await streamedRegistration(f,async request=>{request.write(atLimit.slice(0,1));});
    expect({status:stalled.status,body:stalled.body,uploadEnded:stalled.uploadEnded})
      .toEqual({status:400,body:{error:"invalid_request"},uploadEnded:false});
  } finally {await f.dispose();}
},20000);

it("accepts an IPv6 loopback callback on any port and rejects a plain-HTTP callback off loopback",async()=>{
  const f=await oauthFixture();try {
    const register=(redirect:string)=>f.runtime.dispatchFetch(`${ISSUER}/runtime/register`,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({client_name:"Synthetic client",redirect_uris:[redirect],token_endpoint_auth_method:"none"})}) as Promise<Response>;
    for(const redirect of ["http://example.test/cb","http://192.0.2.1:9/cb","http://[::2]:9/cb"]) {
      const rejected=await register(redirect);
      expect(rejected.status,redirect).toBe(400);
      expect(await rejected.json()).toEqual({error:"invalid_client_metadata"});
    }
    const registered=await register("http://[::1]:9/cb");
    expect(registered.status).toBe(201);
    const client=await registered.json() as {client_id:string;redirect_uris:string[]};
    expect(client.redirect_uris).toEqual(["http://[::1]:9/cb"]);

    const pending=await pendingConsent(f,RESOURCE,client.client_id,"member","http://[::1]:43111/cb");
    for(const redirect of ["http://127.0.0.1:43111/cb","http://[::1]:43111/other","https://[::1]:43111/cb"]) {
      const query=new URLSearchParams(pending.query);query.set("redirect_uri",redirect);
      const rejected=await f.runtime.dispatchFetch(`${ISSUER}/runtime/authorize?${query}`,{headers:{Cookie:f.cookies.get("member")!},redirect:"manual"});
      expect(rejected.status,redirect).toBe(400);
      await rejected.body?.cancel();
    }
    const decision=await pending.decide("allow",ISSUER,await pending.review());
    expect(decision.status).toBe(303);
    const callback=new URL(decision.headers.get("Location")!);
    expect(`${callback.origin}${callback.pathname}`).toBe("http://[::1]:43111/cb");
    const exchanged=await tokenRequest(f,{grant_type:"authorization_code",client_id:client.client_id,code:callback.searchParams.get("code")!,
      redirect_uri:"http://[::1]:43111/cb",resource:RESOURCE,code_verifier:pending.verifier});
    expect(exchanged.status).toBe(200);
    const tokens=await exchanged.json() as {access_token:string};
    expect((await resourceRequest(f,tokens.access_token)).status).toBe(200);
  } finally {await f.dispose();}
},20000);
