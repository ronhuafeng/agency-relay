import { Button } from "./components/button";
import type { ReactNode } from "react";
import { consoleTheme } from "../generated/console-styles";
import type { AccountMenuSwitch } from "./account-menu";
import { AccountMenuIsland } from "./islands";
import { ConsoleBrand } from "./console-brand";
import { Icon } from "./icon";
import { Sidebar, SidebarContent, SidebarHeader, SidebarFooter } from "./components/sidebar";

/** Installation metadata is identical for every authenticated role. */
export function AppHead() {
  return <><meta name="theme-color" content={consoleTheme.light.background} media="(prefers-color-scheme: light)" /><meta name="theme-color" content={consoleTheme.dark.background} media="(prefers-color-scheme: dark)" /><meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-title" content="Agency Relay" /><meta name="apple-mobile-web-app-status-bar-style" content="default" /><link rel="manifest" href="/admin/app.webmanifest" crossOrigin="use-credentials" /><link rel="icon" href="/admin/app-icon-192.png" type="image/png" /><link rel="apple-touch-icon" href="/admin/app-icon-192.png" /></>;
}
export function ConsoleHeader({email}: {readonly email?: string}) {
  return email ? <header className="site-header console-status-header"><span className="console-page-status" data-console-status="" role="status" aria-live="polite" hidden/></header> : <header className="site-header"><ConsoleBrand/></header>;
}
/** The lookup itself: the popover opens it empty, and the result page keeps it filled for the next try.
 * Enter submits; the button is for assistive technology. */
export function ObjectSearchForm({query}: {readonly query?: string}) {
  return <form className="lookup" method="get" action="/admin" role="search" aria-label="跨类型查找">
    <input type="hidden" name="view" value="search"/>
    <label className="search"><Icon name="search"/><input type="search" name="q" aria-label="请求 ID、账号或连接名称" placeholder="请求 ID、账号或连接名称" defaultValue={query} required pattern=".*\S.*" title="请输入要查找的内容" maxLength={256} autoComplete="off" autoFocus={query === undefined}/></label>
    <button type="submit" className="sr-only" tabIndex={-1}>搜索</button>
  </form>;
}
function ObjectFinder() {
  return <div className="object-finder">
    <Button variant="ghost" popoverTarget="object-search" aria-label="快速查找"><Icon name="search"/><span>快速查找</span></Button>
    <div popover="auto" id="object-search" className="object-search" role="dialog" aria-labelledby="object-search-title">
      <header><h2 id="object-search-title">快速查找</h2><Button variant="ghost" popoverTarget="object-search" popoverTargetAction="hide">关闭</Button></header>
      <ObjectSearchForm/>
    </div>
  </div>;
}

/** Native checkbox disclosure works before JavaScript, with one set of links.
 * The panel is in document flow, so neither keyboard nor enlarged text is trapped. */
export function ConsoleNavigation({member = false, current, children, email, role, actorId, switches = []}: {readonly member?: boolean; readonly current: string; readonly children: ReactNode; readonly email?: string; readonly role?: "admin" | "user"; readonly actorId?: string | null; readonly switches?: readonly AccountMenuSwitch[]}) {
  return <Sidebar className="nav-rail" role="navigation" aria-label={member ? "成员页面" : "控制台页面"} data-member-nav={member ? "true" : undefined} data-dashboard-nav={member ? undefined : "grouped"} >
    <SidebarHeader className="console-nav-brand"><ConsoleBrand/></SidebarHeader>
    {!member && <ObjectFinder/>}
    <input className="nav-toggle" type="checkbox" id="console-navigation-toggle" aria-label="显示导航" aria-controls="console-navigation-items" aria-describedby="console-current-page" />
    <label className="nav-toggle-label" htmlFor="console-navigation-toggle"><Icon name="menu" /><strong id="console-current-page">{current}</strong></label>
    <SidebarContent className="console-navigation-items" id="console-navigation-items">{children}</SidebarContent>
    {email ? <SidebarFooter className="console-nav-account"><div className="account-identity" data-console-actor-id={actorId ?? undefined} data-console-email={email} data-console-role={role}><div className="account-person"><AccountMenuIsland control={{email,role:role ?? "user",switches}}/></div></div></SidebarFooter> : null}
  </Sidebar>;
}
