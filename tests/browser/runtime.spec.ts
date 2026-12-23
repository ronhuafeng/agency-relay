import type {Locator,Page} from "@playwright/test";
import { test, expect, openNativeConfirmation, authenticate, expectNoPageOverflow } from "./fixtures";
import {authorizedTokens,pendingConsent,resourceRequest,tokenRequest} from "../runtime/oauth-fixture";
import {ORIGIN} from "./worker";
import {createConsoleSession} from "../../src/auth/console-session";
import {readFileSync} from "node:fs";

test.use({runtime:true});
async function confirm(page:Page,form:Locator,label:string,script=true) {
  if(!script){await openNativeConfirmation(form);await form.locator('[data-confirmation-fallback] input').check();}
  await form.getByRole("button",{name:label,exact:true}).click();
  if(script)await page.getByRole("alertdialog").getByRole("button",{name:label,exact:true}).click();
}
test.describe("Feishu tool selection",()=>{
  test.use({runtime:"connectors",viewport:{width:390,height:900}});
  test("filters Feishu tools, reviews permissions and saves only the staged changes",async({page,worker})=>{
    const configured=await worker.runtimeFixture!.admin("lark-doc",{action:"configure"});
    expect(configured.status).toBe(200);
    await configured.body?.cancel();
    await page.goto("/admin?view=runtime&installation=lark-doc");
    await page.getByRole("link",{name:"飞书工具",exact:true}).click();
    await expect(page.getByRole("link",{name:"飞书工具",exact:true})).toHaveAttribute("aria-current","page");
    await expect(page.getByRole("region",{name:"服务配置",exact:true})).toHaveCount(0);
    const section=page.getByRole("region",{name:"飞书工具",exact:true});
    const search=section.getByRole("searchbox",{name:"搜索飞书工具"});
    const fetchDoc=section.getByRole("checkbox",{name:/读取文档正文/});
    const addComment=section.getByRole("checkbox",{name:/添加文档评论/});
    const calendar=section.getByRole("checkbox",{name:"calendar.v4.calendar.get",exact:true});
    const calendarList=section.getByRole("checkbox",{name:"calendar.v4.calendar.list",exact:true});
    const domain=section.getByRole("combobox",{name:"业务域"});
    const status=section.getByRole("combobox",{name:"工具状态"});
    const save=section.getByRole("button",{name:"保存工具设置",exact:true});
    await expect(domain).toHaveValue("hosted");
    await expect(save).toBeDisabled();
    await expect(section.getByRole("checkbox",{name:"全部启用 10 项"})).toHaveAttribute("aria-checked","mixed");
    await status.selectOption("enabled");
    await expect(addComment).toHaveCount(0);
    await status.selectOption("all");
    await search.fill("fetch-doc");
    await expect(fetchDoc).toBeChecked();
    await fetchDoc.uncheck();
    await section.getByRole("button",{name:"放弃更改"}).click();
    await expect(fetchDoc).toBeChecked();
    await expect(save).toBeDisabled();
    await fetchDoc.uncheck();
    await page.getByRole("link",{name:"成员资格",exact:true}).click();
    await expect(page.getByRole("table",{name:"成员服务资格"})).toBeVisible();
    await page.getByRole("link",{name:"飞书工具",exact:true}).click();
    await expect(search).toBeVisible();
    await expect(fetchDoc).not.toBeChecked();
    // The restored choice is still a change to save, not the saved configuration.
    await expect(save).toBeEnabled();
    await search.fill("add-comments");
    await expect(addComment).not.toBeChecked();
    await addComment.check();
    await search.fill("calendar.v4.calendar.get");
    await expect(domain).toHaveValue("");
    await expect(section.getByText("calendar:calendar:readonly",{exact:true})).toHaveCount(0);
    await section.getByRole("button",{name:"calendar.v4.calendar.get的权限详情",exact:true}).click();
    await expect(section.getByText("calendar:calendar:readonly",{exact:true})).toBeVisible();
    await section.getByRole("checkbox",{name:"全部启用 1 项"}).check();
    await expect(calendar).toBeChecked();
    await search.fill("calendar.v4.calendar.list");
    await expect(calendarList).not.toBeChecked();
    await search.fill("unmatched-tool-fixture");
    await expect(section.getByRole("listitem")).toHaveCount(0);
    await expect(section.getByRole("status").filter({hasText:"没有匹配的工具"})).toBeVisible();
    await confirm(page,section.locator("form"),"保存工具设置");
    await expect(page.locator('[data-mutation-flash="runtime_changed"]')).toBeVisible();
    await page.reload();
    await search.fill("calendar.v4.calendar.get");
    await expect(calendar).toBeChecked();
    await search.fill("fetch-doc");
    await expect(fetchDoc).not.toBeChecked();
    await search.fill("add-comments");
    await expect(addComment).toBeChecked();
    await expectNoPageOverflow(page);
  });
  test("reviews new high-risk tools outside the first page before saving a complete filtered set",async({page,worker})=>{
    const fixture=worker.runtimeFixture!;
    const configured=await fixture.admin("lark-doc",{action:"configure"});
    expect(configured.status).toBe(200);await configured.body?.cancel();
    const targets=["calendar.v4.exchangeBinding.delete","calendar.v4.timeoffEvent.delete"];
    const definitions=JSON.parse(readFileSync(new URL("../../src/runtime/connectors/lark-doc/openapi-executable.json",import.meta.url),"utf8")) as {name:string;domain:string;risk:string}[];
    const calendar=definitions.filter(tool=>tool.domain==="calendar");
    const initial=calendar.filter(tool=>tool.risk==="high-risk-write"&&!targets.includes(tool.name)).map(tool=>tool.name);
    initial.push(...calendar.filter(tool=>tool.risk!=="high-risk-write").slice(0,6).map(tool=>tool.name),"calendar.v4.timeoffEvent.create");
    const stored=await fixture.admin("lark-doc",{action:"tools",names:initial,expectedRevision:1,operationId:"initial-calendar"});
    expect(stored.status).toBe(200);await stored.body?.cancel();
    const read=async()=>{
      const row=await fixture.db.prepare("SELECT feishu_tools FROM runtime_installations WHERE id='lark-doc'").first<{feishu_tools:string}>();
      return (JSON.parse(row!.feishu_tools) as string[]).sort();
    };
    await page.goto("/admin?view=runtime&installation=lark-doc&section=tools");
    const tools=page.getByRole("region",{name:"飞书工具",exact:true});
    await tools.getByRole("combobox",{name:"业务域"}).selectOption("calendar");
    await tools.getByRole("combobox",{name:"工具状态"}).selectOption("disabled");
    await expect(tools.getByRole("list",{name:"日历的工具"}).getByRole("listitem")).toHaveCount(25);
    for(const name of targets)await expect(tools.getByRole("checkbox",{name,exact:true})).toHaveCount(0);
    await tools.getByRole("checkbox",{name:"全部启用 30 项"}).check();
    const save=tools.getByRole("button",{name:"保存工具设置",exact:true});
    await save.click();
    const dialog=page.getByRole("alertdialog");
    const counts=dialog.locator('dl[aria-label="工具变更摘要"]');
    for(const [label,value] of [["草稿已选","41 项"],["含高风险写入","6 项"],["新增","30 项"],["关闭","0 项"]]) {
      await expect(counts.getByText(label,{exact:true}).locator("xpath=following-sibling::dd[1]")).toHaveText(value);
    }
    for(const name of targets)await expect(dialog).toContainText(name);
    await expect(dialog).not.toContainText("calendar.v4.calendar.delete");
    await page.keyboard.press("Escape");await expect(save).toBeFocused();
    expect(await read()).toEqual([...initial].sort());
    await save.click();
    await dialog.getByRole("button",{name:"保存工具设置",exact:true}).click();
    await expect(page.locator('[data-mutation-flash="runtime_changed"]')).toBeVisible();
    expect(await read()).toEqual(calendar.map(tool=>tool.name).sort());
  });
  test("reconciles a lost tool save response by reading the installation once",async({page,worker})=>{
    const fixture=worker.runtimeFixture!;
    const configured=await fixture.admin("lark-doc",{action:"configure"});
    expect(configured.status).toBe(200);await configured.body?.cancel();
    const target="/admin?view=runtime&installation=lark-doc&section=tools";
    await page.goto(target);
    const section=page.getByRole("region",{name:"飞书工具",exact:true});
    const add=section.getByRole("checkbox",{name:/添加文档评论/});
    await add.check();
    const held=worker.hold({method:"POST",path:"/admin/ui/runtime-installations/lark-doc"});
    try {
      await confirm(page,section.locator("form"),"保存工具设置");
      await held.entered;
      held.disconnect();
    } finally {held.release();}
    const read=page.getByRole("link",{name:"查看当前配置",exact:true});
    await expect(read).toBeVisible();
    const attempts=()=>worker.requests.filter(request=>request.method==="POST"&&request.path==="/admin/ui/runtime-installations/lark-doc").length;
    const beforeReading=attempts();
    expect(await read.evaluate((node:HTMLAnchorElement)=>node.href)).toBe(ORIGIN+target);
    await expect(page.getByText(/结果尚未确认/).first()).toBeVisible();
    await expect(section.locator('button[type="submit"]:not([disabled])')).toHaveCount(0);
    await read.click();
    await expect(add).toBeChecked();
    await expect(section.getByRole("button",{name:"保存工具设置",exact:true})).toBeDisabled();
    expect(attempts()).toBe(beforeReading);
    const writes=await fixture.db.prepare("SELECT COUNT(*) AS count FROM control_changes c JOIN control_change_subjects s ON s.change_id=c.id WHERE c.action='runtime.tools' AND s.subject_type='tool' AND s.subject_id='lark-doc'").first();
    expect(writes?.count).toBe(1);
  });
  test("saves the union of two bulk-selected domains in one submission",async({page,worker})=>{
    const fixture=worker.runtimeFixture!;
    const configured=await fixture.admin("lark-doc",{action:"configure"});
    expect(configured.status).toBe(200);
    await configured.body?.cancel();
    await page.goto("/admin?view=runtime&installation=lark-doc&section=tools");
    const section=page.getByRole("region",{name:"飞书工具",exact:true});
    const domain=section.getByRole("combobox",{name:"业务域"});
    const bulk=section.getByRole("checkbox",{name:/^全部启用/});
    await domain.selectOption("bitable");
    await bulk.check();
    await domain.selectOption("sheets");
    await bulk.check();
    await confirm(page,section.locator("form"),"保存工具设置");
    await expect(page.locator('[data-mutation-flash="runtime_changed"]')).toBeVisible();
    const row=await fixture.db.prepare("SELECT feishu_tools FROM runtime_installations WHERE id='lark-doc'").first<{feishu_tools:string}>();
    const saved=JSON.parse(row!.feishu_tools) as string[];
    expect(saved).toEqual(expect.arrayContaining(["bitable.v1.appTable.list","sheets.v3.spreadsheet.get","search-doc"]));
    expect(worker.requests.filter(request=>request.method==="POST"&&request.path==="/admin/ui/runtime-installations/lark-doc")).toHaveLength(1);
    await page.reload();
    for(const name of ["bitable","sheets"]) {
      await domain.selectOption(name);
      await expect(bulk).toBeChecked();
    }
  });
});
test.describe("Native Feishu tool review",()=>{
  test.use({runtime:"connectors",script:false,viewport:{width:390,height:900}});
  test("preserves the uncommitted selection through native review and rejects a stale confirmation",async({page,worker})=>{
    const fixture=worker.runtimeFixture!;
    const configured=await fixture.admin("lark-doc",{action:"configure"});
    expect(configured.status).toBe(200);await configured.body?.cancel();
    const target="/admin?view=runtime&installation=lark-doc&section=tools";
    const name="calendar.v4.calendar.delete";
    await page.goto(target);
    async function selectRisk() {
      const group=page.locator('details[data-feishu-group="calendar"]');
      await group.locator("summary").first().click();
      await group.getByRole("checkbox",{name,exact:true}).check();
    }
    await selectRisk();
    await page.getByRole("button",{name:"预览工具变更",exact:true}).click();
    const review=page.getByRole("region",{name:"确认工具变更",exact:true});
    await expect(review).toContainText(name);
    const lookup=()=>fixture.db.prepare("SELECT revision,feishu_tools FROM runtime_installations WHERE id='lark-doc'").first<{revision:number;feishu_tools:string|null}>();
    expect((await lookup())?.revision).toBe(1);
    await page.getByText("继续调整草稿",{exact:true}).click();
    await expect(page.locator('details[data-feishu-group="calendar"]').locator('input[name="tool.calendar.v4.calendar.delete"]')).toBeChecked();
    const concurrent=await fixture.admin("lark-doc",{action:"tools",expectedRevision:1,operationId:"other-admin",names:["search-user"]});
    expect(concurrent.status).toBe(200);await concurrent.body?.cancel();
    await review.getByRole("button",{name:"确认保存工具设置",exact:true}).click();
    const read=page.getByRole("link",{name:"查看当前配置",exact:true});
    await expect(read).toHaveAttribute("href",target);
    expect(JSON.parse((await lookup())!.feishu_tools!)).toEqual(["search-user"]);
    await read.click();
    await selectRisk();
    await page.getByRole("button",{name:"预览工具变更",exact:true}).click();
    await page.getByRole("region",{name:"确认工具变更",exact:true}).getByRole("button",{name:"确认保存工具设置",exact:true}).click();
    await expect(page.locator('main[data-dashboard-mutation="runtime_changed"]')).toBeVisible();
    expect(JSON.parse((await lookup())!.feishu_tools!).sort()).toEqual([name,"search-user"]);
  });
});

