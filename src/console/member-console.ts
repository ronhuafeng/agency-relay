import { parseUsageQuery, parseUsageSearch, parseUsageTrendRange, type UsageTrendRange } from "./usage-query";
import { ReadError } from "./ui/read-error";
import { createElement, type ReactNode } from "react";
import { consoleDocument } from "./console-shell";
import { ConsoleNavigation } from "./ui/console-chrome";
import { type PublicApiKey } from "../auth/api-keys";
import { listSurfaceCreditStates } from "../auth/credits";
import { readMemberAccess, type ReadFact } from "./member-access";
import { readPersonalSubscriptions } from "../codex/personal-subscriptions";
import { PersonalSubscriptionsPage, PersonalSubscriptionAuthorization } from "./ui/pages/personal-subscriptions";
import { MemberScope } from "./member-scope";
import { delegatedService, listDelegatedServices, type ServiceContext } from "../auth/service-delegation";
import { readKeyReceipts } from "../usage/admission-receipts";
import { KeyReceiptsPage } from "./ui/pages/key-receipts";
import { memberHref, memberReceiptsHref } from "./member-href";
import { consoleReturnTarget } from "./return-target";
import { buildClientSetupFiles } from "./client-setup";
import { queryUsageCoverage, queryUsageDaily, queryMediaUsageSummary, queryUsageSummary } from "../usage/queries";
import { HttpError, jsonResponse } from "../errors";
import type { ConsolePrincipal } from "../auth/principal";
import { Icon, type IconName } from "./ui/icon";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./ui/components/sidebar";
import { Badge } from "./ui/components/badge";
import { consoleDataRevision, unchangedConsoleRead } from "./console-revision";
import {readRuntimeMember} from "../runtime/member";
import {readRuntimeMemberInstallations} from "../runtime/installations";
import {RuntimeMemberPage} from "./ui/pages/runtime";
import {isRuntimeMemberSection,runtimeMemberHref,type RuntimeMemberSection} from "./runtime-location";
import {verifyConsoleAccess} from "../auth/authenticate";
import {consoleHtmlResponse,consoleLifecycleOutcome,randomNonce} from "./dashboard";
import {
  isMemberView,
  MemberHomePage,
  MemberDelegatedServices,
  MemberKeysPage,
  MemberQuotaPage,
  MemberSecretPage,
  MemberSetupPage,
  MemberUnavailablePage,
  MemberMissingPage,
  MemberUsagePage,
  type MemberView
} from "./ui/pages/member";

