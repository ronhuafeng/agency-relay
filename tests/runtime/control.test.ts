import {expect,it} from "vitest";
import {handleRequest} from "../../src/router";
import {admin,adminForm,consoleCookie,makeFixture} from "../router/fixture";

// Same admin operation on bearer and browser surfaces. A member, Provider key,
// or cross-origin browser must not gain it. The consumer is the protected read.
it("protects Runtime control with the current administrator and same-origin boundary",async()=>{
  const fixture=makeFixture({env:{RUNTIME_MCP_ORIGIN:"https://design.example.test"}});
  const api="https://api.trustedtunnel.app/admin/runtime-installations/google-stitch";
  const consoleUrl="https://admin.example.test/admin/runtime-installations/google-stitch";
  const call=(url:string,method:string,headers:Record<string,string>,body?:unknown)=>handleRequest(new Request(url,{method,headers:{"Content-Type":"application/json",...headers},...(body?{body:JSON.stringify(body)}:{})}),fixture.env,fixture.ctx,fixture.deps);
  expect((await call(api,"POST",{Authorization:"Bearer cfwd_synthetic_provider_key"},{action:"configure"})).status).toBe(403);
  expect((await admin(fixture,api,{method:"POST",body:{action:"configure"}})).status).toBe(200);
  expect(await (await admin(fixture,api,{method:"GET"})).json()).toMatchObject({state:"disabled",revision:1,credential_ready:false});
  // Seed the established admin session through the existing fixture path.
  expect((await admin(fixture,consoleUrl,{method:"GET"})).status).toBe(200);
  const cookie=`__Host-agency-console=${await consoleCookie(fixture,"admin@example.com")}`;
  const change={action:"rename",label:"Browser label",expectedRevision:1,operationId:"browser-rename"};
  for(const origin of [undefined,"https://foreign.example.test"]) {
    expect((await call(consoleUrl,"POST",{Cookie:cookie,...(origin?{Origin:origin}:{})},change)).status).toBe(403);
  }
  const member=`__Host-agency-console=${await consoleCookie(fixture,"member@example.com")}`;
  expect((await call(consoleUrl,"POST",{Cookie:member,Origin:"https://admin.example.test"},change)).status).toBe(403);
  expect((await call(consoleUrl,"GET",{Cookie:member})).status).toBe(403);
  expect((await admin(fixture,consoleUrl,{method:"POST",body:change})).status).toBe(200);
  expect(await (await admin(fixture,api,{method:"GET"})).json()).toMatchObject({label:"Browser label",revision:2,resource:"https://design.example.test/google-stitch"});
  expect(fixture.fetchCalls).toHaveLength(0);
});

// One command grammar for the JSON API and the native form. Wrong: a field one adapter
// admits for an action and the other refuses, or a refused command that still changes the service.
it("decodes the same Runtime command from the operator API and the native form",async()=>{
  const fixture=makeFixture({env:{RUNTIME_MCP_ORIGIN:"https://design.example.test"}});
  const api="https://api.trustedtunnel.app/admin/runtime-installations/google-stitch";
  const form="https://admin.example.test/admin/ui/runtime-installations/google-stitch";
  expect((await admin(fixture,api,{method:"POST",body:{action:"configure"}})).status).toBe(200);
  const read=async()=>await (await admin(fixture,api,{method:"GET"})).json() as {label:string;revision:number};
  const renamed={action:"rename",label:"Renamed",expectedRevision:1,operationId:"op-extra"};
  for(const extra of [{path:"/other"},{names:[]},{subject:"someone"}]) {
    const json=await admin(fixture,api,{method:"POST",body:{...renamed,...extra}});
    expect(json.status).toBe(400);
    expect(await json.json()).toMatchObject({error:{code:"runtime_invalid_operation"}});
    const fields=new URLSearchParams({confirm:"1",...renamed,expectedRevision:"1",...Object.fromEntries(Object.entries(extra).map(([key,value])=>[key,String(value)]))});
    const native=await adminForm(fixture,form,fields);
    expect(native.status).toBe(400);
    expect(await native.text()).toContain('data-error-code="runtime_invalid_operation"');
  }
  expect((await read()).revision).toBe(1);
  const native=await adminForm(fixture,form,new URLSearchParams({confirm:"1",...renamed,expectedRevision:"1",operationId:"op-form"}));
  expect(native.status).toBe(200);
  expect(await read()).toMatchObject({label:"Renamed",revision:2});
});
