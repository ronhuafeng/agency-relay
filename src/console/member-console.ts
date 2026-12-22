import { parseUsageQuery } from "../usage/usage-query";
import { parseMemberLocation, type MemberLocation } from "./member-location";
import { ReadError } from "./ui/read-error";
import { createElement, Fragment, type ReactNode } from "react";
import { consoleDocument } from "./console-shell";
import { ConsoleNavigation } from "./ui/console-chrome";
import { type PublicApiKey } from "../auth/api-keys";
import { listSurfaceCreditStates } from "../auth/credits";
import { readMemberAccess } from "./member-access";
import { readActivePersonalConnections, readPersonalSubscriptions } from "../codex/personal-subscriptions";
import { PersonalSubscriptionsPage, PersonalSubscriptionAuthorization } from "./ui/pages/personal-subscriptions";
import { MemberScope } from "./member-scope";
import { delegatedService, type ServiceContext } from "../auth/service-delegation";
import { isMemberView, MEMBER_SECTIONS, MEMBER_VIEWS, memberHref, memberLocationHref, memberViewStyles, memberViewTitle, servicePath, type MemberSection, type MemberView } from "./member-href";
import { loadMemberCatalogAccess, loadMemberHome, loadMemberTimeline, type MemberSpace } from "./member-data";
import { loadMemberCatalogPage } from "./catalog-data";
import { readMemberRequests } from "./member-requests";
import { consoleReturnTarget } from "./return-target";
import { buildClientSetupFiles } from "./client-setup";
import { queryUsageCoverage, queryUsageDaily, queryMediaUsageSummary, queryUsageSummary, statedRetentionDays } from "../usage/queries";
import { HttpError, jsonResponse } from "../errors";
import type { ConsolePrincipal } from "../auth/principal";
import { Icon } from "./ui/icon";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./ui/components/sidebar";
import { Badge } from "./ui/components/badge";
import { consoleDataRevision, unchangedConsoleRead } from "./console-revision";
import {readRuntimeMember} from "../runtime/member";
import {RuntimeMemberPage} from "./ui/pages/runtime";
import {assertConsoleReadAuthority,consoleAuthorityChanged} from "./read-authority";
import {consoleHtmlResponse,consoleLifecycleOutcome,randomNonce} from "./dashboard";
import {ConsoleRead} from "./read-recovery";
import { MemberKeysPage, MemberSecretPage, MemberUnavailablePage, MemberMissingPage } from "./ui/pages/member";
import { MemberHomePage, MemberPageHead, SETTINGS_INTRO } from "./ui/pages/member-home";
import { MemberCatalogPage } from "./ui/pages/catalog";
import { MemberRequestsPage, MemberTimelinePage, MemberUsagePage } from "./ui/pages/member-records";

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
  /** A document GET's bounded read. The caller then rechecks session authority and
   * delegation once, after this response; without it this function rechecks them. */
  read?: ConsoleRead;
}): Promise<Response> {
  const recheck = !input.read;
  const assertReadAuthority = () => assertConsoleReadAuthority(input.request, input.env, input.principal.id, input.principal.email, input.principal.role, input.principal.sessionEpoch, () => input.now);
  const location = parseMemberLocation(input.url, Boolean(input.service), input.now);
  if (location === "missing") return html(404, input.requestId, createElement(MemberMissingPage), input.principal, null, input.service);
  const requestedView = input.url.searchParams.get("view") ?? "home";
  const shownView = isMemberView(requestedView) ? requestedView : null;
  if (location === "invalid") return html(400, input.requestId, createElement(MemberMissingPage), input.principal, shownView, input.service);
  if (location === "range") {
    return html(400, input.requestId, createElement(ReadError, {errorCode: "invalid_range", title: "时间范围不正确", message: "请选择最近 1 天、7 天或 30 天。显式日期查询请使用此账号的用量 API。", retryUrl: memberHref("usage", undefined, input.service?.id), retryLabel: "打开最近 7 天", requestId: input.requestId}), input.principal, "usage", input.service);
  }
  const view = location.view;
  const trace = input.read ?? new ConsoleRead(input.request.signal, `me:${view}`);
  trace.view = `me:${view}`;
  const readUrl = memberReadUrl(location, input.service?.id);
  try {
    // Integrations read a Durable Object and a revocation follows a write: neither is repeated.
    const {body, data} = await trace.readOnly("view", () => renderView(input, location, trace), view !== "integrations" && !input.runtimeRevoked);
    trace.stage = "render";
    if (recheck && (view==="integrations" || view==="credentials" || !input.service && (view==="home" || view==="keys"))) await assertReadAuthority();
    const notice=input.runtimeRevoked?createElement("p",{role:"status"},"客户端授权已撤销。后续调用会被拒绝；浏览器登录、其他客户端和已经执行的上游操作不变。"):null;
    if (recheck && input.service) await delegatedService(input.env, input.principal, input.service.id);
    const revision = await consoleDataRevision({readUrl, data, service: input.service, actor: {id: input.principal.id, email: input.principal.email, role: input.principal.role}}, input.now.getTime());
    const unchanged = unchangedConsoleRead(input.unchangedRevision, revision, input.principal.id);
    if (unchanged) return unchanged;
    const missing=view==="integrations"&&input.url.searchParams.has("installation")&&!(data as Awaited<ReturnType<typeof readRuntimeMember>>).installations.some(row=>row.id===input.url.searchParams.get("installation"));
    return html(missing?404:200, input.requestId, createElement("div",{className:"member-body"},notice,body), input.principal, view, input.service, location.trend||view==="integrations" ? readUrl : undefined, {url: readUrl, revision},input.runtimeRevoked?"runtime_revoked":undefined);
  } catch (error) {
    if(view==="integrations") {
      try {await assertReadAuthority();}
      catch {
        if(input.runtimeRevoked)return consoleLifecycleOutcome({title:"客户端授权已撤销",next:"login",returnTarget:readUrl,label:"重新登录",message:"撤销已经完成，但当前登录无法确认。请重新登录后查看当前状态，不要重复提交。"});
        throw consoleAuthorityChanged();
      }
    }
    if (error instanceof HttpError && [400,403,404].includes(error.status)) throw error;
    trace.failure("console_read_failed", error);
    return html(503, trace.id, createElement("div",null,input.runtimeRevoked?createElement("p",{role:"status"},"客户端授权已撤销，但当前页面读取失败。不要重复提交；请查看当前状态。"):null,createElement(MemberUnavailablePage, {retryUrl: consoleReturnTarget(readUrl) ?? "/"})), input.principal, view, input.service,view==="integrations"?readUrl:undefined,undefined,input.runtimeRevoked?"runtime_revoked":undefined);
  }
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
    return html(200, requestId, createElement(PersonalSubscriptionAuthorization, { pending: flow.pending }), principal, "credentials");
  }
  const body = createElement(ReadError, {
    errorCode: flow.error.code ?? flow.error.type,
    title: "请检查 ChatGPT 授权",
    message: flow.error.code === "personal_change_unconfirmed"
      ? "这次授权结果尚未确认。请返回个人订阅检查连接状态，再决定是否重新授权。"
      : "无法完成授权。请返回个人订阅，重新打开 ChatGPT 授权并提交完整回调地址。",
    retryUrl: memberHref("credentials"), retryLabel: "返回个人订阅", requestId
  });
  return html(flow.error.status, requestId, body, principal, "credentials");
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
  const files = buildClientSetupFiles({ token: input.token, scopes: input.key.grants });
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

