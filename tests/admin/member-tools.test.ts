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
    model:{installations,consents,activity:[]},memberEmail:"member@example.test",selectedId,section:"clients"
  })));
}

// A recorded grant by itself cannot make a disconnected or paused tool usable.
it.each([
  [{personal_feishu:"required"}, "尚未连接飞书账号", "连接飞书", config],
  [{personal_feishu:"app_required"}, "等待管理员配置飞书应用", "查看原因", config],
  [{personal_feishu:"connected"}, "飞书账号已连接", "管理授权", config+"&section=clients"],
  [{phase:"cleaning",personal_feishu:"required"}, "暂不可用", "查看原因", config],
  [{credential_ready:false}, "暂不可用", "查看原因", config],
  [{state:"disabled",personal_feishu:"connected"}, "服务已停用", "查看原因", config],
  [{state:"retired"}, "已退役", "查看详情", config]
] as const)("chooses the next task for %j even with a grant", (state,status,action,target)=>{
  const doc=view([{...tool,...state}],[client]);
  const links=doc.querySelectorAll("a");
  expect(links).toHaveLength(1);
  expect(links[0]?.getAttribute("href")).toBe(target);
  expect(links[0]?.textContent).toContain(status);
  expect(links[0]?.textContent).toContain(action);
  expect(doc.querySelectorAll("form")).toHaveLength(0);
});

it("flags a stale grant, disambiguates name and prefix collisions and keeps recovery in the same tool",()=>{
  const second={...client,id:"two",client_id:"aaaaaaaa-two",access_revision:0};
  const tools=[tool,{...tool,id:"archive",resource:"https://tools.example.test/archive"}];
  const list=view(tools,[client,second]);
  const rows=list.querySelectorAll("a");
  expect(rows[0]?.textContent).toContain("Docs（docs）");
  expect(rows[0]?.textContent).toContain("1 项授权需更新");
  expect(rows[1]?.textContent).toContain("Docs（archive）");
  expect(rows[1]?.textContent).toContain("尚无客户端授权");
  const detail=view(tools,[client,second],"docs");
  const labels=detail.querySelectorAll("summary");
  expect(labels[0]?.textContent).toContain("aaaaaaaa-one");
  expect(labels[0]?.textContent).not.toContain("重新授权");
  expect(labels[1]?.textContent).toContain("aaaaaaaa-two");
  expect(labels[1]?.textContent).toContain("重新授权");
  expect([...detail.querySelectorAll("a")].find(link=>link.textContent.includes("重新授权"))?.getAttribute("href")).toBe(config);
});
