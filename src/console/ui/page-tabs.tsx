import type { ReactNode } from "react";
import { formatNumber } from "../format";
import { TaskLink } from "./chrome";

export interface PageTab<T extends string> {
  readonly id: T;
  readonly label: string;
  /** The tab's own page: a tab is a link, so each one is a URL a server read answers. */
  readonly href: string;
  /** A count beside the label; absent or null shows none. */
  readonly count?: number | null;
}

/**
 * A page's tabs: native links with `aria-current`, then the selected tab's panel 16px below them.
 * What every tab shares stays above the tabs; each tab holds one task region. A head that shows the
 * tabs beside its action passes no panel and gets the strip alone.
 */
export function PageTabs<T extends string>({ label, tabs, current, children }: {
  readonly label: string;
  readonly tabs: readonly PageTab<T>[];
  readonly current: T;
  readonly children?: ReactNode;
}) {
  const strip = <div className="page-tabs-scroll"><nav className="page-tabs-list" data-slot="tabs-list" data-variant="line" aria-label={label}>
    {tabs.map(tab => <TaskLink key={tab.id} data-slot="tabs-trigger" data-page-tab={tab.id} aria-current={tab.id === current ? "page" : undefined} href={tab.href}>
      {tab.label}{tab.count !== undefined && tab.count !== null ? <span className="page-tab-count" aria-hidden="true">{formatNumber(tab.count)}</span> : null}
    </TaskLink>)}
  </nav></div>;
  return children === undefined ? strip : <div className="page-tabs">
    {strip}
    {children}
  </div>;
}