/** The address a page is read back from: its location with defaults left out. */
function memberReadUrl(location: MemberLocation, serviceId?: string): string {
  switch (location.view) {
    case "timeline": return memberLocationHref("timeline", {key: location.key, kind: location.kind, window: location.window === "7d" ? null : location.window, entry: location.entry}, serviceId);
    case "requests": return memberLocationHref("requests", {key: location.key, result: location.result, day: location.day, request: location.request, record: location.record, before: location.before, op: location.op}, serviceId);
    case "catalog": return memberLocationHref("catalog", {surface: location.surface, q: location.search || null, show: location.show, op: location.op}, serviceId);
    case "usage": return memberLocationHref("usage", {range: location.trend?.key, q: location.search || null}, serviceId);
    case "keys": return memberLocationHref("keys", {key: location.key, client: location.client, connection: location.connection}, serviceId);
    case "integrations": return memberLocationHref("integrations", {installation: location.installation, section: location.section === "configuration" ? null : location.section, consent: location.consent}, serviceId);
    default: return memberLocationHref(location.view, {}, serviceId);
  }
}

async function renderView(input: {
  request: Request;
  env: Env;
  url: URL;
  principal: ConsolePrincipal;
  service?: ServiceContext;
  now: Date;
}, location: MemberLocation, trace: ConsoleRead): Promise<{body: ReactNode; data: unknown}> {
  const degraded = (read: string) => (error: unknown) => { trace.degraded(read, error); };
  const ownerId = input.service?.id ?? input.principal.id;
  const space: MemberSpace = {ownerId, principal: input.principal, service: input.service};
  switch (location.view) {
    case "integrations": {
      const model=await readRuntimeMember(input.env,input.request);
      const page = createElement(RuntimeMemberPage,{model,memberEmail:input.principal.email,selectedId:location.installation,selectedConsent:location.consent,section:location.section});
      return {body: location.installation ? page : createElement(Fragment, null, createElement(MemberPageHead, {section: "settings", view: "integrations", intro: SETTINGS_INTRO}), page), data:model};
    }
    case "credentials": {
      const model = await readPersonalSubscriptions(input.env, input.principal, input.now);
      return {body: createElement(Fragment, null, createElement(MemberPageHead, {section: "settings", view: "credentials", intro: SETTINGS_INTRO}), createElement(PersonalSubscriptionsPage, {model})), data: model};
    }
    case "home": {
      const model = await loadMemberHome(input.env, space, input.now, (read, error) => trace.degraded(read, error));
      return {body: createElement(MemberHomePage, {model}), data: model};
    }
    case "catalog": {
      const serviceId = input.service?.id;
      const services = await loadMemberCatalogAccess(input.env, space, input.now, (read, error) => trace.degraded(read, error));
      const model = await loadMemberCatalogPage(input.env, {role: "member", ownerId, services},
        {surface: location.surface, q: location.search, show: location.show, op: location.op}, input.now, {
          page: fields => memberLocationHref("catalog", fields, serviceId),
          form: {action: serviceId ? servicePath(serviceId) : "/admin", fields: serviceId ? {view: "catalog"} : {area: "me", view: "catalog"}},
          requests: op => memberLocationHref("requests", {op}, serviceId),
          credentials: serviceId ? null : memberHref("credentials"),
          keys: memberHref("keys", undefined, serviceId)
        });
      return {body: createElement(MemberCatalogPage, {catalog: model}), data: model};
    }
    case "timeline": {
      const model = await loadMemberTimeline(input.env, space, location, input.now);
      return {body: createElement(MemberTimelinePage, {model, location, now: input.now}), data: model};
    }
    case "requests": {
      const model = { ...await readMemberRequests(input.env, ownerId, location), retentionDays: statedRetentionDays(input.env) };
      return {body: createElement(MemberRequestsPage, {model, location, now: input.now}), data: model};
    }
    case "keys": {
      const activePersonal = input.service ? Promise.resolve([]) : readActivePersonalConnections(input.env, input.principal).catch((error: unknown) => { degraded("personal_connections")(error); return []; });
      const [model, personalCodex] = await Promise.all([
        readMemberAccess(input.env, ownerId, input.now, activePersonal.then(rows => rows.length > 0), (read, error) => trace.degraded(read, error)),
        activePersonal
      ]);
      return {body: createElement(MemberKeysPage, {model, now: input.now, selectedId: location.key, ownerEmail: input.principal.email, personalCodex,
        client: location.client ?? undefined, connection: location.connection}), data: {model, personalCodex, client: location.client}};
    }
    case "usage": {
      const range = location.trend!, search = location.search;
      const searchUrl = memberLocationHref("usage", {range: range.key, q: search || null}, input.service?.id);
      const query = {mode: "range", from: range.from, to: range.to, user_id: ownerId, q: search, limit: 101} as const;
      const [usage, media, daily, baseline, credits] = await Promise.all([
        queryUsageSummary(input.env, query), queryMediaUsageSummary(input.env, query), queryUsageDaily(input.env, query), queryUsageCoverage(input.env,query).catch(()=>null),
        listSurfaceCreditStates(input.env,input.now,ownerId).then(value=>({known:true as const,value})).catch((error: unknown)=>{ degraded("quotas")(error); return {known:false as const}; })
      ]);
      const owner = input.service ? {account_kind: "service" as const, display_name: input.service.display_name} : {};
      const model = {
        search, searchUrl,
        trends: {range, daily, baseline, search, initialMetric: "count" as const, scopeLabel: input.service ? `${input.service.display_name} · ${input.service.id} · 用量` : "我的用量", navigationUrl: searchUrl},
        rows: usage.rows.slice(0, 100).map(row => ({...row, ...owner})), mediaRows: media.rows.slice(0, 100).map(row => ({...row, ...owner})),
        rowsTruncated: usage.rows.length > 100, mediaRowsTruncated: media.rows.length > 100,
        range: {emptyLabel: "这个范围没有匹配的用量记录。", rawUsageUrl: `${input.service ? servicePath(input.service.id) : "/me"}/usage?from=${range.from}&to=${range.to}${search ? `&q=${encodeURIComponent(search)}` : ""}`},
        filterPlaceholder: "搜索模型",
        limitNote: "请求和媒体记录分别显示最多 100 条，导出文件使用相同上限。"
      };
      return {body: createElement(MemberUsagePage, {model,credits}), data: {model,credits}};
    }
  }
}

