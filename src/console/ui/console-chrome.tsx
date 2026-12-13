import { Search } from "lucide-react";
import { Input } from "./components/input";
import { Button } from "./components/button";
import type { ReactNode } from "react";
import { consoleTheme } from "../generated/console-styles";
import type { AccountMenuSwitch } from "./account-menu";
import { AccountMenuIsland } from "./islands";
import { Icon } from "./icon";
import { Sidebar, SidebarContent, SidebarHeader, SidebarFooter } from "./components/sidebar";

/** Installation metadata is identical for every authenticated role. */
export function AppHead() {
  return <><meta name="theme-color" content={consoleTheme.light.background} media="(prefers-color-scheme: light)" /><meta name="theme-color" content={consoleTheme.dark.background} media="(prefers-color-scheme: dark)" /><meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-title" content="Agency Relay" /><meta name="apple-mobile-web-app-status-bar-style" content="default" /><link rel="manifest" href="/admin/app.webmanifest" crossOrigin="use-credentials" /><link rel="icon" href="/admin/app-icon-192.png" type="image/png" /><link rel="apple-touch-icon" href="/admin/app-icon-192.png" /></>;
}
export function ConsoleHeader({email}: {readonly email?: string; readonly role?: "admin" | "user"; readonly actorId?: string | null}) {
  return email ? <header className="site-header console-status-header"><span className="console-page-status" data-console-status="" role="status" aria-live="polite" hidden/></header> : <header className="site-header"><ConsoleBrand/></header>;
}
export function ConsoleBrand() { return <a className="brand" href="/" aria-label="Agency Relay 首页"><span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" width="32" height="32" fill="currentColor"><path d="M4 26 14 6h5L9 26zm10 0 3-6h5l-3.5-7 2.5-5L30 26z"/></svg></span><strong>Agency Relay</strong></a>; }
function ObjectFinder() {
  return <div className="object-finder">
    <Button variant="outline" popoverTarget="object-search" aria-label="快速查找"><Search aria-hidden="true" className="ui-icon"/><span>查找请求、账号或连接</span></Button>
    <div popover="auto" id="object-search" className="object-search" aria-label="快速查找">
      <header><h2>快速查找</h2><Button variant="ghost" popoverTarget="object-search" popoverTargetAction="hide">关闭</Button></header>
      {([
        ["audit","请求关联编号","查找相关请求"],
        ["access","邮箱、账号名称或 ID","查找账号"],
        ["credentials","连接名称","查找连接"]
      ] as const).map(([view,label,submit])=>
        <form action="/admin" method="get" key={view} role="search" aria-label={submit}>
          <input type="hidden" name="view" value={view}/>
          {view==="access" && <input type="hidden" name="kind" value="everyone"/>}
          {view==="audit" && <input type="hidden" name="audit_request_type" value="correlation"/>}
          <Input type="search" name={view==="audit"?"audit_request":"q"} aria-label={label} placeholder={label} required maxLength={view==="audit"?128:256} autoComplete="off"/>
          <Button type="submit" variant="secondary">{submit}</Button>
        </form>)}
    </div>
  </div>;
}

/** Native checkbox disclosure works before JavaScript, with one set of links.
 * The panel is in document flow, so neither keyboard nor enlarged text is trapped. */
export function ConsoleNavigation({member = false, current, children, email, role, actorId, switches = []}: {readonly member?: boolean; readonly current: string; readonly children: ReactNode; readonly email?: string; readonly role?: "admin" | "user"; readonly actorId?: string | null; readonly switches?: readonly AccountMenuSwitch[]}) {
  return <Sidebar collapsible="none" className="nav-rail" role="navigation" aria-label={member ? "成员页面" : "控制台页面"} data-member-nav={member ? "true" : undefined} data-dashboard-nav={member ? undefined : "horizontal"} data-nav-grouped={member ? undefined : "observation-workspace-resources-advanced"}>
    <SidebarHeader className="console-nav-brand"><ConsoleBrand/></SidebarHeader>
    {!member && <ObjectFinder/>}
    <input className="nav-toggle" type="checkbox" id="console-navigation-toggle" aria-label="显示导航" aria-controls="console-navigation-items" aria-describedby="console-current-page" />
    <label className="nav-toggle-label" htmlFor="console-navigation-toggle"><Icon name="menu" /><strong id="console-current-page">{current}</strong></label>
    <SidebarContent className="console-navigation-items" id="console-navigation-items">{children}</SidebarContent>
    {email ? <SidebarFooter className="console-nav-account"><div className="identity" data-console-actor-id={actorId ?? undefined} data-console-email={email} data-console-role={role}><div className="identity-person"><AccountMenuIsland control={{email,role:role ?? "user",switches}}/></div></div></SidebarFooter> : null}
  </Sidebar>;
}