test("retries only the selected member list while the exact service remains authorized",async({page,worker})=>{
  const fixture=worker.runtimeFixture!;
  const target="/admin?view=runtime&installation=google-stitch&section=members&q=member";
  const changeFault=async(kind:string,on:boolean)=>{
    const response=await fixture.expire(kind,String(on));expect(response.status).toBe(200);await response.body?.cancel();
  };
  const heading=page.getByRole("heading",{name:"Google Stitch",exact:true});
  const region=page.getByRole("region",{name:"成员使用资格"});
  const row=region.getByRole("row").filter({hasText:"member@example.test"});
  await page.goto(target);
  await expect(row.getByRole("button",{name:"撤回资格"})).toBeVisible();
  await changeFault("fail-member-list-read",true);
  expect((await page.reload())?.status()).toBe(200);
  await expect(heading).toBeVisible();
  await expect(page.getByRole("link",{name:"服务配置"})).toBeVisible();
  await expect(region.getByRole("alert")).toHaveAttribute("data-read-state", "unavailable");
  await expect(region.getByRole("textbox")).toHaveValue("member");
  await expect(region.getByRole("button",{name:/授予资格|撤回资格/})).toHaveCount(0);
  await expect(region.getByText("没有匹配的成员。")).toHaveCount(0);
  const retry=region.getByRole("link",{name:"重新读取"});
  await changeFault("fail-member-list-read",false);
  const reloaded=page.waitForResponse(response=>response.request().isNavigationRequest()&&response.request().method()==="GET");
  await retry.click();
  const response=await reloaded;
  expect(response.status()).toBe(200);
  const actual=new URL(response.url()).searchParams;
  for(const [key,value] of new URL(target,ORIGIN).searchParams)expect(actual.get(key)).toBe(value);
  await expect(row.getByRole("button",{name:"撤回资格"})).toBeVisible();

  // The selected installation and administrator must still be rechecked after the list attempt.
  await changeFault("fail-member-list-read",true);
  await changeFault("fail-final-installation-read",true);
  expect((await page.reload())?.status()).toBe(503);
  await expect(heading).toHaveCount(0);
  await expect(region).toHaveCount(0);
  await expect(page.getByRole("link",{name:"重新读取",exact:true})).toBeVisible();
});

