import { ConsoleRuntime } from "./console-runtime";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { dashboardViewTitle, DASHBOARD_VIEW_DEFINITIONS, type AdminDashboardPageModelBase, type AdminDashboardPageModel, type DashboardRange } from "../dashboard-data";
import { consolePagePaths } from "../generated/console-styles";
import { consoleStylesheetPath } from "../app";
import { HomePage } from "./pages/home";
import { AccountsPage } from "./pages/accounts";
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
import { inventoryUrl, viewHref } from "./href";
import { AppHead, ConsoleHeader, ConsoleNavigation } from "./console-chrome";
import { memberHref } from "../member-href";
import { SidebarGroupLabel, SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from "./components/sidebar";
type DashboardChromeModel = AdminDashboardPageModelBase & { readonly range?: DashboardRange };
function DashboardPage({model}: {readonly model: AdminDashboardPageModel}) {
  switch (model.view) {
    case "search": return <SearchResults model={model}/>;
    case "runtime": return <RuntimeAdminPage model={model}/>;
    case "overview": return <HomePage model={model} />;
    case "credentials": return <AccountsPage model={model} />;
    case "access": return <PeoplePage model={model} />;
    case "setup": return <SetupPage model={model} />;
    case "audit": return <RequestHistory model={model.history} completion={model.completion} retryHref={model.canonicalUrl} />;
    case "usage": return <UsagePage model={model} organization />;
    case "surfaces": return <><RoutesIsland routes={model.routes} /><p className="field-help">查看独立 MCP 地址、启用状态和 OAuth 授权，请前往<a href="/admin?view=runtime">工具服务</a>。</p></>;
    case "quotas": return <QuotasPage defaults={model.defaults} impact={model.impact} />;
    case "control-audit": return <ControlAuditPage rows={model.rows} truncated={model.truncated} person={model.person} />;
  }
}
export function DashboardContent({model}: {readonly model: AdminDashboardPageModel}) {
  const noticeOwnedByPage = model.view === "setup";
  return <>{!noticeOwnedByPage ? <MutationNotice flash={model.mutationFlash} /> : null}<DashboardPage model={model} /></>;
}
function Navigation({model}: {readonly model: DashboardChromeModel}) {
  const sections = [
    ["observation","运行状况"],["workspace","成员与权限"],["resources","服务与资源"],["analysis","使用与成本"],["investigation","调查与审计"]
  ] as const;
  return <ConsoleNavigation current={dashboardViewTitle(model.view)} email={model.operatorLabel} role="admin" actorId={model.operatorId} switches={[{href: memberHref("home"), label: "我的空间"}]}>
    {sections.map(([group,title]) => <SidebarGroup key={group} id={`section-${group}`} className="console-nav-group" data-nav-group={group}>
    <SidebarGroupLabel>{title}</SidebarGroupLabel>
    <SidebarMenu>{DASHBOARD_VIEW_DEFINITIONS.filter((item) => item.group === group).map((item) => <SidebarMenuItem key={item.key}><SidebarMenuButton asChild isActive={item.key === model.view}><a href={viewHref(item.key, model.view === "overview" || model.view === "usage" ? model.range?.key : undefined)} data-dashboard-link="" aria-current={item.key === model.view ? "page" : undefined}><Icon name={item.key} /><span>{item.title}</span></a></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
  </SidebarGroup>)}</ConsoleNavigation>;
}
function PageHeader({model}: {readonly model: DashboardChromeModel}) {
  return <h1 className="workspace-title">{dashboardViewTitle(model.view)}</h1>;
}
function DashboardDocument({model, nonce, children, revision}: {readonly model: DashboardChromeModel; readonly nonce: string; readonly children: ReactNode; readonly revision?: string}) {
  return <html lang="zh-CN"><head><meta charSet="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" /><meta name="color-scheme" content="light dark" /><meta name="robots" content="noindex,nofollow" /><title>{model.documentTitle}</title><meta name="description" content="Agency Relay 管理控制台。" />{model.appEnabled ? <AppHead /> : null}<link rel="stylesheet" href={consoleStylesheetPath()} />
    {(model.view === "overview" || model.view === "usage") && <link rel="stylesheet" href={consolePagePaths.usage} />}
    {model.view === "audit" && <link rel="stylesheet" href={consolePagePaths.requests} />}
  </head><body id="top">
    <a className="skip-link" href="#content">跳到正文</a><ConsoleHeader email={model.operatorLabel} role="admin" actorId={model.operatorId} />
    <SidebarProvider className="shell" data-dashboard-nav="grouped"><Navigation model={model} /><main id="content" className="console-main" tabIndex={-1} data-dashboard-view={model.view} data-dashboard-range={model.view === "overview" || model.view === "usage" ? model.range?.key : undefined} data-dashboard-url={model.canonicalUrl} data-dashboard-mutation={model.mutationFlash?.kind} data-console-read-url={revision ? model.canonicalUrl : undefined} data-console-revision={revision}><PageHeader model={model} />
      <div className="dashboard-notice" data-dashboard-notice="" role="status" aria-live="polite" aria-atomic="true" hidden><span data-notice-message="" /><a hidden>打开页面</a><Button type="button" variant="outline" hidden data-stop-waiting="true">停止等待</Button></div><div data-dashboard-panel="">{children}</div>
    </main></SidebarProvider><div id="console-dialog-root" /><ConsoleRuntime nonce={nonce} />
  </body></html>;
}
export function renderDashboardDocument(model: DashboardChromeModel, nonce: string, content: ReactNode, revision?: string): string { return '<!doctype html>'+renderToString(<DashboardDocument model={model} nonce={nonce} revision={revision}>{content}</DashboardDocument>); }
export function ReadUnavailable({url, requestId}: {readonly url: string; readonly requestId: string}) {
  return <section className="unavailable-view" data-dashboard-unavailable="" role="alert"><h2>控制台暂时打不开</h2><p>当前数据读取失败。</p><Button asChild><a href={url} data-dashboard-link="">重试</a></Button><p className="data-note">请求 ID：{requestId}</p></section>;
}

function SearchResults({model}:{model:Extract<AdminDashboardPageModel,{view:"search"}>}) {
  const {q,people,accounts,partial,requests,requestUrl}=model.results;
  const groups = [
    {label:"账号",all:inventoryUrl(viewHref("access"),{kind:"everyone",q}),
      rows:people?.map(row=>({href:inventoryUrl(viewHref("access"),{kind:"everyone",q,person:row.id},"person-detail"),title:row.title,detail:row.id}))},
    {label:"上游连接",all:inventoryUrl(viewHref("credentials"),{q}),partial,
      rows:accounts.map(row=>({href:inventoryUrl(viewHref("credentials"),{account:row.key},"account-detail"),title:row.title,detail:(row.key.startsWith("codex:")?"ChatGPT":"Grok")+(accounts.some(other=>other!==row && other.title===row.title) ? " · "+row.key.slice(-6) : "")}))},
    {label:"请求记录",all:requestUrl,
      rows:requests?.map(row=>({href:row.href,title:row.title,detail:row.at+" · "+({ok:"成功",error:"失败",unknown:"未知"}[row.status])}))}
  ];
  return <section className="search-results">
    <h2>“{q}”</h2>
    {groups.map(group=><section key={group.label} aria-label={group.label}>
      <header className="section-task"><h2>{group.label}</h2>{group.all && <a href={group.all}>查看全部{group.label}<Icon name="arrow"/></a>}</header>
      {!group.rows || group.partial ? <p role="alert">部分结果暂时无法读取。<a href={model.canonicalUrl}>重试</a></p> :
        !group.rows.length && <p className="caption">{group.all?"没有匹配项":"需要完整的请求编号"}</p>}
      {group.rows?.map(row=><a key={row.href} href={row.href}><span>{row.title}</span><small>{row.detail}</small><Icon name="arrow"/></a>)}
    </section>)}
  </section>;
}
