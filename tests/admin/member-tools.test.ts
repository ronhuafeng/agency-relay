import { expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RuntimeMemberPage, RuntimeServiceRows } from "../../src/console/ui/pages/runtime";
import type { RuntimeMemberModel } from "../../src/runtime/oauth";

type Model = RuntimeMemberModel;
const now=new Date("2026-12-22T12:00:00.000Z");
const tool: Model["installations"][number] = {
  id:"docs", label:"Docs", resource:"https://tools.example.test/docs", state:"enabled", phase:"ready",
  credential_ready:true, authority_revision:2, access_revision:1, access_expires_at:null
};
const client: Model["consents"][number] = {
  id:"one", client_id:"aaaaaaaa-one", client_name:"Desktop", resource:tool.resource, scope:"runtime.use",
  installation:tool.id, authority_revision:2, access_revision:1,
  created_at:"2026-12-01T00:00:00Z", expires_at:"2026-12-31T00:00:00Z"
};
const transfer:Model["activity"][number]={installation:tool.id,authority_revision:2,client_authorization_id:client.id,
  started_at:"2026-12-20T09:00:00.000Z",finished_at:"2026-12-20T09:00:01.000Z",attempted:true,upstream_status:200,terminal:"completed",
  error:null,duration_ms:1000,headers_ms:10,request_bytes_observed:10,response_bytes_observed:20};
const refused=(reason:Model["rejections"][number]["reason"],extra:Partial<Model["rejections"][number]>={})=>
  ({installation:tool.id,client_id:"cccccccc-gone",client_name:"ChatGPT",rejected_at:"2026-12-22T09:41:05.000Z",reason,...extra});
const toolPage="/admin?area=me&view=integrations&installation=docs";
const model=(part:Partial<Model>={}):Model=>({installations:[tool],consents:[],activity:[],rejections:[],...part});
const render=(element:React.ReactElement)=>JSDOM.fragment(renderToStaticMarkup(element));
const page=(part:Partial<Model>={},selectedId:string|null=tool.id,section:"setup"|null=null)=>
  render(createElement(RuntimeMemberPage,{model:model(part),memberEmail:"member@example.test",selectedId,section,now}));
const setupLinks=(doc:DocumentFragment)=>[...doc.querySelectorAll("a")].filter(link=>new URL(link.href,"https://relay.example.test").searchParams.get("section")==="setup");
const revokes=(doc:DocumentFragment)=>[...doc.querySelectorAll<HTMLFormElement>('form[action$="/revoke"]')].map(form=>form.getAttribute("action"));

// A recorded grant by itself cannot make a disconnected or paused tool usable.
it.each([
  [{personal_feishu:"required"}, "feishu-required"],
  [{personal_feishu:"app_required"}, "feishu-app-required"],
  [{personal_feishu:"connected"}, "feishu-connected"],
  [{phase:"cleaning",personal_feishu:"required"}, "unavailable"],
  [{credential_ready:false}, "unavailable"],
  [{state:"disabled",personal_feishu:"connected"}, "disabled"],
  [{state:"retired"}, "retired"],
  [{}, "granted"]
] as const)("names what %j leaves to do in the list and at home, even with a grant",(state,status)=>{
  const part={installations:[{...tool,...state}],consents:[client]};
  for(const doc of [page(part,null),render(createElement(RuntimeServiceRows,{model:model(part)}))]) {
    const rows=doc.querySelectorAll("[data-tool-state]");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute("data-tool-state")).toBe(status);
    expect([...rows[0]!.querySelectorAll("a")].find(link=>link.textContent==="Docs")?.getAttribute("href")).toBe(toolPage);
    expect(doc.querySelectorAll("form")).toHaveLength(0);
  }
});

// Only a tool that can be called takes one more client; a stopped one still lets the member end a grant.
it.each([
  [{}, true], [{personal_feishu:"connected"}, true], [{personal_feishu:"required"}, true],
  [{personal_feishu:"app_required"}, false], [{phase:"writing"}, false], [{credential_ready:false}, false], [{state:"disabled"}, false], [{state:"retired"}, false]
] as const)("offers to connect a client to %j: %s",(state,open)=>{
  const doc=page({installations:[{...tool,...state}],consents:[client]});
  expect(setupLinks(doc)).toHaveLength(open?1:0);
  expect(doc.querySelectorAll("[data-tool-stopped]")).toHaveLength(open?0:1);
  expect(revokes(doc)).toEqual(["/me/ui/runtime-clients/one/revoke"]);
  // The address alone cannot open the setup of a tool that is not usable.
  expect(page({installations:[{...tool,...state}],consents:[client]},tool.id,"setup").querySelectorAll("[data-runtime-snippet]")).toHaveLength(open?3:0);
});