test("renews elapsed member access for the exact service without re-granting a disabled account",async({page,worker,context})=>{
  const fixture=worker.runtimeFixture!;
  const elapsed="2000-01-01T00:00:00.000Z";
  await fixture.db.prepare("UPDATE runtime_installation_access SET expires_at=? WHERE installation_id='google-stitch' AND user_id='member'").bind(elapsed).run();
  await fixture.db.prepare("INSERT INTO runtime_installation_access(installation_id,user_id,state,revision,expires_at,updated_at) VALUES('google-stitch','other','granted',1,?,?)").bind(elapsed,elapsed).run();
  await fixture.db.prepare("UPDATE users SET status='disabled' WHERE id='other'").run();
  const target="/admin?area=me&view=integrations&installation=google-stitch";
  await authenticate(context,worker,"member");
  expect((await page.goto(target))?.status()).toBe(404);
  await authenticate(context,worker,"admin");
  await page.goto("/admin?view=runtime&installation=google-stitch&section=members");
  const table=page.getByRole("table",{name:"成员服务资格"});
  const disabled=table.getByRole("row").filter({hasText:"other@example.test"});
  await expect(disabled.getByRole("button",{name:"撤回资格",exact:true})).toBeVisible();
  await expect(disabled.getByRole("button",{name:"授予资格",exact:true})).toHaveCount(0);
  const member=table.getByRole("row").filter({hasText:"member@example.test"});
  await expect(member.locator('[data-access-state="expired"]')).toBeVisible();
  // This scenario exercises the enhanced dialog. The native form is also
  // operable before the client script has taken over confirmation.
  await expect(member.locator("[data-confirmation-fallback]:not([hidden])")).toHaveCount(0);
  // Read the form's confirmation before the modal dialog makes the rest of the page inert.
  const grant=member.getByRole("button",{name:"授予资格",exact:true});
  const grantConfirmation=(await grant.locator("xpath=ancestor::form[1]").getAttribute("data-confirmation"))!;
  await grant.click();
  const confirmation=page.getByRole("alertdialog");
  await expect(confirmation).toContainText(grantConfirmation);
  await confirmation.getByRole("button",{name:"授予资格",exact:true}).click();
  await expect(member.getByRole("button",{name:"撤回资格",exact:true})).toBeVisible();
  expect(await fixture.db.prepare("SELECT state,expires_at FROM runtime_installation_access WHERE installation_id='google-stitch' AND user_id='member'").first()).toEqual({state:"granted",expires_at:null});
  await authenticate(context,worker,"member");
  expect((await page.goto(target))?.status()).toBe(200);
  await expect(page.getByRole("heading",{name:"Google Stitch",exact:true})).toBeVisible();
});

