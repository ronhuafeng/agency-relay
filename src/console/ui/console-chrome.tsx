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
/** Native checkbox disclosure works before JavaScript, with one set of links.
 * The panel is in document flow, so neither keyboard nor enlarged text is trapped. */
export function ConsoleNavigation({member = false, current, children, email, role, actorId, switches = []}: {readonly member?: boolean; readonly current: string; readonly children: ReactNode; readonly email?: string; readonly role?: "admin" | "user"; readonly actorId?: string | null; readonly switches?: readonly AccountMenuSwitch[]}) {
  return <Sidebar collapsible="none" className="nav-rail" role="navigation" aria-label={member ? "成员页面" : "控制台页面"} data-member-nav={member ? "true" : undefined} data-dashboard-nav={member ? undefined : "vertical"} data-nav-grouped={member ? undefined : "observation-workspace-resources-advanced"}>
    <SidebarHeader className="console-nav-brand"><ConsoleBrand/></SidebarHeader>
    <input className="nav-toggle" type="checkbox" id="console-navigation-toggle" aria-label="显示导航" aria-controls="console-navigation-items" aria-describedby="console-current-page" />
    <label className="nav-toggle-label" htmlFor="console-navigation-toggle"><Icon name="menu" /><strong id="console-current-page">{current}</strong></label>
    <SidebarContent className="console-navigation-items" id="console-navigation-items">{children}</SidebarContent>
    {email ? <SidebarFooter className="console-nav-account"><div className="identity" data-console-actor-id={actorId ?? undefined} data-console-email={email} data-console-role={role}><div className="identity-person"><AccountMenuIsland control={{email,role:role ?? "user",switches}}/></div></div></SidebarFooter> : null}
  </Sidebar>;
}
