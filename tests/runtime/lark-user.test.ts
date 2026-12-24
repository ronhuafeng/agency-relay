import {JSDOM} from "jsdom";
import {createHash} from "node:crypto";
import {expect,it,vi} from "vitest";
import {authorizedTokens,ISSUER,oauthFixture,pendingConsent,RESOURCE,tokenRequest} from "./oauth-fixture";
import {larkToolPage} from "../../src/runtime/connectors/lark-doc/mcp";
import {larkTools} from "../../src/runtime/connectors/lark-doc/profile";
import {readLarkOpenApiDomains} from "../../src/runtime/connectors/lark-doc/openapi";

const resource=`${new URL(RESOURCE).origin}/feishu-docs`;
const callbackPath="/runtime/feishu-user/callback";
const memberPath="/runtime/feishu-user/lark-doc";
const scopes="offline_access search:docs:read wiki:wiki:readonly contact:user:search";
const tenantGrant="fixture-tenant";
const members=["member","other"] as const;
const calendar="calendar.v4.calendar.get";

it("returns every discoverable tool across bounded catalog pages",async()=>{
  const available=Array.from({length:5},(_,index)=>({name:`tool-${index}`,description:"x".repeat(80_000)}));
  const seen:string[]=[];
  let cursor:string|undefined="0";
  while(cursor!==undefined){
    const {response:reply,toolCount}=larkToolPage(1,available,Number(cursor));
    const result=(await reply.json() as {result:{tools:Array<{name:string}>;nextCursor?:string}}).result;
    expect(result.tools).toHaveLength(1);
    expect(toolCount).toBe(1);
    if(result.nextCursor!==undefined)expect(Number(result.nextCursor)).toBeGreaterThan(Number(cursor));
    seen.push(result.tools[0]!.name);
    cursor=result.nextCursor;
  }
  expect(seen).toEqual(available.map(tool=>tool.name));
});