test("retirement ends setup and preserves the member's own consent and transport history",async({page,worker,context})=>{
  const fixture=worker.runtimeFixture!;
  const target="/admin?area=me&view=integrations&installation=google-stitch";
  const clients=page.getByRole("region",{name:"客户端授权"});
  await authenticate(context,worker,"member");
  await page.goto(target+"&section=clients");
  await clients.getByRole("link",{name:"查看接入配置"}).click();
  await expect(page.getByRole("button",{name:"复制命令"})).toBeVisible();
  const authorization=await authorizedTokens(fixture);
  const observed=await resourceRequest(fixture,authorization.tokens.access_token);
  expect(observed.status).toBe(200);await observed.body?.cancel();
  await authenticate(context,worker,"admin");
  await page.goto("/admin?view=runtime&installation=google-stitch");
  await confirm(page,page.locator("form").filter({has:page.getByRole("button",{name:"停用服务"})}),"停用服务");
  await expect(page.getByRole("button",{name:"启用服务",exact:true})).toBeVisible();
  await authenticate(context,worker,"member");
  await page.goto(target);
  await expect(page.locator('[data-login-ready="false"]')).toBeVisible();
  await authenticate(context,worker,"admin");
  await page.goto("/admin?view=runtime&installation=google-stitch");
  await confirm(page,page.locator("form").filter({has:page.getByRole("button",{name:"永久退役服务"})}),"永久退役服务");
  await expect(page.locator('[data-runtime-blocker="retired"]')).toBeVisible();
  await authenticate(context,worker,"member");
  await page.goto(target);
  await expect(page.getByRole("status").filter({hasText:"永久退役"})).toBeVisible();
  await expect(page.getByRole("region",{name:"原有 Codex 配置"})).toContainText("[mcp_servers.google-stitch]");
  await expect(page.getByRole("button",{name:"复制命令"})).toHaveCount(0);
  await expect(page.getByText("codex mcp login google-stitch",{exact:true})).toHaveCount(0);
  await page.getByRole("link",{name:"客户端授权",exact:true}).click();
  const consents=page.getByRole("list",{name:"已记录的客户端授权"});
  await expect(consents.locator('[data-consent-warning="retired"]').first()).toBeVisible();
  await consents.locator("summary").click();
  await expect(consents.getByRole("button",{name:"撤销授权"})).toBeVisible();
  await page.getByRole("link",{name:"诊断",exact:true}).click();
  const history=page.getByRole("region",{name:"最近传输"});
  await expect(history.locator("[data-upstream-status]")).toHaveAttribute("data-upstream-status", "200");
  expect(await history.locator("[data-stale-authority]").count()).toBeGreaterThan(0);
  await expect(history.getByText(/尚未配置，请联系管理员/)).toHaveCount(0);
  await page.getByRole("link",{name:"客户端授权",exact:true}).click();
  await consents.locator("summary").click();
  await confirm(page,consents.locator("form"),"撤销授权");
  await expect(clients).toBeVisible();
  await expect(consents).toHaveCount(0);
  await expect(clients.getByRole("link",{name:"查看接入配置"})).toHaveCount(0);
});

