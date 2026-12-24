import type { ReactNode } from "react";
import { DASHBOARD_NAV_GROUPS, DASHBOARD_NAV_VIEWS, DASHBOARD_VIEWS, dashboardViewStyles, dashboardViewTitle, isRangedView, type DashboardNavGroup, type DashboardRange } from "../admin-location";
import { type ConsolePageModelBase, type ConsolePageModel } from "../dashboard-data";
import { consoleDocument } from "../console-shell";
import { InboxPage } from "./pages/inbox";
import { CatalogPage } from "./pages/catalog";
import { TimelinePage } from "./pages/timeline";
import { CredentialsPage } from "./pages/credentials";
import { RequestHistory } from "./pages/request-history";
import { SearchPage } from "./pages/search";
import { UsagePage } from "./pages/usage";
import { PeoplePage } from "./pages/people";
import { RuntimeAdminPage } from "./pages/tool-services";
import { MutationNotice } from "./mutation-notice";
import { Icon } from "./icon";
import { viewHref } from "./href";
import { ConsoleNavigation } from "./console-chrome";
import { memberHref } from "../member-href";
import { SidebarGroupLabel, SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./components/sidebar";
type DashboardChromeModel = ConsolePageModelBase & { readonly range?: DashboardRange };
function DashboardPage({model}: {readonly model: ConsolePageModel}) {
  switch (model.view) {
    case "search": return <SearchPage model={model} />;
    case "inbox": return <InboxPage inbox={model.inbox} range={model.range} now={new Date(model.nowMs)} />;
    case "catalog": return <CatalogPage catalog={model.catalog} />;
    case "timeline": return <TimelinePage timeline={model.timeline} />;
    case "runtime": return <RuntimeAdminPage model={model} task={model.task} tool={model.tool} tools={model.tools}/>;
    case "credentials": return <CredentialsPage model={model} />;
    case "people": return <PeoplePage model={model} />;
    case "requests": return <RequestHistory model={model.history} now={new Date(model.nowMs)} retryHref={model.canonicalUrl} />;
    case "usage": return <UsagePage model={model} />;
  }
}
export function DashboardContent({model}: {readonly model: ConsolePageModel}) {
  return <><MutationNotice flash={model.mutationFlash} /><DashboardPage model={model} /></>;
}
function Navigation({model}: {readonly model: DashboardChromeModel}) {
  const range = isRangedView(model.view) ? model.range?.trend.key : undefined;
  return <ConsoleNavigation current={dashboardViewTitle(model.view)} email={model.operatorLabel} role="admin" actorId={model.operatorId} switches={[{href: memberHref("home"), label: "我的空间"}]}>
    {(Object.entries(DASHBOARD_NAV_GROUPS) as [DashboardNavGroup, string][]).map(([group,title]) => <SidebarGroup key={group} id={`section-${group}`} className="console-nav-group" data-nav-group={group}>
    {title ? <SidebarGroupLabel>{title}</SidebarGroupLabel> : null}
    <SidebarMenu>{DASHBOARD_NAV_VIEWS.filter(view => (DASHBOARD_VIEWS[view] as {group?: DashboardNavGroup}).group === group).map(view => <SidebarMenuItem key={view}><SidebarMenuButton isActive={view === model.view}><a href={viewHref(view, range)} data-dashboard-link="" aria-current={view === model.view ? "page" : undefined}><Icon name={view} /><span>{dashboardViewTitle(view)}</span>{view === "inbox" && model.attentionCount ? <span className="nav-count" aria-label={`${model.attentionCount} 件待处理`}>{model.attentionCount}</span> : null}</a></SidebarMenuButton></SidebarMenuItem>)}</SidebarMenu>
  </SidebarGroup>)}</ConsoleNavigation>;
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