it("enforces live tool switches, per-client review and UAT-first routing across refresh and disconnect",async()=>{
  const challenges=new Map<string,string>();
  const exchanges:string[]=[];
  const rotations:string[]=[];
  const apiActors:string[]=[];
  let finishInitialize:(()=>void)|undefined;
  let calendarScope=false;
  let appCalendarScope=false;
  let deleteScopes=false;
  let calendarProviderDenial=false;
  const calls:Array<{actor:string;method:string;tool?:string}>=[];
  let holdRotation=false;
  let markHeld!:()=>void;
  let release!:()=>void;
  const held=new Promise<void>(resolve=>{markHeld=resolve;});
  const untilReleased=new Promise<void>(resolve=>{release=resolve;});
  const credentials=(member:string,version:number)=>({code:0,access_token:`fixture-access-${member}-${version}`,
    refresh_token:`fixture-refresh-${member}-${version}`,expires_in:version===0?30:version===1?120:7200,refresh_token_expires_in:86400,
    scope:member==="member"?`${scopes} docx:document:readonly task:task:read im:chat:read${calendarScope?" calendar:calendar:read":""}${deleteScopes?" calendar:exchange.bindings:delete":""}`:scopes});
  const f=await oauthFixture(undefined,{unconfigured:true,captureMcpLogs:true,upstream:async request=>{
    const path=new URL(request.url).pathname;
    if(path.endsWith("/tenant_access_token/internal"))return Response.json({code:0,tenant_access_token:tenantGrant,expire:7200});
    if(path==="/oauth/v3/token") {
      const body=await request.json() as Record<string,string>;
      expect(body.grant_type).toBe("client_credentials");
      expect(body.client_id==="cli_journey"&&body.client_secret==="fixture-app-secret").toBe(true);
      return Response.json({code:0,access_token:"fixture-openapi-tenant",expires_in:10,
        scope:[appCalendarScope?"calendar:calendar:readonly":"",deleteScopes?"calendar:time_off:delete":""].filter(Boolean).join(" ")});
    }
    if(request.url==="https://open.feishu.cn/open-apis/authen/v2/oauth/token") {
      expect(request.headers.get("Content-Type")).toBe("application/json");
      const form=await request.json() as Record<string,string>;
      expect(form.client_id==="cli_journey"&&form.client_secret==="fixture-app-secret").toBe(true);
      if(form.grant_type==="authorization_code") {
        exchanges.push(form.code!);
        expect(createHash("sha256").update(form.code_verifier!).digest("base64url")===challenges.get(form.code!)).toBe(true);
        expect(form.redirect_uri).toBe(ISSUER+callbackPath);
        if(form.code==="exchange-failed")return Response.json({code:1},{status:503});
        return Response.json(credentials(form.code!,0));
      }
      const match=/^fixture-refresh-(member|other)-(\d+)$/.exec(form.refresh_token??"");
      expect(Boolean(match)).toBe(true);
      const member=match![1]!;
      const version=Number(match![2]);
      rotations.push(member);
      if(holdRotation&&member==="other"){markHeld();await untilReleased;}
      return Response.json(credentials(member,version+1));
    }
    if(path.endsWith("/user_info")) {
      const member=request.headers.get("Authorization")?.replace(/^Bearer fixture-access-|-0$/g,"");
      if(member==="no-email")return Response.json({code:0,data:{tenant_key:"fixture-tenant"}});
      return Response.json({code:0,data:{tenant_key:"fixture-tenant",enterprise_email:`${member==="wrong-account"?"other":member}@example.test`}});
    }
    if(path.startsWith("/open-apis/calendar/")) {
      expect(request.url).toBe("https://open.feishu.cn/open-apis/calendar/v4/calendars/calendar-example");
      expect(request.method).toBe("GET");
      expect(request.headers.has("X-Lark-MCP-Allowed-Tools")).toBe(false);
      const bearer=request.headers.get("Authorization")??"";
      apiActors.push(bearer==="Bearer fixture-openapi-tenant"?"app":/^Bearer fixture-access-member-\d+$/.test(bearer)?"member":"unexpected");
      if(calendarProviderDenial)return Response.json({code:99991672,error:{permission_violations:[
        {type:"action_scope_required",subject:"calendar:calendar:readonly"},
      ]}},{status:400});
      return Response.json({code:0,data:{calendar:{summary:"Synthetic calendar"}}});
    }
    expect(request.url).toBe("https://mcp.feishu.cn/mcp");
    const app=request.headers.get("X-Lark-MCP-TAT")===tenantGrant;
    const personal=request.headers.get("X-Lark-MCP-UAT");
    const member=/^fixture-access-(member|other)-[1-9]\d*$/.exec(personal??"")?.[1];
    expect(Boolean(app)!==Boolean(member)).toBe(true);
    expect(request.headers.has("Authorization")).toBe(false);
    const selected=request.headers.get("X-Lark-MCP-Allowed-Tools")?.split(",")??[];
    const rpc=await request.json() as {id:number;method:string;params?:{name?:string;protocolVersion?:string;arguments?:{query?:string}}};
    if(rpc.method==="initialize") {
      expect(app).toBe(true);
      expect(rpc.params?.protocolVersion).toBe("2025-11-25");
      const response=new TextEncoder().encode(JSON.stringify({jsonrpc:"2.0",id:rpc.id,
        result:{protocolVersion:"2025-03-26",capabilities:{tools:{}},serverInfo:{name:"Synthetic Feishu",version:"1"}}}));
      return new Response(new ReadableStream<Uint8Array>({
        start(controller){
          controller.enqueue(response);
          finishInitialize=()=>{finishInitialize=undefined;controller.close();};
        },
        cancel(){finishInitialize=undefined;},
      }),{headers:{"Content-Type":"application/json"}});
    }
    calls.push({actor:app?"app":member!,method:rpc.method,...(rpc.params?.name?{tool:rpc.params.name}:{})});
    if(rpc.method==="tools/list") {
      const names=[...selected,"update-doc"];
      return Response.json({jsonrpc:"2.0",id:rpc.id,result:{tools:names.map(name=>({name,inputSchema:{type:"object"}}))}});
    }
    expect(selected).toEqual([rpc.params?.name]);
    if(rpc.params?.arguments?.query==="forbidden")return new Response(null,{status:403});
    if(rpc.params?.arguments?.query==="synthetic-private-argument")return Response.json({jsonrpc:"2.0",id:rpc.id,
      result:{isError:true,content:[{type:"text",text:"synthetic-private-result"}]}});
    if(rpc.params?.arguments?.query==="missing-app-scope")return Response.json({code:99991672,error:{
      permission_violations:[{type:"action_scope_required",subject:"wiki:node:read"},
        {type:"action_scope_required",subject:"synthetic:private:field"}],
      log_id:"synthetic-private-provider-id"}},{status:403});
    if(rpc.params?.arguments?.query==="missing-member-scope")return Response.json({jsonrpc:"2.0",id:rpc.id,error:{
      code:-32000,data:{code:99991679,error:{permission_violations:[{type:"action_scope_required",subject:"wiki:node:read"}]}}}});
    if(rpc.params?.arguments?.query==="document-access-denied")return Response.json({jsonrpc:"2.0",id:rpc.id,result:{
      isError:true,content:[{type:"text",text:JSON.stringify({code:1770032,msg:"synthetic-private-document-detail"})}]}});
    return Response.json({jsonrpc:"2.0",id:rpc.id,result:{content:[]}});
  }});
  const session=(member:string)=>({Cookie:f.cookies.get(member)!});
  const write=(member:string,action:string,origin=ISSUER)=>f.runtime.dispatchFetch(`${ISSUER}${memberPath}/${action}`,{
    method:"POST",headers:{...session(member),Origin:origin},redirect:"manual"
  }) as Promise<Response>;
  const start=async(member:string,code=member,expectedScopes=scopes.split(" "))=>{
    const response=await write(member,"connect");
    expect(response.status).toBe(200);
    const html=await response.text();
    const href=html.match(/href="(https:\/\/accounts\.feishu\.cn\/[^"]+)"/)?.[1];
    expect(Boolean(href)).toBe(true);
    const query=new URL(href!.replaceAll("&amp;","&")).searchParams;
    expect(query.get("code_challenge_method")).toBe("S256");
    expect(query.get("scope")?.split(" ")).toEqual(expect.arrayContaining(expectedScopes));
    challenges.set(code,query.get("code_challenge")!);
    return ISSUER+callbackPath+"?"+new URLSearchParams({code,state:query.get("state")!});
  };
  const finish=async(url:string,member:string)=>{
    const response=await f.runtime.dispatchFetch(url,{headers:session(member),redirect:"manual"});
    await response.body?.cancel();
    expect(response.status).toBe(303);
    return response.headers.get("Location");
  };
  const rpc=(token:string,method:string,tool?:string,headers:Record<string,string>={},query="example")=>f.runtime.dispatchFetch(resource,{method:"POST",
    headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json","X-Lark-MCP-UAT":"forged","X-Lark-MCP-TAT":"forged",
      "X-Lark-MCP-Allowed-Tools":"update-doc",...headers},
    body:JSON.stringify({jsonrpc:"2.0",id:7,method,...(tool?{params:{name:tool,arguments:{query}}}:{})})
  }) as Promise<Response>;
  const status=async(response:Response)=>{await response.body?.cancel();return response.status;};
  const calendarCall=(token:string,calendarId:string)=>f.runtime.dispatchFetch(resource,{method:"POST",
    headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
    body:JSON.stringify({jsonrpc:"2.0",id:7,method:"tools/call",params:{name:calendar,arguments:{path:{calendar_id:calendarId}}}})
  }) as Promise<Response>;
  const names=async(response:Response)=>{
    expect(response.status).toBe(200);
    return (await response.json() as {result:{tools:Array<{name:string}>}}).result.tools.map(tool=>tool.name);
  };
  const mcpLogs=async()=>(await f.expire("mcp-logs","")).json();
  try {
    for(const change of [{action:"configure"},{action:"supply",authority:"rebind",operationId:"bind-app",expectedRevision:1,
      appId:"cli_journey",appSecret:"fixture-app-secret"},{action:"enable",operationId:"enable",expectedRevision:2}]) {
      expect(await status(await f.admin("lark-doc",change))).toBe(200);
    }
    for(const member of members) {
      const response=await f.runtime.dispatchFetch(`https://api.trustedtunnel.app/admin/runtime-installations/lark-doc/access/${member}`,{method:"PUT",
        headers:{Authorization:"Bearer synthetic-operator","Content-Type":"application/json"},
        body:JSON.stringify({state:"granted",expectedRevision:0,expiresAt:null})});
      expect(await status(response)).toBe(200);
    }
    expect(await status(await write("member","connect","https://foreign.example.test"))).toBe(403);
    const catalogOnly="apaas.v1.approvalInstance.cancel";
    const catalog=(await readLarkOpenApiDomains()).flatMap(([,tools])=>tools);
    expect(catalog.find(tool=>tool.name===catalogOnly)?.executable).toBe(false);
    expect(await status(await f.admin("lark-doc",{action:"tools",expectedRevision:3,operationId:"catalog-only",names:[catalogOnly]}))).toBe(400);
    const premature=await pendingConsent(f,resource);
    expect(await status(await premature.decide())).toBe(403);
    async function recovery(url:string,member:string|undefined,reason:string,href:string,action:string) {
      const response=await f.runtime.dispatchFetch(url,{headers:member?session(member):{},redirect:"manual"});
      const target=response.headers.get("Location");
      expect(response.status).toBe(303);await response.body?.cancel();
      expect(target).toBe(memberPath+"/failed?recovery="+reason);
      const safe=await f.runtime.dispatchFetch(ISSUER+target,{headers:member?session(member):{}});
      const page=await safe.text();
      expect(page.includes(`href="${href.replaceAll("&","&amp;")}"`)).toBe(true);
      expect(page.includes(action)).toBe(true);
      expect(page.includes(new URL(url).searchParams.get("state")!)).toBe(false);
    }
    const view="/admin?area=me&view=integrations";
    const settingsHref=view+"&installation=lark-doc";
    await recovery(await start("member"),undefined,"session","/login?"+new URLSearchParams({return:settingsHref}),"重新登录");
    await recovery(await start("member","exchange-failed"),"member","exchange",settingsHref,"重新发起授权");
    await recovery(await start("member","no-email"),"member","unknown",settingsHref,"查看工具页面");
    await recovery(await start("member","wrong-account"),"member","account",settingsHref,"核对飞书账号");
    const withdrawn=await start("member");
    const changeAccess=(state:string,revision:number)=>f.runtime.dispatchFetch("https://api.trustedtunnel.app/admin/runtime-installations/lark-doc/access/member",{
      method:"PUT",headers:{Authorization:"Bearer synthetic-operator","Content-Type":"application/json"},
      body:JSON.stringify({state,expectedRevision:revision,expiresAt:null})
    });
    expect(await status(await changeAccess("revoked",1))).toBe(200);
    await recovery(withdrawn,"member","authority",view,"请联系组织管理员");
    expect(await status(await changeAccess("granted",2))).toBe(200);
    const own=await start("member");
    expect(await finish(own,"other")).toBe(memberPath+"/failed?recovery=restart");
    expect(exchanges).toEqual(["exchange-failed","no-email","wrong-account"]);
    expect(await finish(own,"member")).toContain("installation=lark-doc");
    expect(await finish(own,"member")).toBe(memberPath+"/failed?recovery=restart");
    const page=await f.runtime.dispatchFetch(`${ISSUER}/admin?area=me&view=integrations&installation=lark-doc`,{headers:session("member")});
    const configuredAccount=await page.text();
    expect(configuredAccount.includes('id="feishu-account"')&&configuredAccount.includes("member@example.test")&&configuredAccount.includes("断开飞书账号")).toBe(true);
    // Disconnecting is confirmed with and without scripts; updating the authorization is not.
    const forms=new JSDOM(configuredAccount).window.document;
    const form=(action:string)=>forms.querySelector(`#feishu-account form[action="${memberPath}/${action}"]`);
    expect(form("disconnect")?.getAttribute("data-confirmation")?.includes("member@example.test")).toBe(true);
    expect(form("disconnect")?.querySelector("[data-confirmation-fallback] input[required]")).not.toBeNull();
    expect(form("connect")?.hasAttribute("data-confirmation")).toBe(false);
    expect(await finish(await start("other"),"other")).toContain("installation=lark-doc");
    const grant=await authorizedTokens(f,resource,"member");
    const refreshed=await tokenRequest(f,{grant_type:"refresh_token",client_id:grant.clientId,resource,refresh_token:grant.tokens.refresh_token});
    expect(refreshed.status).toBe(200);
    const personal=(await refreshed.json() as {access_token:string}).access_token;
    const other=(await authorizedTokens(f,resource,"other")).tokens.access_token;
    // OAuth step outcomes are asserted by the OAuth owner's tests; keep this journey's oracle to transport.
    await mcpLogs();
    expect(rotations).toEqual([]);
    expect(await Promise.all((["search-doc","search-user"] as const).map(async name=>status(await rpc(personal,"tools/call",name))))).toEqual([200,200]);
    expect(rotations).toEqual(["member"]);
    expect(await mcpLogs()).toEqual([
      expect.objectContaining({stage:"call",method:"tools/call",http_status:200,uat_http_status:200}),
      expect.objectContaining({stage:"call",method:"tools/call",http_status:200,uat_http_status:200}),
    ]);
    const initialized=await f.runtime.dispatchFetch(resource,{method:"POST",
      headers:{Authorization:`Bearer ${personal}`,"Content-Type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"initialize",params:{protocolVersion:"2025-11-25",capabilities:{},
        clientInfo:{name:"Synthetic client",version:"1"}}})});
    finishInitialize?.();
    expect(initialized.status).toBe(200);
    const {result}=await initialized.json() as {result:{protocolVersion:string}};
    expect(result.protocolVersion).toBe("2025-03-26");
    expect(await names(await rpc(personal,"tools/list",undefined,{"Mcp-Protocol-Version":result.protocolVersion})))
      .toEqual(["search-doc","fetch-doc","search-user"]);
    expect(await status(await rpc(personal,"tools/list",undefined,{"Mcp-Method":"tools/list","Mcp-Protocol-Version":"synthetic-version"}))).toBe(400);
    expect(await status(await rpc("synthetic-unissued-bearer", "tools/list",undefined,{"Mcp-Method":"tools/list","Mcp-Protocol-Version":result.protocolVersion}))).toBe(401);
    expect(await mcpLogs()).toMatchObject([
      {stage:"discovery",method:"initialize",http_status:200,protocol_version:"2025-03-26"},
      {stage:"discovery",method:"tools/list",http_status:200,protocol_version:"2025-03-26",tool_count:3,
        eligible_uat_tools:3,eligible_tat_tools:0,uat_http_status:200,has_next_page:false,terminal:"completed"},
      {stage:"protocol",method:"tools/list",http_status:400,protocol_version:"unknown",error:"runtime_transport_unsupported"},
      {stage:"authorization",method:"tools/list",http_status:401,protocol_version:"2025-03-26",error:"invalid_token"},
    ]);
    const failedCall=await rpc(personal,"tools/call","fetch-doc",{},"synthetic-private-argument");
    expect(await failedCall.json()).toMatchObject({result:{isError:true}});
    const unknownCall=await rpc(personal,"tools/call","synthetic-private-tool");
    expect(await status(unknownCall)).toBe(400);
    const callLogs=await mcpLogs();
    expect(callLogs).toMatchObject([
      {stage:"call",method:"tools/call",tool:"fetch-doc",http_status:200,uat_http_status:200,rpc_outcome:"tool_error",
        terminal:"completed",request_bytes:expect.any(Number),response_bytes:expect.any(Number)},
      {stage:"call",method:"tools/call",http_status:400,error:"lark_mcp_tool_unavailable",terminal:"error"},
    ]);
    expect(JSON.stringify(callLogs)).not.toContain("synthetic-private");
    const appCall=await rpc(other,"tools/call","fetch-doc");
    expect(appCall.status).toBe(200);
    expect(await appCall.json()).toMatchObject({result:{content:[]}});
    expect(await mcpLogs()).toMatchObject([
      {stage:"call",method:"tools/call",tool:"fetch-doc",http_status:200,tat_http_status:200,rpc_outcome:"result"},
    ]);
    expect(await names(await rpc(other,"tools/list"))).toEqual(["search-doc","fetch-doc","search-user"]);
    expect(calls.filter(call=>call.tool).sort((a,b)=>a.actor.localeCompare(b.actor)||a.tool!.localeCompare(b.tool!))).toEqual([
      {actor:"app",method:"tools/call",tool:"fetch-doc"},{actor:"member",method:"tools/call",tool:"fetch-doc"},
      {actor:"member",method:"tools/call",tool:"search-doc"},{actor:"member",method:"tools/call",tool:"search-user"}
    ]);
    const attempts=calls.length;
    expect(await status(await rpc(personal,"tools/call","fetch-doc",{},"forbidden"))).toBe(502);
    expect(calls.slice(attempts)).toEqual([{actor:"member",method:"tools/call",tool:"fetch-doc"}]);
    const before=calls.length;
    expect(await status(await rpc(personal,"tools/call","search-doc",{"Mcp-Name":"fetch-doc"}))).toBe(400);
    expect(await status(await rpc(personal,"tools/call","update-doc"))).toBe(400);
    expect(calls).toHaveLength(before);
    for(const [query,required,unwanted] of [
      ["missing-app-scope",["fetch-doc","wiki:node:read","请管理员","飞书开放平台"],"更新飞书授权"],
      ["missing-member-scope",["fetch-doc","wiki:node:read","成员授权","更新飞书授权"],"请管理员在飞书开放平台"],
      ["document-access-denied",["fetch-doc","无权访问这份文档","重新连接不会改变文档权限"],"更新飞书授权"],
    ] as const){
      const response=await rpc(personal,"tools/call","fetch-doc",{},query);
      expect(response.status).toBe(200);
      const result=(await response.json() as {result:{isError:boolean;content:{text:string}[]}}).result;
      expect(result.isError).toBe(true);
      const text=result.content.map(item=>item.text).join(" ");
      for(const word of required)expect(text).toContain(word);
      expect(text).not.toContain(unwanted);
      expect(text).not.toContain("synthetic");
      const kind=query==="missing-app-scope"?"app_scope":query==="missing-member-scope"?"member_scope":"document_access";
      await vi.waitFor(async()=>{
        const diagnostics=await f.runtime.dispatchFetch(ISSUER+settingsHref,{headers:session("member")});
        const html=await diagnostics.text();
        expect(html.includes(`data-feishu-resolution="${kind}"`)).toBe(true);
        expect(html.includes('href="https://open.feishu.cn/app"')).toBe(kind==="app_scope");
        // Updating the account leads only when the member's own permission is missing; it stays in the menu otherwise.
        const connect=[...new JSDOM(html).window.document.querySelectorAll(`form[action="${memberPath}/connect"]`)];
        expect(connect.map(form=>form.closest("#feishu-account")===null)).toEqual([kind==="member_scope"]);
      });
    }
    const memberPage=await f.runtime.dispatchFetch(`${ISSUER}/admin?area=me&view=integrations&installation=lark-doc`,{headers:session("member")});
    const memberHtml=await memberPage.text();
    expect(memberHtml).toContain('aria-label="飞书权限提示"');
    expect(memberHtml).toContain("无权访问这份文档");
    expect(memberHtml).not.toContain("synthetic-private-document-detail");
    const beforeDisconnect=calls.length;
    await status(await f.expire("advance-lark-token-clock",String(120_000)));
    holdRotation=true;
    const delayed=rpc(other,"tools/call","search-doc");
    expect(await Promise.race([held.then(()=>"refreshing"),delayed.then(async response=>`completed with HTTP ${await status(response)}`)])).toBe("refreshing");
    try {
      expect(await status(await write("other","disconnect"))).toBe(303);
    } finally {release();}
    expect(await status(await delayed)).toBe(403);
    expect(await status(await rpc(other,"tools/call","search-doc"))).toBe(403);
    expect(calls).toHaveLength(beforeDisconnect);
    await mcpLogs();
    expect(await names(await rpc(other,"tools/list",undefined,{"Mcp-Protocol-Version":"2025-03-26"}))).toEqual([]);
    expect(await mcpLogs()).toMatchObject([{stage:"discovery",method:"tools/list",http_status:200,tool_count:0,
      error:"lark_user_authorization_required"}]);
    expect(await status(await rpc(personal,"tools/call","search-doc"))).toBe(200);

    const stale=await pendingConsent(f,resource);
    const reviewed=await stale.review();
    const save=await f.runtime.dispatchFetch(`${ISSUER}/admin/ui/runtime-installations/lark-doc`,{method:"POST",
      headers:{...session("admin"),Origin:ISSUER,Accept:"text/html","Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({action:"tools",confirm:"1",expectedRevision:"3",operationId:"tools-1","tool.search-doc":"1","tool.add-comments":"1"})});
    expect(save.status).toBe(200);
    const html=await save.text();
    expect(html.includes("查看和添加评论")&&html.includes("docs:document.comment:create")).toBe(true);
    const oldForm=await stale.decide("allow",ISSUER,reviewed,{feishu_tools:"unreviewed-tool-selection"});
    expect(oldForm.status).toBe(400);
    expect(oldForm.headers.has("Location")).toBe(false);
    expect(await oldForm.json()).toEqual({error:"invalid_request"});
    expect(await status(await stale.decide("allow",ISSUER,reviewed))).toBe(303);
    // The original access token stays valid and serves the installation's current tool selection.
    expect(await names(await rpc(personal,"tools/list"))).toEqual(["search-doc","add-comments"]);
    expect(await status(await rpc(personal,"tools/call","fetch-doc"))).toBe(400);
    expect(await status(await rpc(personal,"tools/call","add-comments"))).toBe(200);
    const latest=await authorizedTokens(f,resource);
    const updated=latest.tokens.access_token;
    expect(await names(await rpc(updated,"tools/list"))).toEqual(["search-doc","add-comments"]);
    expect(await status(await rpc(updated,"tools/call","add-comments"))).toBe(200);
    expect(calls.at(-1)).toEqual({actor:"app",method:"tools/call",tool:"add-comments"});

    const openApiSwitch=await f.runtime.dispatchFetch(`${ISSUER}/admin/ui/runtime-installations/lark-doc`,{
      method:"POST",headers:{...session("admin"),Origin:ISSUER,Accept:"text/html","Content-Type":"application/x-www-form-urlencoded"},
      body:new URLSearchParams({action:"tools",confirm:"1",expectedRevision:"4",operationId:"calendar",[`tool.${calendar}`]:"1",
        "tool.search-doc":"1","tool.add-comments":"1"})
    });
    expect(await status(openApiSwitch)).toBe(200);
    expect(await names(await rpc(personal,"tools/list"))).not.toContain(calendar);
    calendarScope=true;
    const updatedScopes=["offline_access","search:docs:read","docs:document.comment:create","calendar:calendar:readonly"];
    expect(await finish(await start("member","member",updatedScopes),"member")).toContain("installation=lark-doc");
    expect(await finish(await start("other","other",updatedScopes),"other")).toContain("installation=lark-doc");
    expect(await names(await rpc(personal,"tools/list"))).toContain(calendar);
    const reviewedMember=(await authorizedTokens(f,resource)).tokens.access_token;
    const reviewedOther=(await authorizedTokens(f,resource,"other")).tokens.access_token;
    const list=await rpc(reviewedMember,"tools/list");
    const toolList=await list.json() as {result:{tools:Array<{name:string;inputSchema?:{properties?:Record<string,unknown>}}>}};
    expect(toolList.result.tools.map(tool=>tool.name).sort()).toEqual(["add-comments",calendar,"search-doc"]);
    expect(Boolean(toolList.result.tools.find(tool=>tool.name===calendar)?.inputSchema?.properties?.path)).toBe(true);
    expect((await names(await rpc(reviewedOther,"tools/list"))).includes(calendar)).toBe(false);
    const memberData=await f.runtime.dispatchFetch(`${ISSUER}/runtime/integrations`,{headers:session("other")});
    expect(await memberData.json()).toMatchObject({activity:[expect.objectContaining({installation:"lark-doc",
      feishu_permissions:expect.arrayContaining([
        expect.objectContaining({tool:calendar,kind:"member_scope",anyOf:true,scopes:expect.arrayContaining(["calendar:calendar:readonly"])}),
        expect.objectContaining({tool:calendar,kind:"app_scope",identity:"tat",anyOf:true}),
      ])})]});
    const missing=await calendarCall(reviewedOther,"calendar-example");
    expect(missing.status).toBe(200);
    const missingResult=(await missing.json() as {result:{isError:boolean;content:{text:string}[]}}).result;
    expect(missingResult.isError).toBe(true);
    expect(missingResult.content.map(item=>item.text)).toEqual([
      expect.stringContaining("更新飞书授权"),
      expect.stringContaining("请管理员在飞书开放平台开通应用身份权限"),
    ]);
    expect(missingResult.content.every(item=>item.text.includes(calendar)&&item.text.includes("calendar:calendar:readonly"))).toBe(true);
    const content=await calendarCall(reviewedMember,"calendar-example");
    expect(content.status).toBe(200);
    expect((await content.text()).includes("Synthetic calendar")).toBe(true);
    expect(await status(await calendarCall(reviewedMember,"../another-api"))).toBe(400);
    appCalendarScope=true;
    await status(await f.expire("advance-lark-token-clock",String(11_000)));
    expect((await names(await rpc(reviewedOther,"tools/list"))).includes(calendar)).toBe(true);
    expect(await status(await calendarCall(reviewedOther,"calendar-example"))).toBe(200);
    expect(apiActors).toEqual(["member","app"]);
    calendarProviderDenial=true;
    const providerDenial=await calendarCall(reviewedMember,"calendar-example");
    expect(providerDenial.status).toBe(200);
    expect(await providerDenial.json()).toMatchObject({result:{isError:true,content:[{type:"text",
      text:expect.stringContaining("请管理员在飞书开放平台开通用户身份权限")}]}});

    const beforeCatalogOnly=calls.length;
    expect(await status(await rpc(reviewedMember,"tools/call",catalogOnly))).toBe(400);
    expect(calls).toHaveLength(beforeCatalogOnly);
    // The same two writes were outside the first 25 results in the browser review.
    const highRisk=["calendar.v4.exchangeBinding.delete","calendar.v4.timeoffEvent.delete"];
    const bulk=await f.admin("lark-doc",{action:"tools",expectedRevision:5,operationId:"calendar-bulk",names:highRisk});
    expect(await status(bulk)).toBe(200);
    const withoutScopes=await names(await rpc(reviewedMember,"tools/list"));
    expect(highRisk.every(name=>!withoutScopes.includes(name))).toBe(true);
    const attemptsBefore=apiActors.length;
    const rejectedTool=await rpc(reviewedMember,"tools/call",highRisk[0]);
    expect(await rejectedTool.json()).toMatchObject({result:{isError:true}});
    expect(apiActors).toHaveLength(attemptsBefore);
    deleteScopes=true;
    await status(await f.expire("advance-lark-token-clock",String(11_000)));
    expect(await finish(await start("member","member",["offline_access","calendar:calendar"]),"member")).toContain("installation=lark-doc");
    expect((await names(await rpc(reviewedMember,"tools/list"))).sort()).toEqual([...highRisk].sort());
    expect(await names(await rpc(reviewedOther,"tools/list"))).toEqual([highRisk[1]]);

    const all=new URLSearchParams({action:"tools",confirm:"1",expectedRevision:"6",operationId:"all-tools"});
    for(const tool of larkTools)all.set(`tool.${tool.name}`,"1");
    expect(all.toString().length).toBeGreaterThan(16*1024);
    const savedAll=await f.runtime.dispatchFetch(`${ISSUER}/admin/ui/runtime-installations/lark-doc`,{
      method:"POST",headers:{...session("admin"),Origin:ISSUER,Accept:"text/html","Content-Type":"application/x-www-form-urlencoded"},body:all
    });
    expect(await status(savedAll)).toBe(200);
    const settings=await f.db.prepare("SELECT json_array_length(feishu_tools) AS count FROM runtime_installations WHERE id='lark-doc'").first();
    expect(settings?.count).toBe(larkTools.length);
    expect(await status(await f.admin("lark-doc",{action:"disable",expectedRevision:7,operationId:"pause-with-account"}))).toBe(200);
    const paused=await f.runtime.dispatchFetch(ISSUER+settingsHref,{headers:session("member")});
    const pausedPage=await paused.text();
    // The page names the pause, not a Feishu account whose state was never read.
    expect(pausedPage.includes('data-tool-stopped="disabled"')).toBe(true);
    expect(pausedPage.includes(`action="${memberPath}/`)||pausedPage.includes("[mcp_servers.")).toBe(false);
  } finally {finishInitialize?.();release();await f.dispose();}
},20000);