for(const script of [true,false])test.describe(`Runtime personal native form, script ${script}`,()=>{
  test.use({identity:"member",script,viewport:{width:script?1440:390,height:900}});
  test("URL setup and own revoke preserve other consent and member privacy",async({page,worker,context})=>{
    const f=worker.runtimeFixture!;
    const auth=await authorizedTokens(f);
    const sibling=await authorizedTokens(f);
    await page.goto("/admin?area=me&view=integrations");
    await expect(page.getByRole("region",{name:"其他授权"})).toHaveCount(0);
    await expect(page.locator('form[action^="/me/ui/runtime-clients/"]')).toHaveCount(0);
    await page.getByRole("link",{name:/Google Stitch.*2 项客户端授权.*管理授权/}).click();
    await expect(page.getByRole("link",{name:"客户端授权",exact:true})).toHaveAttribute("aria-current","page");
    await expect(page.getByRole("button",{name:"撤销授权"})).toHaveCount(0);
    await page.getByRole("link",{name:"接入配置",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Google Stitch",exact:true})).toBeVisible();
    await expect(page.getByRole("heading",{name:"我的工具",exact:true})).toHaveCount(0);
    expect(await page.locator('#runtime-detail pre').allTextContents()).toEqual([
      '[mcp_servers.google-stitch]\nurl = "https://design.example.test/google-stitch"\n',"codex mcp login google-stitch"
    ]);
    await page.getByRole("link",{name:"诊断",exact:true}).click();
    await expect(page.getByRole("region",{name:"最近传输",exact:true})).toBeVisible();
    await expect(page.getByRole("region",{name:"Codex MCP 配置"})).toHaveCount(0);
    await page.getByRole("link",{name:"客户端授权",exact:true}).click();
    await expect(page.getByRole("list",{name:"已记录的客户端授权"})).toContainText("Synthetic client");
    const clients=page.getByRole("list",{name:"已记录的客户端授权"});
    const selected=page.locator("summary").filter({hasText:auth.clientId.slice(0,8)});
    await expect(clients.locator("summary").filter({hasText:sibling.clientId.slice(0,8)})).toBeVisible();
    await selected.click();
    const revoke=clients.getByRole("listitem").filter({has:selected}).locator("form");
    await expect(clients.getByRole("button",{name:"撤销授权"})).toHaveCount(1);
    if(script){
      for(const width of [320,390,624,633,708,793,1024,1440]){
        await page.setViewportSize({width,height:900});
        expect(await revoke.getByRole("button",{name:"撤销授权"}).evaluate(button=>{
          const label=document.createRange();
          label.selectNodeContents(button);
          return label.getBoundingClientRect().height < 2 * parseFloat(getComputedStyle(button).lineHeight)
            && button.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
        }), String(width)).toBe(true);
      }
      await revoke.getByRole("button",{name:"撤销授权",exact:true}).click();
      const dialog=page.getByRole("alertdialog");
      await expect(dialog).toContainText("Synthetic client");
      await expect(dialog).toContainText(auth.clientId.slice(0,8));
      await expect(dialog).toContainText("https://design.example.test/google-stitch");
      await dialog.getByRole("button",{name:"取消",exact:true}).click();
    }
    await confirm(page,revoke,"撤销授权",script);
    await expect(page.getByRole("status").filter({hasText:"客户端授权已撤销"})).toBeVisible();
    await expect(page.getByRole("link",{name:"客户端授权",exact:true})).toHaveAttribute("aria-current","page");
    await page.getByRole("link",{name:"工具",exact:true}).click();
    await expect(page.getByRole("link",{name:/Google Stitch.*1 项客户端授权.*管理授权/})).toBeVisible();
    const denied=await resourceRequest(f,auth.tokens.access_token);expect(denied.status).toBe(401);await denied.body?.cancel();
    const kept=await resourceRequest(f,sibling.tokens.access_token);expect(kept.status).toBe(200);await kept.body?.cancel();
    expect(worker.requests.filter(r=>r.method==="POST"&&r.path.startsWith("/me/ui/runtime-clients/")).length).toBe(1);
    await authenticate(context,worker,"other");
    await page.goto("/admin?area=me&view=integrations");
    await expect(page.locator('[data-empty="runtime-tools"]')).toBeVisible();
    const foreign=await page.goto("/admin?area=me&view=integrations&installation=google-stitch");expect(foreign?.status()).toBe(404);
    await expect(page.getByRole("heading",{name:"没有这个工具服务",exact:true})).toBeVisible();
    await expectNoPageOverflow(page);
  });
});

for(const identity of ["admin","member"] as const)for(const script of [true,false])test.describe(`Expired Runtime form, ${identity}, script ${script}`,()=>{
  test.use({identity,script,viewport:{width:390,height:900}});
  test("offers read-only login recovery and never replays the rejected operation",async({page,worker,context})=>{
    const f=worker.runtimeFixture!;
    const auth=identity==="member"?await authorizedTokens(f):null;
    const target=identity==="admin"?"/admin?view=runtime&installation=google-stitch":"/admin?area=me&view=integrations&installation=google-stitch&section=clients";
    await page.goto(target);
    if(auth)await page.getByRole("list",{name:"已记录的客户端授权"}).locator("summary").click();
    if(script)await expect(page.locator('[data-confirmation-fallback]:not([hidden])')).toHaveCount(0);
    const form=identity==="admin"?page.locator('form:has(input[name="action"][value="disable"])'):
      page.getByRole("list",{name:"已记录的客户端授权"}).locator("form");
    await f.db.prepare("UPDATE console_sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE user_id=?").bind(identity).run();
    await confirm(page,form,identity==="admin"?"停用服务":"撤销授权",script);
    await expect(page.locator(script?'[data-recovery-state="login"] [data-console-outcome="rejected"]':'[data-console-terminal-result="rejected"]')).toBeVisible();
    const login=page.getByRole("link",{name:"重新登录",exact:true});
    const destination=new URL((await login.getAttribute("href"))!,ORIGIN);
    expect(destination.pathname).toBe("/login");
    expect(destination.searchParams.get("return")).toBe(target);
    expect((await f.db.prepare("SELECT state FROM runtime_installations WHERE id='google-stitch'").first())?.state).toBe("enabled");
    if(auth){const retained=await resourceRequest(f,auth.tokens.access_token);expect(retained.status).toBe(200);await retained.body?.cancel();}
    // The IdP itself is not under test. Restore a fresh native session, then use
    // the exact allowed GET destination encoded by the rejected form's recovery.
    const session=await createConsoleSession(f.env,{id:identity,email:`${identity}@example.test`,sessionEpoch:0});
    f.cookies.set(identity,`__Host-agency-console=${session}`);
    await authenticate(context,worker,identity);
    await page.goto(destination.searchParams.get("return")!);
    if(identity==="admin"){await expect(page.getByRole("region",{name:"Google Stitch 管理",exact:true})).toBeVisible();await expect(page.getByRole("textbox",{name:"服务名称",exact:true})).toHaveValue("Google Stitch");}
    else await expect(page.getByRole("list",{name:"已记录的客户端授权"})).toContainText("Synthetic client");
    expect(worker.requests.filter(r=>r.method==="POST"&&(r.path.startsWith("/me/ui/runtime-clients/")||r.path==="/admin/ui/runtime-installations/google-stitch")).length).toBe(1);
  });
});

test("the same client needs fresh member consent after an administrator rebinds the shared upstream",async({page,worker,context})=>{
  const f=worker.runtimeFixture!;
  const settings="/admin?view=runtime&installation=google-stitch";
  // The normal fixture starts granted. Start this subject before that decision.
  await f.db.prepare("DELETE FROM runtime_installation_access WHERE installation_id='google-stitch' AND user_id='member'").run();
  await page.goto(settings+"&section=members");
  const member=page.getByRole("table",{name:"成员服务资格"}).getByRole("row").filter({hasText:"member@example.test"});
  await confirm(page,member.locator("form"),"授予资格");
  await expect(member.getByRole("button",{name:"撤回资格",exact:true})).toBeVisible();

  async function consent(clientId?:string) {
    const pending=await pendingConsent(f,undefined,clientId);
    const binding=pending.cookie.split("; ").find(value=>value.startsWith("__Host-runtime-transaction="))!;
    await authenticate(context,worker,"member");
    await context.addCookies([{name:"__Host-runtime-transaction",value:binding.slice(binding.indexOf("=")+1),url:ORIGIN,httpOnly:true,secure:true,sameSite:"Lax"}]);
    let accessToken="";
    let callbackHasReferrer:boolean|null=null;
    const clearCallback=worker.acceptRuntimeCallback(async(url,hasReferrer)=>{
      callbackHasReferrer=hasReferrer;
      const code=url.searchParams.get("code");
      if(!code) return;
      const response=await tokenRequest(f,{grant_type:"authorization_code",client_id:pending.clientId,code,redirect_uri:pending.query.get("redirect_uri")!,resource:pending.query.get("resource")!,code_verifier:pending.verifier});
      if(response.ok) accessToken=(await response.json() as {access_token:string}).access_token;
      else await response.body?.cancel();
    });
    try {
      await page.goto(pending.target.pathname);
      await expect(page.getByRole("heading",{name:"允许这个客户端使用「Google Stitch」？",exact:true})).toBeVisible();
      await expect(page.locator("main [data-consent-scope]")).toHaveAttribute("data-consent-scope", "all-tools");
      await page.getByRole("button",{name:"允许",exact:true}).click();
      await expect(page.getByRole("heading",{name:"Google Stitch",exact:true})).toBeVisible();
      expect(Boolean(accessToken)).toBe(true);
      expect(callbackHasReferrer).toBe(false);
      await page.getByRole("link",{name:"客户端授权",exact:true}).click();
      await expect(page.getByRole("list",{name:"已记录的客户端授权"})).toContainText("Synthetic client");
      return {clientId:pending.clientId,accessToken};
    } finally {clearCallback();}
  }
  async function useTools(token:string) {
    const result=await f.runtime.dispatchFetch("https://design.example.test/google-stitch",{method:"POST",
      headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0",id:19,method:"tools/call",params:{name:"synthetic_probe",arguments:{}}})});
    if(result.ok){
      const body=await result.json() as {id:number;result?:{content?:{text?:string}[]}};
      expect(body.id===19&&body.result?.content?.[0]?.text==="Synthetic task completed").toBe(true);
    }else await result.body?.cancel();
    return result.status;
  }
  const first=await consent();
  expect(await useTools(first.accessToken)).toBe(200);
  await authenticate(context,worker,"admin");
  await page.goto(settings);
  await page.getByRole("radio",{name:"更改请求头或账号",exact:true}).click();
  const rebind=page.locator('form:has(input[name="authority"][value="rebind"])');
  await rebind.locator('input[name="material"]').fill("synthetic-different-account");
  await confirm(page,rebind,"绑定上游凭据");
  await expect(page.locator('[data-mutation-flash="runtime_changed"]')).toBeVisible();
  expect(await useTools(first.accessToken)).toBe(401);
  const next=await consent(first.clientId);
  expect(await useTools(next.accessToken)).toBe(200);
  // Renewing the same client consent replaces its old token family.
  expect(await useTools(first.accessToken)).toBe(401);
  const oldSession=f.cookies.get("member")!;
  const memberRead=()=>f.runtime.dispatchFetch(ORIGIN+"/runtime/integrations",{headers:{Cookie:oldSession}});
  const beforeLogout=await memberRead();expect(beforeLogout.status).toBe(200);await beforeLogout.body?.cancel();
  await page.goto("/logout");
  const [logout]=await Promise.all([
    page.waitForResponse(response=>response.url()===ORIGIN+"/logout"&&response.request().method()==="POST"),
    page.getByRole("button",{name:"退出登录",exact:true}).click(),
  ]);
  expect(logout.status()).toBe(302);
  await page.waitForURL(ORIGIN+"/login");
  const afterLogout=await memberRead();expect(afterLogout.status).toBe(401);await afterLogout.body?.cancel();
  expect(await useTools(next.accessToken)).toBe(200);
  expect(worker.requests.filter(request=>request.method==="POST"&&request.path==="/logout")).toHaveLength(1);
});

test("uncertain credential write clears input and recovers without repeating supply",async({page,worker})=>{
  const f=worker.runtimeFixture!;
  const failure=await f.expire("fail-write","true");await failure.body?.cancel();
  await page.goto("/admin?view=runtime&installation=google-stitch");
  await page.getByRole("link",{name:"成员资格",exact:true}).click();
  await expect(page.getByRole("link",{name:"飞书工具",exact:true})).toHaveCount(0);
  const member=page.getByRole("table",{name:"成员服务资格"}).getByRole("row").filter({hasText:"other@example.test"});
  await member.getByRole("button",{name:"授予资格",exact:true}).click();
  const accessConfirmation=page.getByRole("alertdialog");
  await expect(accessConfirmation).toContainText("other@example.test");
  await expect(accessConfirmation).toContainText("Google Stitch");
  await expect(accessConfirmation).toContainText("https://design.example.test/google-stitch");
  await accessConfirmation.getByRole("button",{name:"取消",exact:true}).click();
  expect(await f.db.prepare("SELECT state FROM runtime_installation_access WHERE installation_id='google-stitch' AND user_id='other'").first()).toBeNull();
  await page.getByRole("link",{name:"服务配置",exact:true}).click();
  await page.getByRole("radio",{name:"同一上游账号",exact:true}).check();
  const form=page.locator('form:has(input[name="authority"][value="same"])');
  await form.locator('input[name="material"]').fill("synthetic-replacement-not-for-production");
  const held=worker.hold({method:"POST",path:"/admin/ui/runtime-installations/google-stitch"});
  let nativePost=false;
  page.on("request",request=>{if(request.method()==="POST"&&new URL(request.url()).pathname==="/admin/ui/runtime-installations/google-stitch")nativePost=request.isNavigationRequest();});
  try {
    await form.getByRole("button",{name:"更新凭据",exact:true}).click();
    const credentialConfirmation=page.getByRole("alertdialog");
    await expect(credentialConfirmation).toContainText("Google Stitch");
    await expect(credentialConfirmation).toContainText("https://design.example.test/google-stitch");
    await credentialConfirmation.getByRole("button",{name:"更新凭据",exact:true}).click();
    await held.entered;
    expect(nativePost).toBe(false);
    expect(await page.evaluate(()=>document.querySelector<HTMLInputElement>('input[name="material"]')?.value==="")).toBe(true);
  } finally {held.release();}
  await expect(page.locator('[data-console-recovery] [data-console-outcome="unknown"]')).toBeVisible();
  // The server's public terminal page disposed the private runtime. Its link
  // starts a new GET; unlike retained unknown forms it needs no beforeunload dialog.
  await page.getByRole("link",{name:"查看当前页面",exact:true}).click();
  await expect(page.locator('[data-runtime-recovery="writing"] [role="alert"]')).toBeVisible();
  expect(await page.locator('input[name="material"]').count()).toBe(0);
  const state=await f.db.prepare("SELECT phase,state FROM runtime_installations WHERE id='google-stitch'").first();
  expect(state).toEqual({phase:"writing",state:"enabled"});
  const recover=page.locator('form:has(input[name="action"][value="recover"])');
  await confirm(page,recover,"放弃未确认凭据并停用");
  await expect(page.locator('[data-mutation-flash="runtime_changed"]')).toBeVisible();
  const final=await f.db.prepare("SELECT phase,state,credential_ref IS NULL AS empty FROM runtime_installations WHERE id='google-stitch'").first();
  expect(final).toEqual({phase:"ready",state:"disabled",empty:1});
  expect(worker.requests.filter(r=>r.method==="POST"&&r.path==="/admin/ui/runtime-installations/google-stitch").length).toBe(2);
});

test("saving one setting keeps the unsaved edit of another",async({page,worker})=>{
  await page.goto("/admin?view=runtime&installation=google-stitch");
  const name=page.getByRole("textbox",{name:"服务名称",exact:true});
  await name.fill("Design tools");
  const path=page.locator('form:has(input[name="action"][value="path"])');
  await path.getByRole("textbox",{name:"服务路径",exact:true}).fill("/moved-stitch");
  await confirm(page,path,"保存路径");
  await expect(page.locator('[data-mutation-flash="runtime_changed"]')).toBeVisible();
  await expect(name).toHaveValue("Design tools");
  const rename=page.locator('form:has(input[name="action"][value="rename"])');
  await confirm(page,rename,"保存名称");
  await expect(page.getByRole("heading",{name:"Design tools",exact:true})).toBeVisible();
  expect(await worker.runtimeFixture!.db.prepare("SELECT label,resource FROM runtime_installations WHERE id='google-stitch'").first())
    .toEqual({label:"Design tools",resource:"https://design.example.test/moved-stitch"});
});

for (const script of [true,false]) test.describe(`Runtime workspace script ${script}`,()=>{
  test.use({identity:"admin",script,viewport:{width:script?1440:390,height:900},colorScheme:script?"light":"dark"});
  test("keeps credential authority choices explicit and usable without disclosures",async({page,worker})=>{
    await page.goto("/admin?view=runtime&installation=google-stitch");
    await expect(page.locator("main details")).toHaveCount(0);
    const same=page.locator('form:has(input[name="authority"][value="same"])');
    const rebind=page.locator('form:has(input[name="authority"][value="rebind"])');
    await expect(same).toBeVisible();await expect(rebind).toBeHidden();
    await page.getByRole("radio",{name:"更改请求头或账号",exact:true}).focus();
    await page.keyboard.press("Space");
    await expect(rebind).toBeVisible();await expect(same).toBeHidden();
    await expect(rebind.locator('input[name="material"]')).toHaveAttribute("type","password");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("radio",{name:"同一上游账号",exact:true})).toBeChecked();
    await expect(same).toBeVisible();await expect(rebind).toBeHidden();
    await expectNoPageOverflow(page);
    if(script){
      const retire=page.getByRole("button",{name:"永久退役服务",exact:true});
      // The dialog presents exactly the retirement confirmation its form carries; read it
      // before the modal dialog makes the rest of the page inert.
      const retirement=(await retire.locator("xpath=ancestor::form[1]").getAttribute("data-confirmation"))!;
      await retire.click();const dialog=page.getByRole("alertdialog");
      await expect(dialog).toContainText(retirement);
      await dialog.getByRole("button",{name:"取消",exact:true}).click();
      await expect(retire).toBeFocused();
    }
    expect(worker.requests.filter(request=>request.method==="POST")).toHaveLength(0);
  });
});

test.describe("Member tool list geometry", () => {
  test.use({identity:"member"});
  test("a whole tool row opens one task, with aligned names and actions", async ({page}) => {
    await page.goto("/admin?area=me&view=integrations");
    const actions = page.getByRole("list", {name:"我的工具"}).getByRole("link");
    await expect(actions).toHaveCount(2);
    const design=actions.filter({hasText:"Google Stitch"});
    await expect(design).toHaveAttribute("href","/admin?area=me&view=integrations&installation=google-stitch");
    await expect(design.locator("[data-tool-state]")).toHaveAttribute("data-tool-state","no-clients");
    await expect(actions.last().locator("strong")).toHaveText("飞书文档");
    // The names differ in script and length. Give both rows the same state and action so only the names differ.
    const state=await design.locator("strong + span").textContent();
    await actions.last().locator("strong + span").evaluate((line,text) => {line.textContent=text},state);
    await actions.last().locator(":scope > span:last-child").evaluate(action => {action.firstChild!.textContent="接入工具"});
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320,390,454,455,456,525,624,633,708,793,1280]) {
      await page.setViewportSize({width, height:900});
      const [a,b] = await actions.evaluateAll(links => links.map(link => {
        const box = link.getBoundingClientRect();
        const row = link.closest("li")!.getBoundingClientRect();
        const title = link.querySelector("strong")!.getBoundingClientRect();
        const action = link.lastElementChild!.getBoundingClientRect();
        const icon = link.firstElementChild!.getBoundingClientRect();
        return {left:box.left, right:box.right, height:box.height, title:title.left, icon:icon.left,
          start:action.left, end:action.right, full:box.width===row.width && box.height>=row.height-1,
          fits:icon.right<title.left && title.right<action.left && action.right<=box.right};
      }));
      for(const key of ["left","right","height","title","icon","start","end"] as const)
        expect(Math.abs(a![key]-b![key]), width+" "+key).toBeLessThan(1);
      for(const row of [a!,b!]){
        expect(row.full && row.fits, String(width)).toBe(true);
        expect(row.height).toBeGreaterThanOrEqual(44);
        expect(row.left).toBeGreaterThanOrEqual(0);
        expect(row.right).toBeLessThanOrEqual(width);
      }
    }
  });
});

test.describe("Member with a client after losing tool access",()=>{
  test.use({identity:"member",script:false,viewport:{width:390,height:820}});
  test("keeps just the removed tool's client independently revocable",async({page,worker})=>{
    const f=worker.runtimeFixture!;
    await authorizedTokens(f);
    await f.db.prepare("UPDATE runtime_installation_access SET state='revoked',revision=revision+1 WHERE installation_id='google-stitch' AND user_id='member'").run();
    await page.goto("/admin?area=me&view=integrations");
    await expect(page.getByRole("list",{name:"我的工具"}).getByText("Google Stitch",{exact:true})).toHaveCount(0);
    const other=page.getByRole("region",{name:"其他授权"});
    await expect(other.locator("summary")).toContainText("Synthetic client");
    await expect(other.locator('summary [data-consent-warning="access-revoked"]').first()).toBeVisible();
    await other.locator("summary").click();
    await confirm(page,other.locator("form"),"撤销授权",false);
    await expect(page.getByRole("status").filter({hasText:"客户端授权已撤销"})).toBeVisible();
    await page.reload();
    await expect(other).toHaveCount(0);
  });
});
