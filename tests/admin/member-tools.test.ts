import { expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RuntimeMemberPage } from "../../src/console/ui/pages/runtime";
import type { RuntimeMemberModel } from "../../src/runtime/oauth";

const tool: RuntimeMemberModel["installations"][number] = {
  id:"docs", label:"Docs", resource:"https://tools.example.test/docs", state:"enabled", phase:"ready",
  credential_ready:true, authority_revision:2, access_revision:1, access_expires_at:null
};
const client: RuntimeMemberModel["consents"][number] = {
  id:"one", client_id:"aaaaaaaa-one", client_name:"Desktop", resource:tool.resource, scope:"runtime.use",
  installation:tool.id, authority_revision:2, access_revision:1,
  created_at:"2026-12-01T00:00:00Z", expires_at:"2026-12-31T00:00:00Z"
};
const config="/admin?area=me&view=integrations&installation=docs";
function view(installations:RuntimeMemberModel["installations"], consents:RuntimeMemberModel["consents"], selectedId:string|null=null) {
  return JSDOM.fragment(renderToStaticMarkup(createElement(RuntimeMemberPage,{
    model:{installations,consents,activity:[],rejections:[]},memberEmail:"member@example.test",selectedId,section:"clients"
  })));
}

// A recorded grant by itself cannot make a disconnected or paused tool usable.
it.each([
  [{personal_feishu:"required"}, "feishu-required", "连接飞书", config],
  [{personal_feishu:"app_required"}, "feishu-app-required", "查看原因", config],
  [{personal_feishu:"connected"}, "feishu-connected", "管理授权", config+"&section=clients"],
  [{phase:"cleaning",personal_feishu:"required"}, "unavailable", "查看原因", config],
  [{credential_ready:false}, "unavailable", "查看原因", config],
  [{state:"disabled",personal_feishu:"connected"}, "disabled", "查看原因", config],
  [{state:"retired"}, "retired", "查看详情", config]
] as const)("chooses the next task for %j even with a grant", (state,status,action,target)=>{
  const doc=view([{...tool,...state}],[client]);
  const links=doc.querySelectorAll("a");
  expect(links).toHaveLength(1);
  expect(links[0]?.getAttribute("href")).toBe(target);
  expect(links[0]?.querySelector("[data-tool-state]")?.getAttribute("data-tool-state")).toBe(status);
  // The action word completes the link's accessible name.
  expect(links[0]?.textContent).toContain(action);
  expect(doc.querySelectorAll("form")).toHaveLength(0);
});

it("flags a stale grant, disambiguates name and prefix collisions and keeps recovery in the same tool",()=>{
  const second={...client,id:"two",client_id:"aaaaaaaa-two",access_revision:0};
  const tools=[tool,{...tool,id:"archive",resource:"https://tools.example.test/archive"}];
  const list=view(tools,[client,second]);
  const rows=list.querySelectorAll("a");
  expect(rows[0]?.textContent).toContain("Docs（docs）");
  expect(rows[0]?.querySelector<HTMLElement>("[data-tool-state]")?.dataset).toMatchObject({toolState: "stale-grants", staleGrants: "1"});
  expect(rows[1]?.textContent).toContain("Docs（archive）");
  expect(rows[1]?.querySelector("[data-tool-state]")?.getAttribute("data-tool-state")).toBe("no-clients");
  const detail=view(tools,[client,second],"docs");
  const labels=detail.querySelectorAll("summary");
  expect(labels[0]?.textContent).toContain("aaaaaaaa-one");
  expect(labels[0]?.querySelector("[data-consent-warning]")).toBeNull();
  expect(labels[1]?.textContent).toContain("aaaaaaaa-two");
  expect(labels[1]?.querySelector("[data-consent-warning]")?.getAttribute("data-consent-warning")).toBe("reauthorize");
  expect([...detail.querySelectorAll("a")].find(link=>link.textContent.includes("重新授权"))?.getAttribute("href")).toBe(config);
});