export async function memberConsoleResponse(input: {
  request: Request;
  unchangedRevision?: string | null;
  env: Env;
  url: URL;
  principal: ConsolePrincipal;
  service?: ServiceContext;
  now: Date;
  requestId: string;
  runtimeRevoked?: boolean;
}): Promise<Response> {
  const requested = input.url.searchParams.get("view") ?? "home";
  if (!isMemberView(requested)) {
    return html(404, input.requestId, createElement(MemberMissingPage), input.principal, null, input.service);
  }
  const view = requested;
  if (view === "subscriptions" && input.service) return html(404, input.requestId, createElement(MemberMissingPage), input.principal, null, input.service);
  const receipts = input.url.searchParams.get("receipts");
  const before = input.url.searchParams.get("before");
  if (receipts !== null || before !== null) {
    const keyId = input.url.searchParams.get("key") ?? "";
    const target = memberReceiptsHref(keyId, input.service?.id, receipts ?? "", before ?? undefined);
    if (view !== "keys" || !receipts || before === "" || !consoleReturnTarget(target) ||
        [...input.url.searchParams].some(([field]) => !["area", "view", "key", "receipts", "before"].includes(field) || input.url.searchParams.getAll(field).length !== 1)) {
      return html(400, input.requestId, createElement(MemberMissingPage), input.principal, view, input.service);
    }
    let report: Awaited<ReturnType<typeof readKeyReceipts>>;
    try {
      report = await readKeyReceipts(input.env, input.service?.id ?? input.principal.id, keyId, input.now, receipts === "recent" ? null : receipts, before);
    } catch {
      return html(503, input.requestId, createElement(MemberUnavailablePage, {retryUrl: target}), input.principal, view, input.service);
    }
    if (input.service) await delegatedService(input.env, input.principal, input.service.id);
    await assertMemberPageActor(input);
    if (!report) return html(404, input.requestId, createElement(MemberMissingPage), input.principal, view, input.service);
    const revision = await consoleDataRevision({ target, report, actor: input.principal.id });
    return unchangedConsoleRead(input.unchangedRevision, revision, input.principal.id) ??
      html(200, input.requestId, createElement(KeyReceiptsPage, {report, keyId, match: receipts}), input.principal, view, input.service, target, {url: target, revision});
  }
  const connection = input.url.searchParams.get("connection");
  const consent = input.url.searchParams.get("consent");
  if ((connection !== null || consent !== null) && !consoleReturnTarget(input.url.pathname + input.url.search))
    return html(400,input.requestId,createElement(MemberMissingPage),input.principal,null,input.service);
  const installation = input.url.searchParams.get("installation");
  const section = input.url.searchParams.get("section");
  const runtimeSection = section === null ? "configuration" : isRuntimeMemberSection(section) ? section : null;
  if(view==="integrations"&&(input.service||[...input.url.searchParams].some(([field,value])=>
    !["area","view","installation","section","consent"].includes(field)||input.url.searchParams.getAll(field).length!==1
      ||field==="installation"&&!/^[a-z][a-z0-9-]{0,63}$/.test(value))
      ||(section!==null&&(!installation||!runtimeSection))))
    return html(404,input.requestId,createElement(MemberMissingPage),input.principal,null,input.service);
  let trend: UsageTrendRange | undefined;
  if (view === "usage") {
    try {
      if ([...input.url.searchParams.keys()].some(key => !["area", "view", "range", "user_id", "q"].includes(key))) throw new Error("Unsupported usage page parameter");
      trend = parseUsageTrendRange(input.url, input.now);
      parseUsageSearch(input.url);
    }
    catch { return html(400, input.requestId, createElement(ReadError, {title: "时间范围不正确", message: "请选择最近 1 天、7 天或 30 天。显式日期查询请使用此账号的用量 API。", retryUrl: memberHref("usage", undefined, input.service?.id), retryLabel: "打开最近 7 天", requestId: input.requestId}), input.principal, view, input.service); }
  }
  const search = trend ? parseUsageSearch(input.url) : "";
  const setupKey = view === "setup" ? input.url.searchParams.get("key") : null;
  if (setupKey !== null && (!setupKey.trim() || input.url.searchParams.getAll("key").length!==1)) throw new HttpError(400,"Invalid key selection.");
  const readUrl = view==="setup" || view==="keys"
    ? memberHref(view,input.url.searchParams.get("key")??undefined,input.service?.id)+(input.url.searchParams.has("client")?"&client="+encodeURIComponent(input.url.searchParams.get("client")!):"")+(connection ? "&connection="+encodeURIComponent(connection) : "")
    : view==="integrations" ? runtimeMemberHref(installation??undefined,runtimeSection??undefined,consent??undefined)
    : trend ? memberHref("usage",undefined,input.service?.id)+"&range="+trend.key+(search ? "&q="+encodeURIComponent(search) : "")
    : memberHref(view,undefined,input.service?.id);
  try {
    const {body, data} = await renderView(input, view, trend, runtimeSection ?? "configuration");
    if(setupKey !== null || view==="integrations" || view==="subscriptions" || !input.service && (view==="home" || view==="keys")) await assertMemberPageActor(input);
    const notice=input.runtimeRevoked?createElement("p",{role:"status"},"客户端授权已撤销。后续调用会被拒绝；浏览器登录、其他客户端和已经执行的上游操作不变。"):null;
    if (input.service) await delegatedService(input.env, input.principal, input.service.id);
    const revision = await consoleDataRevision({readUrl, data, service: input.service, actor: {id: input.principal.id, email: input.principal.email, role: input.principal.role}}, input.now.getTime());
    const unchanged = unchangedConsoleRead(input.unchangedRevision, revision, input.principal.id);
    if (unchanged) return unchanged;
    const missing=view==="integrations"&&input.url.searchParams.has("installation")&&!(data as Awaited<ReturnType<typeof readRuntimeMember>>).installations.some(row=>row.id===input.url.searchParams.get("installation"));
    return html(missing?404:200, input.requestId, createElement("div",null,notice,body), input.principal, view, input.service, trend||view==="integrations" ? readUrl : undefined, {url: readUrl, revision},input.runtimeRevoked?"runtime_revoked":undefined);
  } catch (error) {
    if(view==="integrations") {
      try {await assertMemberPageActor(input);}
      catch {
        if(input.runtimeRevoked)return consoleLifecycleOutcome({title:"客户端授权已撤销",href:"/login",returnTarget:readUrl,label:"重新登录",message:"撤销已经完成，但当前登录无法确认。请重新登录后查看当前状态，不要重复提交。"});
        throw consoleAuthorityChanged();
      }
    }
    if (error instanceof HttpError && [400,403,404].includes(error.status)) throw error;
    return html(503, input.requestId, createElement("div",null,input.runtimeRevoked?createElement("p",{role:"status"},"客户端授权已撤销，但当前页面读取失败。不要重复提交；请查看当前状态。"):null,createElement(MemberUnavailablePage, {retryUrl: consoleReturnTarget(readUrl) ?? "/"})), input.principal, view, input.service,view==="integrations"?readUrl:undefined,undefined,input.runtimeRevoked?"runtime_revoked":undefined);
  }
}

