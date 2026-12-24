import type { ReactNode } from "react";
import { DASHBOARD_NAV_GROUPS, DASHBOARD_NAV_VIEWS, DASHBOARD_VIEWS, dashboardViewStyles, dashboardViewTitle, isRangedView, type DashboardNavGroup, type DashboardRange } from "../admin-location";
import { type ConsolePageModelBase, type ConsolePageModel } from "../dashboard-data";
import { consoleDocument } from "../console-shell";
import { InboxPage } from "./pages/inbox";
import { CatalogPage } from "./pages/catalog";
import { TimelinePage } from "./pages/timeline";
import { CredentialsPage } from "./pages/credentials";
import { RequestHistory } from "./pages/request-history";
import { UsagePage } from "./pages/usage";
import { PeoplePage } from "./pages/people";
import {RuntimeAdminPage} from "./pages/runtime";
import { MutationNotice } from "./mutation-notice";
import { Icon } from "./icon";
import { PageHead } from "./page-parts";
import { adminHref, viewHref } from "./href";
import { formatRecentInstant } from "../format";
import { requestResult } from "../request-outcome";
import { capabilitySourceLabel } from "../../auth/credential-policy";
import { ConsoleNavigation, ObjectSearchForm } from "./console-chrome";
import { memberHref } from "../member-href";
import { SidebarGroupLabel, SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./components/sidebar";
type DashboardChromeModel = ConsolePageModelBase & { readonly range?: DashboardRange };
function DashboardPage({model}: {readonly model: ConsolePageModel}) {
  switch (model.view) {
    case "search": return <SearchResults model={model}/>;
    case "inbox": return <InboxPage inbox={model.inbox} range={model.range} now={new Date(model.nowMs)} />;
    case "catalog": return <CatalogPage catalog={model.catalog} />;
    case "timeline": return <TimelinePage timeline={model.timeline} />;
    case "runtime": return <RuntimeAdminPage model={model} tool={model.tool} tools={model.tools}/>;
    case "credentials": return <CredentialsPage model={model} />;
    case "people": return <PeoplePage model={model} />;
    case "requests": return <RequestHistory model={model.history} completion={model.completion} summary={model.summary} choices={model.choices} now={new Date(model.nowMs)} retryHref={model.canonicalUrl} />;
    case "usage": return <UsagePage model={model} organization />;
  }
}
/** Views whose page does not bring its own head yet. */
const TITLED: ReadonlySet<ConsolePageModel["view"]> = new Set([
  "inbox",
  "people",
  "credentials",
  "catalog",
  "runtime",
  "timeline",
  "requests",
  "usage",
  "search",
]);
export function DashboardContent({model}: {readonly model: ConsolePageModel}) {
  return <><MutationNotice flash={model.mutationFlash} />{TITLED.has(model.view) && !objectPage(model) ? <PageHead title={dashboardViewTitle(model.view)} /> : null}<DashboardPage model={model} /></>;
}
function Navigation({model}: {readonly model: DashboardChromeModel}) {
  const range = isRangedView(model.view) ? model.range?.trend.key : undefined;
  return <ConsoleNavigation current={dashboardViewTitle(model.view)} email={model.operatorLabel} role="admin" actorId={model.operatorId} switches={[{href: memberHref("home"), label: "我的空间"}]}>
    {(Object.entries(DASHBOARD_NAV_GROUPS) as [DashboardNavGroup, string][]).map(([group,title]) => <SidebarGroup key={group} id={`section-${group}`} className="console-nav-group" data-nav-group={group}>
    {title ? <SidebarGroupLabel>{title}</SidebarGroupLabel> : null}
    <SidebarMenu>{DASHBOARD_NAV_VIEWS.filter(view => (DASHBOARD_VIEWS[view] as {group?: DashboardNavGroup}).group === group).map(view => <SidebarMenuItem key={view}><SidebarMenuButton isActive={view === model.view}><a href={viewHref(view, range)} data-dashboard-link="" aria-current={view === model.view ? "page" : undefined}><Icon name={view} /><span>{dashboardViewTitle(view)}</span>{view === "inbox" && model.attentionCount ? <span className="nav-count" aria-label={`${model.attentionCount} 件待处理`}>{model.attentionCount}</span> : null}</a></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
  </SidebarGroup>)}</ConsoleNavigation>;
}
/**
 * An object page names its object (or, adding a connection, its task) in its own h1, below a crumb that already names the view; the
 * view's title above it would say the view a third time. Missing objects keep the view's title.
 */
function objectPage(model: DashboardChromeModel | ConsolePageModel): boolean {
  if (!("installations" in model || "selectedUser" in model || "selectedCredentialKey" in model)) return false;
  const page = model as ConsolePageModel;
  if (page.view === "people") return page.selectedUser !== null && (page.selectedKeyId === null || page.selectedKey !== null);
  if (page.view === "credentials") return new URL(page.canonicalUrl, "https://dashboard.invalid").searchParams.get("task") === "add-credential" || page.selectedCredentialKey !== null && page.credentials.some(row => row.key === page.selectedCredentialKey);
  if (page.view === "runtime") return page.selectedId !== null && page.installations.some(row => row.id === page.selectedId);
  return false;
}
export function renderDashboardDocument(model: DashboardChromeModel | ConsolePageModel, nonce: string, content: ReactNode, revision?: string): string {
  const ranged = isRangedView(model.view);
  return consoleDocument({
    layout: "organization", title: model.documentTitle, appEnabled: model.appEnabled,
    styles: dashboardViewStyles(model.view),
    email: model.operatorLabel, nav: <Navigation model={model} />,
    view: model.view, range: ranged ? (model as DashboardChromeModel).range?.trend.key : undefined, navigationUrl: model.canonicalUrl, mutation: model.mutationFlash?.kind,
    readUrl: revision ? model.canonicalUrl : undefined, dataRevision: revision,
    main: content, confirm: true, nonce
  });
}

function SearchResults({model}:{model:Extract<ConsolePageModel,{view:"search"}>}) {
  const {q,people,credentials,partial,requests,requestUrl}=model.results;
  const groups = [
    {label:"账号",all:adminHref("people",{kind:"everyone",q}),
      more:people?.more,rows:people?.rows.map(row=>({href:adminHref("people",{person:row.id,kind:"everyone",q},"person-detail"),title:row.title,detail:row.id}))},
    {label:"上游连接",all:adminHref("credentials"),partial,
      more:credentials.more,rows:credentials.rows.map(row=>({href:adminHref("credentials",{credential:row.key}),title:row.title,detail:capabilitySourceLabel(row.source)+(credentials.rows.some(other=>other!==row && other.title===row.title) ? " · "+row.key.slice(-6) : "")}))},
    {label:"请求记录",all:requestUrl,
      more:requests?.more,rows:requests?.rows.map(row=>({href:row.href,title:row.title,detail:`${formatRecentInstant(row.at, new Date(model.nowMs))} · ${requestResult(row).label}`}))}
  ];
  return <section className="search-results">
    <ObjectSearchForm query={q}/>
    {groups.map(group=><section key={group.label} aria-label={group.label}>
      <header className="section-task"><h2>{group.label}</h2>{group.all && <a href={group.all}>查看全部{group.label}<Icon name="arrow"/></a>}</header>
      {!group.rows || group.partial ? <p role="alert">部分结果暂时无法读取。<a href={model.canonicalUrl}>重新读取</a></p> :
        !group.rows.length && <p className="caption" data-empty={group.all ? "none" : "needs-request-id"}>{group.all?"没有匹配项":"需要完整的请求 ID"}</p>}
      {group.rows?.map(row=><a key={row.href} href={row.href}><span>{row.title}</span><small>{row.detail}</small><Icon name="arrow"/></a>)}
      {group.more && <p className="caption" data-search-more="">还有更多匹配项，这里只列出前 {group.rows?.length} 项。</p>}
    </section>)}
  </section>;
}