// A refusal newer than the last transfer leads the diagnostics; one that only a
// reconnect clears also heads every tab. Reject a reconnect banner for a
// capacity refusal and a refusal shown over a newer transfer.
it("shows the latest refusal and asks for a reconnect only when the client must authorize again",()=>{
  const transfer:RuntimeMemberModel["activity"][number]={installation:tool.id,authority_revision:2,client_authorization_id:"one",
    started_at:"2026-12-20T09:00:00.000Z",finished_at:"2026-12-20T09:00:01.000Z",attempted:true,upstream_status:200,terminal:"completed",
    error:null,duration_ms:1000,headers_ms:10,request_bytes_observed:10,response_bytes_observed:20};
  const refused=(reason:RuntimeMemberModel["rejections"][number]["reason"],rejected_at="2026-12-22T09:41:05.000Z")=>
    ({installation:tool.id,client_name:"ChatGPT",rejected_at,reason});
  const page=(rejection:RuntimeMemberModel["rejections"][number],section:"configuration"|"diagnostics")=>JSDOM.fragment(renderToStaticMarkup(createElement(RuntimeMemberPage,{
    model:{installations:[tool],consents:[],activity:[transfer],rejections:[rejection]},memberEmail:"member@example.test",selectedId:tool.id,section})));
  const ended=page(refused("family_ended"),"configuration");
  expect(ended.querySelector("[data-runtime-reconnect]")?.getAttribute("data-runtime-reconnect")).toBe("family_ended");
  expect(ended.querySelector("[data-runtime-reconnect]")?.textContent).toContain("客户端「ChatGPT」");
  expect(ended.querySelector("[data-runtime-reconnect] a")?.getAttribute("href")).toBe(config+"&section=diagnostics");
  const diagnosed=page(refused("family_ended"),"diagnostics");
  expect(diagnosed.querySelector("[data-runtime-rejection]")?.getAttribute("data-runtime-rejection")).toBe("family_ended");
  expect(diagnosed.querySelector(".runtime-previous-transfer")?.textContent).toContain("上一次传输");
  expect(diagnosed.querySelector("[data-runtime-reconnect] a")).toBeNull();
  const busy=page(refused("capacity_reached"),"diagnostics");
  expect(busy.querySelector("[data-runtime-reconnect]")).toBeNull();
  expect(busy.querySelector("[data-runtime-rejection]")?.textContent).toContain("不需要重新连接");
  const older=page(refused("capacity_reached","2026-12-19T09:00:00.000Z"),"diagnostics");
  expect(older.querySelector("[data-runtime-rejection]")).toBeNull();
  expect(older.querySelector(".runtime-previous-transfer")).toBeNull();
});

// Reconnecting to the address in the client cannot work once the service moved. A client that
// registers again keeps its name, not its ID, so the old refusal must not outlive the new authorization.
it("asks for the new address after a move and stops asking once the client is authorized again",()=>{
  const rejection={installation:tool.id,client_name:client.client_name,rejected_at:"2026-12-10T00:00:00.000Z",reason:"authority_changed"} as const;
  const page=(consents:RuntimeMemberModel["consents"])=>JSDOM.fragment(renderToStaticMarkup(createElement(RuntimeMemberPage,{
    model:{installations:[tool],consents,activity:[],rejections:[rejection]},memberEmail:"member@example.test",selectedId:tool.id,section:"clients"})));
  const former={...client,resource:"https://tools.example.test/former",authority_revision:1};
  const moved=page([former]);
  expect(moved.querySelector("[data-consent-warning]")?.getAttribute("data-consent-warning")).toBe("address-changed");
  expect(moved.querySelector("[data-runtime-reconnect]")?.textContent).toContain("新地址");
  expect(page([{...client,authority_revision:1}]).querySelector("[data-runtime-reconnect]")?.textContent).not.toContain("新地址");
  const again={...client,id:"again",client_id:"bbbbbbbb-new",created_at:"2026-12-11T00:00:00.000Z"};
  expect(page([again]).querySelector("[data-runtime-reconnect]")).toBeNull();
  expect(page([{...again,client_name:"Another client"}]).querySelector("[data-runtime-reconnect]")).not.toBeNull();
  expect(page([{...again,authority_revision:1}]).querySelector("[data-runtime-reconnect]")).not.toBeNull();
});