it("shows how to connect until the first client is authorized, and the member's Feishu account first",()=>{
  const first=page({installations:[{...tool,personal_feishu:"required"}]});
  expect(first.querySelector('form[action="/runtime/feishu-user/docs/connect"]')).not.toBeNull();
  expect([...first.querySelectorAll("[data-runtime-snippet] code")].map(code=>code.textContent)).toEqual([
    tool.resource,`[mcp_servers.docs]\nurl = "${tool.resource}"\n`,"codex mcp login docs"]);
  expect(page({consents:[client]}).querySelector("[data-runtime-snippet]")).toBeNull();
});

it("tells same-name tools and clients apart and marks only the stale grant",()=>{
  const second={...client,id:"two",client_id:"aaaaaaaa-two",access_revision:0};
  const installations=[tool,{...tool,id:"archive",resource:"https://tools.example.test/archive"}];
  const rows=page({installations,consents:[client,second]},null).querySelectorAll<HTMLElement>("[data-tool-state]");
  expect(rows[0]!.textContent).toContain("docs");
  expect(rows[0]!.dataset).toMatchObject({toolState:"stale-grants",staleGrants:"1"});
  expect(rows[1]!.textContent).toContain("archive");
  expect(rows[1]!.dataset.toolState).toBe("no-clients");
  const detail=page({installations,consents:[client,second]});
  const clients=detail.querySelectorAll("[data-client-consent]");
  expect(clients).toHaveLength(2);
  // Eight characters do not separate these registrations, so each shows its whole ID.
  expect(clients[0]!.querySelector("th")?.textContent).toContain("aaaaaaaa-one");
  expect(clients[0]!.querySelector("[data-consent-warning]")).toBeNull();
  expect(clients[1]!.querySelector("th")?.textContent).toContain("aaaaaaaa-two");
  expect(clients[1]!.querySelector("[data-consent-warning]")?.getAttribute("data-consent-warning")).toBe("reauthorize");
  // A client that is alone under its name needs no ID.
  expect(page({consents:[client]}).querySelector("[data-client-consent] th")?.textContent).toBe("Desktop");
});

// A refusal newer than the last transfer stands above it. Reject a reconnect request for a
// capacity refusal, and a refusal shown over a newer transfer.
it("shows the latest refusal and asks for a reconnect only when the client must authorize again",()=>{
  const ended=page({activity:[transfer],rejections:[refused("family_ended")]});
  const row=ended.querySelector('[data-client-refused="cccccccc-gone"]');
  expect(row?.querySelector("th")?.textContent).toBe("ChatGPT");
  expect(row?.querySelector("[data-runtime-reconnect]")?.getAttribute("data-runtime-reconnect")).toBe("family_ended");
  // Nothing is left to revoke.
  expect(revokes(ended)).toEqual([]);
  const refusal=ended.querySelector("[data-runtime-rejection]"),previous=ended.querySelector("[data-upstream-status]");
  expect(refusal?.getAttribute("data-runtime-rejection")).toBe("family_ended");
  expect(previous?.getAttribute("data-upstream-status")).toBe("200");
  expect(refusal!.compareDocumentPosition(previous!)&4).toBe(4);
  const busy=page({consents:[client],activity:[transfer],rejections:[refused("capacity_reached",{client_id:client.client_id,client_name:client.client_name})]});
  expect(busy.querySelector("[data-runtime-reconnect]")).toBeNull();
  expect(busy.querySelector("[data-runtime-rejection]")?.getAttribute("data-runtime-rejection")).toBe("capacity_reached");
  const older=page({activity:[transfer],rejections:[refused("capacity_reached",{rejected_at:"2026-12-19T09:00:00.000Z"})]});
  expect(older.querySelector("[data-runtime-rejection]")).toBeNull();
  expect(older.querySelector("[data-upstream-status]")).not.toBeNull();
});