/** A null view is a page that does not exist: no navigation entry or title may claim it as current. */
function html(status: number, requestId: string, body: ReactNode, principal: ConsolePrincipal, view: MemberView | null, service?: ServiceContext, navigationUrl?: string, read?: {url: string; revision: string},mutation?:string): Response {
  const section = view === null ? null : MEMBER_VIEWS[view].section;
  const nav = createElement(SidebarMenu, null, ...(Object.keys(MEMBER_SECTIONS) as MemberSection[]).map(item =>
    createElement(SidebarMenuItem, {key:item},
      createElement(SidebarMenuButton, {isActive:item===section},
        createElement("a", {href:memberHref(MEMBER_SECTIONS[item].view, undefined, service?.id), "aria-current":item!==section ? undefined : MEMBER_SECTIONS[item].view===view ? "page" : "location"},
          createElement(Icon, {name:MEMBER_SECTIONS[item].icon}),
          createElement("span", null, MEMBER_SECTIONS[item].label)
        )
      )
    )
  ));
  const nonce = randomNonce();
  const title = view === null ? "没有这个页面" : memberViewTitle(view);
  const document = consoleDocument({
    nonce,
    title: `${service ? service.display_name + " · " : ""}${title} · Agency Relay`,
    navigationUrl,
    readUrl: read?.url,
    dataRevision: read?.revision,
    mutation,
    view: view ?? undefined,
    styles: view === null ? [] : memberViewStyles(view),
    email: principal.email,
    nav: createElement(ConsoleNavigation, {
      member: true, email: principal.email, role: principal.role, actorId: principal.id,
      current: `${service ? service.display_name : "我的空间"}${view === null ? "" : ` · ${title}`}`,
      switches: [...(service ? [{href: memberHref("home"), label: "我的空间"}] : []), ...(principal.role === "admin" ? [{href: "/admin", label: "组织管理"}] : [])],
      children: createElement("div", {className:"primary-nav"}, createElement(SidebarGroup, {className:"console-nav-group"}, createElement(SidebarGroupLabel, null, service ? `服务账号 · ${service.display_name}` : "我的空间"), nav))
    }),
    appEnabled: true,
    main: createElement(MemberScope.Provider, {value:service ?? null}, createElement("div", {className:"member-page", "data-member-view": view ?? "missing", "data-service-id":service?.id, "data-service-status":service?.status},
      service ? createElement("aside", {"aria-label":"当前服务账号",className:"member-scope-bar"}, createElement(Badge, null, "服务账号"), createElement("strong", null, service.display_name), createElement("code", {className:"caption"}, service.id), createElement("span", {className:"caption"}, "独立密钥与额度"), service.status !== "active" ? createElement("p", null, "已停用，不能创建或更换密钥；仍可撤销已有密钥。只有管理员能重新启用。") : null) : null,
      body, createElement("p", {hidden: true, "data-request-id": requestId}))),
    confirm: true
  });
  // Personal pages show one-time keys: they carry the same framing, script and referrer policy as organization pages.
  const response = consoleHtmlResponse(document, status, nonce, true);
  response.headers.set("X-Request-Id", requestId);
  return response;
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