function consoleAuthorityChanged(): HttpError {
  return new HttpError(403,"Console authority changed.","authentication_error","console_identity_changed");
}

async function assertMemberPageActor(input:{request:Request;env:Env;principal:ConsolePrincipal;now:Date}) {
  const current=await verifyConsoleAccess(input.request,input.env,input.now);
  if(!current||current.id!==input.principal.id||current.email!==input.principal.email||current.role!==input.principal.role||current.sessionEpoch!==input.principal.sessionEpoch)
    throw consoleAuthorityChanged();
}

export async function memberUsageResponse(input: {
  env: Env;
  url: URL;
  principal: ConsolePrincipal;
  service?: ServiceContext;
  now: Date;
}): Promise<Response> {
  // Parsing is outside the database failure handler. Foreign owner input is ignored,
  // while all date modes are still validated, never silently widened to all time.
  const parsed = parseUsageQuery(input.url, {defaultAll: true, defaultLimit: 100});
  const query = {mode: parsed.mode, ...parsed.filters, user_id: input.service?.id ?? input.principal.id};
  try {
    const [usage, media] = await Promise.all([
      queryUsageSummary(input.env, query),
      queryMediaUsageSummary(input.env, query)
    ]);
    if (input.service) await delegatedService(input.env, input.principal, input.service.id);
    return jsonResponse({
      scope: input.service ? "service" : "self",
      ...(input.service ? {service_id: input.service.id} : {}),
      billing: "provisional",
      usage,
      media
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof HttpError && (error.status === 400 || error.status === 404)) throw error;
    throw new HttpError(503, "Usage is unavailable.", "server_error", "usage_unavailable");
  }
}

export function personalSubscriptionAuthorizationPage(
  principal: ConsolePrincipal, requestId: string,
  flow: { pending: React.ComponentProps<typeof PersonalSubscriptionAuthorization>["pending"] } | { error: HttpError }
) {
  if ("pending" in flow) {
    return html(200, requestId, createElement(PersonalSubscriptionAuthorization, { pending: flow.pending }), principal, "subscriptions");
  }
  const body = createElement(ReadError, {
    title: "请检查 ChatGPT 授权",
    message: flow.error.code === "personal_change_unconfirmed"
      ? "这次授权结果尚未确认。请返回我的订阅检查连接状态，再决定是否重新授权。"
      : "无法完成授权。请返回我的订阅，重新打开 ChatGPT 授权并提交完整回调地址。",
    retryUrl: memberHref("subscriptions"), retryLabel: "返回我的订阅", requestId
  });
  return html(flow.error.status, requestId, body, principal, "subscriptions");
}

export function memberSecretPage(input: {
  principal: ConsolePrincipal;
  service?: ServiceContext;
  token: string;
  key: PublicApiKey;
  requestId: string;
  previousPrefix?: string;
  oldKeyRemainsActive?: boolean;
}): Response {
  const files = buildClientSetupFiles({ token: input.token, scopes: input.key.scopes });
  const body = createElement(MemberSecretPage, {
    token: input.token,
    files,
    previousPrefix: input.previousPrefix ?? null,
    oldKeyRemainsActive: input.oldKeyRemainsActive,
    keyId: input.key.id,
    keyPrefix: input.key.key_prefix
  });
  return html(200, input.requestId, body, input.principal, "keys", input.service);
}

async function renderView(input: {
  request: Request;
  env: Env;
  url: URL;
  principal: ConsolePrincipal;
  service?: ServiceContext;
  now: Date;
}, view: MemberView, trend: UsageTrendRange | undefined, runtimeSection: RuntimeMemberSection): Promise<{body: ReactNode; data: unknown}> {
  if(view==="integrations") {
    const model=await readRuntimeMember(input.env,input.request);
    return {body:createElement(RuntimeMemberPage,{model,memberEmail:input.principal.email,selectedId:input.url.searchParams.get("installation"),selectedConsent:input.url.searchParams.get("consent"),section:runtimeSection}),data:model};
  }
  if (view === "subscriptions") {
    const model = await readPersonalSubscriptions(input.env, input.principal, input.now);
    return {body: createElement(PersonalSubscriptionsPage, {model}), data: model};
  }
  if (view === "quota") {
    let states: ReadFact<Awaited<ReturnType<typeof listSurfaceCreditStates>>>;
    try { states = { known: true, value: await listSurfaceCreditStates(input.env, input.now, input.service?.id ?? input.principal.id) }; }
    catch { states = { known: false }; }
    return {body: createElement(MemberQuotaPage, { states }), data: states};
  }
  const client = input.url.searchParams.get("client") ?? undefined;
  if ((view === "setup" || view === "keys") && client !== undefined &&
      (input.url.searchParams.getAll("client").length !== 1 || !["codex","grok","xai"].includes(client)
      || view === "keys" && ["key","receipts","before"].some(field=>input.url.searchParams.has(field)))) {
    throw new HttpError(400,"Unknown client.");
  }
  if (view === "setup") {
    const id = input.url.searchParams.get("key");
    const access = id ? await readMemberAccess(input.env,input.service?.id ?? input.principal.id,input.now) : null;
    const item = access?.keys.known ? access.keys.value.find(row=>row.key.id===id && row.key.lifecycle.state==="active") : undefined;
    const available = item?.bindings.filter(binding=>binding.state==="ready").map(binding=>binding.surface);
    if (id && (!available?.length || client && !available.some(surface=>surface===client))) {
      return {body:createElement(MemberSetupPage,{unavailable:true}),data:{id,client,unavailable:true}};
    }
    const selected = item && available ? {id:item.key.id,name:item.key.name,prefix:item.key.key_prefix,available} : undefined;
    const initial = client ?? (available?.length===1 ? available[0] : undefined);
    return {body:createElement(MemberSetupPage,{selected,client:initial as "codex"|"grok"|"xai"|undefined}),data:{client,selected}};
  }
  if (view === "home" || view === "keys") {
    const ownHome = view === "home" && !input.service;
    const [model, services, tools, subscriptions, personalAvailable] = await Promise.all([
      readMemberAccess(input.env, input.service?.id ?? input.principal.id, input.now),
      ownHome ? listDelegatedServices(input.env, input.principal).catch(() => null) : [],
      ownHome ? readRuntimeMemberInstallations(input.env, input.principal.id, input.now)
        .then(rows => rows.map(({id,label,state}) => ({id,label,state}))).catch(() => null) : [],
      view === "keys" && !input.service ? readPersonalSubscriptions(input.env, input.principal, input.now).catch(() => null) : null,
      ownHome && input.env.CODEX_CLIENT_ID ? input.env.DB.prepare("SELECT 1 FROM usable_personal_codex_connections WHERE owner_user_id=? AND client_id=? LIMIT 1")
        .bind(input.principal.id,input.env.CODEX_CLIENT_ID).first().then(Boolean).catch(()=>false) : false
    ]);
    const selectedId = input.url.searchParams.get("key");
    if (view === "home") {
      return {body: createElement("div", null, createElement(MemberHomePage, { model, tools, personalAvailable }), !input.service && (services === null || services.length > 0) ? createElement(MemberDelegatedServices,{services}) : null), data: {model, services, tools, personalAvailable}};
    }
    const personalCodex = subscriptions?.configured ? subscriptions.connections
      .filter(({status}) => status === "active").map(({id, label}) => ({id, label})) : [];
    return {body: createElement(MemberKeysPage, { model, now: input.now, selectedId, ownerEmail:input.principal.email, personalCodex, client, connection:input.url.searchParams.get("connection") }), data: {model, personalCodex, client}};
  }
  if (view === "usage") {
    const range = trend!;
    const search = parseUsageSearch(input.url);
    const searchUrl = `${memberHref("usage", undefined, input.service?.id)}&range=${range.key}${search ? `&q=${encodeURIComponent(search)}` : ""}`;
    const query = {mode: "range", from: range.from, to: range.to, user_id: input.service?.id ?? input.principal.id, q: search, limit: 101} as const;
    const [usage, media, daily, baseline, credits] = await Promise.all([
      queryUsageSummary(input.env, query), queryMediaUsageSummary(input.env, query), queryUsageDaily(input.env, query), queryUsageCoverage(input.env,query).catch(()=>null),
      listSurfaceCreditStates(input.env,input.now,query.user_id).then(value=>({known:true as const,value})).catch(()=>({known:false as const}))
    ]);
    const owner = input.service ? {account_kind: "service" as const, display_name: input.service.display_name} : {};
    const model = {
      search, searchUrl,
      trends: {range, daily, baseline, search, initialMetric: "count" as const, scopeLabel: input.service ? `${input.service.display_name} · ${input.service.id} · 用量` : "我的用量", navigationUrl: searchUrl},
      rows: usage.rows.slice(0, 100).map(row => ({...row, ...owner})), mediaRows: media.rows.slice(0, 100).map(row => ({...row, ...owner})),
      rowsTruncated: usage.rows.length > 100, mediaRowsTruncated: media.rows.length > 100,
      range: {emptyLabel: "这个范围没有匹配的用量记录。", rawUsageUrl: `${input.service ? `/me/service-accounts/${encodeURIComponent(input.service.id)}/usage` : "/me/usage"}?from=${range.from}&to=${range.to}${search ? `&q=${encodeURIComponent(search)}` : ""}`},
      filterPlaceholder: "搜索模型",
      limitNote: "请求和媒体记录分别显示最多 100 条，导出文件使用相同上限。"
    };
    return {body: createElement(MemberUsagePage, {model,credits}), data: {model,credits}};
  }
  return {body: createElement(MemberMissingPage), data: null};
}

/** A null view is a page that does not exist: no navigation entry or title may claim it as current. */
function html(status: number, requestId: string, body: ReactNode, principal: ConsolePrincipal, view: MemberView | null, service?: ServiceContext, navigationUrl?: string, read?: {url: string; revision: string},mutation?:string): Response {
  const destinations = ["home","usage","keys"] as const;
  const section = view === null ? null : view==="quota" || view==="usage" ? "usage" :
    view==="home" ? "home" : "keys";
  const nav = createElement(SidebarMenu, null, ...destinations.map(item =>
    createElement(SidebarMenuItem, {key:item},
      createElement(SidebarMenuButton, {isActive:item===section},
        createElement("a", {href:memberHref(item, undefined, service?.id), "aria-current":item===view ? "page" : item===section ? "location" : undefined},
          createElement(Icon, {name:item==="keys"?"access":memberIcon(item)}),
          createElement("span", null, {home:service?"服务概况":"首页",keys:service?"服务设置":"设置",usage:"使用分析"}[item])
        )
      )
    )
  ));
  const peers:MemberView[] = section==="keys" ? service ? ["keys","setup"] : ["keys","setup","subscriptions","integrations"] : [];
  const localNav = peers.length ? createElement("nav",{className:"member-context","aria-label":"设置"},
    ...peers.map(item=>createElement("a",{key:item,href:memberHref(item,undefined,service?.id),"aria-current":item===view?"page":undefined},
      {home:"模型服务",keys:"我的密钥",setup:"客户端配置",integrations:"我的工具",subscriptions:"个人订阅",usage:"用量",quota:"额度"}[item]))) : null;
  const nonce = randomNonce();
  const document = consoleDocument({
    nonce,
    title: `${view === null ? "没有这个页面" : service ? service.display_name + " · " + label(view).replace("我的", "") : label(view)} · Agency Relay`,
    navigationUrl,
    readUrl: read?.url,
    dataRevision: read?.revision,
    mutation,
    view: view ?? undefined,
    styles: view === "usage" ? ["usage"] : [],
    email: principal.email,
    nav: createElement(ConsoleNavigation, {
      member: true, email: principal.email, role: principal.role, actorId: principal.id,
      current: `${service ? service.display_name : "我的空间"}${view === null ? "" : ` · ${label(view).replace(service ? "我的" : "服务", "")}`}`,
      switches: [{href:memberHref("quota",undefined,service?.id), label:service ? "服务额度" : "我的额度"}, ...(service ? [{href: memberHref("home"), label: "我的空间"}] : [{href:memberHref("subscriptions"),label:"我的订阅"}]), ...(principal.role === "admin" ? [{href: "/admin", label: "组织管理"}] : [])],
      children: createElement("div", {className:"primary-nav"}, createElement(SidebarGroup, {className:"console-nav-group"}, createElement(SidebarGroupLabel, null, service ? `服务账号 · ${service.display_name}` : "我的空间"), nav))
    }),
    appEnabled: true,
    main: createElement(MemberScope.Provider, {value:service ?? null}, createElement("div", {"data-member-view": view ?? "missing", "data-service-id":service?.id, "data-service-status":service?.status}, service ? createElement("aside", {"aria-label":"当前服务账号",className:"member-scope-bar"}, createElement(Badge, null, "服务账号"), createElement("strong", null, service.display_name), createElement("code", {className:"caption"}, service.id), createElement("span", {className:"caption"}, "独立密钥与额度"), service.status !== "active" ? createElement("p", null, "已停用，不能创建或更换密钥；仍可撤销已有密钥。只有管理员能重新启用。") : null) : null, localNav, body, createElement("p", {hidden: true, "data-request-id": requestId}))),
    confirm: true
  });
  // Personal pages show one-time keys: they carry the same framing, script and referrer policy as organization pages.
  const response = consoleHtmlResponse(document, status, nonce, true);
  response.headers.set("X-Request-Id", requestId);
  return response;
}

const memberNavigation: Record<MemberView, { icon: IconName; label: string }> = {
  home: { icon: "overview", label: "首页" },
  keys: { icon: "keys", label: "我的密钥" },
  usage: { icon: "usage", label: "我的用量" },
  quota: { icon: "quotas", label: "我的额度" },
  setup: { icon: "setup", label: "客户端配置" },
  integrations: { icon: "surfaces", label: "我的工具" },
  subscriptions: { icon: "credentials", label: "我的订阅" }
};

function memberIcon(view: MemberView): IconName {
  return memberNavigation[view].icon;
}

function label(view: MemberView): string {
  return memberNavigation[view].label;
}

export function memberReceiptQueryError(principal: ConsolePrincipal, keyId: string, requestId: string, service?: ServiceContext): Response {
  const target = memberReceiptsHref(keyId, service?.id);
  return html(400, requestId, createElement(ReadError, {
    title: "请求编号格式不正确", message: "请输入完整的 Codex 客户端 UUID。", retryUrl: target, retryLabel: "返回计次请求", requestId
  }), principal, "keys", service);
}

/** Acknowledged writes render without any optional list/quota/default reads. */
export function memberMutationPage(input: {
  principal: ConsolePrincipal;
  service?: ServiceContext; requestId: string; message: string; error_code?: string;
  keyId?: string; status?: number; rejected?: boolean; attemptedName?: string;
}): Response {
  const href = memberHref("keys", input.keyId, input.service?.id);
  return html(input.status ?? 200, input.requestId, createElement("section", {
    "data-member-result": input.rejected ? "rejected" : "confirmed", "data-member-return": href,
    role: input.rejected ? "alert" : "status"
  }, createElement("h1", null, `${input.service ? input.service.display_name + " · " : ""}${input.rejected ? "操作未执行" : "操作已完成"}`),
  createElement("p", {"data-error-code": input.error_code}, input.message), input.keyId ? createElement("p", null, "密钥对象：", createElement("code", null, input.keyId)) : null,
  input.attemptedName !== undefined ? createElement("p", null, "填写的名称：", input.attemptedName) : null,
  createElement("a", {href}, "查看当前密钥")), input.principal, "keys", input.service);
}
