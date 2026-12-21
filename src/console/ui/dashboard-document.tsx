import type { ReactNode } from "react";
import { DASHBOARD_NAV_GROUPS, DASHBOARD_NAV_VIEWS, DASHBOARD_VIEWS, dashboardViewStyles, dashboardViewTitle, isRangedView, type DashboardNavGroup, type DashboardRange } from "../admin-location";
import { type AdminDashboardPageModelBase, type AdminDashboardPageModel } from "../dashboard-data";
import { consoleDocument } from "../console-shell";
import { HomePage } from "./pages/home";
import { InboxPage } from "./pages/inbox";
import { CatalogPage } from "./pages/catalog";
import { TimelinePage } from "./pages/timeline";
import { CredentialsPage } from "./pages/credentials";
import { RequestHistory } from "./pages/request-history";
import { UsagePage } from "./pages/usage";
import { RoutesIsland } from "./islands";
import { QuotasPage, ControlAuditPage } from "./pages/organization";
import { SetupPage } from "./pages/setup";
import { PeoplePage } from "./pages/people";
import {RuntimeAdminPage} from "./pages/runtime";
import { MutationNotice } from "./mutation-notice";
import { Button } from "./components/button";
import { Icon } from "./icon";
import { adminHref, viewHref } from "./href";
import { capabilitySourceLabel } from "../../auth/credential-policy";
import { ConsoleNavigation } from "./console-chrome";
import { memberHref } from "../member-href";
import { SidebarGroupLabel, SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./components/sidebar";
type DashboardChromeModel = AdminDashboardPageModelBase & { readonly range?: DashboardRange };
function DashboardPage({model}: {readonly model: AdminDashboardPageModel}) {
  switch (model.view) {
    case "search": return <SearchResults model={model}/>;
    case "inbox": return <InboxPage inbox={model.inbox} range={model.range} now={new Date(model.nowMs)} />;
    case "catalog": return <CatalogPage catalog={model.catalog} />;
    case "timeline": return <TimelinePage timeline={model.timeline} />;
    case "runtime": return <RuntimeAdminPage model={model} tool={model.tool}/>;
    case "overview": return <HomePage model={model} />;
    case "credentials": return <CredentialsPage model={model} />;
    case "people": return <PeoplePage model={model} />;
    case "setup": return <SetupPage model={model} />;
    case "requests": return <RequestHistory model={model.history} completion={model.completion} summary={model.summary} choices={model.choices} now={new Date(model.nowMs)} retryHref={model.canonicalUrl} />;
    case "usage": return <UsagePage model={model} organization />;
    case "routes": return <><RoutesIsland routes={model.routes} /><p className="field-help">查看独立 MCP 地址、启用状态和 OAuth 授权，请前往<a href={adminHref("runtime")}>工具服务</a>。</p></>;
    case "credit-policy": return <QuotasPage defaults={model.defaults} impact={model.impact} />;
    case "control-audit": return <ControlAuditPage rows={model.rows} truncated={model.truncated} person={model.person} />;
  }
}
export function DashboardContent({model}: {readonly model: AdminDashboardPageModel}) {
  const noticeOwnedByPage = model.view === "setup";
  return <>{!noticeOwnedByPage ? <MutationNotice flash={model.mutationFlash} /> : null}<DashboardPage model={model} /></>;
}
function Navigation({model}: {readonly model: DashboardChromeModel}) {
  const range = isRangedView(model.view) ? model.range?.trend.key : undefined;
  return <ConsoleNavigation current={dashboardViewTitle(model.view)} email={model.operatorLabel} role="admin" actorId={model.operatorId} switches={[{href: memberHref("home"), label: "我的空间"}]}>
    {(Object.entries(DASHBOARD_NAV_GROUPS) as [DashboardNavGroup, string][]).map(([group,title]) => <SidebarGroup key={group} id={`section-${group}`} className="console-nav-group" data-nav-group={group}>
    {title ? <SidebarGroupLabel>{title}</SidebarGroupLabel> : null}
    <SidebarMenu>{DASHBOARD_NAV_VIEWS.filter(view => (DASHBOARD_VIEWS[view] as {group?: DashboardNavGroup}).group === group).map(view => <SidebarMenuItem key={view}><SidebarMenuButton isActive={view === model.view}><a href={viewHref(view, range)} data-dashboard-link="" aria-current={view === model.view ? "page" : undefined}><Icon name={view} /><span>{dashboardViewTitle(view)}</span>{view === "inbox" && model.attentionCount ? <span className="nav-count" aria-label={`${model.attentionCount} 件待处理`}>{model.attentionCount}</span> : null}</a></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
  </SidebarGroup>)}</ConsoleNavigation>;
}
export function renderDashboardDocument(model: DashboardChromeModel, nonce: string, content: ReactNode, revision?: string): string {
  const ranged = isRangedView(model.view);
  return consoleDocument({
    layout: "organization", title: model.documentTitle, heading: dashboardViewTitle(model.view), appEnabled: model.appEnabled,
    styles: dashboardViewStyles(model.view),
    email: model.operatorLabel, nav: <Navigation model={model} />,
    view: model.view, range: ranged ? model.range?.trend.key : undefined, navigationUrl: model.canonicalUrl, mutation: model.mutationFlash?.kind,
    readUrl: revision ? model.canonicalUrl : undefined, dataRevision: revision,
    main: content, confirm: true, nonce
  });
}
export function ReadUnavailable({url, requestId}: {readonly url: string; readonly requestId: string}) {
  return <section className="unavailable-view" data-dashboard-unavailable="" role="alert"><h2>控制台暂时打不开</h2><p>当前数据读取失败。</p><Button asChild><a href={url} data-dashboard-link="">重试</a></Button><p className="data-note">请求 ID：{requestId}</p></section>;
}

function SearchResults({model}:{model:Extract<AdminDashboardPageModel,{view:"search"}>}) {
  const {q,people,credentials,partial,requests,requestUrl}=model.results;
  const groups = [
    {label:"账号",all:adminHref("people",{kind:"everyone",q}),
      rows:people?.map(row=>({href:adminHref("people",{person:row.id,kind:"everyone",q},"person-detail"),title:row.title,detail:row.id}))},
    {label:"上游连接",all:adminHref("credentials"),partial,
      rows:credentials.map(row=>({href:adminHref("credentials",{credential:row.key},"credential-detail"),title:row.title,detail:capabilitySourceLabel(row.source)+(credentials.some(other=>other!==row && other.title===row.title) ? " · "+row.key.slice(-6) : "")}))},
    {label:"请求记录",all:requestUrl,
      rows:requests?.map(row=>({href:row.href,title:row.title,detail:row.at+" · "+({ok:"成功",error:"失败",unknown:"未知"}[row.status])}))}
  ];
  return <section className="search-results">
    <h2>“{q}”</h2>
    {groups.map(group=><section key={group.label} aria-label={group.label}>
      <header className="section-task"><h2>{group.label}</h2>{group.all && <a href={group.all}>查看全部{group.label}<Icon name="arrow"/></a>}</header>
      {!group.rows || group.partial ? <p role="alert">部分结果暂时无法读取。<a href={model.canonicalUrl}>重试</a></p> :
        !group.rows.length && <p className="caption" data-empty={group.all ? "none" : "needs-request-id"}>{group.all?"没有匹配项":"需要完整的请求编号"}</p>}
      {group.rows?.map(row=><a key={row.href} href={row.href}><span>{row.title}</span><small>{row.detail}</small><Icon name="arrow"/></a>)}
    </section>)}
  </section>;
}