// Two registrations can share a name; the refused one is the one to reconnect.
it("asks the refused registration to reconnect, not another of the same name",()=>{
  const twin={...client,id:"two",client_id:"bbbbbbbb-two"};
  const doc=page({consents:[client,twin],rejections:[refused("authority_changed",{client_id:twin.client_id,client_name:twin.client_name,rejected_at:"2026-11-30T00:00:00.000Z"}),
    refused("family_ended",{client_id:"dddddddd-gone",client_name:"Phone"})]});
  // Its own later authorization answers the older refusal; the client without one still has to reconnect.
  expect([...doc.querySelectorAll("[data-runtime-reconnect]")].map(cell=>cell.closest("tr")?.getAttribute("data-client-refused"))).toEqual(["dddddddd-gone"]);
  const live=page({consents:[client,{...twin,authority_revision:1}],rejections:[refused("authority_changed",{client_id:twin.client_id,client_name:twin.client_name})]});
  expect([...live.querySelectorAll("[data-runtime-reconnect]")].map(cell=>cell.closest("tr")?.getAttribute("data-client-consent"))).toEqual([twin.client_id]);
});

// Reconnecting to the address in the client cannot work once the service moved. A client that
// registers again keeps its name, not its ID, so the old refusal must not outlive the new authorization.
it("asks for the new address after a move and stops asking once the client is authorized again",()=>{
  const rejections=[refused("authority_changed",{client_id:client.client_id,client_name:client.client_name,rejected_at:"2026-12-10T00:00:00.000Z"})];
  const warning=(consents:Model["consents"])=>[...page({consents,rejections}).querySelectorAll("[data-runtime-reconnect]")].map(cell=>cell.getAttribute("data-consent-warning"));
  expect(warning([{...client,resource:"https://tools.example.test/former",authority_revision:1}])).toEqual(["address-changed"]);
  expect(warning([{...client,authority_revision:1}])).toEqual(["reauthorize"]);
  const again={...client,id:"again",client_id:"bbbbbbbb-new",created_at:"2026-12-11T00:00:00.000Z"};
  expect(warning([again])).toEqual([]);
  expect(warning([{...again,client_name:"Another client"}])).toHaveLength(1);
  expect(warning([{...again,authority_revision:1}])).toHaveLength(1);
});

// The last transfer reports what was missing then; the member may have granted it since.
it.each([
  [{scopes:["search:docs:read"]}, ["docx:document:readonly"], true],
  [{scopes:["search:docs:read"]}, ["search:docs:read"], false],
  [{scopes:["wiki:wiki","wiki:wiki:readonly"]}, ["wiki:wiki:readonly"], true],
  [{scopes:["wiki:wiki","wiki:wiki:readonly"],anyOf:true}, ["wiki:wiki:readonly"], false],
  [{scopes:[]}, ["wiki:wiki:readonly"], true],
  [{scopes:["search:docs:read"]}, undefined, true]
] as const)("keeps a missing member permission %j open against %j: %s",(notice,scopes,open)=>{
  const doc=page({installations:[{...tool,personal_feishu:"connected",...(scopes?{feishu_scopes:scopes}:{})}],consents:[client],
    activity:[{...transfer,feishu_permissions:[{tool:"search-doc",kind:"member_scope",...notice}]}]});
  expect(doc.querySelectorAll('[data-feishu-resolution="member_scope"]')).toHaveLength(open?1:0);
  // The way to update the authorization stays in reach either way.
  expect(doc.querySelectorAll('form[action="/runtime/feishu-user/docs/connect"]')).toHaveLength(1);
});

// A stopped tool answers neither a new authorization nor a wider Feishu grant, so it asks for neither;
// what the last request ran into is still told.
it.each([[{state:"disabled"}],[{state:"retired"}],[{phase:"writing"}]] as const)("asks nothing of the member while the tool is %j",state=>{
  const doc=page({installations:[{...tool,personal_feishu:"app_required",...state}],consents:[client],rejections:[refused("family_ended",{rejected_at:"2026-12-19T09:00:00.000Z"})],
    activity:[{...transfer,feishu_permissions:[{tool:"search-doc",kind:"member_scope",scopes:["search:docs:read"]}]}]});
  expect(doc.querySelectorAll("[data-feishu-resolution],[data-client-refused],[data-runtime-reconnect]")).toHaveLength(0);
  expect(doc.querySelectorAll("[data-client-consent]")).toHaveLength(1);
  expect(doc.querySelector('[data-upstream-status] [role="status"]')?.textContent).toContain("飞书权限");
});

it("keeps grants for tools the member lost in reach, and only there",()=>{
  const lost={...client,id:"lost",installation:"gone",resource:"https://tools.example.test/gone"};
  const doc=page({consents:[client,lost]},null);
  expect(revokes(doc)).toEqual(["/me/ui/runtime-clients/lost/revoke"]);
  expect(doc.querySelector("[data-client-consent]")?.textContent).toContain(lost.resource);
  expect(page({installations:[]},null).querySelector('[data-empty="runtime-tools"]')).not.toBeNull();
});
